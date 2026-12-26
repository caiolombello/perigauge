//! One collection pass over all enabled backends, serialized across processes
//! so the daemon and a manual refresh never interleave HID requests.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::thread;
use std::time::Duration;

use crate::backends::{galaxy_buds, hidpp, keychron, upower};
use crate::config::{self, Config};
use crate::hidraw;
use crate::model::{Device, Issue, SCHEMA_VERSION, Snapshot, now};
use crate::state;

pub struct Lock {
    _file: File,
}

/// Exclusive advisory lock held while reading, collecting and publishing.
/// It lives next to `state.json`, so every process sharing that file also
/// shares the lock, whatever its XDG_RUNTIME_DIR.
pub fn lock() -> io::Result<Lock> {
    let dir = config::state_dir();
    config::ensure_private_dir(&dir)?;
    let file =
        OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(dir.join("collect.lock"))?;
    // SAFETY: flock on a valid, owned descriptor; released when `file` drops.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(Lock { _file: file })
}

/// Held by the daemon for its whole life, one per user session. A `status` or
/// `doctor` probe may hold it for an instant, so a starting daemon retries.
pub fn daemon_lock() -> io::Result<File> {
    let dir = config::state_dir();
    config::ensure_private_dir(&dir)?;
    acquire_daemon_lock(&dir.join("daemon.lock"))
}

fn acquire_daemon_lock(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(path)?;
    let mut attempts = 5;
    loop {
        // SAFETY: flock on a valid, owned descriptor; released when `file` drops.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(file);
        }
        let error = io::Error::last_os_error();
        attempts -= 1;
        if attempts == 0 || error.kind() != io::ErrorKind::WouldBlock {
            return Err(error);
        }
        thread::sleep(Duration::from_millis(50));
    }
}

/// Whether a daemon of this user is alive, whoever wrote the last snapshot.
pub fn daemon_running() -> bool {
    is_locked(&config::state_dir().join("daemon.lock"))
}

fn is_locked(path: &Path) -> bool {
    let Ok(file) = File::open(path) else { return false };
    // SAFETY: flock on a valid, owned descriptor; a lock taken here is
    // released as soon as `file` drops.
    let taken = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0;
    !taken && io::Error::last_os_error().kind() == io::ErrorKind::WouldBlock
}

/// Earbud readings a manual refresh keeps from the previous snapshot, since
/// only the daemon holds the earbuds' channel. They push a frame only when
/// something changes, so with a live daemon the age of the reading says
/// nothing about presence; without one, only recent readings are trusted.
fn carried_earbuds(previous: &[Device], now: f64, window: f64, daemon: bool) -> Vec<Device> {
    previous
        .iter()
        .filter(|d| d.backend == "galaxy-buds" && d.present)
        .filter(|d| daemon || d.updated_at.is_some_and(|at| now - at < window))
        .cloned()
        .collect()
}

fn udev_hint(what: &str, portuguese: bool) -> Issue {
    let action = if portuguese { "instale a regra udev do PeriGauge" } else { "install the PeriGauge udev rule" };
    Issue { code: "hidraw-permission-denied".into(), detail: format!("{what}: {action}") }
}

pub fn snapshot_path() -> std::path::PathBuf {
    config::state_dir().join("state.json")
}

pub fn load_snapshot() -> Option<Snapshot> {
    let text = fs::read_to_string(snapshot_path()).ok()?;
    serde_json::from_str::<Snapshot>(&text).ok().filter(|s| s.schema == SCHEMA_VERSION)
}

pub fn save_snapshot(snapshot: &Snapshot) -> io::Result<()> {
    let json = serde_json::to_vec(snapshot).map_err(io::Error::other)?;
    config::write_private(&snapshot_path(), &json)
}

