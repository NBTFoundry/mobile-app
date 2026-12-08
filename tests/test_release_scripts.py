# SPDX-License-Identifier: MPL-2.0
"""Unit tests for the GitHub release scripts (record-build.py, submit-play.py, upload-embedded-ota.sh)."""

import base64
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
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
                elif "deobfuscationfiles/proguard" in self.path:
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


if __name__ == "__main__":
    unittest.main()
