#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Exports an unsigned iOS .xcarchive using Xcode Automatic Cloud Signing (ASC API Key),
# verifies Info.plist, Expo.plist, entitlements, and installer verifier key, and uploads
# the signed .ipa to TestFlight.
set -euo pipefail

usage() {
  echo "usage: $0 <xcarchive> <export-dir> [--no-upload]" >&2
  exit 2
}

[[ $# -ge 2 && $# -le 3 ]] || usage
archive="$1"
export_dir="$2"
no_upload=0
if [[ $# -eq 3 ]]; then
  [[ "$3" == "--no-upload" ]] || usage
  no_upload=1
fi

fail() { echo "ios-export-upload: $*" >&2; exit 1; }

[[ -d "$archive" ]] || fail "missing archive at $archive"
: "${ASC_KEY_ID:?set ASC_KEY_ID}"
: "${ASC_ISSUER_ID:?set ASC_ISSUER_ID}"
: "${ASC_PRIVATE_KEY:?set ASC_PRIVATE_KEY}"
: "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}"
: "${EXPECTED_VERSION:?set EXPECTED_VERSION}"
: "${EXPECTED_BUILD_NUMBER:?set EXPECTED_BUILD_NUMBER}"
: "${EXPECTED_RUNTIME:?set EXPECTED_RUNTIME}"
expected_channel="${EXPECTED_CHANNEL:-production}"
upload_tool="${IOS_UPLOAD_TOOL:-xcodebuild}"

umask 077
work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/ios-export.XXXXXX")"
home_key=""
cleanup() {
  local rc=$?
  rm -rf "$work"
  [[ -z "$home_key" ]] || rm -f "$home_key"
  exit "$rc"
}
trap cleanup EXIT

key_file="$work/AuthKey_${ASC_KEY_ID}.p8"
if [[ "$ASC_PRIVATE_KEY" == *"-----BEGIN"* ]]; then
  printf '%s\n' "$ASC_PRIVATE_KEY" >"$key_file"
else
  printf '%s' "$ASC_PRIVATE_KEY" | tr -d ' \r\n' | base64 --decode >"$key_file"
fi
chmod 600 "$key_file"

write_plist() {
  local destination="$1" out="$2"
  cat >"$out" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>destination</key>
  <string>${destination}</string>
  <key>teamID</key>
  <string>${APPLE_TEAM_ID}</string>
  <key>uploadSymbols</key>
  <true/>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
</dict>
</plist>
EOF
}

mkdir -p "$export_dir"
export_plist="$work/ExportOptions.plist"
write_plist "export" "$export_plist"

xcodebuild -exportArchive \
  -archivePath "$archive" \
  -exportPath "$export_dir" \
  -exportOptionsPlist "$export_plist" \
  -allowProvisioningUpdates \
  -authenticationKeyPath "$key_file" \
  -authenticationKeyID "$ASC_KEY_ID" \
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"

shopt -s nullglob
ipas=("$export_dir"/*.ipa)
shopt -u nullglob
[[ ${#ipas[@]} -eq 1 ]] || fail "expected 1 .ipa in $export_dir, found ${#ipas[@]}"
ipa="${ipas[0]}"

unzip -q "$ipa" -d "$work/unzipped"
shopt -s nullglob
apps=("$work/unzipped/Payload"/*.app)
shopt -u nullglob
[[ ${#apps[@]} -eq 1 ]] || fail "expected 1 .app in IPA Payload, found ${#apps[@]}"
app="${apps[0]}"

pb="/usr/libexec/PlistBuddy"
bundle_id="$("$pb" -c "Print :CFBundleIdentifier" "$app/Info.plist")"
version="$("$pb" -c "Print :CFBundleShortVersionString" "$app/Info.plist")"
build_num="$("$pb" -c "Print :CFBundleVersion" "$app/Info.plist")"
[[ "$bundle_id" == "org.nbtfoundry.manager" ]] || fail "unexpected CFBundleIdentifier: $bundle_id"
[[ "$version" == "$EXPECTED_VERSION" ]] || fail "CFBundleShortVersionString $version != $EXPECTED_VERSION"
[[ "$build_num" == "$EXPECTED_BUILD_NUMBER" ]] || fail "CFBundleVersion $build_num != $EXPECTED_BUILD_NUMBER"

expo_plist="$app/EXUpdates.bundle/Expo.plist"
[[ -f "$expo_plist" ]] || expo_plist="$app/Expo.plist"
[[ -f "$expo_plist" ]] || fail "missing Expo.plist in exported app"
runtime="$("$pb" -c "Print :EXUpdatesRuntimeVersion" "$expo_plist")"
channel="$("$pb" -c "Print :EXUpdatesRequestHeaders:expo-channel-name" "$expo_plist")"
[[ "$runtime" == "$EXPECTED_RUNTIME" ]] || fail "EXUpdatesRuntimeVersion $runtime != $EXPECTED_RUNTIME"
[[ "$channel" == "$expected_channel" ]] || fail "expo-channel-name $channel != $expected_channel"

entitlements="$(codesign -d --entitlements :- "$app" 2>/dev/null)"
grep -qF "com.apple.developer.networking.HotspotConfiguration" <<<"$entitlements" \
  || fail "missing HotspotConfiguration entitlement on signed app"
grep -qF "com.apple.developer.networking.multicast" <<<"$entitlements" \
  || fail "missing multicast entitlement on signed app"

[[ -f "$app/CarInstallResources.bundle/installer_core_public.pem" ]] \
  || fail "missing CarInstallResources.bundle/installer_core_public.pem"

echo "Verified IPA: $bundle_id $version ($build_num), runtime $runtime, channel $channel"

if (( no_upload )); then
  exit 0
fi

if [[ "$upload_tool" == "altool" ]]; then
  mkdir -p "$HOME/.appstoreconnect/private_keys"
  home_key="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
  cp "$key_file" "$home_key"
  chmod 600 "$home_key"
  xcrun altool --upload-app --type ios --file "$ipa" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
elif [[ "$upload_tool" == "xcodebuild" ]]; then
  upload_plist="$work/UploadOptions.plist"
  write_plist "upload" "$upload_plist"
  xcodebuild -exportArchive \
    -archivePath "$archive" \
    -exportPath "$work/uploaded" \
    -exportOptionsPlist "$upload_plist" \
    -allowProvisioningUpdates \
    -authenticationKeyPath "$key_file" \
    -authenticationKeyID "$ASC_KEY_ID" \
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
else
  fail "unknown IOS_UPLOAD_TOOL: $upload_tool"
fi
