<!-- SPDX-License-Identifier: MPL-2.0 -->
# Bug reports (phone side)

More › Help › **Report a problem** (`ReportScreen`) sends what a person writes, with what they attach, to the developers' intake: the crash reports' own (`crashIntake` in the catalog, private repository `NBTFoundry/crash-intake`, routes `POST /v1/bug/…`). Nothing is read or sent before Add or Send is tapped.

A report about a community application (another developer's, `store/appMaker.ts`) shows a note under About: its developer fixes its problems, with *Report to* that developer (its repository's issues on GitHub). Sending here stays possible.

## What a report holds

| Part | From | Limit |
| --- | --- | --- |
| The report: headers and the description | `compose.ts` | 4000 characters, 16 KiB |
| Logs from the car: NBT Manager's, iDrive's, the application's, the newest crash report | `collect.ts`, one car action | 256 KiB each, the newest lines |
| This app's activity since it was opened, without the car's name; why iOS could not join the car's Wi-Fi (its error's number) | `phoneLog.ts` | same |
| Up to 3 pictures (PNG, JPEG, WebP, HEIC, AVIF, told by their first bytes) | the file picker | 3 MiB each |

- **Headers:** `Report` (the id), `Phone app`, `System`, `Device`, `Language`, `About`, `NBT Manager`, `Head unit` (when known, from the installer for installation reports or the selected car otherwise), `Link`, `Contact` (optional, one line), `Files`, `Masked`. Rules and limits: the `bug` object of `src/crash/rules.json`, shared with the intake; `checkReport` mirrors the intake's check.
- **Masking** (`rules.ts`), before anything is kept: logs go through every crash scrub pattern (IP and MAC addresses, VINs, Wi-Fi names and keys, names, serial numbers, user file names, long keys), not the crash reports' line allowlist. The description loses only addresses and VINs. The intake masks addresses and VINs again. Pictures and the contact are sent as they are.
- **Vectors:** `src/crash/vectors/bug/` (a report, a log before and after). `tests/bugReport.test.ts` and crash-intake's `TestBugSharedVectors` read the same files; `UPDATE_VECTORS=1 yarn jest tests/bugReport.test.ts` rewrites what the phone makes.

## Queue and sending

On a 422 response to the report, the phone retries once without the optional head unit header for older servers. Attachments already sent stay sent.

- `queue.ts`: parts under `bug-reports/` in app storage, at most 3 reports for 14 days, everything checked when read; the last 5 sent codes are kept.
- `send.ts`: parts in order, the report last (it files the issue). `201`: next part; `429`, `5xx`, no network: kept, tried again when the app opens, comes back or leaves the car; `410`: kept, reports are off; another `4xx` on a log or picture: that part is left out; on the report: given up.
- The sender gets a code, `BR-` and the id's first 8 digits, to quote on Discord or GitHub.
- Development builds send with `?test=1`: stored under `test/`, no issue. `crash-test-intake.json` (crash-upload.md) points them at another intake.
- Privacy page: <https://nbtfoundry.github.io/privacy.html#reports>.
