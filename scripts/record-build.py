#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Manages the GitHub-hosted store build ledger (`store-builds/builds.json`) and
release `build-metadata.json` for NBTFoundry/mobile-app."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

SCHEMA = 1
PLATFORMS = ("android", "ios")
CHANNELS = ("production", "preview")
VERSION_RE = re.compile(r"(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\Z")
RUNTIME_RE = re.compile(r"(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})-[0-9a-f]{12}\Z")
COMMIT_RE = re.compile(r"[0-9a-f]{40}\Z")


def normalize_timestamp(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("created must be a non-empty ISO-8601 timestamp")
    raw = value.strip()
    parsed = datetime.fromisoformat(raw[:-1] + "+00:00" if raw.endswith("Z") else raw)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    else:
        parsed = parsed.astimezone(timezone.utc)
    return parsed.strftime("%Y-%m-%dT%H:%M:%SZ")


def validate_entry(entry):
    if not isinstance(entry, dict):
        raise ValueError("build entry must be an object")
    platform = entry.get("platform")
    channel = entry.get("channel")
    version = entry.get("version")
    build = entry.get("build")
    runtime = entry.get("runtime")
    commit = entry.get("commit")
    created = normalize_timestamp(entry.get("created"))
    if platform not in PLATFORMS:
        raise ValueError(f"invalid platform: {platform!r}")
    if channel not in CHANNELS:
        raise ValueError(f"invalid channel: {channel!r}")
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        raise ValueError(f"invalid version: {version!r}")
    if not isinstance(build, int) or isinstance(build, bool) or not 0 < build < 2**31:
        raise ValueError(f"invalid build number: {build!r}")
    if not isinstance(runtime, str) or not RUNTIME_RE.fullmatch(runtime) or not runtime.startswith(version + "-"):
        raise ValueError(f"invalid runtime {runtime!r} for version {version!r}")
    if not isinstance(commit, str) or not COMMIT_RE.fullmatch(commit):
        raise ValueError(f"invalid commit hash: {commit!r}")
    normalized = {
        "platform": platform,
        "channel": channel,
        "version": version,
        "build": build,
        "runtime": runtime,
        "commit": commit,
        "created": created,
    }
    track = entry.get("track")
    if track is not None:
        if not isinstance(track, str) or not track:
            raise ValueError(f"invalid track: {track!r}")
        normalized["track"] = track
    run_url = entry.get("runUrl")
    if run_url is not None:
        if not isinstance(run_url, str) or not run_url.startswith("https://"):
            raise ValueError(f"invalid runUrl: {run_url!r}")
        normalized["runUrl"] = run_url
    return normalized


def load_ledger(path):
    target = Path(path)
    if not target.exists():
        return {"schema": SCHEMA, "builds": []}
    doc = json.loads(target.read_text(encoding="utf-8"))
    if not isinstance(doc, dict) or doc.get("schema") != SCHEMA or not isinstance(doc.get("builds"), list):
        raise ValueError(f"{target}: expected schema {SCHEMA} with a builds list")
    return {"schema": SCHEMA, "builds": [validate_entry(item) for item in doc["builds"]]}


def save_ledger(path, ledger):
    builds = sorted(ledger["builds"], key=lambda item: (item["created"], item["build"]), reverse=True)
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"schema": SCHEMA, "builds": builds}, indent=2) + "\n", encoding="utf-8")


def append_entry(ledger, entry):
    normalized = validate_entry(entry)
    for existing in ledger["builds"]:
        if existing["platform"] == normalized["platform"] and existing["build"] == normalized["build"]:
            core = ("channel", "version", "runtime", "commit")
            if all(existing[k] == normalized[k] for k in core):
                return ledger
            raise ValueError(
                f"conflicting entry already exists for {normalized['platform']} build {normalized['build']}"
            )
    return {"schema": SCHEMA, "builds": [*ledger["builds"], normalized]}


def max_build(ledger, platform):
    if platform not in PLATFORMS:
        raise ValueError(f"invalid platform: {platform!r}")
    return max((item["build"] for item in ledger["builds"] if item["platform"] == platform), default=0)


