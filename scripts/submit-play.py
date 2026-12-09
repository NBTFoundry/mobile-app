#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Uploads a signed Android App Bundle (.aab) and optional R8 mapping file to
Google Play using the Android Publisher v3 API without third-party packages."""

import argparse
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

PACKAGE = "org.nbtfoundry.manager"
API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications"
UPLOAD_BASE = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications"
SCOPE = "https://www.googleapis.com/auth/androidpublisher"
USER_AGENT = "nbtfoundry-mobile-release"
CHUNK_BYTES = 8 * 1024 * 1024


def _b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def _http_call(url, data=None, headers=None, method=None, timeout=120):
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read()
        return response.status, response.headers, (json.loads(raw) if raw else None)


def play_token(account, now=None, call=_http_call):
    """Mints an OAuth access token from a Google Play service account JSON dict."""
    ts = int(time.time()) if now is None else now
    head = _b64(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    claims = _b64(json.dumps({
        "iss": account["client_email"],
        "aud": account["token_uri"],
        "iat": ts,
        "exp": ts + 600,
        "scope": SCOPE,
    }).encode())
    fd, key_path = tempfile.mkstemp(suffix=".pem")
    try:
        os.chmod(key_path, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(account["private_key"])
        sig = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_path],
            input=head + b"." + claims,
            capture_output=True,
            check=True,
        ).stdout
    finally:
        if os.path.exists(key_path):
            os.unlink(key_path)
    grant = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": (head + b"." + claims + b"." + _b64(sig)).decode(),
    }).encode()
    _, _, body = call(account["token_uri"], grant, {"Content-Type": "application/x-www-form-urlencoded"}, "POST")
    return body["access_token"]


def _upload_resumable_aab(upload_url, aab_path, total_size, auth_headers, chunk_bytes=CHUNK_BYTES, urlopen=urllib.request.urlopen):
    _, init_headers, _ = _http_call_with(
        urlopen,
        upload_url,
        data=b"{}",
        headers={
            **auth_headers,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": "application/octet-stream",
            "X-Upload-Content-Length": str(total_size),
        },
        method="POST",
    )
    session_uri = init_headers.get("Location") or init_headers.get("location")
    if not session_uri:
        raise RuntimeError("Play upload did not return a resumable Location header")

    offset = 0
    with Path(aab_path).open("rb") as fh:
        while offset < total_size:
            fh.seek(offset)
            chunk = fh.read(chunk_bytes)
            end = offset + len(chunk) - 1
            req = urllib.request.Request(
                session_uri,
                data=chunk,
                method="PUT",
                headers={
                    "User-Agent": USER_AGENT,
                    "Content-Type": "application/octet-stream",
                    "Content-Length": str(len(chunk)),
                    "Content-Range": f"bytes {offset}-{end}/{total_size}",
                },
            )
            try:
                with urlopen(req, timeout=300) as resp:
                    raw = resp.read()
                    return json.loads(raw)
            except urllib.error.HTTPError as err:
                if err.code != 308:
                    raise
                range_hdr = err.headers.get("Range") or err.headers.get("range")
                err.close()
                if range_hdr and range_hdr.startswith("bytes=0-"):
                    offset = int(range_hdr.split("-", 1)[1]) + 1
                else:
                    offset = end + 1
    raise RuntimeError("resumable upload finished without a final response")


def _http_call_with(urlopen, url, data=None, headers=None, method=None, timeout=120):
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": USER_AGENT, **(headers or {})})
    with urlopen(req, timeout=timeout) as response:
        raw = response.read()
        return response.status, response.headers, (json.loads(raw) if raw else None)


def submit_aab(
    aab_path,
    account,
    package=PACKAGE,
    track="alpha",
    status="completed",
    mapping_path=None,
    expected_version_code=None,
    chunk_bytes=CHUNK_BYTES,
    urlopen=urllib.request.urlopen,
):
    aab = Path(aab_path)
    total_size = aab.stat().st_size
    if total_size <= 0:
        raise ValueError(f"AAB file is empty: {aab}")

    def call(url, data=None, headers=None, method=None, timeout=120):
        return _http_call_with(urlopen, url, data=data, headers=headers, method=method, timeout=timeout)

    token = play_token(account, call=call)
    auth = {"Authorization": f"Bearer {token}"}
    _, _, edit = call(f"{API_BASE}/{package}/edits", b"{}", {**auth, "Content-Type": "application/json"}, "POST")
    edit_id = edit["id"]

    try:
        uploaded = _upload_resumable_aab(
            f"{UPLOAD_BASE}/{package}/edits/{edit_id}/bundles?uploadType=resumable",
            aab,
            total_size,
            auth,
            chunk_bytes=chunk_bytes,
            urlopen=urlopen,
        )
        version_code = int(uploaded["versionCode"])
        if expected_version_code is not None and version_code != expected_version_code:
            raise RuntimeError(f"uploaded versionCode {version_code} != expected {expected_version_code}")

        if mapping_path and Path(mapping_path).is_file() and Path(mapping_path).stat().st_size > 0:
            mapping_bytes = Path(mapping_path).read_bytes()
            call(
                f"{UPLOAD_BASE}/{package}/edits/{edit_id}/apks/{version_code}/deobfuscationFiles/proguard?uploadType=media",
                mapping_bytes,
                {**auth, "Content-Type": "application/octet-stream"},
                "POST",
                timeout=180,
            )

        track_body = json.dumps({
            "track": track,
            "releases": [{"versionCodes": [str(version_code)], "status": status}],
        }).encode()
        call(
            f"{API_BASE}/{package}/edits/{edit_id}/tracks/{track}",
            track_body,
            {**auth, "Content-Type": "application/json"},
            "PUT",
        )
        call(f"{API_BASE}/{package}/edits/{edit_id}:commit", b"", auth, "POST")
        return version_code
    except Exception:
        try:
            call(f"{API_BASE}/{package}/edits/{edit_id}", None, auth, "DELETE")
        except Exception:
            pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--aab", required=True)
    parser.add_argument("--mapping")
    parser.add_argument("--track", default="alpha")
    parser.add_argument("--status", default="completed")
    parser.add_argument("--package", default=PACKAGE)
    parser.add_argument("--expected-version-code", type=int)
    parser.add_argument("--service-account")
    args = parser.parse_args(argv)

    raw_account = (
        Path(args.service_account).read_text(encoding="utf-8")
        if args.service_account
        else os.environ.get("PLAY_SERVICE_ACCOUNT", "")
    )
    if not raw_account.strip():
        print("submit-play: missing PLAY_SERVICE_ACCOUNT or --service-account", file=sys.stderr)
        return 1
    try:
        account = json.loads(raw_account)
        code = submit_aab(
            args.aab,
            account,
            package=args.package,
            track=args.track,
            status=args.status,
            mapping_path=args.mapping,
            expected_version_code=args.expected_version_code,
        )
    except Exception as err:
        detail = ""
        if isinstance(err, urllib.error.HTTPError):
            where = urllib.parse.urlsplit(err.geturl() or "").path
            detail = f" (HTTP {err.code} at {where})"
        print(f"submit-play: failed{detail}: {err}", file=sys.stderr)
        return 1
    print(f"Submitted {args.package} versionCode {code} to Play track {args.track} ({args.status})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
