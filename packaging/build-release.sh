#!/usr/bin/env bash
# Build the release tarball (prebuilt binary + installer files) and SHA256SUMS
# into dist/. The tarball unpacks to perigauge-<version>/ and its install.sh
# finds target/release/perigauge, so no Rust toolchain is needed to install.
# The binary needs at least the glibc of the build system: official builds run
# in the Debian container pinned in .github/workflows/release.yml.
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
version=$(sed -n 's/^version = "\(.*\)"/\1/p' "${repo}/Cargo.toml" | head -n 1)
arch=$(uname -m)
name="perigauge-${version}"
dist="${repo}/dist"
stage="${dist}/${name}"

target_dir="${CARGO_TARGET_DIR:-${repo}/target}"
binary="${target_dir}/release/perigauge"
cargo build --release --locked --manifest-path "${repo}/Cargo.toml" --target-dir "${target_dir}"
if [[ "$("${binary}" --version)" != "perigauge ${version}" ]]; then
    printf 'build-release.sh: %s is not version %s\n' "${binary}" "${version}" >&2
    exit 1
fi

rm -rf -- "${stage}"
install -d "${stage}/target/release" "${stage}/branding" "${stage}/frontends" "${stage}/docs"
install -m 755 "${binary}" "${stage}/target/release/perigauge"
install -m 755 "${repo}/install.sh" "${repo}/uninstall.sh" "${stage}/"
install -m 644 "${repo}/README.md" "${repo}/LICENSE" "${repo}/NOTICE" "${repo}/SECURITY.md" "${repo}/CHANGELOG.md" "${stage}/"
install -m 644 "${repo}/branding/perigauge.svg" "${repo}/branding/perigauge-symbolic.svg" "${repo}/branding/perigauge-wordmark-dark.svg" "${repo}/branding/perigauge-wordmark-light.svg" "${stage}/branding/"
install -m 644 "${repo}/docs/COMPATIBILITY.md" "${stage}/docs/"
cp -R "${repo}/packaging" "${stage}/packaging"
cp -R "${repo}/frontends/plasma" "${repo}/frontends/gnome" "${stage}/frontends/"
rm -r -- "${stage}/frontends/gnome/tests"
rm -f -- "${stage}/packaging/build-release.sh"

tarball="${name}-${arch}-linux.tar.gz"
tar -C "${dist}" --owner=0 --group=0 --numeric-owner -czf "${dist}/${tarball}" "${name}"
rm -rf -- "${stage}"
(cd "${dist}" && sha256sum "${tarball}" > SHA256SUMS)
cat "${dist}/SHA256SUMS"
