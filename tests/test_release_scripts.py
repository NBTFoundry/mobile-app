# SPDX-License-Identifier: MPL-2.0
"""Unit tests for the GitHub release and CI helper scripts."""

import base64
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


record_build = load_module("record_build", ROOT / "scripts" / "record-build.py")
submit_play = load_module("submit_play", ROOT / "scripts" / "submit-play.py")
play_apk = load_module("play_apk", ROOT / "scripts" / "play-apk.py")
store_release = load_module("store_release", ROOT / "scripts" / "store-release.py")
ci_platforms = load_module("ci_platforms", ROOT / "scripts" / "ci-platforms.py")


class RecordBuildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.ledger = self.dir / "builds.json"
        self.commit_a = "a" * 40
        self.commit_b = "b" * 40

    def tearDown(self):
        self.tmp.cleanup()

    def test_append_idempotent_conflict_and_max_build(self):
        rc = record_build.main([
            "append", "--ledger", str(self.ledger),
            "--platform", "android", "--channel", "production",
            "--version", "0.9.1", "--build", "9001",
            "--runtime", "0.9.1-0123456789ab", "--commit", self.commit_a,
            "--created", "2026-12-08T12:00:00Z", "--track", "alpha",
        ])
        self.assertEqual(rc, 0)
        rc = record_build.main([
            "append", "--ledger", str(self.ledger),
            "--platform", "ios", "--channel", "production",
            "--version", "0.9.1", "--build", "9001",
            "--runtime", "0.9.1-fedcba987654", "--commit", self.commit_a,
            "--created", "2026-12-08T12:05:00+00:00",
        ])
        self.assertEqual(rc, 0)
        # Idempotent re-run with identical core fields succeeds.
        rc = record_build.main([
            "append", "--ledger", str(self.ledger),
            "--platform", "android", "--channel", "production",
            "--version", "0.9.1", "--build", "9001",
            "--runtime", "0.9.1-0123456789ab", "--commit", self.commit_a,
            "--created", "2026-12-08T12:00:00Z",
        ])
        self.assertEqual(rc, 0)
        # Conflicting entry for same (platform, build) fails.
        rc = record_build.main([
            "append", "--ledger", str(self.ledger),
            "--platform", "android", "--channel", "production",
            "--version", "0.9.1", "--build", "9001",
            "--runtime", "0.9.1-0123456789ab", "--commit", self.commit_b,
            "--created", "2026-12-08T12:00:00Z",
        ])
        self.assertEqual(rc, 1)

        loaded = record_build.load_ledger(self.ledger)
        self.assertEqual(len(loaded["builds"]), 2)
        self.assertEqual(record_build.max_build(loaded, "android"), 9001)
        self.assertEqual(record_build.max_build(loaded, "ios"), 9001)

    def test_seed_from_eas_and_write_metadata(self):
        android_eas = self.dir / "android.json"
        ios_eas = self.dir / "ios.json"
        android_eas.write_text(json.dumps([
            {"appVersion": "0.9.0", "appBuildVersion": "1028", "runtime": {"version": "0.9.0-aaaaaaaaaaaa"},
             "updateChannel": {"name": "production"}, "distribution": "STORE", "isForIosSimulator": False,
             "gitCommitHash": self.commit_a, "createdAt": "2026-12-05T10:00:00.000Z"},
            {"appVersion": "0.9.0", "appBuildVersion": "bad", "runtime": {"version": "0.9.0-aaaaaaaaaaaa"}},
        ]))
        ios_eas.write_text(json.dumps([
            {"appVersion": "0.9.0", "appBuildVersion": "10", "runtime": {"version": "0.9.0-bbbbbbbbbbbb"},
             "updateChannel": {"name": "production"}, "distribution": "STORE", "isForIosSimulator": False,
             "gitCommitHash": self.commit_b, "createdAt": "2026-12-06T10:00:00Z"},
            {"appVersion": "0.6.1", "appBuildVersion": "1", "runtime": {"version": "0.6.1-cccccccccccc"},
             "updateChannel": {"name": "preview"}, "distribution": "INTERNAL", "isForIosSimulator": True,
             "gitCommitHash": self.commit_b, "createdAt": "2026-12-06T12:00:00Z"},
        ]))
        rc = record_build.main([
            "seed-from-eas", "--android-json", str(android_eas), "--ios-json", str(ios_eas),
            "--output", str(self.ledger),
        ])
        self.assertEqual(rc, 0)
        loaded = record_build.load_ledger(self.ledger)
        self.assertEqual([(b["platform"], b["build"]) for b in loaded["builds"]], [("ios", 10), ("android", 1028)])
        self.assertTrue(all(b["channel"] == "production" for b in loaded["builds"]))

        meta = self.dir / "build-metadata.json"
        rc = record_build.main([
            "write-metadata", "--output", str(meta), "--version", "0.9.1", "--build", "9001",
            "--commit", self.commit_a, "--created", "2026-12-08T12:00:00Z",
            "--android-runtime", "0.9.1-0123456789ab", "--ios-runtime", "0.9.1-fedcba987654",
            "--run-url", "https://github.com/NBTFoundry/mobile-app/actions/runs/1",
        ])
        self.assertEqual(rc, 0)
        parsed = json.loads(meta.read_text(encoding="utf-8"))
        self.assertEqual(parsed["build"], 9001)
        self.assertEqual(parsed["android"]["runtime"], "0.9.1-0123456789ab")
        self.assertEqual(parsed["ios"]["runtime"], "0.9.1-fedcba987654")


class SubmitPlayTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.key_file = self.dir / "sa.pem"
        self.pub_file = self.dir / "sa.pub"
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048",
                        "-out", str(self.key_file)], check=True, capture_output=True)
        subprocess.run(["openssl", "pkey", "-in", str(self.key_file), "-pubout",
                        "-out", str(self.pub_file)], check=True, capture_output=True)
        self.account = {
            "client_email": "play@example.iam.gserviceaccount.com",
            "token_uri": "https://oauth2.example.test/token",
            "private_key": self.key_file.read_text(encoding="utf-8"),
        }

    def tearDown(self):
        self.tmp.cleanup()

    def test_play_token_jwt_verifies_with_openssl(self):
        captured = {}

        def fake_call(url, data, headers, method):
            captured["url"] = url
            captured["grant"] = urllib.parse.parse_qs(data.decode())
            return 200, {}, {"access_token": "tok-123"}

        import urllib.parse
        token = submit_play.play_token(self.account, now=1_700_000_000, call=fake_call)
        self.assertEqual(token, "tok-123")
        assertion = captured["grant"]["assertion"][0]
        head, claims, sig = assertion.split(".")
        pad = lambda part: base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
        import base64
        self.assertEqual(json.loads(pad(head)), {"alg": "RS256", "typ": "JWT"})
        self.assertEqual(json.loads(pad(claims))["iss"], self.account["client_email"])
        sig_path = self.dir / "sig.bin"
        sig_path.write_bytes(pad(sig))
        subprocess.run(
            ["openssl", "dgst", "-sha256", "-verify", str(self.pub_file), "-signature", str(sig_path)],
            input=f"{head}.{claims}".encode(),
            check=True,
            capture_output=True,
        )

    def test_submit_resumable_upload_mapping_and_cleanup(self):
        state = {"chunks": [], "mapping": None, "track": None, "committed": False, "deleted": False, "fail_commit": False}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                if self.path == "/token":
                    self._json(200, {"access_token": "tok"})
                elif self.path.endswith("/edits"):
                    self._json(200, {"id": "edit-42"})
                elif "uploadType=resumable" in self.path:
                    self.send_response(200)
                    self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/upload-session/1")
                    self.end_headers()
                elif "deobfuscationFiles/proguard" in self.path:
                    state["mapping"] = body
                    self._json(200, {"deobfuscationFile": {"symbolType": "proguard"}})
                elif self.path.endswith(":commit"):
                    if state["fail_commit"]:
                        self._json(500, {"error": "boom"})
                    else:
                        state["committed"] = True
                        self._json(200, {"id": "edit-42"})
                else:
                    self._json(404, {"error": self.path})

            def do_PUT(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                if self.path == "/upload-session/1":
                    state["chunks"].append((self.headers.get("Content-Range"), body))
                    if len(state["chunks"]) == 1:
                        self.send_response(308)
                        self.send_header("Range", f"bytes=0-{len(body) - 1}")
                        self.end_headers()
                    else:
                        self._json(200, {"versionCode": 9001})
                elif "/tracks/alpha" in self.path:
                    state["track"] = json.loads(body)
                    self._json(200, state["track"])
                else:
                    self._json(404, {"error": self.path})

            def do_DELETE(self):
                state["deleted"] = True
                self.send_response(204)
                self.end_headers()

            def _json(self, code, payload):
                raw = json.dumps(payload).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            aab = self.dir / "app.aab"
            aab.write_bytes(b"AABDATA12345")
            mapping = self.dir / "mapping.txt"
            mapping.write_text("com.a -> a:\n", encoding="utf-8")
            account = {**self.account, "token_uri": f"{base}/token"}

            old_api, old_upload = submit_play.API_BASE, submit_play.UPLOAD_BASE
            submit_play.API_BASE = f"{base}/apps"
            submit_play.UPLOAD_BASE = f"{base}/upload"
            try:
                code = submit_play.submit_aab(
                    aab, account, track="alpha", status="completed",
                    mapping_path=mapping, expected_version_code=9001, chunk_bytes=7,
                )
                self.assertEqual(code, 9001)
                self.assertTrue(state["committed"])
                self.assertEqual(state["mapping"], b"com.a -> a:\n")
                self.assertEqual(state["track"]["releases"][0]["versionCodes"], ["9001"])
                self.assertEqual(len(state["chunks"]), 2)

                state["chunks"].clear()
                state["fail_commit"] = True
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    submit_play.submit_aab(aab, account, expected_version_code=9001, chunk_bytes=7)
                ctx.exception.close()
                self.assertTrue(state["deleted"])
            finally:
                submit_play.API_BASE, submit_play.UPLOAD_BASE = old_api, old_upload
        finally:
            server.shutdown()
            server.server_close()


PLAY_CERT = "2b" * 32
OTHER_CERT = "e8" * 32
APKSIGNER_36 = f"""Signer #1 certificate DN: CN=Android, OU=Android, O=Google Inc.
Signer #1 certificate SHA-256 digest: {PLAY_CERT}
Source Stamp Signer certificate SHA-256 digest: {"32" * 32}
"""
APKSIGNER_37 = f"""V3.2 Hybrid Classical Signer: (minSdkVersion=37, maxSdkVersion=2147483647) certificate SHA-256 digest: {"e1" * 32}
V3.2 Hybrid PQC Signer: (minSdkVersion=37, maxSdkVersion=2147483647) certificate SHA-256 digest: {"28" * 32}
V3.0 Signer: certificate SHA-256 digest: {PLAY_CERT}
Source Stamp Signer: certificate SHA-256 digest: {"32" * 32}
"""
BADGING = "package: name='org.nbtfoundry.manager' versionCode='9001' versionName='0.9.1' platformBuildVersionName='17'\n"


class PlayApkTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        tools = self.dir / "sdk" / "build-tools" / "36.0.0"
        tools.mkdir(parents=True)
        for tool in ("apksigner", "aapt2"):
            (tools / tool).write_text("", encoding="utf-8")
        self.old_home = os.environ.get("ANDROID_HOME")
        os.environ["ANDROID_HOME"] = str(self.dir / "sdk")

    def tearDown(self):
        if self.old_home is None:
            os.environ.pop("ANDROID_HOME", None)
        else:
            os.environ["ANDROID_HOME"] = self.old_home
        self.tmp.cleanup()

    def test_signers_listing_and_verify(self):
        self.assertEqual(play_apk.signer_digests(APKSIGNER_36), [PLAY_CERT])
        # build-tools 37 also lists v3.2 signers for newer Android versions: only the base one counts.
        self.assertEqual(play_apk.signer_digests(APKSIGNER_37), [PLAY_CERT])
        self.assertEqual(play_apk.signer_digests("Signer #1 certificate SHA-256 digest: aa\nSigner #2 certificate SHA-256 digest: bb\n"),
                         ["aa", "bb"])

        listing = {"generatedApks": [
            {"certificateSha256Hash": ":".join(OTHER_CERT[i:i + 2].upper() for i in range(0, 64, 2)),
             "generatedUniversalApk": {"downloadId": "other"}},
            {"certificateSha256Hash": PLAY_CERT.upper(), "generatedUniversalApk": {"downloadId": "id=="}},
        ]}
        self.assertEqual(play_apk.universal_download_id(listing, PLAY_CERT), "id==")
        self.assertIsNone(play_apk.universal_download_id({}, PLAY_CERT))
        self.assertIsNone(play_apk.universal_download_id(
            {"generatedApks": [{"certificateSha256Hash": PLAY_CERT, "generatedSplitApks": []}]}, PLAY_CERT))
        with self.assertRaises(RuntimeError):
            play_apk.universal_download_id({"generatedApks": [listing["generatedApks"][0]]}, PLAY_CERT)

        def fake_run(signed, badging=BADGING):
            def run(cmd, **_kwargs):
                out = signed if cmd[0].endswith("apksigner") else badging
                return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr="")
            return run

        apk = self.dir / "a.apk"
        apk.write_bytes(b"apk")
        self.assertEqual(play_apk.verify_apk(apk, PLAY_CERT, 9001, "0.9.1", run=fake_run(APKSIGNER_37)),
                         ("org.nbtfoundry.manager", 9001, "0.9.1"))
        for run, code in ((fake_run(APKSIGNER_36.replace(PLAY_CERT, OTHER_CERT)), 9001),
                          (fake_run(APKSIGNER_36 + f"Signer #2 certificate SHA-256 digest: {OTHER_CERT}\n"), 9001),
                          (fake_run(APKSIGNER_36), 9002),
                          (fake_run(APKSIGNER_36, BADGING.replace("org.nbtfoundry.manager", "org.example")), 9001)):
            with self.assertRaises(RuntimeError):
                play_apk.verify_apk(apk, PLAY_CERT, code, run=run)

    def test_download_waits_for_play_then_saves(self):
        state = {"lists": 0, "downloads": []}
        key = self.dir / "sa.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048",
                        "-out", str(key)], check=True, capture_output=True)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                self._send(200, json.dumps({"access_token": "tok"}).encode())

            def do_GET(self):
                if self.headers.get("Authorization") != "Bearer tok":
                    return self._send(401, b"{}")
                if self.path == "/apps/org.nbtfoundry.manager/generatedApks/9001":
                    state["lists"] += 1
                    if state["lists"] == 1:
                        return self._send(404, b"{}")
                    if state["lists"] == 2:
                        return self._send(200, json.dumps({"generatedApks": [
                            {"certificateSha256Hash": PLAY_CERT, "generatedSplitApks": []}]}).encode())
                    return self._send(200, json.dumps({"generatedApks": [
                        {"certificateSha256Hash": PLAY_CERT, "generatedUniversalApk": {"downloadId": "a/b=="}}]}).encode())
                state["downloads"].append(self.path)
                self._send(200, b"APKBYTES")

            def _send(self, code, raw):
                self.send_response(code)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        account = {"client_email": "play@example.test", "token_uri": f"{base}/token",
                   "private_key": key.read_text(encoding="utf-8")}
        old_api = play_apk.submit_play.API_BASE
        play_apk.submit_play.API_BASE = f"{base}/apps"
        now = [0.0]
        try:
            out = play_apk.download_universal(9001, account, self.dir / "out" / "x.apk", PLAY_CERT, wait=100, poll=30,
                                              sleep=lambda s: now.__setitem__(0, now[0] + s), clock=lambda: now[0])
            self.assertEqual(out.read_bytes(), b"APKBYTES")
            self.assertEqual(state["lists"], 3)
            self.assertEqual(state["downloads"],
                             ["/apps/org.nbtfoundry.manager/generatedApks/9001/downloads/a%2Fb%3D%3D:download?alt=media"])
            self.assertFalse((self.dir / "out" / "x.apk.part").exists())

            state["lists"] = 1  # never more than the split APKs: gives up once the wait runs out
            now[0] = 0.0
            with self.assertRaises(RuntimeError):
                play_apk.download_universal(9001, account, self.dir / "y.apk", PLAY_CERT, wait=50, poll=30,
                                            sleep=lambda s: (now.__setitem__(0, now[0] + s), state.__setitem__("lists", 1)),
                                            clock=lambda: now[0])
            self.assertFalse((self.dir / "y.apk").exists())
        finally:
            play_apk.submit_play.API_BASE = old_api
            server.shutdown()
            server.server_close()


