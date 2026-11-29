<!-- SPDX-License-Identifier: MPL-2.0 -->
# Car crash report upload (phone side)

When the phone connects to a paired car for an action (opening the app with *Connect to the car*, reading applications, pairing, installing, uninstalling, or opening Crash reports), it quietly checks for new crash reports on the car and queues scrubbed copies to upload once the phone has Internet.

## What is collected

- Only reports for **NBT Manager** and **applications in the NBTFoundry catalog** (`catalog.json`) are collected. Sideloaded and development applications are skipped.
- Reports are read via `POST /v1/crashes` and `POST /v1/crashes/read` (up to 8 new reports per session; older managers that return 404/400 are skipped silently).
- Each report is tracked by a seen key per car so the same report is not read again.

## Scrubbing and limits

Before anything is written to disk (`src/crash/scrub.ts`, `src/crash/rules.json`):

- Header keys are allowlisted (`Application`, `Version`, `Sequence`, `Report`, `Time`, `Started`, `Process`, `Ran`, `Ended`, `NBT Manager`) and `Scrubbed: <version> (phone app <appVersion>)` is appended.
- MAC/Bluetooth addresses, IPv4/IPv6 addresses, VINs, email addresses, secret/name fields (`ssid`, `psk`, `pass*`, `key`, `token`, `name`, `device`, `phone`, `serial`, `owner`, `user`), user file paths under `/fs/usb*/`, `files/*/`, `saves/`, `states/`, hex/base64 blobs (32+ chars, excluding `0x` addresses), and control characters are scrubbed.
- Reports larger than 48 KiB after scrubbing have the middle of their output removed (`[... truncated ...]`), preserving the start, the crash frame at the end, and the trailing system fault lines.
- Reports that still fail validation (including residual MAC, IP, or VIN patterns) are discarded.

## Outbox and upload

- Queued under `crash-outbox/<sha256>.txt` in app storage, capped at **20 files**, **1 MiB**, and **14 days**.
- Uploads run only over the phone's Internet connection (never while holding a car Wi-Fi connection): on app launch, when returning to the foreground, and after leaving the car's Wi-Fi.
- The endpoint URL comes from `crashIntake` in the online catalog (`https://<host>.functions.fnc.fr-par.scw.cloud`), with no hardcoded upload URL. Requests carry no cookies or installation identifier.
- Pacing and responses:
  - At most **10 uploads per UTC day**.
  - `200`/`201`: removed from outbox.
  - Other `4xx`: dropped permanently (never retried).
  - `429` or `5xx` or network error: retried with exponential back-off (1 h to 24 h).
  - `410`: stops uploads for 30 days and empties the outbox.
- Nothing is collected or sent before the user has seen the "What's new" notice (`WHATS_NEW_ID`), and kit or debug builds do not send production reports.

## Opt-out

**More › Settings › Send crash reports from the car** is on by default. Turning it off stops reading crash reports for upload and deletes the outbox immediately.
