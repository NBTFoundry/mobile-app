#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Pure Swift framing/HTTP checks on macOS or Linux; no iOS SDK or phone implied.
set -euo pipefail
cd "$(dirname "$0")/.."
build=$(mktemp -d "${TMPDIR:-/tmp}/nbt-ios-usb.XXXXXXXX")
trap 'rm -rf "$build"' EXIT
"${SWIFTC:-swiftc}" -swift-version 5 -module-cache-path "$build/cache" \
  modules/car-link/ios/{RouteGuard,HttpWire,HttpBody,UsbWire,UsbHttp}.swift \
  modules/device-key/ios/RequestText.swift tests/ios/UsbTests.swift -o "$build/usb-tests"
"$build/usb-tests"

if [[ -n "${NBT_MANAGER_DIR:-}" ]]; then
  "${SWIFTC:-swiftc}" -swift-version 5 -module-cache-path "$build/cache" \
    modules/car-link/ios/{RouteGuard,HttpWire,HttpBody,UsbWire,UsbHttp}.swift \
    tests/ios/UsbContract.swift -o "$build/usb-contract"
  python3 tests/ios/contract.py "$build/usb-contract"
fi
