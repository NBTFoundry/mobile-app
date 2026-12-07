#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Pure Swift verification for iOS CoreEnvelope, CorePackages and network selection on macOS.
set -euo pipefail
cd "$(dirname "$0")/.."
build=$(mktemp -d "${TMPDIR:-/tmp}/nbt-ios-installer.XXXXXXXX")
trap 'rm -rf "$build"' EXIT
"${SWIFTC:-swiftc}" -swift-version 5 -parse-as-library -module-cache-path "$build/cache" \
  modules/car-install/ios/CoreEnvelope.swift \
  modules/car-install/ios/CorePackages.swift \
  modules/car-install/ios/InstallNetworkSelection.swift \
  tests/ios/CarInstallTests.swift -o "$build/car-install-tests"
"$build/car-install-tests" modules/car-install/ios/Resources/installer_core_public.pem
