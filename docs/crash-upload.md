<!-- SPDX-License-Identifier: MPL-2.0 -->
# Car crash report upload (phone side)

When the phone connects to a paired car for an action (opening the app with *Connect to the car*, reading applications, pairing, installing, uninstalling, or opening Crash reports), it quietly checks for new crash reports on the car and queues scrubbed copies to upload once the phone has Internet.

## What is collected

- Reports for **every application with a valid ID**, including NBT Manager, community and noncatalog applications, are eligible. Debug and kit builds retain their separate test/production restrictions.
- Reports are read via `POST /v1/crashes` and `POST /v1/crashes/read` (up to 8 new reports per session; older managers that return 404/400 are skipped silently).
- Each report is tracked by a seen key per car so the same report is not read again.

## Scrubbing and limits

Before anything is written to disk (`src/crash/scrub.ts`, `src/crash/rules.json`):

- Header keys are allowlisted (`Application`, `Version`, `Sequence`, `Report`, `Time`, `Started`, `Process`, `Ran`, `Ended`, `NBT Manager`) and `Scrubbed: <version> (phone app <appVersion>)` is appended.
- Revision 2 recognizes full and compressed IPv4/IPv6 addresses, including mapped forms and zone IDs. Known identifiers, secrets, names, and user paths are removed.
- Only known diagnostic lines are retained: section headings, normalized stages, signal/register records and validated fault frames. Unknown or ambiguous text is replaced with a fixed omission marker, including multiword phone/device names. The server independently enforces this same body format and revision.
- Reports over 48 KiB lose the middle of their output while preserving the start, fault frames at the end, and trailing supported fault lines. Reports still failing validation are discarded.
- Existing revision-1 queued payloads are deleted on migration. They are never sent by the fixed uploader.

## Outbox and upload

- Queued under `crash-outbox/<sha256>.txt` in app storage, capped at **20 files**, **1 MiB**, and **14 days**.
- Uploads run only over the phone's Internet connection (never while holding a car Wi-Fi connection): on app launch, when returning to the foreground, and after leaving the car's Wi-Fi.
- The endpoint URL comes from `crashIntake` in the online catalog (`https://<host>.functions.fnc.fr-par.scw.cloud`), with no hardcoded upload URL. Requests carry no cookies or installation identifier.
- Pacing and responses:
  - At most **10 HTTP attempts per UTC day**, including failures, refusals, timeouts and cancellations. Each attempt is reserved on disk before the request; a failed reservation prevents sending.
  - `200`/`201`: removed from outbox.
  - Other `4xx`: dropped permanently (never retried).
  - `429` or `5xx` or network error: retried with exponential back-off (1 h to 24 h).
  - `410`: stops uploads for 30 days and empties the outbox.
- Nothing is collected or sent before the crash disclosure has been displayed and acknowledged, on both fresh and existing installations. Its saved revision is independent of the general "What's new" list, and kit or debug builds do not send production reports.

## Opt-out

**More › Settings › Send crash reports from the car** is on by default. Turning it off revokes in-flight collection, aborts active uploads and deletes the outbox. Old operations remain revoked after re-enabling. Bytes already transmitted cannot be recalled. A fixed storage error is shown if the setting or cleanup could not be saved.

## Recovery

Queue metadata is replaced through a temporary file. Recovery reconciles actual files and sizes, removes orphan/expired/unsupported payloads, and refuses work if bounds cannot be restored. The attempt budget and 410 pause are kept outside the queue, so cleanup, index corruption and privacy migration cannot reset pacing. Corrupt pacing metadata exhausts the current day's budget conservatively.
