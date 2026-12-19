#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Attaches Google Play's universal APK (from scripts/play-apk.py, already checked) to the GitHub
# release <tag>: nbt-manager-<version>.apk and nbt-manager.apk (what
# /releases/latest/download/nbt-manager.apk serves), each with its .sha256, and a line in the
# release notes. Run again, it replaces them. Needs gh with contents: write (GH_TOKEN, GH_REPO).
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <vX.Y.Z> <apk>" >&2
  exit 2
fi
tag="$1"
apk="$2"
[[ "$tag" =~ ^v([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})$ ]] || { echo "::error::not a release tag: $tag" >&2; exit 2; }
version="${BASH_REMATCH[1]}"
[[ -s "$apk" ]] || { echo "::error::missing APK: $apk" >&2; exit 1; }
repo="${GH_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/attach-apk.XXXXXX")"
trap 'rm -rf "$work"' EXIT
versioned="nbt-manager-$version.apk"
cp "$apk" "$work/$versioned"
cp "$apk" "$work/nbt-manager.apk"
(cd "$work" && sha256sum "$versioned" >"$versioned.sha256" && sha256sum nbt-manager.apk >nbt-manager.apk.sha256)
hash="$(cut -d' ' -f1 "$work/$versioned.sha256")"

gh release upload "$tag" -R "$repo" --clobber \
  "$work/$versioned" "$work/$versioned.sha256" "$work/nbt-manager.apk" "$work/nbt-manager.apk.sha256"

gh release view "$tag" -R "$repo" --json body -q .body >"$work/body.md"
python3 -I - "$work/body.md" "https://github.com/$repo/releases/download/$tag/$versioned" "$versioned" "$hash" <<'PY'
import sys
path, url, name, digest = sys.argv[1:]
marker = "- **Android without Google Play**"
line = (f"{marker}: [{name}]({url}), SHA-256 `{digest}`. Google Play's own build, with its signature: "
        "it installs over the Google Play app and the Google Play app over it, paired cars kept.")
lines = [l for l in open(path, encoding="utf-8").read().rstrip("\n").split("\n") if not l.startswith(marker)]
at = next((i + 1 for i, l in enumerate(lines) if l.startswith("- **Android**")), None)
if at is None:
    lines += ["", line]
else:
    lines.insert(at, line)
open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY
gh release edit "$tag" -R "$repo" --notes-file "$work/body.md" >/dev/null
echo "Attached $versioned (sha256 $hash) and nbt-manager.apk to $repo $tag"
