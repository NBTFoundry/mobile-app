#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Archives (optionally) and exports a signed iOS .xcarchive using either an imported
# distribution .p12 + .mobileprovision (manual signing, preferred) or Xcode Automatic
# Cloud Signing (ASC API Key), verifies Info.plist, Expo.plist, entitlements, and
# installer verifier key, and uploads the signed .ipa to TestFlight.
set -euo pipefail

usage() {
  echo "usage: $0 <xcarchive> <export-dir> [--no-upload] [--archive-workspace <xcworkspace> --scheme <scheme> --xcodeproj <xcodeproj>]" >&2
  exit 2
}

archive=""
export_dir=""
no_upload=0
archive_workspace=""
scheme=""
xcodeproj=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-upload)
      no_upload=1
      shift
      ;;
    --archive-workspace)
      [[ $# -ge 2 ]] || usage
      archive_workspace="$2"
      shift 2
      ;;
    --scheme)
      [[ $# -ge 2 ]] || usage
      scheme="$2"
      shift 2
      ;;
    --xcodeproj)
      [[ $# -ge 2 ]] || usage
      xcodeproj="$2"
      shift 2
      ;;
    -*)
      usage
      ;;
    *)
      if [[ -z "$archive" ]]; then
        archive="$1"
      elif [[ -z "$export_dir" ]]; then
        export_dir="$1"
      else
        usage
      fi
      shift
      ;;
  esac
done

[[ -n "$archive" && -n "$export_dir" ]] || usage
if [[ -n "$archive_workspace" || -n "$scheme" || -n "$xcodeproj" ]]; then
  [[ -n "$archive_workspace" && -n "$scheme" && -n "$xcodeproj" ]] || usage
fi

fail() { echo "ios-export-upload: $*" >&2; exit 1; }

: "${ASC_KEY_ID:?set ASC_KEY_ID}"
: "${ASC_ISSUER_ID:?set ASC_ISSUER_ID}"
: "${ASC_PRIVATE_KEY:?set ASC_PRIVATE_KEY}"
: "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}"
: "${EXPECTED_VERSION:?set EXPECTED_VERSION}"
: "${EXPECTED_BUILD_NUMBER:?set EXPECTED_BUILD_NUMBER}"
: "${EXPECTED_RUNTIME:?set EXPECTED_RUNTIME}"
expected_channel="${EXPECTED_CHANNEL:-production}"

manual_signing=0
if [[ -n "${IOS_DIST_CERT_P12_B64:-}" ]]; then
  manual_signing=1
  : "${IOS_DIST_CERT_PASSWORD:?set IOS_DIST_CERT_PASSWORD}"
  : "${IOS_PROVISIONING_PROFILE_B64:?set IOS_PROVISIONING_PROFILE_B64}"
  upload_tool="${IOS_UPLOAD_TOOL:-altool}"
else
  [[ -z "$archive_workspace" ]] || fail "--archive-workspace requires IOS_DIST_CERT_P12_B64"
  [[ -d "$archive" ]] || fail "missing archive at $archive"
  upload_tool="${IOS_UPLOAD_TOOL:-xcodebuild}"
fi

script_dir="$(cd "$(dirname "$0")" && pwd)"
umask 077
work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/ios-export.XXXXXX")"
home_key=""
kc=""
orig_keychains_saved=0
declare -a orig_keychains=()
declare -a installed_profiles=()

cleanup() {
  local rc=$?
  for prof_dest in "${installed_profiles[@]+"${installed_profiles[@]}"}"; do
    [[ -n "$prof_dest" && -f "$prof_dest" ]] && rm -f "$prof_dest" || true
  done
  if (( orig_keychains_saved )) && [[ ${#orig_keychains[@]} -gt 0 ]]; then
    security list-keychains -d user -s "${orig_keychains[@]}" >/dev/null 2>&1 || true
  fi
  if [[ -n "$kc" ]]; then
    security delete-keychain "$kc" >/dev/null 2>&1 || true
  fi
  [[ -z "$home_key" ]] || rm -f "$home_key"
  rm -rf "$work"
  exit "$rc"
}
trap cleanup EXIT

decode_b64_env() {
  local env_name="$1" out_path="$2"
  python3 -I - "$env_name" "$out_path" <<'PYDEC'
import base64, os, re, sys
from pathlib import Path

raw = re.sub(r"\s+", "", os.environ.get(sys.argv[1], ""))
if not raw:
    raise SystemExit(f"empty base64 secret {sys.argv[1]}")
Path(sys.argv[2]).write_bytes(base64.b64decode(raw, validate=True))
PYDEC
  chmod 600 "$out_path"
}

run_xcodebuild_export() {
  local log_out="$work/xcodebuild-export.log"
  set +e
  "$@" >"$log_out" 2>&1
  local rc=$?
  set -e
  cat "$log_out"
  if (( rc != 0 )); then
    local dist_log_dir=""
    dist_log_dir="$(grep -Eo 'Created bundle at path "[^"]+\.xcdistributionlogs"' "$log_out" | tail -n 1 | sed -E 's/^Created bundle at path "(.+)"$/\1/' || true)"
    if [[ -n "$dist_log_dir" && -f "$dist_log_dir/IDEDistribution.standard.log" ]]; then
      echo "=== IDEDistribution.standard.log (tail) ===" >&2
      tail -n 80 "$dist_log_dir/IDEDistribution.standard.log" >&2
    fi
    return "$rc"
  fi
}

key_file="$work/AuthKey_${ASC_KEY_ID}.p8"
if [[ "$ASC_PRIVATE_KEY" == *"-----BEGIN"* ]]; then
  printf '%s\n' "$ASC_PRIVATE_KEY" >"$key_file"
  chmod 600 "$key_file"
else
  decode_b64_env "ASC_PRIVATE_KEY" "$key_file"
fi

write_cloud_plist() {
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

write_manual_plist() {
  local out="$1" cert_sha1="$2" profile_uuid="$3"
  cat >"$out" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>teamID</key>
  <string>${APPLE_TEAM_ID}</string>
  <key>signingCertificate</key>
  <string>${cert_sha1}</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>org.nbtfoundry.manager</key>
    <string>${profile_uuid}</string>
  </dict>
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
pb="/usr/libexec/PlistBuddy"

if (( manual_signing )); then
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%\"}"
    line="${line#\"}"
    [[ -n "$line" ]] && orig_keychains+=("$line")
  done < <(security list-keychains -d user)
  orig_keychains_saved=1

  kc="$work/nbt-build.keychain-db"
  kc_pass="$(openssl rand -hex 24)"
  security create-keychain -p "$kc_pass" "$kc"
  security set-keychain-settings -lut 3600 "$kc"
  security unlock-keychain -p "$kc_pass" "$kc"
  security list-keychains -d user -s "$kc" "${orig_keychains[@]}"

  p12_file="$work/dist.p12"
  decode_b64_env "IOS_DIST_CERT_P12_B64" "$p12_file"
  security import "$p12_file" -k "$kc" -P "$IOS_DIST_CERT_PASSWORD" -f pkcs12 \
    -T /usr/bin/codesign -T /usr/bin/security -T /usr/bin/productbuild >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$kc_pass" "$kc" >/dev/null

  identities_out="$(security find-identity -v -p codesigning "$kc")"
  sha1_matches=()
  while IFS= read -r sha; do
    [[ -n "$sha" ]] && sha1_matches+=("$sha")
  done < <(printf '%s\n' "$identities_out" | awk '/^[[:space:]]*[0-9]+\)[[:space:]]+[0-9A-Fa-f]{40}[[:space:]]/ { print toupper($2) }')
  if [[ ${#sha1_matches[@]} -ne 1 ]]; then
    printf '%s\n' "$identities_out" >&2
    fail "expected 1 code-signing identity in temporary keychain, found ${#sha1_matches[@]}"
  fi
  cert_sha1="${sha1_matches[0]}"

  prof_file="$work/profile.mobileprovision"
  decode_b64_env "IOS_PROVISIONING_PROFILE_B64" "$prof_file"
  security cms -D -i "$prof_file" >"$work/profile.plist"
  profile_uuid="$("$pb" -c "Print :UUID" "$work/profile.plist")"
  [[ -n "$profile_uuid" ]] || fail "provisioning profile missing UUID"
  prof_app_id="$("$pb" -c "Print :Entitlements:application-identifier" "$work/profile.plist")"
  [[ "$prof_app_id" == "${APPLE_TEAM_ID}.org.nbtfoundry.manager" ]] \
    || fail "provisioning profile application-identifier $prof_app_id != ${APPLE_TEAM_ID}.org.nbtfoundry.manager"
  prof_hotspot="$("$pb" -c "Print :Entitlements:com.apple.developer.networking.HotspotConfiguration" "$work/profile.plist")"
  [[ "$prof_hotspot" == "true" ]] || fail "provisioning profile missing HotspotConfiguration entitlement"
  prof_multicast="$("$pb" -c "Print :Entitlements:com.apple.developer.networking.multicast" "$work/profile.plist")"
  [[ "$prof_multicast" == "true" ]] || fail "provisioning profile missing multicast entitlement"

  for prof_dir in \
    "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles" \
    "$HOME/Library/MobileDevice/Provisioning Profiles"; do
    mkdir -p "$prof_dir"
    dest="$prof_dir/${profile_uuid}.mobileprovision"
    cp "$prof_file" "$dest"
    chmod 600 "$dest"
    installed_profiles+=("$dest")
  done

  if [[ -n "$archive_workspace" ]]; then
    [[ -d "$archive_workspace" ]] || fail "missing workspace at $archive_workspace"
    [[ -f "$xcodeproj/project.pbxproj" ]] || fail "missing project.pbxproj at $xcodeproj/project.pbxproj"
    node "$script_dir/ios-configure-signing.js" \
      "$xcodeproj/project.pbxproj" \
      "$scheme" \
      "$APPLE_TEAM_ID" \
      "$cert_sha1" \
      "$profile_uuid"
    xcodebuild -quiet \
      -workspace "$archive_workspace" \
      -scheme "$scheme" \
      -configuration Release \
      -sdk iphoneos \
      -destination 'generic/platform=iOS' \
      -archivePath "$archive" \
      archive
  fi

  [[ -d "$archive" ]] || fail "missing archive at $archive"
  write_manual_plist "$export_plist" "$cert_sha1" "$profile_uuid"
  run_xcodebuild_export xcodebuild -exportArchive \
    -archivePath "$archive" \
    -exportPath "$export_dir" \
    -exportOptionsPlist "$export_plist"
else
  write_cloud_plist "export" "$export_plist"
  run_xcodebuild_export xcodebuild -exportArchive \
    -archivePath "$archive" \
    -exportPath "$export_dir" \
    -exportOptionsPlist "$export_plist" \
    -allowProvisioningUpdates \
    -authenticationKeyPath "$key_file" \
    -authenticationKeyID "$ASC_KEY_ID" \
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
fi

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
  (( manual_signing == 0 )) || fail "IOS_UPLOAD_TOOL=xcodebuild is not supported in manual signing mode"
  upload_plist="$work/UploadOptions.plist"
  write_cloud_plist "upload" "$upload_plist"
  run_xcodebuild_export xcodebuild -exportArchive \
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
