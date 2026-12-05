---
name: phone-build
description: Build, test and run the NBT Manager phone app, including native modules, emulator checks, Google Play bundles and TestFlight submissions. Use for phone build, test and release tasks.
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
- CI (`.github/workflows/ci.yml`) runs the first two lines and the bundle check on every
  push to `main` or `ios` and every pull request, forks included, plus an unsigned iOS
  simulator build (macOS runner) when `platforms` names iOS. The contract test stays local.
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
  the website's slides (`../NBTFoundry.github.io/tools/phone_car.py`).

## Store builds (EAS)

Use `yarn play` for requested Play builds: EAS submits the finished bundle to
closed testing automatically (track `alpha`; the service account key is in EAS's
credentials, Submissions slot). `yarn play:closed` is the compatible explicit
closed-testing command. Use a build-only command when the user explicitly asks
for a build without submission. Google reviews each closed release.
Play refuses a version code twice: a build goes to one track,
Play Console's Promote release moves it to another. `npx eas-cli build -p android --profile
preview --non-interactive --no-wait` gives an APK with an install link. Then
`npx eas-cli build:list` or the build page for status and logs; a build alone
goes up with `npx eas-cli submit -p android --profile production --id <build>
--non-interactive`. Commit first: EAS builds the committed tree. A failing
`eas/build-core.sh` shows in the "Run post-install hook" step. `eas/pins.env`
moves when the installer core changed (its commit). A new NBT Manager release
needs nothing here: no pin, build or update, since the app downloads the
catalog's release and the core checks it against `eas/manager-public.pem`.
Testers and production are the user's, in Play Console.
`yarn testflight` builds and submits iOS using the production profile. Follow
each platform's submission to success separately from its build; an accepted
upload can still be processing or under store review. Report those states
accurately and preserve the requested Play track.

If EAS cannot start builds during a confirmed service incident, use the local
Android production build with the same remote credentials and version source
instead of repeatedly consuming version codes:

```sh
ANDROID_HOME=… npx eas-cli build --platform android --profile production \
  --local --output /tmp/nbt-manager.aab --non-interactive
npx eas-cli submit --platform android --profile closed \
  --path /tmp/nbt-manager.aab --non-interactive --no-wait
```

The example preserves closed testing; choose the submit profile requested for
the task. Check the signed AAB's native version code (the Expo app-config value
can differ with remote versioning), production runtime and installer core before
submission. Local iOS builds require macOS; retain a working cloud build when
Android alone needs this fallback. If neither route is available, report the
block and the build/submission ids already created.

Phones from 0.6.4 ask Google Play itself (In-App Updates) and offer a new
build as soon as Play serves it to them. The catalog lists it by itself too, for
older builds (`phone`, from Google Play and Expo, 3 hours after Play first shows
it: `docs/updates.md`, "New store builds"). Nothing to do, unless its Pages run
logs "Google Play not read".

## Updates between store builds

`yarn ota "What changed"` (channel `production`; `preview` as a second
argument; `--platform android|ios|all`; `--dry-run`) publishes the committed **JavaScript only** (including
`src/installer/networkPolicy.ts` and the installer wizard UI) to the two newest
store builds of each platform: clean tree, checks, then `eas update` per build, the older one
with its own native side put back for the upload (`docs/updates.md`). It ends
with what each build got. Changes to the **Rust installer core** (`eas/pins.env`
/ `libnbt_installer.so`) or Kotlin/Swift native modules (`modules/*/android`,
`modules/*/ios`) are native, give another runtime version, and require a store
build (`yarn play:closed`), not `yarn ota`. Only when the user asks, like a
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
