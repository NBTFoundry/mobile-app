#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Automates version/notes bumps, tag preflight checks, and GitHub Actions dry runs
for NBTFoundry/mobile-app store releases."""

import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
import zipfile

DEFAULT_REPO = "NBTFoundry/mobile-app"
DEFAULT_BUILDS_URL = "https://github.com/NBTFoundry/mobile-app/releases/download/store-builds/builds.json"
USER_AGENT = "nbtfoundry-store-release"
VERSION_RE = re.compile(r"^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\Z")
HEX64_RE = re.compile(r"^[0-9a-f]{64}\Z")
REQUIRED_RELEASE_SECRETS = (
    "PLAY_UPLOAD_KEYSTORE_B64",
    "PLAY_UPLOAD_STORE_PASSWORD",
    "PLAY_UPLOAD_KEY_ALIAS",
    "PLAY_UPLOAD_KEY_PASSWORD",
    "PLAY_SERVICE_ACCOUNT",
    "ASC_KEY_ID",
    "ASC_ISSUER_ID",
    "ASC_PRIVATE_KEY",
    "APPLE_TEAM_ID",
    "IOS_DIST_CERT_P12_B64",
    "IOS_DIST_CERT_PASSWORD",
    "IOS_PROVISIONING_PROFILE_B64",
    "EXPO_TOKEN",
)
CATALOG_SECRETS = ("CATALOG_APP_CLIENT_ID", "CATALOG_APP_KEY")


def _default_root():
    return Path(__file__).resolve().parent.parent


def _run(cmd, *, cwd=None, check=True):
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True, check=check)


def parse_version(version_str):
    m = VERSION_RE.fullmatch(version_str.strip())
    if not m:
        raise ValueError(f"version must be MAJOR.MINOR.PATCH with each part 0..999: {version_str!r}")
    maj, min_, pat = (int(g) for g in m.groups())
    sequence = maj * 1_000_000 + min_ * 1_000 + pat
    if sequence <= 0:
        raise ValueError("0.0.0 is not a valid store release")
    return f"{maj}.{min_}.{pat}", sequence


def load_ledger(*, ledger_file=None, ledger_url=DEFAULT_BUILDS_URL):
    if ledger_file:
        doc = json.loads(Path(ledger_file).read_text(encoding="utf-8"))
    else:
        req = urllib.request.Request(ledger_url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                doc = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            code = err.code
            err.close()
            if code == 404:
                return {"schema": 1, "builds": []}
            raise
    if not isinstance(doc, dict) or doc.get("schema") != 1 or not isinstance(doc.get("builds"), list):
        raise ValueError("store-builds ledger must be schema 1 with a builds list")
    return doc


def max_ledger_build(ledger, platform):
    return max(
        (
            b["build"]
            for b in ledger.get("builds", [])
            if isinstance(b, dict)
            and b.get("platform") == platform
            and isinstance(b.get("build"), int)
            and not isinstance(b.get("build"), bool)
        ),
        default=0,
    )


def _newest_known_commit(root, ledger, run=_run):
    candidates = sorted(
        (
            b
            for b in ledger.get("builds", [])
            if isinstance(b, dict) and isinstance(b.get("commit"), str) and b.get("commit")
        ),
        key=lambda b: (str(b.get("created", "")), int(b.get("build", 0))),
        reverse=True,
    )
    for b in candidates:
        commit = b["commit"]
        if run(["git", "cat-file", "-e", f"{commit}^{{commit}}"], cwd=root, check=False).returncode == 0:
            return commit
    tag_res = run(["git", "describe", "--tags", "--abbrev=0", "--match", "v*"], cwd=root, check=False)
    if tag_res.returncode == 0 and tag_res.stdout.strip():
        return tag_res.stdout.strip()
    return None


def _read_app_config_version(text):
    m = re.search(r"^\s*version:\s*'([^']*)'\s*,?\s*$", text, re.MULTILINE)
    return m.group(1) if m else None


def _compute_runtimes(root, run=_run):
    code = (
        "const r = require('./plugins/runtimeVersion');"
        "console.log(JSON.stringify({android: r.runtimeVersion('.'), ios: r.runtimeVersion('.', 'ios')}));"
    )
    res = run(["node", "-e", code], cwd=root, check=True)
    return json.loads(res.stdout)


def resolve_bump_version(spec, current_version):
    token = (spec or "patch").strip()
    if token in ("patch", "minor", "major"):
        cur_ver, _ = parse_version(current_version)
        maj, min_, pat = (int(p) for p in cur_ver.split("."))
        if token == "patch":
            pat += 1
        elif token == "minor":
            min_ += 1
            pat = 0
        else:
            maj += 1
            min_ = 0
            pat = 0
        return parse_version(f"{maj}.{min_}.{pat}")
    return parse_version(token)


def cmd_bump(args, *, root=None, run=_run, ledger_loader=load_ledger, runtime_fn=None):
    root = Path(root) if root else _default_root()
    pkg_path = root / "package.json"
    pkg_text = pkg_path.read_text(encoding="utf-8")
    current_version = json.loads(pkg_text).get("version") or ""
    version, sequence = resolve_bump_version(args.version, current_version)

    ledger = {"schema": 1, "builds": []}
    if not args.no_ledger_check:
        ledger = ledger_loader(ledger_file=args.ledger_file, ledger_url=args.ledger_url)
        max_a = max_ledger_build(ledger, "android")
        max_i = max_ledger_build(ledger, "ios")
        if sequence <= max_a or sequence <= max_i:
            raise ValueError(
                f"sequence {sequence} for {version} is not above ledger max builds (android={max_a}, ios={max_i})"
            )

    new_pkg_text, pkg_count = re.subn(r'("version"\s*:\s*)"[^"]*"', rf'\g<1>"{version}"', pkg_text, count=1)
    if pkg_count != 1:
        raise ValueError(f"could not update unique \"version\" field in {pkg_path}")
    pkg_path.write_text(new_pkg_text, encoding="utf-8")

    cfg_path = root / "app.config.ts"
    cfg_text = cfg_path.read_text(encoding="utf-8")
    new_cfg_text, cfg_count = re.subn(
        r"^(\s*version:\s*)'[^']*'(,?)$",
        rf"\g<1>'{version}'\g<2>",
        cfg_text,
        count=1,
        flags=re.MULTILINE,
    )
    if cfg_count != 1:
        raise ValueError(f"could not update unique version line in {cfg_path}")
    cfg_path.write_text(new_cfg_text, encoding="utf-8")

    base_ref = _newest_known_commit(root, ledger, run=run)
    if base_ref:
        log_res = run(["git", "log", "--format=- %s (%h)", f"{base_ref}..HEAD"], cwd=root, check=False)
    else:
        log_res = run(["git", "log", "-n", "20", "--format=- %s (%h)"], cwd=root, check=False)
    commits_text = log_res.stdout.strip() if log_res.returncode == 0 else ""

    notes_path = root / "release" / "notes" / f"{version}.md"
    notes_created = False
    if not notes_path.exists():
        notes_path.parent.mkdir(parents=True, exist_ok=True)
        notes_path.write_text(
            f"<!-- SPDX-License-Identifier: MPL-2.0 -->\n"
            f"<!-- TODO: Replace with user-facing release notes before preflight/tagging (see release/notes/README.md). -->\n\n"
            f"### New\n\n"
            f"- TODO: summarize user-visible changes\n",
            encoding="utf-8",
        )
        notes_created = True

    runtimes = runtime_fn(root) if runtime_fn else _compute_runtimes(root, run=run)

    print(f"Prepared release {version} (build sequence {sequence})")
    print(f"  package.json & app.config.ts -> {version}")
    print(f"  Android runtimeVersion: {runtimes['android']}")
    print(f"  iOS runtimeVersion:     {runtimes['ios']}")
    if notes_created:
        print(f"  Created skeleton {notes_path}")
    else:
        print(f"  Kept existing {notes_path}")
    if commits_text:
        print("\nCommits since last baseline:")
        print(commits_text)
    print("\nNext steps:")
    print(f"  1. Edit {notes_path} (remove all TODO lines)")
    print("  2. Commit changes and land to main (version-only bumps skip native CI automatically)")
    print("  3. Run: yarn store-release tag --push")
    return 0


def cmd_preflight(args, *, root=None, run=_run, ledger_loader=load_ledger):
    root = Path(root) if root else _default_root()
    pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
    target_input = args.version or pkg.get("version") or ""
    results = []

    def record(name, status, detail=""):
        results.append((status, name, detail))

    version = None
    sequence = None
    try:
        version, sequence = parse_version(target_input)
        record("Version syntax", "PASS", f"{version} (sequence {sequence})")
    except ValueError as err:
        record("Version syntax", "FAIL", str(err))

    cfg_ver = _read_app_config_version((root / "app.config.ts").read_text(encoding="utf-8"))
    pkg_ver = pkg.get("version")
    if version and pkg_ver == version and cfg_ver == version:
        record("Version lockstep", "PASS", f"package.json == app.config.ts == {version}")
    else:
        record("Version lockstep", "FAIL", f"target={target_input!r} package.json={pkg_ver!r} app.config.ts={cfg_ver!r}")

    if version:
        notes_path = root / "release" / "notes" / f"{version}.md"
        if not notes_path.is_file():
            record("Release notes", "FAIL", f"missing {notes_path}")
        else:
            raw_notes = notes_path.read_text(encoding="utf-8")
            body = re.sub(r"<!--.*?-->", "", raw_notes, flags=re.DOTALL).strip()
            if not body:
                record("Release notes", "FAIL", f"{notes_path} has no content outside comments")
            elif re.search(r"\bTODO\b", raw_notes, re.IGNORECASE):
                record("Release notes", "FAIL", f"{notes_path} still contains a TODO placeholder")
            else:
                record("Release notes", "PASS", str(notes_path))

    cert_path = root / "android-play-upload-cert.sha256"
    cert_lic = root / "android-play-upload-cert.sha256.license"
    if not cert_path.is_file():
        record("Play upload cert", "FAIL", f"missing {cert_path}")
    else:
        fp = re.sub(r"[\s:]", "", cert_path.read_text(encoding="utf-8")).lower()
        if not HEX64_RE.fullmatch(fp):
            record("Play upload cert", "FAIL", f"invalid 64-hex SHA-256 in {cert_path}")
        elif not cert_lic.is_file() or not cert_lic.read_text(encoding="utf-8").strip():
            record("Play upload cert", "FAIL", f"missing {cert_lic}")
        else:
            record("Play upload cert", "PASS", f"{fp[:12]}...{fp[-8:]} (+ .license)")

    # Google Play's app-signing certificate: the GitHub release's APK is checked against it
    # (scripts/play-apk.py). Without it the release goes on, with no APK.
    signing_path = root / "android-play-signing-cert.sha256"
    signing = re.sub(r"[\s:]", "", signing_path.read_text(encoding="utf-8")).lower() if signing_path.is_file() else ""
    if HEX64_RE.fullmatch(signing):
        record("Play signing cert", "PASS", f"{signing[:12]}...{signing[-8:]} (GitHub release APK)")
    else:
        record("Play signing cert", "WARN", f"missing or invalid {signing_path}: the GitHub release gets no APK")

    if not getattr(args, "allow_dirty", False):
        st = run(["git", "status", "--porcelain"], cwd=root, check=False)
        if st.returncode != 0:
            record("Working tree", "FAIL", st.stderr.strip() or "git status failed")
        elif st.stdout.strip():
            record("Working tree", "FAIL", "uncommitted changes present")
        else:
            record("Working tree", "PASS", "clean")

    head_msg = run(["git", "log", "-1", "--format=%B", "HEAD"], cwd=root, check=False)
    if head_msg.returncode != 0:
        record("No [skip ci] in HEAD", "FAIL", head_msg.stderr.strip() or "git log failed")
    elif re.search(r"\[(skip ci|ci skip|no ci|skip actions|actions skip)\]", head_msg.stdout, re.IGNORECASE):
        record("No [skip ci] in HEAD", "FAIL", "HEAD commit message skips GitHub Actions on tag push; amend without [skip ci]")
    else:
        record("No [skip ci] in HEAD", "PASS")

    if version and (args.ledger_file or not args.offline):
        try:
            ledger = ledger_loader(ledger_file=args.ledger_file, ledger_url=args.ledger_url)
            max_a = max_ledger_build(ledger, "android")
            max_i = max_ledger_build(ledger, "ios")
            if sequence > max_a and sequence > max_i:
                record("Monotonic sequence", "PASS", f"{sequence} > android({max_a}) and ios({max_i})")
            else:
                record("Monotonic sequence", "FAIL", f"{sequence} <= ledger max (android={max_a}, ios={max_i})")
        except Exception as err:
            record("Monotonic sequence", "FAIL", f"could not read builds ledger: {err}")

    if version:
        tag = f"v{version}"
        local_tag = run(["git", "show-ref", "--verify", "--quiet", f"refs/tags/{tag}"], cwd=root, check=False)
        if local_tag.returncode == 0:
            record("Local tag absent", "FAIL", f"tag {tag} already exists locally")
        else:
            record("Local tag absent", "PASS", tag)

        if not args.offline:
            rem = run(["git", "ls-remote", "--exit-code", "--tags", "origin", f"refs/tags/{tag}"], cwd=root, check=False)
            if rem.returncode == 0:
                record("Remote tag absent", "FAIL", f"tag {tag} already exists on origin")
            elif rem.returncode == 2:
                record("Remote tag absent", "PASS", tag)
            else:
                record("Remote tag absent", "FAIL", rem.stderr.strip() or f"git ls-remote exited {rem.returncode}")

            rel = run(["gh", "secret", "list", "--env", "release", "-R", args.repo, "--json", "name"], cwd=root, check=False)
            if rel.returncode != 0:
                record("GitHub release secrets", "FAIL", rel.stderr.strip() or rel.stdout.strip())
            else:
                present = {item["name"] for item in json.loads(rel.stdout) if item.get("name")}
                missing = [s for s in REQUIRED_RELEASE_SECRETS if s not in present]
                if missing:
                    record("GitHub release secrets", "FAIL", f"missing: {', '.join(missing)}")
                else:
                    record("GitHub release secrets", "PASS", f"all {len(REQUIRED_RELEASE_SECRETS)} present")

            cat = run(["gh", "secret", "list", "--env", "catalog", "-R", args.repo, "--json", "name"], cwd=root, check=False)
            if cat.returncode != 0:
                record("GitHub catalog secrets", "WARN", cat.stderr.strip() or "could not inspect catalog environment")
            else:
                cat_present = {item["name"] for item in json.loads(cat.stdout) if item.get("name")}
                cat_missing = [s for s in CATALOG_SECRETS if s not in cat_present]
                if cat_missing:
                    record("GitHub catalog secrets", "WARN", f"optional missing: {', '.join(cat_missing)}")
                else:
                    record("GitHub catalog secrets", "PASS", ", ".join(CATALOG_SECRETS))

    if not args.skip_checks:
        for script_name in ("typecheck", "lint", "test", "test:release"):
            chk = run(["yarn", script_name], cwd=root, check=False)
            if chk.returncode == 0:
                record(f"yarn {script_name}", "PASS")
            else:
                tail = (chk.stderr or chk.stdout or "").strip().splitlines()[-5:]
                record(f"yarn {script_name}", "FAIL", " | ".join(tail) or f"exit {chk.returncode}")

    failed = False
    for status, name, detail in results:
        suffix = f": {detail}" if detail else ""
        print(f"[{status}] {name}{suffix}")
        if status == "FAIL":
            failed = True

    if failed:
        return 1

    print("\nPreflight passed. When ready to release:")
    print(f'  git tag -s v{version} -m "NBT Manager {version}"')
    print(f"  git push origin v{version}")
    return 0


def _verify_android_artifacts(root_dir):
    unsigned_aabs = list((root_dir / "android-unsigned").rglob("*.aab"))
    if len(unsigned_aabs) != 1:
        raise ValueError(f"expected 1 unsigned .aab in android-unsigned, found {len(unsigned_aabs)}")
    aab = unsigned_aabs[0]
    with zipfile.ZipFile(aab) as zf:
        names = zf.namelist()
        sigs = [n for n in names if n.startswith("META-INF/") and n.endswith((".RSA", ".EC", ".DSA", ".SF"))]
        if sigs:
            raise ValueError(f"expected unsigned AAB, found signatures: {sigs}")
        for req in ("base/lib/arm64-v8a/libnbt_installer.so", "base/assets/index.android.bundle", "base/assets/app.manifest"):
            if req not in names:
                raise ValueError(f"missing {req} inside {aab.name}")
        if zf.getinfo("base/assets/index.android.bundle").file_size <= 0:
            raise ValueError("empty base/assets/index.android.bundle in AAB")
        manifest = json.loads(zf.read("base/assets/app.manifest").decode("utf-8"))
        if not isinstance(manifest.get("id"), str) or not manifest["id"]:
            raise ValueError("app.manifest missing non-empty id")

    for req_file in (
        root_dir / "android-unsigned" / "mapping.txt",
        root_dir / "android-sourcemaps" / "mapping.txt",
        root_dir / "android-sourcemaps" / "index.android.bundle.map",
    ):
        if not req_file.is_file() or req_file.stat().st_size <= 0:
            raise ValueError(f"missing or empty artifact file: {req_file.relative_to(root_dir)}")


def _safe_extract_tar_gz(archive_path, dest_dir):
    dest_resolved = dest_dir.resolve()
    with tarfile.open(archive_path, "r:gz") as tf:
        for member in tf.getmembers():
            member_path = (dest_dir / member.name).resolve()
            if not member_path.is_relative_to(dest_resolved):
                raise ValueError(f"unsafe tar entry path: {member.name}")
        tf.extractall(dest_dir, filter="tar")


def _verify_ios_artifacts(root_dir):
    archives = list((root_dir / "ios-unsigned").glob("*.xcarchive.tar.gz"))
    if len(archives) != 1:
        raise ValueError(f"expected 1 .xcarchive.tar.gz in ios-unsigned, found {len(archives)}")
    extracted = root_dir / "_ios_extracted"
    extracted.mkdir(parents=True, exist_ok=True)
    _safe_extract_tar_gz(archives[0], extracted)

    apps = list(extracted.glob("*.xcarchive/Products/Applications/*.app"))
    if len(apps) != 1:
        raise ValueError(f"expected 1 .app in extracted .xcarchive, found {len(apps)}")
    app_dir = apps[0]

    info_path = app_dir / "Info.plist"
    if not info_path.is_file():
        raise ValueError("missing Info.plist inside .app")
    info_plist = plistlib.loads(info_path.read_bytes())
    if not info_plist.get("CFBundleShortVersionString"):
        raise ValueError("Info.plist missing CFBundleShortVersionString")
    build_ver = str(info_plist.get("CFBundleVersion") or "")
    if not build_ver.isdigit() or int(build_ver) <= 0:
        raise ValueError(f"Info.plist has invalid CFBundleVersion: {build_ver!r}")

    expo_plist_path = app_dir / "EXUpdates.bundle" / "Expo.plist"
    if not expo_plist_path.is_file():
        expo_plist_path = app_dir / "Expo.plist"
    if not expo_plist_path.is_file():
        raise ValueError("missing Expo.plist inside .app")
    expo_plist = plistlib.loads(expo_plist_path.read_bytes())
    headers = expo_plist.get("EXUpdatesRequestHeaders") or {}
    if headers.get("expo-channel-name") != "production":
        raise ValueError(f"unexpected expo-channel-name in Expo.plist: {headers.get('expo-channel-name')!r}")
    if not expo_plist.get("EXUpdatesRuntimeVersion"):
        raise ValueError("missing EXUpdatesRuntimeVersion in Expo.plist")

    bundles = [p for p in app_dir.rglob("main.jsbundle") if p.is_file() and p.stat().st_size > 0]
    if not bundles:
        raise ValueError("missing non-empty main.jsbundle inside .app")

    has_ffi = any("nbt_installerFFI" in p.name for p in app_dir.rglob("*"))
    if not has_ffi:
        exec_name = info_plist.get("CFBundleExecutable")
        if exec_name and (app_dir / exec_name).is_file():
            raw_bin = (app_dir / exec_name).read_bytes()
            has_ffi = b"nbt_installerFFI" in raw_bin or b"uniffi_nbt_installer" in raw_bin
    if not has_ffi:
        raise ValueError("missing nbt_installerFFI in extracted .app")

    map_path = root_dir / "ios-sourcemaps" / "main.jsbundle.map"
    if map_path.exists() and map_path.stat().st_size <= 0:
        raise ValueError("ios-sourcemaps/main.jsbundle.map exists but is empty")


def verify_dry_run_artifacts(artifact_dir, platform):
    root_dir = Path(artifact_dir)
    if platform in ("android", "both"):
        _verify_android_artifacts(root_dir)
    if platform in ("ios", "both"):
        _verify_ios_artifacts(root_dir)


def _find_run_id(repo, ref, trigger_output, existing_ids, run=_run):
    m = re.search(r"/actions/runs/(\d+)", trigger_output or "")
    if m:
        return m.group(1)
    listed = run(
        [
            "gh", "run", "list", "-R", repo, "--workflow", "release.yml",
            "--event", "workflow_dispatch", "--limit", "10",
            "--json", "databaseId,headBranch,createdAt",
        ],
        check=True,
    )
    for item in json.loads(listed.stdout):
        rid = str(item.get("databaseId") or "")
        if rid and rid not in existing_ids and (not item.get("headBranch") or item.get("headBranch") == ref):
            return rid
    raise RuntimeError("could not determine workflow run ID after triggering release.yml")


def verify_job_conclusions(jobs, platform):
    by_name = {j.get("name"): j.get("conclusion") for j in jobs if isinstance(j, dict)}
    expected = {
        "meta": "success",
        "build-android": "success" if platform in ("android", "both") else "skipped",
        "build-ios": "success" if platform in ("ios", "both") else "skipped",
        "sign-submit-android": "skipped",
        "sign-submit-ios": "skipped",
        "publish": "skipped",
        "catalog": "skipped",
    }
    for name, want in expected.items():
        got = by_name.get(name)
        if got != want:
            raise RuntimeError(f"job {name!r} conclusion {got!r} != expected {want!r}")


def cmd_dry_run(args, *, root=None, run=_run):
    root = Path(root) if root else _default_root()
    pre = run(
        [
            "gh", "run", "list", "-R", args.repo, "--workflow", "release.yml",
            "--event", "workflow_dispatch", "--limit", "10", "--json", "databaseId",
        ],
        cwd=root,
        check=False,
    )
    existing_ids = (
        {str(item["databaseId"]) for item in json.loads(pre.stdout) if item.get("databaseId")}
        if pre.returncode == 0 and pre.stdout.strip()
        else set()
    )

    trig = run(
        ["gh", "workflow", "run", "release.yml", "-R", args.repo, "--ref", args.ref, "-f", f"platform={args.platform}"],
        cwd=root,
        check=True,
    )
    run_id = _find_run_id(args.repo, args.ref, f"{trig.stdout}\n{trig.stderr}", existing_ids, run=run)
    print(f"Triggered dry run {run_id}: https://github.com/{args.repo}/actions/runs/{run_id}")

    if args.no_watch:
        return 0

    run(["gh", "run", "watch", run_id, "-R", args.repo, "--exit-status"], cwd=root, check=True)
    view = run(
        ["gh", "run", "view", run_id, "-R", args.repo, "--json", "url,conclusion,jobs"],
        cwd=root,
        check=True,
    )
    summary = json.loads(view.stdout)
    if summary.get("conclusion") != "success":
        raise RuntimeError(f"workflow run {run_id} finished with conclusion={summary.get('conclusion')!r}")
    verify_job_conclusions(summary.get("jobs") or [], args.platform)
    print(f"Verified job outcomes for platform={args.platform} on run {run_id}")

    if not args.no_verify_artifacts:
        with tempfile.TemporaryDirectory() as tmp:
            dl_dir = Path(tmp)
            run(["gh", "run", "download", run_id, "-R", args.repo, "-D", str(dl_dir)], cwd=root, check=True)
            verify_dry_run_artifacts(dl_dir, args.platform)
        print(f"Verified uploaded dry-run artifacts for platform={args.platform}")
    return 0


def cmd_tag(args, *, root=None, run=_run, ledger_loader=load_ledger):
    root = Path(root) if root else _default_root()
    rc = cmd_preflight(args, root=root, run=run, ledger_loader=ledger_loader)
    if rc != 0:
        return rc
    pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
    version, _ = parse_version(args.version or pkg.get("version") or "")
    tag = f"v{version}"

    def _exec_interactive(cmd):
        if run is _run:
            subprocess.run(cmd, cwd=str(root), check=True)
        else:
            run(cmd, cwd=root, check=True)

    _exec_interactive(["git", "tag", "-s", tag, "-m", f"NBT Manager {version}"])
    print(f"Created signed tag {tag}")
    if args.push:
        _exec_interactive(["git", "push", "origin", tag])
        print(f"Pushed tag {tag} to origin")
    else:
        print(f"Next: git push origin {tag}")
    return 0


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_bump = sub.add_parser("bump", help="Bump version (patch|minor|major|X.Y.Z), print recent commits, and scaffold release notes")
    p_bump.add_argument("version", nargs="?", default="patch")
    p_bump.add_argument("--no-ledger-check", action="store_true")
    p_bump.add_argument("--ledger-url", default=DEFAULT_BUILDS_URL)
    p_bump.add_argument("--ledger-file")

    p_pre = sub.add_parser("preflight", help="Run all store-release preflight checks before tagging")
    p_pre.add_argument("version", nargs="?")
    p_pre.add_argument("--offline", action="store_true")
    p_pre.add_argument("--skip-checks", action="store_true")
    p_pre.add_argument("--allow-dirty", action="store_true")
    p_pre.add_argument("--ledger-url", default=DEFAULT_BUILDS_URL)
    p_pre.add_argument("--ledger-file")
    p_pre.add_argument("--repo", default=DEFAULT_REPO)

    p_tag = sub.add_parser("tag", help="Run preflight checks, create signed tag vX.Y.Z, and optionally push")
    p_tag.add_argument("version", nargs="?")
    p_tag.add_argument("--push", action="store_true")
    p_tag.add_argument("--offline", action="store_true")
    p_tag.add_argument("--skip-checks", action="store_true")
    p_tag.add_argument("--ledger-url", default=DEFAULT_BUILDS_URL)
    p_tag.add_argument("--ledger-file")
    p_tag.add_argument("--repo", default=DEFAULT_REPO)

    p_dry = sub.add_parser("dry-run", help="Trigger, watch, and verify an unsigned GitHub Actions dry run")
    p_dry.add_argument("--platform", choices=("android", "ios", "both"), default="android")
    p_dry.add_argument("--ref", default="main")
    p_dry.add_argument("--no-watch", action="store_true")
    p_dry.add_argument("--no-verify-artifacts", action="store_true")
    p_dry.add_argument("--repo", default=DEFAULT_REPO)

    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == "bump":
            return cmd_bump(args)
        if args.cmd == "preflight":
            return cmd_preflight(args)
        if args.cmd == "tag":
            return cmd_tag(args)
        if args.cmd == "dry-run":
            return cmd_dry_run(args)
    except (ValueError, RuntimeError, FileNotFoundError, json.JSONDecodeError, urllib.error.URLError, subprocess.CalledProcessError) as err:
        if hasattr(err, "close"):
            err.close()
        print(f"store-release: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
