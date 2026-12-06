#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# EAS Build hook (package.json "eas-build-post-install"): builds the installer
# core for a cloud build (Android or iOS), from the pins in eas/pins.env,
# with the manager's public key built in and no manager release (the app
# downloads it). Does nothing outside EAS.
set -euo pipefail

[[ -n "${EAS_BUILD:-}" ]] || { echo "eas/build-core.sh: only for EAS builds"; exit 0; }
platform="${EAS_BUILD_PLATFORM:-android}"
[[ "$platform" == "android" || "$platform" == "ios" ]] || exit 0
phase="${1:-}"
if [[ "$platform" == "ios" && "$phase" == "post-install" ]]; then exit 0; fi
if [[ "$platform" == "android" && "$phase" == "pre-install" ]]; then exit 0; fi

root="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=pins.env
source "$root/eas/pins.env"
work="$(mktemp -d)"
cleanup() {
  local rc=$?
  rm -rf "$work"
  exit "$rc"
}
trap cleanup EXIT

fail() { echo "eas/build-core.sh: $*" >&2; exit 1; }

if ! command -v rustup >/dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain "$RUST_TOOLCHAIN" >/dev/null
fi
export PATH="$HOME/.cargo/bin:$PATH"
rustup toolchain install "$RUST_TOOLCHAIN" --profile minimal >/dev/null
rustup default "$RUST_TOOLCHAIN" >/dev/null

git init -q "$work/installer"
git -C "$work/installer" fetch -q --depth 1 https://github.com/NBTFoundry/installer.git "$INSTALLER_REF"
git -C "$work/installer" checkout -q FETCH_HEAD

[[ -s "$root/eas/manager-public.pem" ]] || fail "no manager public key in eas/"

if [[ "$platform" == "android" ]]; then
  rustup target add aarch64-linux-android >/dev/null
  command -v cargo-ndk >/dev/null || cargo install cargo-ndk --locked --version "$CARGO_NDK_VERSION"

  # The key only: the core checks the release the app downloads against it.
  env -u NBT_MANAGER_RELEASE NBT_INSTALLER_SOURCE="$work/installer" \
    NBT_MANAGER_PUBLIC_KEY="$root/eas/manager-public.pem" \
    "$root/scripts/build-installer-core.sh" --release
else
  if [[ "${EAS_BUILD_PROFILE:-}" == "simulator" ]]; then
    rustup target add aarch64-apple-ios-sim >/dev/null
    ios_flag="--simulator-only"
  else
    rustup target add aarch64-apple-ios >/dev/null
    ios_flag="--device-only"
  fi

  env -u NBT_MANAGER_RELEASE NBT_INSTALLER_SOURCE="$work/installer" \
    NBT_MANAGER_PUBLIC_KEY="$root/eas/manager-public.pem" \
    "$root/scripts/build-installer-core-ios.sh" --release "$ios_flag"
fi
