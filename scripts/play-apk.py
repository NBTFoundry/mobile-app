#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Downloads the universal APK Google Play generated from an uploaded App Bundle, signed with
Play's app-signing key (the key of every Play install), and checks it: one signer whose
certificate matches the committed fingerprint, the package and the version code. The GitHub
release offers it to phones without Google Play; it installs over a Play install and back."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("submit_play", HERE / "submit-play.py")
submit_play = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(submit_play)

PACKAGE = submit_play.PACKAGE
MAX_APK_BYTES = 512 * 1024 * 1024


def read_fingerprint(path):
    value = re.sub(r"[\s:]", "", Path(path).read_text(encoding="utf-8")).lower()
    if not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError(f"invalid SHA-256 fingerprint in {path}")
    return value


def normalize(value):
    return re.sub(r"[\s:]", "", str(value or "")).lower()


def _get(url, token, urlopen, timeout=120):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "User-Agent": submit_play.USER_AGENT})
    return urlopen(req, timeout=timeout)


def universal_download_id(listing, expected_cert):
    """The universal APK's download id for the signing key `expected_cert`; None when Play has
    not generated it (yet). Raises when Play signs with other keys only."""
    found = []
    for entry in (listing or {}).get("generatedApks") or []:
        cert = normalize(entry.get("certificateSha256Hash"))
        found.append(cert)
        if cert == expected_cert:
            return ((entry.get("generatedUniversalApk") or {}).get("downloadId")) or None
    if found:
        raise RuntimeError(f"Play signs with {', '.join(found)}, not the committed {expected_cert}")
    return None


def download_universal(version_code, account, output, expected_cert, package=PACKAGE, wait=900, poll=30,
                       urlopen=urllib.request.urlopen, sleep=time.sleep, clock=time.monotonic):
    """Waits up to `wait` seconds for Play to generate the APKs of `version_code`, then saves the
    universal one to `output`."""
    def call(url, data=None, headers=None, method=None, timeout=120):
        return submit_play._http_call_with(urlopen, url, data=data, headers=headers, method=method, timeout=timeout)

    token = submit_play.play_token(account, call=call)
    base = f"{submit_play.API_BASE}/{package}/generatedApks/{version_code}"
    deadline = clock() + wait
    while True:
        try:
            with _get(base, token, urlopen) as resp:
                listing = json.loads(resp.read() or b"{}")
            download_id = universal_download_id(listing, expected_cert)
        except urllib.error.HTTPError as err:
            err.close()
            if err.code != 404:
                raise
            download_id = None
        if download_id:
            break
        if clock() + poll > deadline:
            raise RuntimeError(f"Play generated no universal APK for {version_code} within {wait} s")
        sleep(poll)

    url = f"{base}/downloads/{urllib.parse.quote(download_id, safe='')}:download?alt=media"
    out = Path(output)
    out.parent.mkdir(parents=True, exist_ok=True)
    part = out.with_name(out.name + ".part")
    size = 0
    try:
        with _get(url, token, urlopen, timeout=600) as resp, part.open("wb") as fh:
            while chunk := resp.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_APK_BYTES:
                    raise RuntimeError("universal APK larger than expected")
                fh.write(chunk)
        if size == 0:
            raise RuntimeError("Play returned an empty universal APK")
        part.replace(out)
    finally:
        part.unlink(missing_ok=True)
    return out


def build_tool(name):
    """`name` from the newest Android build-tools under ANDROID_HOME (or ANDROID_SDK_ROOT)."""
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if sdk:
        versions = sorted((p for p in Path(sdk, "build-tools").glob("*") if (p / name).is_file()),
                          key=lambda p: [int(x) if x.isdigit() else 0 for x in re.split(r"[.-]", p.name)])
        if versions:
            return str(versions[-1] / name)
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f"{name} not found: set ANDROID_HOME")
    return found


def signer_digests(apksigner_output):
    """The certificates of the signers every Android version checks: `Signer #N` (build-tools 36
    and older) or `V1`/`V2`/`V3.0 Signer` (37 and later). Signers for newer Android versions only
    (v3.1 rotation, v3.2 hybrid) carry a lineage back to them, which apksigner verifies."""
    return sorted({normalize(m) for m in re.findall(
        r"^(?:Signer #\d+|V(?:1|2|3\.0) Signer:) certificate SHA-256 digest:\s*([0-9a-fA-F:]+)\s*$",
        apksigner_output, re.M)})


def badging(aapt2_output):
    m = re.search(r"^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'", aapt2_output, re.M)
    if not m:
        raise RuntimeError("aapt2 printed no package line")
    return m.group(1), int(m.group(2)), m.group(3)


def verify_apk(apk, expected_cert, version_code=None, version_name=None, package=PACKAGE, run=subprocess.run):
    """Checks the APK's signature (one signer, the expected certificate) and its identity."""
    signed = run([build_tool("apksigner"), "verify", "--print-certs", str(apk)],
                 capture_output=True, text=True, check=True).stdout
    digests = signer_digests(signed)
    if digests != [expected_cert]:
        raise RuntimeError(f"APK signer {digests} != expected {expected_cert}")
    name, code, vname = badging(run([build_tool("aapt2"), "dump", "badging", str(apk)],
                                    capture_output=True, text=True, check=True).stdout)
    if name != package:
        raise RuntimeError(f"APK package {name} != {package}")
    if version_code is not None and code != version_code:
        raise RuntimeError(f"APK versionCode {code} != {version_code}")
    if version_name is not None and vname != version_name:
        raise RuntimeError(f"APK versionName {vname} != {version_name}")
    return name, code, vname


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version-code", type=int, required=True)
    parser.add_argument("--version-name")
    parser.add_argument("--output", required=True)
    parser.add_argument("--cert", required=True, help="file holding Play's app-signing certificate SHA-256")
    parser.add_argument("--package", default=PACKAGE)
    parser.add_argument("--service-account")
    parser.add_argument("--wait", type=int, default=900, help="seconds to wait for Play to generate the APKs")
    parser.add_argument("--verify-only", action="store_true", help="check an APK already at --output")
    args = parser.parse_args(argv)

    try:
        expected = read_fingerprint(args.cert)
        if not args.verify_only:
            raw = (Path(args.service_account).read_text(encoding="utf-8") if args.service_account
                   else os.environ.get("PLAY_SERVICE_ACCOUNT", ""))
            if not raw.strip():
                print("play-apk: missing PLAY_SERVICE_ACCOUNT or --service-account", file=sys.stderr)
                return 1
            download_universal(args.version_code, json.loads(raw), args.output, expected,
                               package=args.package, wait=args.wait)
        name, code, vname = verify_apk(args.output, expected, args.version_code, args.version_name, args.package)
    except Exception as err:
        detail = ""
        if isinstance(err, urllib.error.HTTPError):
            detail = f" (HTTP {err.code} at {urllib.parse.urlsplit(err.geturl() or '').path})"
        print(f"play-apk: failed{detail}: {err}", file=sys.stderr)
        return 1
    print(f"{args.output}: {name} {vname} ({code}), signed by {expected}, sha256 {sha256(args.output)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
