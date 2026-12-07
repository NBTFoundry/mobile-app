#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Builds the installer core for iOS (static library XCFramework + UniFFI Swift
# binding) into modules/car-install/ios/generated/ (ignored by git).
#
#   scripts/build-installer-core-ios.sh [--release] [--device-only | --simulator-only]
#
# Source: the NBTFoundry/installer workspace, from $NBT_INSTALLER_SOURCE or ../installer.
# --release needs NBT_MANAGER_PUBLIC_KEY, the key the core checks a manager release with.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
source_dir="${NBT_INSTALLER_SOURCE:-$root/../installer}"
target="$root/build/installer-core-ios"
out="$root/modules/car-install/ios/generated"

fail() { echo "build-installer-core-ios: $*" >&2; exit 1; }

profile_dir="debug"
mode="all"

for arg in "$@"; do
  case "$arg" in
    --release)
      profile_dir="release"
      ;;
    --device-only)
      [[ "$mode" == "all" ]] || fail "pass at most one of --device-only and --simulator-only"
      mode="device"
      ;;
    --simulator-only)
      [[ "$mode" == "all" ]] || fail "pass at most one of --device-only and --simulator-only"
      mode="simulator"
      ;;
    *)
      fail "usage: $0 [--release] [--device-only | --simulator-only]"
      ;;
  esac
done

if [[ "$profile_dir" == "release" ]]; then
  [[ -n "${NBT_MANAGER_PUBLIC_KEY:-}" ]] \
    || fail "release builds carry the manager's public key: set NBT_MANAGER_PUBLIC_KEY"
fi

[[ -f "$source_dir/mobile/Cargo.toml" ]] \
  || fail "no installer core in $source_dir (check out NBTFoundry/installer next to this app, or set NBT_INSTALLER_SOURCE)"
cmp -s "$source_dir/release/installer-core-public.pem" \
  "$root/modules/car-install/ios/Resources/installer_core_public.pem" \
  || fail "installer core public key differs from the iOS verifier resource"
command -v xcodebuild >/dev/null || fail "xcodebuild is required (run on macOS with Xcode)"

targets=()
case "$mode" in
  device) targets=(aarch64-apple-ios) ;;
  simulator) targets=(aarch64-apple-ios-sim) ;;
  all) targets=(aarch64-apple-ios aarch64-apple-ios-sim) ;;
esac

# The toolchain cargo builds with below: the source checkout's (rust-toolchain file or rustup override).
installed_targets="$(cd "$source_dir" && rustup target list --installed)"
for rust_target in "${targets[@]}"; do
  grep -qx "$rust_target" <<<"$installed_targets" \
    || fail "install the Rust target: rustup target add $rust_target"
done

export IPHONEOS_DEPLOYMENT_TARGET=16.4
bindgen_dir="$(mktemp -d)"
cleanup() {
  local rc=$?
  rm -rf "$bindgen_dir"
  exit "$rc"
}
trap cleanup EXIT

cd "$source_dir"
libs=()
for rust_target in "${targets[@]}"; do
  if [[ "$profile_dir" == "release" ]]; then
    cargo build -p nbt-installer-mobile --target "$rust_target" --release --locked --target-dir "$target"
  else
    CARGO_PROFILE_DEV_DEBUG=false \
      cargo build -p nbt-installer-mobile --target "$rust_target" --locked --target-dir "$target"
  fi
  lib="$target/$rust_target/$profile_dir/libnbt_installer.a"
  [[ -f "$lib" ]] || fail "cargo produced no static library at $lib"
  libs+=("$lib")
done

cargo build -q -p nbt-installer-mobile --locked --target-dir "$target"
host_lib="$target/debug/libnbt_installer.dylib"
[[ -f "$host_lib" ]] || host_lib="$target/debug/libnbt_installer.so"
[[ -f "$host_lib" ]] || fail "host build produced no library for bindgen"
cargo run -q -p nbt-installer-mobile --features bindgen --bin uniffi-bindgen --locked \
  --target-dir "$target" -- \
  generate --library "$host_lib" --language swift --no-format --out-dir "$bindgen_dir"

[[ -f "$bindgen_dir/nbt_installer.swift" ]] || fail "no Swift binding generated"
[[ -f "$bindgen_dir/nbt_installerFFI.h" ]] || fail "no FFI header generated"
[[ -f "$bindgen_dir/nbt_installerFFI.modulemap" ]] || fail "no FFI modulemap generated"

headers_dir="$bindgen_dir/headers"
mkdir -p "$headers_dir"
cp "$bindgen_dir/nbt_installerFFI.h" "$headers_dir/nbt_installerFFI.h"
cp "$bindgen_dir/nbt_installerFFI.modulemap" "$headers_dir/module.modulemap"

rm -rf "$out"
mkdir -p "$out"
cp "$bindgen_dir/nbt_installer.swift" "$out/nbt_installer.swift"

xc_args=()
for lib in "${libs[@]}"; do
  xc_args+=(-library "$lib" -headers "$headers_dir")
done
xcodebuild -create-xcframework "${xc_args[@]}" -output "$out/nbt_installerFFI.xcframework" >/dev/null

[[ -f "$out/nbt_installer.swift" ]] || fail "missing $out/nbt_installer.swift"
[[ -d "$out/nbt_installerFFI.xcframework" ]] || fail "missing $out/nbt_installerFFI.xcframework"
echo "$out"
