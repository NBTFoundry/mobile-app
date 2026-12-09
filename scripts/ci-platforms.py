#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Detects which native CI jobs (Android / iOS) are affected by a git change."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

ZERO_SHA = "0" * 40
IOS_PLATFORMS_RE = re.compile(r"^\s*platforms:.*'ios'", re.MULTILINE)
APP_CONFIG_VERSION_RE = re.compile(r"^(\s*version:\s*)'[^']*'(,?\s*)$", re.MULTILINE)
MODULE_CONFIG_RE = re.compile(r"^modules/[^/]+/expo-module\.config\.json\Z")
MODULE_ANDROID_RE = re.compile(r"^modules/[^/]+/android/")
MODULE_IOS_RE = re.compile(r"^modules/[^/]+/ios/")

SHARED_EXACT = {
    "yarn.lock",
    ".yarnrc.yml",
    "eas/pins.env",
    ".github/workflows/ci.yml",
    "scripts/ci-platforms.py",
}
SHARED_PREFIXES = (".yarn/", "plugins/", "assets/")
ANDROID_EXACT = {"scripts/build-installer-core.sh"}
IOS_EXACT = {
    "scripts/build-installer-core-ios.sh",
    "scripts/test-ios-usb.sh",
    "scripts/test-ios-installer.sh",
}


def is_ios_configured(root):
    cfg = Path(root) / "app.config.ts"
    if not cfg.is_file():
        return False
    return bool(IOS_PLATFORMS_RE.search(cfg.read_text(encoding="utf-8")))


def is_version_only_package_json(base_text, head_text):
    if base_text is None or head_text is None:
        return False
    try:
        base_obj = json.loads(base_text)
        head_obj = json.loads(head_text)
    except json.JSONDecodeError:
        return False
    if (
        not isinstance(base_obj, dict)
        or not isinstance(head_obj, dict)
        or not isinstance(base_obj.get("version"), str)
        or not isinstance(head_obj.get("version"), str)
    ):
        return False
    base_copy = dict(base_obj)
    head_copy = dict(head_obj)
    base_copy.pop("version", None)
    head_copy.pop("version", None)
    return base_copy == head_copy


def is_version_only_app_config(base_text, head_text):
    if base_text is None or head_text is None:
        return False
    base_norm, base_n = APP_CONFIG_VERSION_RE.subn(r"\g<1>'__VERSION__'\g<2>", base_text, count=1)
    head_norm, head_n = APP_CONFIG_VERSION_RE.subn(r"\g<1>'__VERSION__'\g<2>", head_text, count=1)
    return base_n == 1 and head_n == 1 and base_norm == head_norm


def classify_paths(paths, *, ios_configured=True, skip_package_json=False, skip_app_config=False):
    run_android = False
    run_ios = False
    for raw in paths:
        path = str(raw).replace("\\", "/").lstrip("/")
        while path.startswith("./"):
            path = path[2:]
        if not path:
            continue
        if path == "app.config.ts":
            if not skip_app_config:
                run_android = True
                run_ios = run_ios or ios_configured
            continue
        if path == "package.json":
            if not skip_package_json:
                run_android = True
                run_ios = run_ios or ios_configured
            continue
        if (
            path in SHARED_EXACT
            or path.startswith(SHARED_PREFIXES)
            or MODULE_CONFIG_RE.match(path)
        ):
            run_android = True
            run_ios = run_ios or ios_configured
            continue
        if path in ANDROID_EXACT or MODULE_ANDROID_RE.match(path):
            run_android = True
            continue
        if path in IOS_EXACT or path.startswith("tests/ios/") or MODULE_IOS_RE.match(path):
            if ios_configured:
                run_ios = True
            continue
    return run_android, run_ios


def _git(root, *args):
    return subprocess.run(
        ["git", *args],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
    )


def _git_show(root, rev, path):
    res = _git(root, "show", f"{rev}:{path}")
    return res.stdout if res.returncode == 0 else None


def detect_platforms(root, *, event, base="", head="HEAD"):
    root = Path(root)
    ios_configured = is_ios_configured(root)
    head_ref = head or "HEAD"

    if event == "workflow_dispatch":
        return True, ios_configured, "workflow_dispatch runs all configured platforms"

    if event == "pull_request":
        if _git(root, "rev-parse", "--verify", "--quiet", "HEAD^2").returncode == 0:
            diff_base, diff_head = "HEAD^1", "HEAD"
        elif base and base != ZERO_SHA:
            mb = _git(root, "merge-base", base, head_ref)
            if mb.returncode != 0 or not mb.stdout.strip():
                return True, ios_configured, "fallback: pull_request base unavailable"
            diff_base, diff_head = mb.stdout.strip(), head_ref
        else:
            return True, ios_configured, "fallback: pull_request base unavailable"
    elif event == "push":
        if (
            not base
            or base == ZERO_SHA
            or _git(root, "cat-file", "-e", f"{base}^{{commit}}").returncode != 0
        ):
            return True, ios_configured, "fallback: push base unavailable"
        diff_base, diff_head = base, head_ref
    else:
        return True, ios_configured, f"fallback: event {event!r}"

    diff = _git(root, "-c", "core.quotepath=false", "diff", "--name-only", diff_base, diff_head)
    if diff.returncode != 0:
        return True, ios_configured, "fallback: git diff failed"

    changed = [line for line in diff.stdout.splitlines() if line]
    if not changed:
        return False, False, "no changed files"

    skip_package_json = False
    if "package.json" in changed:
        skip_package_json = is_version_only_package_json(
            _git_show(root, diff_base, "package.json"),
            _git_show(root, diff_head, "package.json"),
        )

    skip_app_config = False
    if "app.config.ts" in changed:
        skip_app_config = is_version_only_app_config(
            _git_show(root, diff_base, "app.config.ts"),
            _git_show(root, diff_head, "app.config.ts"),
        )

    run_android, run_ios = classify_paths(
        changed,
        ios_configured=ios_configured,
        skip_package_json=skip_package_json,
        skip_app_config=skip_app_config,
    )
    return run_android, run_ios, f"{len(changed)} changed file(s) ({diff_base[:12]}..{diff_head[:12]})"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event", required=True)
    parser.add_argument("--base", default="")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    parser.add_argument("--github-output")
    args = parser.parse_args(argv)

    run_android, run_ios, reason = detect_platforms(
        Path(args.root), event=args.event, base=args.base, head=args.head
    )
    a_val = "true" if run_android else "false"
    i_val = "true" if run_ios else "false"
    print(f"android={a_val} ios={i_val} ({reason})")
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as fh:
            fh.write(f"android={a_val}\nios={i_val}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
