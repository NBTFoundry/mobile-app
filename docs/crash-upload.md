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
- `Car tag` tells one car's reports apart from others', with nothing about the car: `car-` and 16 hex digits of a hash of the manager's random `Car ID` (the id itself is never sent), or, from a manager without one, `phone-` and a hash of a random key kept in the outbox and the phone's random id for that paired car (a new key once reports are turned off). A car paired with two phones shows as two cars until its manager names a `Car ID`.
- Revision 3 (`rules.json` `version`; the phone and the intake accept revisions 2 and 3, never 1). IPv4/IPv6 addresses in full, compressed, mapped and zoned forms are recognized; known identifiers, secrets, names and user paths are removed.
- Only lines in the car's own diagnostic formats are kept (`diagnosticPatterns`, written from real car output):
  - `[app] stage: <stage>` and `[app] FATAL sig=… code=… addr=… pc=… lr=… sp=… stage=<stage>` (also `[app:service]`);
  - `[app] pc|lr in <object>+0x… (<symbol>+0x…)`, where the object is a system library or NBT Manager's install (`…/opt/nbt-manager/apps/<app>/…`, a guest's `data/<app>/.nbt-payload-N`), never USB or user files;
  - the host's `--- <date> <time>` notes from a fixed list (started, ended, stopped, install check, service restart, pause);
  - the system log's `run fault pid …` (dumper) and `Process … terminated SIG…` (process manager) lines, programs only under system or NBT Manager roots;
  - the GUI crash record.
- Stage names are fixed strings in the applications' code (letters, digits, `_.()-`, up to four words). Everything else, including apps' free-form output, becomes one fixed omission marker. The server enforces the same body formats.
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

Queue metadata is replaced through a temporary file. Recovery reconciles actual files and sizes, removes orphan/expired/unsupported payloads, and refuses work if bounds cannot be restored. The attempt budget and 410 pause are kept outside the queue, so cleanup, index corruption and privacy migration cannot reset pacing. Corrupt pacing metadata exhausts the current day's budget conservatively and keeps a 410 pause from the queue index's copy.