def seed_from_eas(android_items, ios_items):
    entries = []
    for default_platform, items in (("android", android_items), ("ios", ios_items)):
        for raw in items:
            if not isinstance(raw, dict):
                continue
            if raw.get("isForIosSimulator"):
                continue
            distribution = raw.get("distribution")
            if distribution and str(distribution).upper() != "STORE":
                continue
            raw_platform = str(raw.get("platform") or default_platform).lower()
            raw_build = str(raw.get("appBuildVersion") or "")
            raw_version = raw.get("appVersion") or ""
            raw_runtime = raw.get("runtimeVersion") or (raw.get("runtime") or {}).get("version") or ""
            raw_commit = raw.get("gitCommitHash") or ""
            raw_created = raw.get("createdAt") or ""
            raw_channel = raw.get("channel") or (raw.get("updateChannel") or {}).get("name") or "production"
            if not (raw_build.isdigit() and raw_version and raw_runtime and raw_commit and raw_created):
                continue
            entries.append(validate_entry({
                "platform": raw_platform,
                "channel": raw_channel,
                "version": raw_version,
                "build": int(raw_build),
                "runtime": raw_runtime,
                "commit": raw_commit,
                "created": raw_created,
            }))
    ledger = {"schema": SCHEMA, "builds": []}
    for entry in sorted(entries, key=lambda item: (item["created"], item["build"]), reverse=True):
        key = (entry["platform"], entry["build"])
        if not any((b["platform"], b["build"]) == key for b in ledger["builds"]):
            ledger["builds"].append(entry)
    return ledger


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_append = sub.add_parser("append")
    p_append.add_argument("--ledger", required=True)
    p_append.add_argument("--platform", required=True, choices=PLATFORMS)
    p_append.add_argument("--channel", required=True, choices=CHANNELS)
    p_append.add_argument("--version", required=True)
    p_append.add_argument("--build", required=True, type=int)
    p_append.add_argument("--runtime", required=True)
    p_append.add_argument("--commit", required=True)
    p_append.add_argument("--created", required=True)
    p_append.add_argument("--track")
    p_append.add_argument("--run-url")

    p_max = sub.add_parser("max-build")
    p_max.add_argument("--ledger", required=True)
    p_max.add_argument("--platform", required=True, choices=PLATFORMS)

    p_seed = sub.add_parser("seed-from-eas")
    p_seed.add_argument("--android-json")
    p_seed.add_argument("--ios-json")
    p_seed.add_argument("--output", required=True)

    p_meta = sub.add_parser("write-metadata")
    p_meta.add_argument("--output", required=True)
    p_meta.add_argument("--version", required=True)
    p_meta.add_argument("--build", required=True, type=int)
    p_meta.add_argument("--commit", required=True)
    p_meta.add_argument("--created", required=True)
    p_meta.add_argument("--android-runtime", required=True)
    p_meta.add_argument("--ios-runtime", required=True)
    p_meta.add_argument("--track", default="alpha")
    p_meta.add_argument("--run-url")

    args = parser.parse_args(argv)
    try:
        if args.cmd == "append":
            ledger = load_ledger(args.ledger)
            entry = {
                "platform": args.platform,
                "channel": args.channel,
                "version": args.version,
                "build": args.build,
                "runtime": args.runtime,
                "commit": args.commit,
                "created": args.created,
                **({"track": args.track} if args.track else {}),
                **({"runUrl": args.run_url} if args.run_url else {}),
            }
            save_ledger(args.ledger, append_entry(ledger, entry))
        elif args.cmd == "max-build":
            print(max_build(load_ledger(args.ledger), args.platform))
        elif args.cmd == "seed-from-eas":
            android_items = json.loads(Path(args.android_json).read_text(encoding="utf-8")) if args.android_json else []
            ios_items = json.loads(Path(args.ios_json).read_text(encoding="utf-8")) if args.ios_json else []
            save_ledger(args.output, seed_from_eas(android_items, ios_items))
        elif args.cmd == "write-metadata":
            created = normalize_timestamp(args.created)
            android = validate_entry({
                "platform": "android", "channel": "production", "version": args.version,
                "build": args.build, "runtime": args.android_runtime, "commit": args.commit,
                "created": created, "track": args.track,
                **({"runUrl": args.run_url} if args.run_url else {}),
            })
            ios = validate_entry({
                "platform": "ios", "channel": "production", "version": args.version,
                "build": args.build, "runtime": args.ios_runtime, "commit": args.commit,
                "created": created, **({"runUrl": args.run_url} if args.run_url else {}),
            })
            meta = {
                "schema": SCHEMA,
                "version": args.version,
                "build": args.build,
                "commit": args.commit,
                "created": created,
                "android": {"runtime": android["runtime"], "track": args.track},
                "ios": {"runtime": ios["runtime"], "distribution": "testflight"},
                **({"runUrl": args.run_url} if args.run_url else {}),
            }
            out = Path(args.output)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    except ValueError as err:
        print(f"record-build: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
