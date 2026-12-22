---
name: phone-build
description: Build, test and run the NBT Manager phone app, including native modules, emulator checks, and GitHub Actions Google Play / TestFlight store releases. Use for phone build, test and release tasks.
---
<!-- SPDX-License-Identifier: MPL-2.0 -->
# Building and running the phone app

`ANDROID_HOME` is often unset in a fresh shell: take it from the workspace
`CLAUDE.md` ("Values the skills ask for") and export it in the same command
as Gradle or a script that needs it. Yarn 4: `yarn <script>`, never `yarn -s`.

## Checks, in this order

```sh
yarn typecheck && yarn lint && yarn test          # seconds; lint warnings in tests/i18n.test.ts are known
ANDROID_HOME=… ./android/gradlew -p android -q \
  :car-link:testDebugUnitTest :device-key:testDebugUnitTest :car-install:testDebugUnitTest assembleDebug   # minutes: run in the background
yarn test:contract                                # protocol against the manager's host worker (../manager build)
```

- `android/` is generated (`yarn prebuild`) and `modules/car-install/android/generated/`
  by `yarn installer-core` (Rust, `../installer`); rerun them after a config
  plugin, permission or installer change, not for JavaScript.
- No Android SDK at hand, or only the JavaScript changed: `yarn expo export
  --platform android --output-dir <scratchpad>/export` proves the bundle builds.
- CI (`.github/workflows/ci.yml`) always runs `JavaScript` (`typecheck`, `lint`, `test`,
  `test:release`, `expo export`) on every push to `main`, `ios`, or
  `downloadable-installer-core` and every pull request, forks included. `Platforms`
  (`scripts/ci-platforms.py`) gates `Android` and `iOS` (`xcode-27`) so native jobs only run
  when their native or config inputs change (or on `workflow_dispatch`), and automatically
  skips both native jobs on version-only release bumps. The contract test stays local.
- Report phone, car and release-signing checks separately (`AGENTS.md`): Jest
  and the debug APK are not a car test.

## Running it

- Emulator: `yarn emulator` (AVD from `$NBT_AVD`, else the first), then `yarn
  android` installs the dev client; `yarn start` serves Metro on 8082. In T3,
  drive the emulator through the Device panel (`device_list`, `device_open`);
  it needs the SDK's command-line tools, and when they are missing say so
  instead of driving it with `adb`.
- An x86_64 AVD (the usual one) needs an x86_64 build: `NBT_INSTALLER_ABIS="arm64-v8a
  x86_64" yarn installer-core`, then `assembleDebug -PreactNativeArchitectures=x86_64`.
  Then install the APK, `yarn expo start --dev-client --port 8082 --localhost`
  in the background, `adb reverse tcp:8082 tcp:8082`, and enter
  `http://localhost:8082` in the dev launcher.
- Desk car: `yarn desk` (the manager's host worker, `make test` in
  `../manager` first); the emulator reaches it at `10.0.2.2`; commands in its
  terminal: `PHONE OPEN`, `confirm`, `approve`, `pack <app> <version> <sequence>`.
