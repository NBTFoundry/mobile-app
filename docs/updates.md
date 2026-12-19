<!-- SPDX-License-Identifier: MPL-2.0 -->
# Updates between store builds, and analytics

## App updates (expo-updates)

A store build carries its JavaScript. An update replaces that JavaScript (screens,
texts, logic) without a new store build; it cannot change the native side.

The installer's Android network selection order and fallback interface names
come from `src/installer/networkPolicy.ts` and can change with an app update.
The installed Android module reads tethering status, acquires the selected
network and runs the installer core.

| What | Where |
| --- | --- |
| Which builds an update reaches | `plugins/runtimeVersion.js`: the app version and a hash of the native side (native dependencies, `modules/*/android`, `plugins/`, `assets/`, `app.config.ts`, the installer core's pins, which name no manager release); iOS has its own, with `modules/*/ios` instead |
| Channels | `app.config.ts` (`updates.requestHeaders["expo-channel-name"]`): `production` (Play and TestFlight builds), `preview` (preview builds) |
| When a phone looks | By itself, with no switch: when the app opens, and when it comes back to the front an hour or more after the last look (`followAppUpdates`, from JavaScript: `checkAutomatically` stays `NEVER`). Also More › About › Check for an app update, and with Apps › Check for new versions |
| What it does | Downloads the update in the background, then says so in a bar over the tabs (`UpdateBar`) and with a dot on More |
| When it starts | The next time the app opens, or at once with Restart in the bar or in About |
| Kit and debug builds | No updates (`NBT_UPDATES=0` in `scripts/build-release.sh`): they run the code they were built from |

Publishing, from a clean commit on `main`:

```sh
yarn ota "What changed"            # channel production, Android and iOS
yarn ota "What changed" preview
yarn ota "What changed" --platform ios
yarn ota "What changed" --dry-run  # what it would do, nothing published
```

- It reads `store-builds/builds.json` (`NBTFoundry/mobile-app` rolling release) and goes to the two newest store builds (`updates.builds` in `package.json`) of each target
  platform (Android and iOS by default; `--platform android|ios|all`), as a list at the end
  says. A build on this commit's runtime takes it as it is.
- The older build takes this commit's JavaScript with its own native side, put back in the
  tree for the upload (`scripts/publishUpdate.js` checks it gives that build's runtime). It is
  skipped when its native libraries differ (`dependencies`, `expo`) or its app version is below
  `updates.oldestBuild`.
- JavaScript that needs native code the older build lacks checks for it (the installer's
  coding panel waits for the core's coding event), or raises `updates.oldestBuild` to the build
  that brings it. The script prints the native changes since the older build.
- A build whose JavaScript has not changed since its last update is left alone.
- A native change: no build on this commit's runtime yet, the script says so; it takes a store
  build (tag `vX.Y.Z` for `.github/workflows/release.yml`). Builds older than the two take the store bar.
- An update that fails to start is dropped by the phone, which goes back to the one before.
- Updates are served by Expo over HTTPS and are not signed with a key of ours.
- Each check sends Expo the runtime, the channel and a random id of the installation
  (`EAS-Client-ID`); the privacy page says so.

## New store builds

An update cannot reach a build on another runtime: such phones need the store. A phone from
the store shows a bar over the tabs when there is a newer build for it: Update (Google Play's
own update screen, or the app's store page when Play would not install it from there, or on a
phone without the Play Store app the build's GitHub release with Google Play's own APK) or
Dismiss (hidden until a newer build, `storeDismissed` in the preferences). Debug and kit
builds never show it; that APK does, as it is the store build. Two sources, the newer build
wins (`storeOffer`):

- Google Play itself (`modules/play-update`, Play's In-App Updates, store builds from 0.7.0):
  asked on the phone when the app opens and comes back to the front, at most once per minute.
  A foreground check due during that minute runs when the minute ends if the app stays in front.
  Play knows the phone's testing track and whether a build passed review.
- The catalog, for builds before the module and when Play cannot answer: `phone` in
  NBTFoundry.github.io's `catalog.json` (version, version code and runtime). Android compares the
  catalog's version code with the installed version code, including builds that share a
  runtime. The catalog's Pages run lists a new build by
  itself: the newest on the widest Play track that serves one, mapped via `store-builds/builds.json`,
  3 hours after it first sees it (it may still be in review: Play's API does not say).
  Meanwhile it is in the catalog's `phoneNext` with the time it was first seen, and the phone
  offers it itself once the 3 hours have passed (`newestStoreBuild`), since GitHub can skip the
  scheduled Pages runs for hours. `phone` in `apps.json` only matters when Play cannot be read;
  by hand (below).

On iOS the catalog's `ios` names the newest build TestFlight gives external testers (App Store
Connect: Beta App Review passed, so no hold). An iPhone on another runtime, not on a newer
version, shows the bar with TestFlight's text; Update opens the public TestFlight link
(`TESTFLIGHT_URL`), where TestFlight shows its own Update button. iPhones get it from build
0.7.0 on.

The runtime of a build, by hand:

```sh
node -p "require('./plugins/runtimeVersion').runtimeVersion('.')"          # at the build's commit
node -p "require('./plugins/runtimeVersion').runtimeVersion('.', 'ios')"   # an iPhone build's
```

## Analytics (Expo Observe)

Start-up times, unhandled errors and crashes, sent to Expo with the same installation id.

- On from the first launch (`consent: 'granted'`, `app.config.ts`); More › Settings ›
  Analytics turns them off (`src/store/diagnostics.ts`), which also deletes what was not
  sent. "What's new" and the privacy page say so.
- Nothing about the car, packages or files is logged: no custom events, no network traces.
- Read them in the Expo dashboard's Observe tab, or `npx eas-cli observe:metrics-summary`.
- The app's own texts never name Expo: users see "updates" and "analytics".
- Source maps for `yarn ota` go up with `--upload-source-maps`; store builds register their
  embedded bundles with `eas update:embedded:upload` for bsdiff OTA patches and archive native
  source maps and symbols on GitHub Actions (plus Play `mapping.txt` and Apple `.dSYM`s).

## Usage insights (expo-insights)

One cold-launch `APP_LAUNCH` ping (`eas_client_id`, project id, app version, platform, and
OS version), sent natively to Expo (`https://i.expo.dev/v1/c/<projectId>`) once per cold
start with no consent switch.

- Autolinked via `expo-insights` (no JS import or config plugin needed; reads `extra.eas.projectId`).
- Read in the Expo dashboard's Insights tab.
- Documented alongside update checks in `site/privacy.html`, `store/listing.md`, and
  `store/app-store.md`.
