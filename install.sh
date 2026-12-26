#!/usr/bin/env bash
# Install PeriGauge for the current user only (XDG locations). Never uses sudo
# and never edits panels or enables extensions; the udev rule is a separate, explicit step.
set -euo pipefail

usage() {
    cat <<'EOF'
Usage: ./install.sh [--dry-run] [--enable-service]

  --dry-run         print what would be done, change nothing
  --enable-service  enable and start the user service (notifications)
EOF
}

dry_run=0
enable_service=0
for arg in "$@"; do
    case "${arg}" in
        --dry-run) dry_run=1 ;;
        --enable-service) enable_service=1 ;;
        -h | --help) usage; exit 0 ;;
        *) printf 'install.sh: unknown option: %s\n' "${arg}" >&2; usage >&2; exit 2 ;;
    esac
done

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
bin_dir="${HOME}/.local/bin"
config_home="${XDG_CONFIG_HOME:-${HOME}/.config}"
data_home="${XDG_DATA_HOME:-${HOME}/.local/share}"
binary="${repo}/target/release/perigauge"
plasmoid="${repo}/frontends/plasma/package"
plasmoid_id="io.github.caiolombello.perigauge"
extension_id="perigauge@caiolombello.github.io"
extension="${repo}/frontends/gnome/${extension_id}"
extension_dir="${data_home}/gnome-shell/extensions/${extension_id}"

run() {
    if (( dry_run )); then
        printf '+'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}

# A release tarball ships the binary and no Cargo.toml. In a source checkout,
# build it, or accept an existing build only if it is of this very version.
if [[ -f "${repo}/Cargo.toml" ]]; then
    version=$(sed -n 's/^version = "\(.*\)"/\1/p' "${repo}/Cargo.toml" | head -n 1)
    if command -v cargo >/dev/null; then
        run cargo build --release --locked --manifest-path "${repo}/Cargo.toml" --target-dir "${repo}/target"
    elif [[ ! -x "${binary}" || "$("${binary}" --version)" != "perigauge ${version}" ]]; then
        printf 'install.sh: %s is missing or not version %s, and cargo is not available\n' "${binary}" "${version}" >&2
        exit 1
    fi
elif [[ ! -x "${binary}" ]]; then
    printf 'install.sh: %s is missing; extract the release tarball again\n' "${binary}" >&2
    exit 1
fi

run install -d -m 700 "${bin_dir}"
run install -m 755 "${binary}" "${bin_dir}/perigauge"
run install -D -m 644 "${repo}/packaging/systemd/perigauge.service" "${config_home}/systemd/user/perigauge.service"
run install -D -m 644 "${repo}/packaging/perigauge.desktop" "${data_home}/applications/perigauge.desktop"
run install -D -m 644 "${repo}/branding/perigauge.svg" "${data_home}/icons/hicolor/scalable/apps/perigauge.svg"
run install -D -m 644 "${repo}/branding/perigauge-symbolic.svg" "${data_home}/icons/hicolor/symbolic/apps/perigauge-symbolic.svg"
# A copy for the command shown by the widget; installing it stays a sudo step.
run install -D -m 644 "${repo}/packaging/udev/70-perigauge.rules" "${data_home}/perigauge/70-perigauge.rules"

widget_upgraded=0
if [[ -d "${plasmoid}" ]] && command -v kpackagetool6 >/dev/null; then
    if kpackagetool6 --type Plasma/Applet --list 2>/dev/null | grep -Fqx "${plasmoid_id}"; then
        run kpackagetool6 --type Plasma/Applet --upgrade "${plasmoid}"
        widget_upgraded=1
    else
        run kpackagetool6 --type Plasma/Applet --install "${plasmoid}"
    fi
fi

extension_installed=0
if [[ -d "${extension}" ]] && command -v gnome-shell >/dev/null; then
    # Debian and Ubuntu keep this tool outside PATH unless libglib2.0-bin is installed.
    compile_schemas=$(command -v glib-compile-schemas || true)
    for tool in /usr/lib/*/glib-2.0/glib-compile-schemas; do
        [[ -n "${compile_schemas}" || ! -x "${tool}" ]] || compile_schemas="${tool}"
    done
    if [[ -n "${compile_schemas}" ]]; then
        if [[ -e "${extension_dir}" || -L "${extension_dir}" ]]; then
            run rm -r -- "${extension_dir}"
        fi
        run install -d "${extension_dir%/*}"
        run cp -R "${extension}" "${extension_dir}"
        run "${compile_schemas}" --strict "${extension_dir}/schemas"
        extension_installed=1
    else
        printf 'install.sh: GNOME extension skipped: glib-compile-schemas not found\n' >&2
    fi
fi

if command -v systemctl >/dev/null; then
    run systemctl --user daemon-reload
    # On upgrades, replace a running daemon of the previous version.
    run systemctl --user try-restart perigauge.service
    if (( enable_service )); then
        run systemctl --user enable --now perigauge.service
    fi
fi

if (( dry_run )); then
    printf '\nDry run: nothing was changed.\n'
    exit 0
fi

cat <<EOF

PeriGauge installed for ${USER:-this user}. No panel was changed.
Next steps:
  - Check access:        perigauge doctor
  - Notifications:       systemctl --user enable --now perigauge.service
  - HID access (sudo, review SECURITY.md first):
      sudo install -m 644 "${data_home}/perigauge/70-perigauge.rules" /etc/udev/rules.d/
      sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=hidraw
EOF
if [[ -d "${plasmoid}" ]] && command -v kpackagetool6 >/dev/null; then
    printf '  - Plasma widget:       add "PeriGauge" in the panel edit mode\n'
fi
if (( extension_installed )); then
    printf '  - GNOME extension:     log out and in again, then run\n      gnome-extensions enable %s\n' "${extension_id}"
fi
if (( widget_upgraded )); then
    printf '  - Upgraded widget:     log in again, or run\n      systemctl --user restart plasma-plasmashell.service\n'
fi