fn load_json<T: serde::de::DeserializeOwned + Default>(name: &str) -> T {
    fs::read_to_string(config::state_dir().join(name))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_json<T: serde::Serialize>(name: &str, value: &T) {
    if let Ok(json) = serde_json::to_vec_pretty(value) {
        if let Err(error) = config::write_private(&config::state_dir().join(name), &json) {
            eprintln!("perigauge: {name}: {error}");
        }
    }
}

pub struct Collector {
    hidpp_cache: hidpp::Cache,
    pub buds: Option<galaxy_buds::Monitor>,
}

impl Default for Collector {
    fn default() -> Self {
        Self::new()
    }
}

impl Collector {
    pub fn new() -> Self {
        Collector { hidpp_cache: hidpp::Cache::default(), buds: None }
    }

    pub fn collect(&mut self, config: &Config) -> (Vec<Device>, Vec<Issue>) {
        let nodes = hidraw::enumerate();
        let mut devices = Vec::new();
        let mut issues = Vec::new();
        if config.backends.keychron {
            for device in keychron::collect(&nodes) {
                if device.error.as_deref() == Some("permission-denied") {
                    issues.push(udev_hint("Keychron Ultra-Link 8K", config.portuguese()));
                }
                devices.push(device);
            }
        }
        if config.backends.hidpp {
            let before = self.hidpp_cache.clone();
            let outcome = hidpp::collect(&nodes, &mut self.hidpp_cache);
            if !outcome.permission_denied.is_empty() {
                let what = format!("Logitech HID++ ({})", outcome.permission_denied.join(", "));
                issues.push(udev_hint(&what, config.portuguese()));
            }
            devices.extend(outcome.devices);
            if self.hidpp_cache != before {
                save_json("hidpp.json", &self.hidpp_cache);
            }
        }
        if config.backends.galaxy_buds {
            if let Some(monitor) = &self.buds {
                devices.extend(monitor.devices());
            }
        }
        if config.backends.upower {
            match upower::collect() {
                Ok(found) => devices.extend(found),
                Err(error) => issues.push(Issue { code: "upower-unavailable".into(), detail: error }),
            }
        }
        (devices, issues)
    }

    /// Read, collect, merge and publish as one transaction under the lock.
    /// With `reuse_within`, a snapshot published by another process within
    /// that many seconds is returned instead of querying the hardware again.
    pub fn refresh(&mut self, config: &Config, source: &str, reuse_within: Option<f64>) -> Snapshot {
        let guard = match lock() {
            Ok(guard) => guard,
            Err(error) => {
                // Without the lock another process may be talking to the same
                // HID nodes; never query hardware unserialized.
                eprintln!("perigauge: lock: {error}");
                let mut snapshot = load_snapshot().unwrap_or_else(|| empty(source));
                snapshot.issues.push(Issue { code: "lock-unavailable".into(), detail: error.to_string() });
                return snapshot;
            }
        };
        crate::export::collection_start(&guard);
        let previous = load_snapshot();
        if let (Some(max_age), Some(stored)) = (reuse_within, &previous) {
            if now() - stored.generated_at < max_age {
                return stored.clone();
            }
        }
        self.hidpp_cache = load_json("hidpp.json");
        let (mut fresh, issues) = self.collect(config);
        let now = now();
        let previous = previous.map(|p| p.devices).unwrap_or_default();
        // Without its own earbud monitor, a manual refresh keeps the daemon's
        // earbud readings instead of marking the earbuds as gone.
        if self.buds.is_none() && config.backends.galaxy_buds {
            // The daemon asks for itself here when its monitor failed to start.
            let daemon = source != "daemon" && daemon_running();
            let window = 3.0 * config.interval_seconds as f64;
            fresh.extend(carried_earbuds(&previous, now, window, daemon));
        }
        let snapshot = Snapshot {
            schema: SCHEMA_VERSION,
            version: env!("CARGO_PKG_VERSION").to_string(),
            generated_at: now,
            source: source.to_string(),
            devices: state::merge(&previous, fresh, now, config),
            issues,
        };
        match save_snapshot(&snapshot) {
            Ok(()) => crate::export::collection_saved(&guard, &snapshot, config.interval_seconds),
            Err(error) => eprintln!("perigauge: state.json: {error}"),
        }
        drop(guard);
        snapshot
    }
}

fn empty(source: &str) -> Snapshot {
    Snapshot {
        schema: SCHEMA_VERSION,
        version: env!("CARGO_PKG_VERSION").to_string(),
        generated_at: now(),
        source: source.to_string(),
        devices: Vec::new(),
        issues: Vec::new(),
    }
}

pub fn load_notify_memory() -> std::collections::BTreeMap<String, crate::notify::Memory> {
    load_json("notify.json")
}

pub fn save_notify_memory(memory: &std::collections::BTreeMap<String, crate::notify::Memory>) {
    save_json("notify.json", memory);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Kind;

    fn buds(updated_at: Option<f64>) -> Device {
        let mut device = Device::new("bt:aabbcc001122", "Buds", Kind::Earbuds, "galaxy-buds");
        device.updated_at = updated_at;
        device
    }

    #[test]
    fn manual_refresh_keeps_connected_earbuds_while_the_daemon_runs() {
        let idle = [buds(Some(1_000.0)), buds(None)];
        assert_eq!(carried_earbuds(&idle, 5_000.0, 90.0, true).len(), 2);
        assert!(carried_earbuds(&idle, 5_000.0, 90.0, false).is_empty());
        assert_eq!(carried_earbuds(&idle, 1_010.0, 90.0, false).len(), 1);
    }

    #[test]
    fn manual_refresh_does_not_revive_absent_or_foreign_devices() {
        let mut gone = buds(Some(1_000.0));
        gone.present = false;
        let mouse = Device::new("bt:1", "Mouse", Kind::Mouse, "upower");
        assert!(carried_earbuds(&[gone, mouse], 1_010.0, 90.0, true).is_empty());
    }

    #[test]
    fn daemon_lock_is_visible_to_probes_and_exclusive() {
        let dir = std::env::temp_dir().join(format!("perigauge-lock-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("daemon.lock");
        assert!(!is_locked(&path), "no daemon ever ran");
        let held = acquire_daemon_lock(&path).unwrap();
        assert!(is_locked(&path));
        assert!(acquire_daemon_lock(&path).is_err());
        drop(held);
        assert!(!is_locked(&path));

        // A probe holding the lock for an instant must not stop a daemon.
        let probe = File::open(&path).unwrap();
        // SAFETY: flock on a valid, owned descriptor.
        assert_eq!(unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) }, 0);
        let release = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            drop(probe);
        });
        assert!(acquire_daemon_lock(&path).is_ok());
        release.join().unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn udev_hint_follows_the_configured_language() {
        assert_eq!(udev_hint("X", true).detail, "X: instale a regra udev do PeriGauge");
        assert_eq!(udev_hint("X", false).detail, "X: install the PeriGauge udev rule");
        assert_eq!(udev_hint("X", false).code, "hidraw-permission-denied");
    }
}