class AttachApkTests(unittest.TestCase):
    def test_uploads_both_names_and_one_notes_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            bin_dir = tmp_dir / "bin"
            bin_dir.mkdir()
            body = tmp_dir / "body.md"
            body.write_text("### Fixed\n\n- A fix.\n\n---\n\nNBT Manager 0.9.1 (store build `9001`):\n\n"
                            "- **Android** (Google Play `alpha`): runtime `x`\n- **iOS** (TestFlight): runtime `y`\n",
                            encoding="utf-8")
            log = tmp_dir / "gh.log"
            gh = bin_dir / "gh"
            gh.write_text(f"""#!/usr/bin/env bash
echo "$*" >>{log}
case "$1 $2" in
  "release view") cat {body} ;;
  "release upload") shift 2; for f in "$@"; do [[ -f "$f" ]] && cp "$f" {tmp_dir}/; done ;;
  "release edit") while [[ $# -gt 0 ]]; do [[ "$1" == --notes-file ]] && cp "$2" {body}; shift; done ;;
esac
""", encoding="utf-8")
            gh.chmod(0o755)
            apk = tmp_dir / "in.apk"
            apk.write_bytes(b"APK")
            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "GH_REPO": "NBTFoundry/mobile-app",
                   "TMPDIR": str(tmp_dir)}
            script = ROOT / "scripts" / "attach-apk.sh"
            for _ in range(2):
                res = subprocess.run(["bash", str(script), "v0.9.1", str(apk)], env=env, capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            digest = __import__("hashlib").sha256(b"APK").hexdigest()
            self.assertEqual((tmp_dir / "nbt-manager-0.9.1.apk").read_bytes(), b"APK")
            self.assertEqual((tmp_dir / "nbt-manager.apk").read_bytes(), b"APK")
            self.assertEqual((tmp_dir / "nbt-manager-0.9.1.apk.sha256").read_text(), f"{digest}  nbt-manager-0.9.1.apk\n")
            self.assertEqual((tmp_dir / "nbt-manager.apk.sha256").read_text(), f"{digest}  nbt-manager.apk\n")
            lines = body.read_text(encoding="utf-8").splitlines()
            apk_lines = [i for i, l in enumerate(lines) if l.startswith("- **Android without Google Play**")]
            self.assertEqual(len(apk_lines), 1)
            self.assertTrue(lines[apk_lines[0] - 1].startswith("- **Android** "))
            self.assertIn("https://github.com/NBTFoundry/mobile-app/releases/download/v0.9.1/nbt-manager-0.9.1.apk",
                          lines[apk_lines[0]])
            self.assertIn(digest, lines[apk_lines[0]])
            self.assertIn("--clobber", log.read_text(encoding="utf-8"))
            bad = subprocess.run(["bash", str(script), "0.9.1", str(apk)], env=env, capture_output=True, text=True)
            self.assertNotEqual(bad.returncode, 0)


class EmbeddedOtaExtractTests(unittest.TestCase):
    def test_extracts_android_aab_and_ios_ipa_embedded_bundles(self):
        script = ROOT / "scripts" / "upload-embedded-ota.sh"
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            aab = tmp_dir / "app.aab"
            with zipfile.ZipFile(aab, "w") as zf:
                zf.writestr("base/assets/index.android.bundle", b"android-js")
                zf.writestr("base/assets/app.manifest", b'{"id":"111"}')

            out_a = tmp_dir / "out-android"
            subprocess.run(["bash", str(script), "android", str(aab), "production", "--extract-only", str(out_a)], check=True, capture_output=True)
            self.assertEqual((out_a / "index.android.bundle").read_bytes(), b"android-js")
            self.assertEqual((out_a / "app.manifest").read_text(), '{"id":"111"}')

            ipa = tmp_dir / "app.ipa"
            with zipfile.ZipFile(ipa, "w") as zf:
                zf.writestr("Payload/NBTManager.app/main.jsbundle", b"ios-js")
                zf.writestr("Payload/NBTManager.app/EXUpdates.bundle/app.manifest", b'{"id":"222"}')

            out_i = tmp_dir / "out-ios"
            subprocess.run(["bash", str(script), "ios", str(ipa), "production", "--extract-only", str(out_i)], check=True, capture_output=True)
            self.assertEqual((out_i / "main.jsbundle").read_bytes(), b"ios-js")
            self.assertEqual((out_i / "app.manifest").read_text(), '{"id":"222"}')

            bad_zip = tmp_dir / "bad.aab"
            with zipfile.ZipFile(bad_zip, "w") as zf:
                zf.writestr("base/assets/other.txt", b"x")
            res = subprocess.run(["bash", str(script), "android", str(bad_zip), "production", "--extract-only", str(tmp_dir / "bad")], capture_output=True)
            self.assertNotEqual(res.returncode, 0)


class SignAabTests(unittest.TestCase):
    @staticmethod
    def _make_keystore(path, alias, storepass, keypass, keytool_args, storetype="PKCS12"):
        subprocess.run(
            [
                "keytool", "-genkeypair", "-noprompt",
                "-keystore", str(path),
                "-storetype", storetype,
                "-alias", alias,
                "-storepass", storepass,
                "-keypass", keypass,
                "-dname", "CN=Test Upload, O=NBTFoundry",
                "-validity", "30",
                *keytool_args,
            ],
            check=True,
            capture_output=True,
        )
        listed = subprocess.run(
            ["keytool", "-list", "-v", "-keystore", str(path), "-storepass", storepass, "-alias", alias],
            check=True,
            capture_output=True,
            text=True,
        )
        m = re.search(r"^\s*SHA256:\s*([0-9A-Fa-f:]+)", listed.stdout, re.MULTILINE)
        assert m, f"SHA256 missing in keytool output: {listed.stdout}"
        return m.group(1).replace(":", "").lower()

    def test_signs_with_rsa_and_ec_and_rejects_mismatch(self):
        script = ROOT / "scripts" / "sign-aab.sh"
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            unsigned_aab = tmp_dir / "unsigned.aab"
            with zipfile.ZipFile(unsigned_aab, "w") as zf:
                zf.writestr("base/assets/index.android.bundle", b"bundle-bytes")

            # RSA (JKS) with distinct storepass / keypass via base64 env var.
            rsa_ks = tmp_dir / "rsa.jks"
            rsa_storepass = "rsa-store-secret"
            rsa_keypass = "rsa-key-secret"
            rsa_fp = self._make_keystore(
                rsa_ks, "upload-rsa", rsa_storepass, rsa_keypass,
                ["-keyalg", "RSA", "-keysize", "2048"], storetype="JKS",
            )
            rsa_fp_file = tmp_dir / "rsa.sha256"
            rsa_fp_file.write_text(rsa_fp + "\n", encoding="utf-8")

            rsa_out = tmp_dir / "out" / "signed-rsa.aab"
            env = {
                **os.environ,
                "TMPDIR": str(tmp_dir),
                "PLAY_UPLOAD_KEYSTORE_B64": base64.b64encode(rsa_ks.read_bytes()).decode("ascii"),
                "PLAY_UPLOAD_STORE_PASSWORD": rsa_storepass,
                "PLAY_UPLOAD_KEY_ALIAS": "upload-rsa",
                "PLAY_UPLOAD_KEY_PASSWORD": rsa_keypass,
            }
            res = subprocess.run(
                ["bash", str(script), str(unsigned_aab), str(rsa_out), str(rsa_fp_file)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertNotIn(rsa_storepass, res.stdout + res.stderr)
            self.assertNotIn(rsa_keypass, res.stdout + res.stderr)
            with zipfile.ZipFile(rsa_out) as zf:
                names = zf.namelist()
            self.assertTrue(any(n.startswith("META-INF/") and n.endswith(".RSA") for n in names))
            self.assertTrue(any(n.startswith("META-INF/") and n.endswith(".SF") for n in names))

            # EC with default PLAY_UPLOAD_KEY_PASSWORD via PLAY_UPLOAD_KEYSTORE_FILE.
            ec_ks = tmp_dir / "ec.p12"
            ec_pass = "ec-shared-secret"
            ec_fp = self._make_keystore(ec_ks, "upload-ec", ec_pass, ec_pass, ["-keyalg", "EC", "-groupname", "secp256r1"])
            ec_fp_file = tmp_dir / "ec.sha256"
            ec_fp_file.write_text(":".join(ec_fp[i:i + 2] for i in range(0, 64, 2)) + "\n", encoding="utf-8")

            ec_out = tmp_dir / "signed-ec.aab"
            env_ec = {
                **os.environ,
                "TMPDIR": str(tmp_dir),
                "PLAY_UPLOAD_KEYSTORE_FILE": str(ec_ks),
                "PLAY_UPLOAD_STORE_PASSWORD": ec_pass,
                "PLAY_UPLOAD_KEY_ALIAS": "upload-ec",
            }
            env_ec.pop("PLAY_UPLOAD_KEY_PASSWORD", None)
            subprocess.run(
                ["bash", str(script), str(unsigned_aab), str(ec_out), str(ec_fp_file)],
                env=env_ec, capture_output=True, text=True, check=True,
            )
            with zipfile.ZipFile(ec_out) as zf:
                ec_names = zf.namelist()
            self.assertTrue(any(n.startswith("META-INF/") and n.endswith(".EC") for n in ec_names))
            cert_out = subprocess.run(
                ["keytool", "-printcert", "-jarfile", str(ec_out)],
                env={"LC_ALL": "C", **os.environ}, capture_output=True, text=True, check=True,
            )
            self.assertIn("SHA256withECDSA", cert_out.stdout)

            # Reject mismatched fingerprint without creating output file.
            wrong_fp = tmp_dir / "wrong.sha256"
            wrong_fp.write_text("0" * 64 + "\n", encoding="utf-8")
            bad_out = tmp_dir / "should-not-exist.aab"
            fail = subprocess.run(
                ["bash", str(script), str(unsigned_aab), str(bad_out), str(wrong_fp)],
                env=env_ec, capture_output=True, text=True,
            )
            self.assertNotEqual(fail.returncode, 0)
            self.assertFalse(bad_out.exists())

            # Reject already-signed input AAB.
            resigned = tmp_dir / "resigned.aab"
            fail_signed = subprocess.run(
                ["bash", str(script), str(ec_out), str(resigned), str(ec_fp_file)],
                env=env_ec, capture_output=True, text=True,
            )
            self.assertNotEqual(fail_signed.returncode, 0)
            self.assertFalse(resigned.exists())


class StoreReleaseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _init_git_repo(self):
        repo = self.dir / "repo"
        repo.mkdir()
        (repo / "package.json").write_text(json.dumps({"name": "nbt-manager", "version": "0.9.0"}, indent=2) + "\n", encoding="utf-8")
        (repo / "app.config.ts").write_text("const cfg = {\n  version: '0.9.0',\n};\nexport default cfg;\n", encoding="utf-8")
        (repo / "release" / "notes").mkdir(parents=True)
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        subprocess.run(["git", "config", "commit.gpgsign", "false"], cwd=repo, check=True)
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "Initial 0.9.0 baseline"], cwd=repo, check=True)
        base_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
        (repo / "feature.txt").write_text("change 1\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "Improve USB handshake"], cwd=repo, check=True)
        ledger = self.dir / "builds.json"
        ledger.write_text(json.dumps({
            "schema": 1,
            "builds": [
                {"platform": "android", "channel": "production", "version": "0.9.0", "build": 1031,
                 "runtime": "0.9.0-047e47a774ac", "commit": base_sha, "created": "2026-12-07T14:25:48Z"},
                {"platform": "ios", "channel": "production", "version": "0.9.0", "build": 13,
                 "runtime": "0.9.0-ab897051b32c", "commit": base_sha, "created": "2026-12-07T14:27:02Z"},
            ],
        }), encoding="utf-8")
        return repo, ledger

    def test_bump_and_preflight_checks(self):
        repo, ledger = self._init_git_repo()
        fake_rt = lambda _root: {"android": "0.9.1-111111111111", "ios": "0.9.1-222222222222"}

        # Reject non-monotonic sequence <= 1031.
        with self.assertRaises(ValueError):
            store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "0.0.1", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )

        out = io.StringIO()
        with redirect_stdout(out):
            rc = store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "0.9.1", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )
        self.assertEqual(rc, 0)
        self.assertIn("Improve USB handshake", out.getvalue())
        self.assertEqual(json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"], "0.9.1")
        self.assertIn("version: '0.9.1'", (repo / "app.config.ts").read_text(encoding="utf-8"))
        notes = repo / "release" / "notes" / "0.9.1.md"
        self.assertTrue(notes.is_file())
        self.assertIn("TODO", notes.read_text(encoding="utf-8"))

        # Existing notes are preserved if bump is re-run.
        notes.write_text("<!-- SPDX-License-Identifier: MPL-2.0 -->\n### New\n\n- Better Wi-Fi setup.\n", encoding="utf-8")
        with redirect_stdout(io.StringIO()):
            store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "0.9.1", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )
        self.assertIn("Better Wi-Fi setup.", notes.read_text(encoding="utf-8"))

        # Preflight fails cleanly on TODO, missing cert, and dirty tree.
        notes.write_text("<!-- SPDX-License-Identifier: MPL-2.0 -->\n### New\n\n- TODO: finish\n", encoding="utf-8")
        fail_out = io.StringIO()
        with redirect_stdout(fail_out):
            rc_fail = store_release.cmd_preflight(
                store_release.build_parser().parse_args([
                    "preflight", "0.9.1", "--offline", "--skip-checks", "--ledger-file", str(ledger),
                ]),
                root=repo,
            )
        self.assertEqual(rc_fail, 1)
        self.assertIn("[FAIL] Release notes", fail_out.getvalue())
        self.assertIn("[FAIL] Play upload cert", fail_out.getvalue())
        self.assertIn("[FAIL] Working tree", fail_out.getvalue())

        # Fix notes, cert + license, commit cleanly -> preflight passes.
        notes.write_text("<!-- SPDX-License-Identifier: MPL-2.0 -->\n### New\n\n- Better Wi-Fi setup.\n", encoding="utf-8")
        (repo / "android-play-upload-cert.sha256").write_text("a" * 64 + "\n", encoding="utf-8")
        (repo / "android-play-upload-cert.sha256.license").write_text("SPDX-License-Identifier: MPL-2.0\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "Prepare 0.9.1 [skip ci]"], cwd=repo, check=True)

        skip_out = io.StringIO()
        with redirect_stdout(skip_out):
            rc_skip = store_release.cmd_preflight(
                store_release.build_parser().parse_args([
                    "preflight", "0.9.1", "--offline", "--skip-checks", "--ledger-file", str(ledger),
                ]),
                root=repo,
            )
        self.assertEqual(rc_skip, 1)
        self.assertIn("[FAIL] No [skip ci] in HEAD", skip_out.getvalue())

        subprocess.run(["git", "commit", "--amend", "-q", "-m", "Prepare 0.9.1"], cwd=repo, check=True)

        ok_out = io.StringIO()
        with redirect_stdout(ok_out):
            rc_ok = store_release.cmd_preflight(
                store_release.build_parser().parse_args([
                    "preflight", "0.9.1", "--offline", "--skip-checks", "--ledger-file", str(ledger),
                ]),
                root=repo,
            )
        self.assertEqual(rc_ok, 0, ok_out.getvalue())
        self.assertIn("[PASS] No [skip ci] in HEAD", ok_out.getvalue())
        # No Play signing certificate: the release still goes, without an APK.
        self.assertIn("[WARN] Play signing cert", ok_out.getvalue())
        self.assertIn("git tag -s v0.9.1", ok_out.getvalue())

    def _populate_artifacts(self, dl_dir):
        (dl_dir / "android-unsigned").mkdir(parents=True)
        (dl_dir / "android-sourcemaps").mkdir(parents=True)
        with zipfile.ZipFile(dl_dir / "android-unsigned" / "app-release.aab", "w") as zf:
            zf.writestr("base/lib/arm64-v8a/libnbt_installer.so", b"\x7fELF")
            zf.writestr("base/assets/index.android.bundle", b"jsbundle")
            zf.writestr("base/assets/app.manifest", json.dumps({"id": "abc-123"}))
        (dl_dir / "android-unsigned" / "mapping.txt").write_text("a -> b:\n", encoding="utf-8")
        (dl_dir / "android-sourcemaps" / "mapping.txt").write_text("a -> b:\n", encoding="utf-8")
        (dl_dir / "android-sourcemaps" / "index.android.bundle.map").write_text("{}", encoding="utf-8")

        (dl_dir / "ios-unsigned").mkdir(parents=True)
        (dl_dir / "ios-sourcemaps").mkdir(parents=True)
        stage = self.dir / "ios_stage"
        app = stage / "NBTManager.xcarchive" / "Products" / "Applications" / "NBTManager.app"
        (app / "EXUpdates.bundle").mkdir(parents=True)
        (app / "Frameworks" / "nbt_installerFFI.framework").mkdir(parents=True)
        (app / "Frameworks" / "nbt_installerFFI.framework" / "nbt_installerFFI").write_bytes(b"ffi")
        (app / "main.jsbundle").write_bytes(b"ios-js")
        (app / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleShortVersionString": "0.9.1",
            "CFBundleVersion": "9001",
            "CFBundleExecutable": "NBTManager",
        }))
        (app / "EXUpdates.bundle" / "Expo.plist").write_bytes(plistlib.dumps({
            "EXUpdatesRuntimeVersion": "0.9.1-222222222222",
            "EXUpdatesRequestHeaders": {"expo-channel-name": "production"},
        }))
        with tarfile.open(dl_dir / "ios-unsigned" / "NBTManager.xcarchive.tar.gz", "w:gz") as tf:
            tf.add(stage / "NBTManager.xcarchive", arcname="NBTManager.xcarchive")
        (dl_dir / "ios-sourcemaps" / "main.jsbundle.map").write_text("{}", encoding="utf-8")

    def test_dry_run_artifact_and_job_verification(self):
        def fake_gh(platform):
            def _run(cmd, *, cwd=None, check=True):
                if cmd[:3] == ["gh", "run", "list"]:
                    return subprocess.CompletedProcess(cmd, 0, "[]", "")
                if cmd[:3] == ["gh", "workflow", "run"]:
                    return subprocess.CompletedProcess(cmd, 0, "https://github.com/NBTFoundry/mobile-app/actions/runs/999\n", "")
                if cmd[:3] == ["gh", "run", "watch"]:
                    return subprocess.CompletedProcess(cmd, 0, "", "")
                if cmd[:3] == ["gh", "run", "view"]:
                    jobs = [
                        {"name": "meta", "conclusion": "success"},
                        {"name": "build-android", "conclusion": "success" if platform in ("android", "both") else "skipped"},
                        {"name": "build-ios", "conclusion": "success" if platform in ("ios", "both") else "skipped"},
                        {"name": "sign-submit-android", "conclusion": "skipped"},
                        {"name": "sign-submit-ios", "conclusion": "skipped"},
                        {"name": "publish", "conclusion": "skipped"},
                        {"name": "catalog", "conclusion": "skipped"},
                    ]
                    return subprocess.CompletedProcess(cmd, 0, json.dumps({"url": "https://example.test/999", "conclusion": "success", "jobs": jobs}), "")
                if cmd[:3] == ["gh", "run", "download"]:
                    dl = Path(cmd[cmd.index("-D") + 1])
                    self._populate_artifacts(dl)
                    return subprocess.CompletedProcess(cmd, 0, "", "")
                raise AssertionError(f"unexpected cmd: {cmd}")
            return _run

        out_a = io.StringIO()
        with redirect_stdout(out_a):
            rc = store_release.cmd_dry_run(
                store_release.build_parser().parse_args(["dry-run", "--platform", "both"]),
                root=self.dir, run=fake_gh("both"),
            )
        self.assertEqual(rc, 0)
        self.assertIn("Verified uploaded dry-run artifacts for platform=both", out_a.getvalue())

    def test_bump_auto_and_tag_commands(self):
        repo, ledger = self._init_git_repo()
        fake_rt = lambda _root: {"android": "0.9.1-111111111111", "ios": "0.9.1-222222222222"}

        # Default bump increments patch: 0.9.0 -> 0.9.1.
        with redirect_stdout(io.StringIO()):
            store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )
        self.assertEqual(json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"], "0.9.1")

        # Minor and major increments.
        with redirect_stdout(io.StringIO()):
            store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "minor", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )
        self.assertEqual(json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"], "0.10.0")
        with redirect_stdout(io.StringIO()):
            store_release.cmd_bump(
                store_release.build_parser().parse_args(["bump", "major", "--ledger-file", str(ledger)]),
                root=repo, runtime_fn=fake_rt,
            )
        self.assertEqual(json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"], "1.0.0")

        # Prepare clean 1.0.0 except TODO remains -> tag refuses.
        (repo / "android-play-upload-cert.sha256").write_text("a" * 64 + "\n", encoding="utf-8")
        (repo / "android-play-upload-cert.sha256.license").write_text("SPDX-License-Identifier: MPL-2.0\n", encoding="utf-8")
        notes = repo / "release" / "notes" / "1.0.0.md"
        notes.write_text("<!-- SPDX-License-Identifier: MPL-2.0 -->\n### New\n\n- TODO: finish\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "Draft 1.0.0"], cwd=repo, check=True)

        calls = []

        def wrap_run(cmd, *, cwd=None, check=True):
            calls.append(list(cmd))
            if cmd[:2] == ["git", "tag"] or cmd[:2] == ["git", "push"]:
                return subprocess.CompletedProcess(cmd, 0, "", "")
            return store_release._run(cmd, cwd=cwd, check=check)

        with redirect_stdout(io.StringIO()):
            rc_blocked = store_release.cmd_tag(
                store_release.build_parser().parse_args(["tag", "--offline", "--skip-checks", "--ledger-file", str(ledger)]),
                root=repo, run=wrap_run,
            )
        self.assertEqual(rc_blocked, 1)
        self.assertFalse(any(c[:2] == ["git", "tag"] for c in calls))

        # Fix notes, commit cleanly -> tag creates signed tag without pushing unless --push.
        notes.write_text("<!-- SPDX-License-Identifier: MPL-2.0 -->\n### New\n\n- Production ready.\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "Finalize 1.0.0"], cwd=repo, check=True)
        calls.clear()
        with redirect_stdout(io.StringIO()):
            rc_tag = store_release.cmd_tag(
                store_release.build_parser().parse_args(["tag", "--offline", "--skip-checks", "--ledger-file", str(ledger)]),
                root=repo, run=wrap_run,
            )
        self.assertEqual(rc_tag, 0)
        self.assertIn(["git", "tag", "-s", "v1.0.0", "-m", "NBT Manager 1.0.0"], calls)
        self.assertFalse(any(c[:2] == ["git", "push"] for c in calls))

        # With --push -> pushes tag too.
        calls.clear()
        with redirect_stdout(io.StringIO()):
            rc_push = store_release.cmd_tag(
                store_release.build_parser().parse_args(["tag", "--push", "--offline", "--skip-checks", "--ledger-file", str(ledger)]),
                root=repo, run=wrap_run,
            )
        self.assertEqual(rc_push, 0)
        self.assertIn(["git", "tag", "-s", "v1.0.0", "-m", "NBT Manager 1.0.0"], calls)
        self.assertIn(["git", "push", "origin", "v1.0.0"], calls)


class CiPlatformsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_classify_paths(self):
        self.assertEqual(
            ci_platforms.classify_paths([
                "src/App.tsx",
                "tests/cableFollow.test.ts",
                "tests/test_release_scripts.py",
                "modules/car-link/index.ts",
                "docs/ios.md",
                "README.md",
                "release/notes/0.10.0.md",
                "android-play-upload-cert.sha256",
                ".github/workflows/release.yml",
                "scripts/store-release.py",
            ]),
            (False, False),
        )
        self.assertEqual(
            ci_platforms.classify_paths(["modules/car-link/android/src/main/java/UsbWire.kt"]),
            (True, False),
        )
        self.assertEqual(
            ci_platforms.classify_paths(["scripts/build-installer-core.sh"]),
            (True, False),
        )
        for ios_path in (
            "modules/car-link/ios/UsbWire.swift",
            "tests/ios/UsbTests.swift",
            "scripts/build-installer-core-ios.sh",
            "scripts/test-ios-usb.sh",
            "scripts/test-ios-installer.sh",
        ):
            self.assertEqual(ci_platforms.classify_paths([ios_path]), (False, True), ios_path)
            self.assertEqual(
                ci_platforms.classify_paths([ios_path], ios_configured=False),
                (False, False),
                ios_path,
            )

        for shared_path in (
            "app.config.ts",
            "package.json",
            "yarn.lock",
            ".yarnrc.yml",
            ".yarn/releases/yarn-4.1.0.cjs",
            "eas/pins.env",
            "plugins/withCarApp.js",
            "assets/icon.png",
            ".github/workflows/ci.yml",
            "scripts/ci-platforms.py",
            "modules/car-link/expo-module.config.json",
        ):
            self.assertEqual(ci_platforms.classify_paths([shared_path]), (True, True), shared_path)
            self.assertEqual(
                ci_platforms.classify_paths([shared_path], ios_configured=False),
                (True, False),
                shared_path,
            )

        self.assertEqual(
            ci_platforms.classify_paths(
                ["app.config.ts", "package.json", "release/notes/0.10.0.md"],
                skip_package_json=True,
                skip_app_config=True,
            ),
            (False, False),
        )

    def test_version_only_detectors(self):
        pkg_a = json.dumps({"name": "nbt-manager", "version": "0.9.0", "dependencies": {"expo": "58.0.25"}})
        pkg_b = json.dumps({"name": "nbt-manager", "version": "0.10.0", "dependencies": {"expo": "58.0.25"}})
        pkg_dep = json.dumps({"name": "nbt-manager", "version": "0.10.0", "dependencies": {"expo": "58.0.26"}})
        pkg_no_ver = json.dumps({"name": "nbt-manager", "dependencies": {"expo": "58.0.25"}})
        self.assertTrue(ci_platforms.is_version_only_package_json(pkg_a, pkg_b))
        self.assertFalse(ci_platforms.is_version_only_package_json(pkg_a, pkg_dep))
        self.assertFalse(ci_platforms.is_version_only_package_json(pkg_a, pkg_no_ver))
        self.assertFalse(ci_platforms.is_version_only_package_json(None, pkg_b))
        self.assertFalse(ci_platforms.is_version_only_package_json("{bad", pkg_b))

        cfg_a = "const cfg = {\n  name: 'NBT Manager',\n  version: '0.9.0',\n  platforms: ['android', 'ios'],\n};\n"
        cfg_b = "const cfg = {\n  name: 'NBT Manager',\n  version: '0.10.0',\n  platforms: ['android', 'ios'],\n};\n"
        cfg_plat = "const cfg = {\n  name: 'NBT Manager',\n  version: '0.10.0',\n  platforms: ['android'],\n};\n"
        self.assertTrue(ci_platforms.is_version_only_app_config(cfg_a, cfg_b))
        self.assertFalse(ci_platforms.is_version_only_app_config(cfg_a, cfg_plat))
        self.assertFalse(ci_platforms.is_version_only_app_config(None, cfg_b))

    def test_detect_platforms_git_events(self):
        repo = self.dir / "repo"
        repo.mkdir()
        (repo / "modules" / "car-link" / "android").mkdir(parents=True)
        (repo / "modules" / "car-link" / "ios").mkdir(parents=True)
        (repo / "release" / "notes").mkdir(parents=True)
        (repo / "src").mkdir(parents=True)
        (repo / "package.json").write_text(
            json.dumps({"name": "nbt-manager", "version": "0.9.0", "dependencies": {"expo": "58.0.25"}}, indent=2) + "\n",
            encoding="utf-8",
        )
        (repo / "app.config.ts").write_text(
            "const cfg = {\n  version: '0.9.0',\n  platforms: ['android', 'ios'],\n};\nexport default cfg;\n",
            encoding="utf-8",
        )
        (repo / "modules" / "car-link" / "android" / "UsbWire.kt").write_text("class UsbWire {}\n", encoding="utf-8")
        (repo / "modules" / "car-link" / "ios" / "UsbWire.swift").write_text("final class UsbWire {}\n", encoding="utf-8")
        (repo / "src" / "App.tsx").write_text("export default function App() { return null; }\n", encoding="utf-8")

        def git(*args):
            return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

        git("init", "-q", "-b", "main")
        git("config", "user.email", "test@example.com")
        git("config", "user.name", "Test")
        git("config", "commit.gpgsign", "false")
        git("add", ".")
        git("commit", "-q", "-m", "Baseline")
        c0 = git("rev-parse", "HEAD")

        # 1. Version-only bump + release notes skips native Android & iOS.
        (repo / "package.json").write_text(
            json.dumps({"name": "nbt-manager", "version": "0.10.0", "dependencies": {"expo": "58.0.25"}}, indent=2) + "\n",
            encoding="utf-8",
        )
        (repo / "app.config.ts").write_text(
            "const cfg = {\n  version: '0.10.0',\n  platforms: ['android', 'ios'],\n};\nexport default cfg;\n",
            encoding="utf-8",
        )
        (repo / "release" / "notes" / "0.10.0.md").write_text("### New\n\n- USB window.\n", encoding="utf-8")
        git("add", ".")
        git("commit", "-q", "-m", "Prepare 0.10.0")
        c1 = git("rev-parse", "HEAD")
        self.assertEqual(ci_platforms.detect_platforms(repo, event="push", base=c0, head=c1)[:2], (False, False))

        # 2. Dependency change triggers both.
        (repo / "package.json").write_text(
            json.dumps({"name": "nbt-manager", "version": "0.10.0", "dependencies": {"expo": "58.0.26"}}, indent=2) + "\n",
            encoding="utf-8",
        )
        git("add", "package.json")
        git("commit", "-q", "-m", "Update expo dep")
        c2 = git("rev-parse", "HEAD")
        self.assertEqual(ci_platforms.detect_platforms(repo, event="push", base=c1, head=c2)[:2], (True, True))

        # 3. Android Kotlin change triggers Android only.
        (repo / "modules" / "car-link" / "android" / "UsbWire.kt").write_text("class UsbWire { val v = 1 }\n", encoding="utf-8")
        git("add", ".")
        git("commit", "-q", "-m", "Fix UsbWire")
        c3 = git("rev-parse", "HEAD")
        self.assertEqual(ci_platforms.detect_platforms(repo, event="push", base=c2, head=c3)[:2], (True, False))

        # 4. workflow_dispatch and unavailable base SHAs fail open cleanly.
        self.assertEqual(ci_platforms.detect_platforms(repo, event="workflow_dispatch")[:2], (True, True))
        self.assertEqual(ci_platforms.detect_platforms(repo, event="push", base="0" * 40, head=c3)[:2], (True, True))
        self.assertEqual(ci_platforms.detect_platforms(repo, event="push", base="1" * 40, head=c3)[:2], (True, True))

        # 5. pull_request merge commit uses HEAD^1..HEAD.
        git("checkout", "-q", "-b", "ios-fix", c3)
        (repo / "modules" / "car-link" / "ios" / "UsbWire.swift").write_text("final class UsbWire { let v = 1 }\n", encoding="utf-8")
        git("add", ".")
        git("commit", "-q", "-m", "Swift tweak")
        git("checkout", "-q", "main")
        git("merge", "--no-ff", "-q", "ios-fix", "-m", "PR merge")
        self.assertEqual(ci_platforms.detect_platforms(repo, event="pull_request", base=c3, head="HEAD")[:2], (False, True))

        gh_out = self.dir / "github_output.txt"
        with redirect_stdout(io.StringIO()):
            rc = ci_platforms.main(["--event", "pull_request", "--root", str(repo), "--github-output", str(gh_out)])
        self.assertEqual(rc, 0)
        self.assertEqual(gh_out.read_text(encoding="utf-8"), "android=false\nios=true\n")


class IosConfigureSigningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_patches_only_target_release_and_reparse_succeeds(self):
        pbxproj = self.dir / "project.pbxproj"
        pbxproj.write_text(
            """// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {};
	objectVersion = 54;
	objects = {
/* Begin PBXNativeTarget section */
		13B07F861A680F5B00A75B9A /* NBTManager */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "NBTManager" */;
			name = NBTManager;
			productName = NBTManager;
		};
		23B07F861A680F5B00A75B9B /* Pods-NBTManager */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 23B07F931A680F5B00A75B9B /* Build configuration list for PBXNativeTarget "Pods-NBTManager" */;
			name = "Pods-NBTManager";
			productName = "Pods-NBTManager";
		};
/* End PBXNativeTarget section */
/* Begin PBXProject section */
		83CBB9F71A601CBA00E9B192 /* Project object */ = {
			isa = PBXProject;
			attributes = {
				TargetAttributes = {
					13B07F861A680F5B00A75B9A = {
						ProvisioningStyle = Automatic;
					};
					23B07F861A680F5B00A75B9B = {
						ProvisioningStyle = Automatic;
					};
				};
			};
			targets = (
				13B07F861A680F5B00A75B9A /* NBTManager */,
				23B07F861A680F5B00A75B9B /* Pods-NBTManager */,
			);
		};
/* End PBXProject section */
/* Begin XCBuildConfiguration section */
		13B07F941A680F5B00A75B9A /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_STYLE = Automatic;
				PRODUCT_NAME = NBTManager;
			};
			name = Debug;
		};
		13B07F951A680F5B00A75B9A /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_STYLE = Automatic;
				"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "iPhone Developer";
				PRODUCT_NAME = NBTManager;
				PROVISIONING_PROFILE = "old-profile";
			};
			name = Release;
		};
		23B07F941A680F5B00A75B9B /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_NAME = "Pods-NBTManager";
			};
			name = Debug;
		};
		23B07F951A680F5B00A75B9B /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_STYLE = Automatic;
				PRODUCT_NAME = "Pods-NBTManager";
			};
			name = Release;
		};
/* End XCBuildConfiguration section */
/* Begin XCConfigurationList section */
		13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "NBTManager" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				13B07F941A680F5B00A75B9A /* Debug */,
				13B07F951A680F5B00A75B9A /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		23B07F931A680F5B00A75B9B /* Build configuration list for PBXNativeTarget "Pods-NBTManager" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				23B07F941A680F5B00A75B9B /* Debug */,
				23B07F951A680F5B00A75B9B /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
""",
            encoding="utf-8",
        )

        script = ROOT / "scripts" / "ios-configure-signing.js"
        sha1 = "11D3E7F6836C48892F9E264B9BC0AA59AD29727F"
        uuid = "93c313a8-5500-409f-adff-41b4d3290815"
        res = subprocess.run(
            ["node", str(script), str(pbxproj), "NBTManager", "L874RU66M9", sha1, uuid],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

        verify_js = """
const xcode = require('xcode');
const p = xcode.project(process.argv[1]);
p.parseSync();
const cfgs = p.pbxXCBuildConfigurationSection();
const proj = p.pbxProjectSection()[p.getFirstProject().uuid];
console.log(JSON.stringify({
  appDebug: cfgs['13B07F941A680F5B00A75B9A'].buildSettings,
  appRelease: cfgs['13B07F951A680F5B00A75B9A'].buildSettings,
  podsRelease: cfgs['23B07F951A680F5B00A75B9B'].buildSettings,
  attrs: proj.attributes.TargetAttributes,
}));
"""
        parsed_res = subprocess.run(
            ["node", "-e", verify_js, str(pbxproj)],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        parsed = json.loads(parsed_res.stdout)
        self.assertEqual(parsed["appDebug"].get("CODE_SIGN_STYLE"), "Automatic")
        self.assertNotIn("PROVISIONING_PROFILE_SPECIFIER", parsed["appDebug"])

        rel = parsed["appRelease"]
        self.assertEqual(rel.get("CODE_SIGN_STYLE"), "Manual")
        self.assertEqual(rel.get("DEVELOPMENT_TEAM"), "L874RU66M9")
        self.assertEqual(rel.get("CODE_SIGN_IDENTITY"), f'"{sha1}"')
        self.assertEqual(rel.get('"CODE_SIGN_IDENTITY[sdk=iphoneos*]"'), f'"{sha1}"')
        self.assertEqual(rel.get("PROVISIONING_PROFILE_SPECIFIER"), f'"{uuid}"')
        self.assertNotIn("PROVISIONING_PROFILE", rel)

        self.assertEqual(parsed["podsRelease"].get("CODE_SIGN_STYLE"), "Automatic")
        self.assertNotIn("PROVISIONING_PROFILE_SPECIFIER", parsed["podsRelease"])
        self.assertNotIn("DEVELOPMENT_TEAM", parsed["podsRelease"])

        self.assertEqual(parsed["attrs"]["13B07F861A680F5B00A75B9A"]["ProvisioningStyle"], "Manual")
        self.assertEqual(parsed["attrs"]["13B07F861A680F5B00A75B9A"]["DevelopmentTeam"], "L874RU66M9")
        self.assertEqual(parsed["attrs"]["23B07F861A680F5B00A75B9B"]["ProvisioningStyle"], "Automatic")

        bad = subprocess.run(
            ["node", str(script), str(pbxproj), "MissingTarget", "L874RU66M9", sha1, uuid],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(bad.returncode, 0)


if __name__ == "__main__":
    unittest.main()
