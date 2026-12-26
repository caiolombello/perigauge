<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/perigauge-wordmark-dark.svg">
  <img src="branding/perigauge-wordmark-light.svg" alt="PeriGauge" width="320">
</picture>

# PeriGauge

[Website](https://caiolombello.github.io/perigauge/en/) ·
[Português](https://caiolombello.github.io/perigauge/) ·
[Releases](https://github.com/caiolombello/perigauge/releases)

Battery levels of your wireless mouse, keyboard and earbuds in the KDE Plasma
or GNOME panel, with low-battery notifications. One Rust binary, local only, no Solaar.

Battery readings verified on hardware: Keychron M6 through the Ultra-Link 8K
receiver, MX Keys over Bluetooth and Galaxy Buds3 Pro over Bluetooth (left,
right and case), on KDE Plasma 6.6 / Ubuntu 26.04; Keychron M6 8K and V1 Ultra 8K
over Bluetooth, on KDE Plasma / Fedora 45. Logitech receiver
connections and MX Master 3S are implemented and tested with fixtures, but
still await hardware validation. See [compatibility](docs/COMPATIBILITY.md).

| Device | Link | How |
|---|---|---|
| Keychron M6 | Ultra-Link 8K | vendor HID report |
| Keychron M6 8K, V1 Ultra 8K | Bluetooth | UPower |
| Logitech MX Keys | Bluetooth (verified), Unifying (hardware pending) | HID++ 2.0 (0x1004/0x1000/0x1001) |
| Logitech MX Master 3S | Logi Bolt, Bluetooth (hardware pending) | HID++ 2.0 (0x1004/0x1000/0x1001) |
| Samsung Galaxy Buds3 Pro | Bluetooth | Samsung SPP status: left, right, case |
| Anything UPower already knows | kernel `power_supply`, BLE Battery, HFP | UPower |

## Install

Linux x86_64 with glibc 2.34 or newer, systemd and D-Bus. The panel part
needs KDE Plasma 6 or GNOME Shell 46 to 51. From the
[release](https://github.com/caiolombello/perigauge/releases):

```sh
v=1.1.0
curl -LO https://github.com/caiolombello/perigauge/releases/download/v$v/perigauge-$v-x86_64-linux.tar.gz
curl -LO https://github.com/caiolombello/perigauge/releases/download/v$v/SHA256SUMS
sha256sum -c SHA256SUMS
tar xf perigauge-$v-x86_64-linux.tar.gz && cd perigauge-$v
./install.sh --dry-run
./install.sh --enable-service
perigauge doctor
```

From source (Rust 1.85+), run the same `./install.sh` steps from the repository
root; it builds the binary first.

To upgrade, run the new version's `./install.sh`: it keeps your settings and
restarts the service if it is running. Plasma loads the new widget at the next
login or after `systemctl --user restart plasma-plasmashell.service`; GNOME
loads the new extension at the next login.

`install.sh` writes only to your XDG directories: the binary in
`~/.local/bin`, the user service, a desktop entry (notification identity),
icons and, for each desktop it finds, the Plasma widget or the GNOME extension.
It never uses `sudo`, never edits panels and never enables extensions:

- **KDE Plasma**: add the **PeriGauge** widget in the panel edit mode.
- **GNOME**: log out and in again, then run
  `gnome-extensions enable perigauge@caiolombello.github.io`.

HID access without root needs the udev rule, a separate explicit step — read
[SECURITY.md](SECURITY.md) first:

```sh
sudo install -m 644 packaging/udev/70-perigauge.rules /etc/udev/rules.d/
sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=hidraw
```

Remove with `./uninstall.sh` (`--purge` also deletes settings and state).

## Use

The Plasma widget shows a battery meter for every device on the desktop and
panel. Earbuds have separate left, right and case meters. Choose circular
gauges or bars in the widget menu or settings, or use the switch beside
Refresh in the popup. Each widget saves its own style; the panel and its
popup share the same choice.

Disconnected devices are hidden by default in the panel, popup and desktop
card. Their last reading is kept for reconnection; enable **Show devices that
are out of range** in the widget settings to display it. Upgrades preserve
saved preferences: if an earlier installation still shows disconnected
devices, uncheck that option.

The GNOME extension shows the same meters in the top bar and a menu with every
device, its state and the age of the reading. When there are more than six
batteries, the bar keeps the lowest ones. Its settings choose between all
devices, only the lowest one or just an icon, between circles and bars, and
whether to show devices that are out of range.

```sh
perigauge status            # table
perigauge status --json     # contract consumed by the widgets
perigauge status --refresh  # read devices now instead of the recent cache
perigauge doctor            # access, backends, notifications and daemon
perigauge notify-test
```

`doctor` is a report for people: it marks problems with `[!!]` and always exits
with 0. Use `status --json` in scripts.

The daemon (`systemctl --user status perigauge`) reads every 30 s, keeps the
earbuds' channel open and sends notifications: warning at 20 %, critical at
10 %, about to shut down at 5 %, and charged at 100 %. Each threshold fires
once per discharge and re-arms after the level recovers 5 points or charging
starts. Stale, absent or voltage-estimated readings never notify.

Optional `~/.config/perigauge/config.toml` (reloaded every cycle):

```toml
interval_seconds = 30
language = "auto"          # or "pt", "en"; CLI texts and notifications

[notifications]
enabled = true
warning = 20
critical = 10
shutdown = 5
charged = true
hysteresis = 5

[backends]                 # all enabled by default
galaxy_buds = true

[devices."keychron:3434:d028"]
name = "Keychron M6"       # the receiver does not report the model
# hidden = true
# notifications = false
```

Device ids come from `perigauge status --json`.

## Optional passive Orla export (experimental)

PeriGauge owns collection and export permission. Installing PeriGauge or the
JSON package in `contrib/orla/perigauge.orla-addon.json` enables neither export
nor Orla activation. Orla activation is a separate explicit host action.

```sh
perigauge export orla enable
perigauge export orla enable --with-names   # also share device names
perigauge export orla status
perigauge export orla disable
```

Device names are a separate choice: plain `enable` exports none, and running it
again withdraws names given before. With `--with-names` each device carries a
`name`, taken from the `config.toml` alias when there is one (useful for the
Keychron receiver, which does not report the model). Names keep only ASCII,
Latin, Greek and Cyrillic letters and digits, ASCII punctuation and single
spaces, up to 64 characters; other characters are dropped.

These commands only manage consent and bounded export metadata; they never
collect devices, read the private battery cache, or contact buses/network.
`status` prints `enabled`, `names`, `exportPresent` and `exportBytes` (null if absent).
Mutation refuses immediately with `export-busy` if normal collection holds
`collect.lock`; retry once that collection finishes. No process is terminated.
Enable records consent and removes any old export, then waits for the next
normal collection. It never presents cached status as a new observation.
Disable acknowledges success only after consent is off and the export removed.

Consent is a strict, private, separate JSON object at
`$XDG_CONFIG_HOME/perigauge/exports/orla.json`:
`{"formatVersion":"0.1-experimental","enabled":true}`, plus `"names":true`
when names are shared. Missing, malformed,
unknown-key, duplicate-key or unreadable consent is disabled. These commands
never rewrite `config.toml`, including comments and unknown preferences.
An absolute XDG override is used; otherwise HOME/.config and HOME/.local/state
are the configuration/state bases. Export directories are never created while
permission is absent/off. Any old export observed under the collection lock
is removed. Existing producer/export directories must be owned, mode `0700`;
new files are `0600`, and symlink/special-file paths are refused.

The fixed export is
`$XDG_STATE_HOME/perigauge/exports/orla-peripherals-v1.json`. It uses
`formatVersion: "0.1-experimental"`, `producer: "perigauge"`, camelCase keys
and millisecond timestamps. It contains generic kinds/links, presence/staleness,
observation time, battery state and up to three unique left/right/case components;
no device IDs, backend identifiers, errors or issue details, and no names or
aliases unless enabled with `--with-names`.
Devices hidden in either the collected snapshot or freshly parsed current
configuration are omitted. Malformed/unreadable current configuration fails the
export closed rather than exposing devices through default settings.

Publication follows a genuine normal collection and successful private cache
save, under the existing collection lock. Reuse and lock/save/export failures
never renew a lease. Export errors use finite diagnostic codes and do not stop
collection or notifications. Limits are 128 devices and 65,536 serialized bytes;
unsafe/oversized output is refused and the old export removed. Original collection
and observation times are preserved. `expiresAtMs` is `generatedAtMs + 3000 *
intervalSeconds` (10..3600 seconds). Absent/error/missing/future/old observations
are stale. Coarse, zero, estimated, unknown and case-only readings stay distinct.
The consumer must independently age both envelope and device observations,
including while its transport is stalled; a clock rollback makes data unavailable.
Removing a file cannot retract bytes a consumer already read.

Uninstall revokes through the compatible installed binary before removing it,
keeping unrelated preferences. Revocation failure aborts uninstall visibly.
The package/schema/golden examples are experimental contract material, not an
upstream acceptance, native integration or stable SDK guarantee.

## JSON contract

`perigauge status --json` prints schema 1: `devices[]` with `id`, `name`,
`kind`, `link`, `via`, `backend`, `present`, `battery` (`percent` or coarse
`level`, `charging`, `estimated`), optional `components` (earbuds: `left`,
`right`, `case`), `updated_at`, `stale`, `hidden`, `error`; and `issues[]`
for problems the user can fix. `code` values are stable; `detail` is text for
people and follows `language`.

## Compatibility promise

Throughout 1.x, existing commands and options, `config.toml` keys and the
fields of JSON schema 1 keep their meaning; new ones may be added, so ignore
the fields you do not know. The Orla export, the human-readable output, the
files in the state directory, the widget's QML and the extension's code are not part of this
promise.

## Development

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo fmt --check
shellcheck install.sh uninstall.sh packaging/build-release.sh
gjs -m frontends/gnome/tests/model.js
udevadm verify packaging/udev/70-perigauge.rules
```

Layout: `src/` core and backends, `frontends/plasma/` widget,
`frontends/gnome/` extension (`model.js` has the logic and no Shell imports),
`packaging/` systemd/udev/desktop files and the release script, `branding/`
identity, `docs/` landing page (`python3 docs/build.py`) and compatibility.

To release: set the version in `Cargo.toml`, `Cargo.lock`, the
`metadata.json` of the widget and of the extension, `contrib/orla/fixtures/` and the command above, add the
`CHANGELOG.md` section and run `python3 docs/build.py`. Pushing the tag
`v<version>` builds the tarball and opens a **draft** release to review and
publish.

[MIT](LICENSE) · [NOTICE](NOTICE) · [Changelog](CHANGELOG.md)
