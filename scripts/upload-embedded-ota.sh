#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Extracts the embedded JS bundle and app.manifest from a built Android .aab or
# iOS .ipa and registers them with EAS Update for SDK 58 bsdiff OTA patches.
set -euo pipefail

usage() {
  echo "usage: $0 <android|ios> <archive-path> [channel] [--extract-only <out-dir>]" >&2
  exit 2
}

[[ $# -ge 2 ]] || usage
platform="$1"
archive="$2"
channel="production"
extract_only=""
shift 2

if [[ $# -gt 0 && "$1" != "--extract-only" ]]; then
  channel="$1"
  shift
fi
if [[ $# -gt 0 ]]; then
  [[ "$1" == "--extract-only" && $# -eq 2 ]] || usage
  extract_only="$2"
fi

fail() { echo "upload-embedded-ota: $*" >&2; exit 1; }
[[ "$platform" == "android" || "$platform" == "ios" ]] || fail "invalid platform: $platform"
[[ -f "$archive" ]] || fail "archive not found: $archive"

work=""
if [[ -n "$extract_only" ]]; then
  out_dir="$extract_only"
  mkdir -p "$out_dir"
else
  : "${EXPO_TOKEN:?set EXPO_TOKEN}"
  work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/embedded-ota.XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  out_dir="$work"
fi

python3 -I - "$platform" "$archive" "$out_dir" <<'PYEXTRACT'
from pathlib import Path
import sys
import zipfile

platform, archive_path, out_dir = sys.argv[1], sys.argv[2], Path(sys.argv[3])
bundle_out = "index.android.bundle" if platform == "android" else "main.jsbundle"

with zipfile.ZipFile(archive_path) as zf:
    names = [info.filename for info in zf.infolist() if not info.is_dir()]
    if platform == "android":
        bundles = [n for n in names if n.endswith("assets/index.android.bundle")]
        manifests = [n for n in names if n.endswith("assets/app.manifest")]
    else:
        bundles = [n for n in names if n.endswith("/main.jsbundle")]
        manifests = [n for n in names if "EXUpdates.bundle/app.manifest" in n]
    if len(bundles) != 1:
        raise SystemExit(f"expected 1 embedded bundle in {archive_path}, found {bundles}")
    if len(manifests) != 1:
        raise SystemExit(f"expected 1 app.manifest in {archive_path}, found {manifests}")
    (out_dir / bundle_out).write_bytes(zf.read(bundles[0]))
    (out_dir / "app.manifest").write_bytes(zf.read(manifests[0]))
PYEXTRACT

bundle_path="$out_dir/$([[ "$platform" == "android" ]] && echo index.android.bundle || echo main.jsbundle)"
manifest_path="$out_dir/app.manifest"

if [[ -n "$extract_only" ]]; then
  echo "$bundle_path"
  echo "$manifest_path"
  exit 0
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

set +e
output="$(npx --yes eas-cli@^28.2.0 update:embedded:upload \
  --platform "$platform" \
  --bundle "$bundle_path" \
  --manifest "$manifest_path" \
  --channel "$channel" \
  --non-interactive 2>&1)"
rc=$?
set -e

if (( rc == 0 )); then
  printf '%s\n' "$output"
  exit 0
fi
if grep -qi "already registered for this app" <<<"$output"; then
  echo "upload-embedded-ota: embedded update already registered for $platform ($channel); continuing"
  exit 0
fi
printf '%s\n' "$output" >&2
exit "$rc"
