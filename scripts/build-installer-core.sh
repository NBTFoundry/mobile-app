#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Builds the installer core for the car-install module: libnbt_installer.so for
# arm64 Android and its UniFFI Kotlin binding, into
# modules/car-install/android/generated/ (ignored by git).
#
#   scripts/build-installer-core.sh [--release]
#
# Source: the NBTFoundry/installer workspace, from $NBT_INSTALLER_SOURCE (the
# manager's kit build sets it) or the sibling checkout ../installer.
# --release needs NBT_MANAGER_PUBLIC_KEY, the key the core checks a manager
# release with. The store build stops there: the app downloads the release. A
# kit build also embeds one (NBT_MANAGER_RELEASE) and optionally a test
# application (NBT_TEST_APP_PACKAGE, NBT_TEST_APP_KEY and NBT_TEST_APP_COMPAT),
# exactly as the Windows installer's build does.
# NBT_INSTALLER_ABIS adds Android ABIs for an emulator, e.g. "arm64-v8a x86_64"
# (with `rustup target add x86_64-linux-android` and Gradle's
# -PreactNativeArchitectures=x86_64); the APK ships arm64-v8a only.
# Needs the Android NDK, cargo-ndk and `rustup target add aarch64-linux-android`.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
source_dir="${NBT_INSTALLER_SOURCE:-$root/../installer}"
target="$root/build/installer-core"
out="$root/modules/car-install/android/generated"

fail() { echo "build-installer-core: $*" >&2; exit 1; }

[[ -f "$source_dir/mobile/Cargo.toml" ]] \
  || fail "no installer core in $source_dir (check out NBTFoundry/installer next to this app, or set NBT_INSTALLER_SOURCE)"
cmp -s "$source_dir/release/installer-core-public.pem" \
  "$root/modules/car-install/android/src/main/res/raw/installer_core_public.pem" \
  || fail "installer core public key differs from the native verifier"
command -v cargo-ndk >/dev/null || fail "install cargo-ndk: cargo install cargo-ndk"
rustup target list --installed | grep -qx aarch64-linux-android \
  || fail "install the Rust target: rustup target add aarch64-linux-android"
if [[ -z "${ANDROID_NDK_HOME:-}" ]]; then
  ndk="$(ls -d "${ANDROID_HOME:?set ANDROID_HOME}"/ndk/*/ 2>/dev/null | sort -V | tail -1)"
  [[ -n "$ndk" ]] || fail "no NDK under $ANDROID_HOME/ndk; install one with the SDK manager"
  export ANDROID_NDK_HOME="${ndk%/}"
fi

profile=()
if [[ "${1:-}" == "--release" ]]; then
  [[ -n "${NBT_MANAGER_PUBLIC_KEY:-}" ]] \
    || fail "release builds carry the manager's public key: set NBT_MANAGER_PUBLIC_KEY"
  profile=(--release)
elif [[ -n "${1:-}" ]]; then
  fail "usage: $0 [--release]"
fi

abis=()
for abi in ${NBT_INSTALLER_ABIS:-arm64-v8a}; do
  [[ "$abi" =~ ^(arm64-v8a|x86_64)$ ]] || fail "unsupported ABI $abi"
  abis+=(-t "$abi")
done

rm -rf "$out"
mkdir -p "$out/jniLibs" "$out/kotlin"
# cargo-ndk reads the workspace from the current directory.
cd "$source_dir"
# API 29 is the app's minimum. A development build drops debug information,
# which would make the library hundreds of megabytes.
CARGO_PROFILE_DEV_DEBUG=false CARGO_PROFILE_DEV_STRIP=symbols \
  cargo ndk "${abis[@]}" -P 29 -o "$out/jniLibs" \
  build -p nbt-installer-mobile "${profile[@]}" --locked --target-dir "$target"
# The Android library is stripped, and with it the interface description the
# binding is generated from; a host build carries the same one.
cargo build -q -p nbt-installer-mobile --locked --target-dir "$target"
cargo run -q -p nbt-installer-mobile --features bindgen --bin uniffi-bindgen --locked \
  --target-dir "$target" -- \
  generate --library "$target/debug/libnbt_installer.so" --language kotlin --no-format --out-dir "$out/kotlin"

[[ -f "$out/jniLibs/arm64-v8a/libnbt_installer.so" ]] || fail "cargo-ndk produced no library"
[[ -f "$out/kotlin/net/cornera/nbtmgr/install/core/nbt_installer.kt" ]] || fail "no Kotlin binding generated"
echo "$out"

# Offline kit builds carry the same verified action package as a download.
# Store builds leave NBT_INSTALLER_ACTIONS_FILE unset and bundle no JS core.
if [[ -n "${NBT_INSTALLER_ACTIONS_FILE:-}" ]]; then
  [[ -s "$NBT_INSTALLER_ACTIONS_FILE" ]] || fail "missing signed installer action package"
  python3 "$source_dir/tools/core_package.py" --help >/dev/null
  python3 - "$NBT_INSTALLER_ACTIONS_FILE" "$source_dir" <<'PYCORE'
import sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[2]) / "tools"))
from core_package import read_core
read_core(sys.argv[1], Path(sys.argv[2]) / "release/installer-core-public.pem")
PYCORE
  mkdir -p "$out/assets"
  cp "$NBT_INSTALLER_ACTIONS_FILE" "$out/assets/installer-core.nbtc"
fi