- README screenshots: `python3 scripts/capture_screens.py` (emulator plus desk car;
  it reads the screen with `uiautomator`, which the Device panel's helper holds:
  close the device there first). `--themes <folder>` adds the Apps tab in each theme, for
  the website's slides (`../NBTFoundry.github.io/tools/phone_car.py`). In T3, take the
  captures through the Device panel instead (`agent-device screenshot`, `record`; Metro with
  `EXPO_PUBLIC_NBT_CAPTURE=1`) and frame them with `--frame <folder>`: the names are in the
  script's docstring, shared with `scripts/store_screens.py` (store sets) and
  `scripts/store_art.py` (App Store art, Play's feature graphic).

## Store builds (GitHub Actions)

Store builds run via `.github/workflows/release.yml` on a signed `vMAJOR.MINOR.PATCH`
tag matching `package.json` and `app.config.ts` version (`release-version` skill) with
`release/notes/X.Y.Z.md` committed (`release-notes` skill). Use `yarn store-release` to
automate release prep and checks:

- `yarn store-release bump [patch|minor|major|X.Y.Z]`: defaults to `patch`, verifies
  `X*1000000+Y*1000+Z > store-builds/builds.json`, updates `package.json` and `app.config.ts`,
  prints commits since the last store build, and scaffolds `release/notes/X.Y.Z.md` if missing.
  Do not add `[skip ci]` to the commit message (native CI already skips version-only bumps,
  and `[skip ci]` prevents `push: tags: v*` from triggering `release.yml`).
- `yarn store-release preflight [X.Y.Z]`: verifies version lockstep, completed release notes,
  `android-play-upload-cert.sha256` (+ `.license`), clean tree, no `[skip ci]` in `HEAD`,
  monotonic sequence, unused tag, GitHub `release` secrets (warns if optional `catalog` secrets
  are unset), and full checks/tests.
- `yarn store-release tag [X.Y.Z] [--push]`: runs `preflight` first, creates signed tag
  `vX.Y.Z` on pass, and pushes to `origin` when `--push` is set.
- `yarn store-release dry-run [--platform android|ios|both]`: dispatches `release.yml`,
  watches completion, checks job outcomes, and verifies downloaded unsigned artifacts in a
  temporary directory. Manual `workflow_dispatch` defaults to `platform=android` so test runs
  avoid scarce macOS runners unless requested.

- Build numbers are monotonic `X*1000000 + Y*1000 + Z` (`NBT_VERSION_CODE` on Android,
  `NBT_IOS_BUILD_NUMBER` on iOS), verified above `store-builds/builds.json`.
- `meta` runs JS checks and `yarn test:release`; `build-android` (`ubuntu-24.04`) builds the
  Rust installer core (`eas/pins.env`, `eas/manager-public.pem`, no manager release) and
  produces the unsigned `.aab` with no secrets. `build-ios` (`xcode-27`) only runs on
  `workflow_dispatch` dry runs and uses `.github/actions/build-ios-archive` to upload an
  unsigned `.xcarchive`.
- On `v*` tags after maintainer approval on the protected `release` environment:
  - `sign-submit-android` signs the `.aab` with the Play upload keystore (checked against
    `android-play-upload-cert.sha256`), submits `.aab` + `mapping.txt` to Play track `alpha`
    (`scripts/submit-play.py`), runs `scripts/upload-embedded-ota.sh`, then fetches Play's universal
    APK (Play's app-signing key, checked against `android-play-signing-cert.sha256`,
    `scripts/play-apk.py`; not fatal).
  - `sign-submit-ios` prepares the iOS project with `.github/actions/build-ios-archive`
    (`skip-archive: "true"`), imports the distribution `.p12` and provisioning profile into a
    temporary keychain, patches only the `NBTManager` `Release` target for manual signing
    (`scripts/ios-configure-signing.js`), archives and exports via `scripts/ios-export-upload.sh`,
    uploads `.ipa` to TestFlight with `xcrun altool`, and runs `scripts/upload-embedded-ota.sh`
    on a single `xcode-27` runner.
- `publish` creates GitHub release `vX.Y.Z` (`build-metadata.json`, no public `.aab`/`.ipa`),
  appends both entries to `store-builds/builds.json` (`scripts/record-build.py`) and attaches
  Play's APK for phones without Google Play (`nbt-manager-X.Y.Z.apk`, `nbt-manager.apk`, `.sha256`
  each, a notes line: `scripts/attach-apk.sh`; missing: README, "Store releases");
  `catalog` optionally starts `NBTFoundry.github.io`'s rebuild.
- `eas/pins.env` moves when the installer core changes (its commit). A new NBT Manager
  release needs nothing here: no pin, build or update, since the app downloads the catalog's
  release and the core checks it against `eas/manager-public.pem`.

Phones from 0.6.4 ask Google Play itself (In-App Updates) and offer a new
build as soon as Play serves it to them. The catalog lists it by itself too, for
older builds (`phone`, from Google Play and `store-builds/builds.json`, 3 hours after Play first
shows it: `docs/updates.md`, "New store builds"). Nothing to do, unless its Pages run
logs "Google Play not read".

## Updates between store builds

`yarn ota "What changed"` (channel `production`; `preview` as a second
argument; `--platform android|ios|all`; `--builds-file <path>`; `--dry-run`) reads
`store-builds/builds.json` and publishes the committed **JavaScript only** (including
`src/installer/networkPolicy.ts` and the installer wizard UI) to the two newest
store builds of each platform: clean tree, checks, then `eas update` per build, the older one
with its own native side put back for the upload (`docs/updates.md`). It ends
with what each build got. Changes to the **Rust installer core** (`eas/pins.env`
/ `libnbt_installer.so`) or Kotlin/Swift native modules (`modules/*/android`,
`modules/*/ios`) are native, give another runtime version, and require a `vX.Y.Z` store
release, not `yarn ota`. Only when the user asks, like a
store build. Phones check on open and on returning to the foreground an hour or
more after the last check (`followAppUpdates`), download updates in the
background, and start them on the next open or when Restart is tapped (plus
manual check under More › About; `docs/updates.md`).
Diagnostics: the Expo dashboard's Observe tab, `npx eas-cli observe:metrics-summary`.

## Release APK

Only when the user asks, or through the manager's `manager-kit` skill (it
builds the kit's APK): `NBT_ANDROID_KEYSTORE_PASSWORD=… scripts/build-release.sh
<version-code>`. The keystore lives outside the repository (README, "Release
signing"); never print its password, never commit an APK.
