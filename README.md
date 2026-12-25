<!-- SPDX-License-Identifier: MPL-2.0 -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="NBTFoundry" height="44">
  </picture>
</p>

<h1 align="center">
  <img src="assets/icon.png" alt="" width="72"><br>
  NBT Manager for Android and iPhone
</h1>

> **Warning: installing or modifying this software can brick your head unit. Recovery may require professional service or replacement, at your expense. Provided AS IS; use at your own risk, subject to applicable law.** [Read the risk and liability disclaimer](DISCLAIMER.md).

<p align="center">
  <b>Your car's applications, from your phone.</b><br>
  Pair once, then install, update and configure; the driver approves on the car.
</p>

<p align="center">
  <a href="https://play.google.com/store/apps/details?id=org.nbtfoundry.manager"><img src="https://img.shields.io/badge/Google_Play-Beta-1d5fa8?style=for-the-badge&logo=googleplay&logoColor=white" alt="Google Play (beta)" height="28"></a>
  <a href="https://testflight.apple.com/join/qFBAC9W4"><img src="https://img.shields.io/badge/TestFlight-Beta-1d5fa8?style=for-the-badge&logo=apple&logoColor=white" alt="TestFlight (beta)" height="28"></a><br>
  <sub>In testing, open to anyone: <a href="https://nbtfoundry.github.io/beta.html">how to join</a></sub><br>
  <sub>No Google Play: <a href="https://github.com/NBTFoundry/mobile-app/releases/latest/download/nbt-manager.apk">nbt-manager.apk</a>, Google Play's own build and signature (checksum on the <a href="https://github.com/NBTFoundry/mobile-app/releases/latest">release</a>)</sub>
</p>

<p align="center">
  <img src="docs/assets/mobile-apps.png" width="600"
       alt="The Apps tab in light and dark: updates first, then the applications on the car, then more to get">
</p>

The phone side of NBT Manager. Pair once per car, then install, update and
uninstall applications on the car's head unit, change their settings and send
them files (an application that takes files, such as games for an emulator) from
the phone. Every install and uninstall is confirmed by the driver on the car;
the phone never approves anything; files are data and go without a prompt, and
the phone asks before it deletes one. **Apps** lists every application once, with its
next step: download a signed release from the [NBTFoundry catalog](https://nbtfoundry.github.io),
install it, update it; picking a local file still works (More › Downloads). On a car
without NBT Manager, **Install NBT Manager on a car** installs it over a Wi-Fi ENET adapter, or the ENET cable on a USB Ethernet adapter with Ethernet tethering on.

Expo SDK 58, React Native 0.88, Android 10 and later, iOS 16.4 and later ([docs/ios.md](docs/ios.md)), application id
`org.nbtfoundry.manager`. In English, French, German, Italian, Spanish, Portuguese, Polish, Czech,
Russian, Chinese (Simplified and Traditional), Japanese and Korean, following the phone's language (English for any other); More › Language
chooses one ([docs/ui.md](docs/ui.md)). Small updates reach the app between store builds:
it downloads them by itself and starts them the next time it opens; analytics (start-up times, crashes) and scrubbed car crash reports can be turned off in More
([docs/updates.md](docs/updates.md), [docs/crash-upload.md](docs/crash-upload.md)). With HA Bridge on the car, More › Home Assistant
sends the car's values to your own Home Assistant while the app is open and linked to the car (on Android also in the background and while the phone is locked, if you turn that on), off until set up
([docs/home-assistant.md](docs/home-assistant.md)).

**Supported head units:** BMW NBT EVO (iDrive 6). The NBT (x86) and the EntryNav2
(Linux) are in beta testing. The phone offers each car only
its own unit's files ([docs/ui.md](docs/ui.md)).

Part of [NBTFoundry](https://github.com/NBTFoundry):
[manager](https://github.com/NBTFoundry/manager) (runs on the car) ·
[installer](https://github.com/NBTFoundry/installer) (desktop installer, shares its core) ·
[sdk](https://github.com/NBTFoundry/sdk) (application SDK) ·
[nf-doom](https://github.com/NBTFoundry/nf-doom) (example application)

Not affiliated with or endorsed by BMW AG or BlackBerry Limited. BMW, iDrive and
NBT are trademarks of BMW AG; QNX is a trademark of BlackBerry Limited; Android and Google Play
of Google LLC; iPhone, TestFlight and Apple of Apple Inc.

## USB phones

App Manager → Settings → Pairing → Add Phone → USB enables cable pairing.
Choose Pair via USB on the phone, unlock it, allow system USB access and answer
Yes on the car. Your cars → Manage → Connection switches a saved car between USB and Wi-Fi.
The first switch verifies the existing key on the new connection; both sets of
connection details, the car name and history are retained. USB cars use the
cable for every operation and never try Wi-Fi. Keep both apps open: Android keeps the
cable for two minutes in the background (saving a log through another app), iOS lets go at
once. The app opens the cable once per plugging in and handshakes again on that stream
for each new session (`UsbWire`). With a manager that grants it, 16 frames travel
before the first is answered (manager `docs/usb-phone-access.md`, Speed); an older
manager gets one at a time. App Manager
hands the cable over when an app that uses USB starts; after wired Android Auto,
unplug and replug the phone before using App Manager over USB again. A car that
stops answering fails the request after 5 seconds. Compatible new native store
builds are required. On iPhone (beta) the app must stay in the foreground: see
[iPhone over USB](../manager/docs/usb-phone-apple-access.md).
Run `yarn test:ios-usb` with Swift on macOS or Linux for native framing/HTTP checks.
With Manager’s host binaries built, `NBT_MANAGER_DIR=../manager yarn test:ios-usb`
also checks the Swift client against the real Manager API and local approvals.
See [Manager USB instructions](../manager/docs/usb-phone-access.md) for hardware
acceptance checks; host tests and APK builds alone do not prove compatibility.

## In use

<table>
  <tr>
    <td width="20%" align="center"><img src="docs/assets/mobile-install.webp" alt="Installing media-player: the request, the car's approval, then the Apps tab lists it"><br>
      <sub>Install: requested on the phone, approved on the car</sub></td>
    <td width="20%" align="center"><img src="docs/assets/mobile-app.png" alt="Doom's page: the version on the car, the update ready to install, and rows for settings, files, about and troubleshooting"><br>
      <sub>An application: its next step, the rest behind rows</sub></td>
    <td width="20%" align="center"><img src="docs/assets/mobile-car.png" alt="The Car tab: the link to the car, NBT Manager, health and tools"><br>
      <sub>Car: link, health, tools</sub></td>
    <td width="20%" align="center"><img src="docs/assets/mobile-more.png" alt="More: language, appearance, theme, betas, analytics and what the app does when it opens"><br>
      <sub>More: settings and About</sub></td>
    <td width="20%" align="center"><img src="docs/assets/mobile-pairing.png" alt="Pairing: the six digits to compare with the car"><br>
      <sub>Pairing: the same six digits on phone and car</sub></td>
  </tr>
</table>

Captured from the debug build on an emulator against the desk car (below), with
packages made from the apps' own descriptions and the live catalog: `python3
scripts/capture_screens.py`, or `--frame <folder>` for captures taken by hand.

## How it works

The phone talks to the car's NBT Manager over the car's Wi-Fi with the paired-phone
HTTP protocol defined in `NBTFoundry/manager: PROTOCOL.md`. Each request is signed
with a P-256 key that never leaves the Android Keystore; the car checks the
signature and asks the driver to approve installs and uninstalls on the iDrive
screen. When another app is already on the car's Wi-Fi (wireless Android Auto,
on the Wi-Fi Direct group or the CarPlay hotspot), the phone uses that
connection and the car's address on it instead of joining again
(`NBTFoundry/manager: docs/android-auto-wifi.md`).

```mermaid
sequenceDiagram
  participant D as Driver (iDrive)
  participant C as NBT Manager (car)
  participant P as Phone app
  D->>C: Settings → Pairing → Add phone (60-second window)
  C->>D: Wi-Fi QR code
  P->>C: scan the code, join the car's Wi-Fi
  P->>C: POST /v1/pair, signed with the new Keystore key
  C-->>P: PAIR pending + six digits
  C->>D: phone name + the same six digits
  D->>C: confirm
  P->>C: GET /v1/status
  C-->>P: paired (car identity and address)
  P->>C: POST /v1/upload (signed .nbt package)
  C->>C: verify signature, compatibility, sequence
  C->>D: review and confirm the install
  D->>C: confirm
  P->>C: GET /v1/status
  C-->>P: installing … installed
```

The **manager installer** is the exception to car-side approval: it installs,
updates and removes NBT Manager itself over SSH through a Wi-Fi ENET adapter or the cable,
using the Rust installer core from `NBTFoundry/installer` (`mobile/`, through
UniFFI). It enables SSH on the head unit only after the user agrees, and asks
before removing. The store app carries no NBT Manager release: the installer
sends the one in the library (`src/installer/release.ts`), offers to download
the catalog's when the phone holds none or an older one, and the core checks
the file against its built-in key and reads it where it lies. A new manager
release therefore needs no build or update of the app, and the phone keeps one
copy for the installer and for a paired car (one per head unit). A kit build has its
release built in (NBT EVO's). Once connected, a core that reads the head unit names it
on its `target` event; an NBT or EntryNav2 is then sent its own release, downloaded on the
install step when the phone holds none, and only by an installer program that lists it
(`platforms`; older ones take NBT EVO only). There the tools leave out the shim, the test
app and third-party cleanup, and on an NBT add the display test: when it finds a usable window, the
program offers a test picture on the car screen (`display` event), asked first, then asks
what was seen (`displayPicture`, `displaySeen`; `src/installer/DisplayPanel.tsx`). The tools
also show whether NBT Manager uses the car screen (`carScreen` event after Connect) and switch
it (`screenOn`, `screenOff`, `screenRetry`, from the manager's next start; `CarScreen.tsx`).

### Pairing from another app

An app that has the car's Wi-Fi code (the `WIFI:` text of the car's QR code)
hands it over with a link; the phone app opens pairing with it, and the user
still taps Pair and the driver confirms on the car:

```kotlin
startActivity(Intent(Intent.ACTION_VIEW,
    Uri.parse("nbtmanager://pair?wifi=" + Uri.encode(wifiCode))))
```

## Setup

Node 24 with `corepack enable` (Yarn 4), JDK 17, Android SDK 36 (`ANDROID_HOME` set)
with an NDK, and Rust with `cargo install cargo-ndk` and
`rustup target add aarch64-linux-android`. Check out `NBTFoundry/installer` and
`NBTFoundry/manager` next to this repository, then:

```sh
yarn install --immutable
yarn installer-core    # the installer core (Rust) and its Kotlin binding
yarn prebuild          # generates android/ (not committed)
```

`yarn installer-core` (`scripts/build-installer-core.sh`) builds
`libnbt_installer.so` from `../installer` (or `$NBT_INSTALLER_SOURCE`) and generates
its UniFFI binding, both into `modules/car-install/android/generated/` (not
committed). A development build has no manager key inside, so Install and
Update are unavailable there unless `NBT_MANAGER_PUBLIC_KEY` is set; `--release`
needs it, and embeds a release too when `NBT_MANAGER_RELEASE` is set (the
manager's kit build sets both; the store build only the key). For the x86_64
emulator: `NBT_INSTALLER_ABIS="arm64-v8a x86_64" yarn installer-core`, and build
with `-PreactNativeArchitectures=x86_64`.

## Develop

Two kinds of build:

- **Dev client** for UI work: a debug build that loads JavaScript from Metro over
  the LAN. Install it once (`yarn android`); reinstall only after native changes
  (modules, config plugin, permissions). `yarn start` serves Metro on port 8082.
- **Release build** for the car (see below). Joining the car's Wi-Fi can take the
  phone off the LAN, which stops Metro.

**Emulator:** `yarn emulator` starts the first AVD (or `$NBT_AVD`) and waits for it
to boot; `yarn android:emulator` also builds and installs the dev client. The
emulator reaches the workstation at `10.0.2.2`.

**Desk car:** the manager's host worker and door running on the workstation, with
the car-side decisions typed in its terminal. It needs `managerd-test` from the
manager's host build (`make test` in `../manager`).

```sh
yarn desk --lan <workstation-address>       # NBT_MANAGER_DIR=../manager by default
```

If port 8080 is taken, add `--port 18080 --door-port 18081` (the door is always the
worker's port + 1) and enter `address:18080` in the app. In a debug build, Cars
shows *Pair the desk car*. Debug builds map the worker's loopback listener to that
address; release builds reach only `172.16.222.1`,
`172.16.224.1` and `172.16.222.49` (EntryNav2). In the desk
car's terminal: `PHONE OPEN` before pairing, then `confirm`, `decline`, `approve`,
`reject`, or `pack <app> <version> <sequence> [setting]` to make a signed test
package to add to the library.

## Test

```sh
yarn typecheck && yarn lint && yarn test
yarn test:contract
./android/gradlew -p android :car-link:testDebugUnitTest :device-key:testDebugUnitTest :app:assembleDebug
```

- Jest checks the protocol against the manager's signing vectors
  (`tests/fixtures/phone-signing-vectors.tsv`) and a fake car.
- `yarn test:contract` runs the TypeScript protocol with a software key over Node
  sockets against the real host worker and door (`scripts/host_car.py`,
  `NBT_MANAGER_BUILD` defaults to `../manager/build`).
- The Kotlin unit tests cover the route allow-list, the exact HTTP the car's parser
  accepts, reply bounds and the signing-text guard. The Keystore, Wi-Fi joining and
  socket binding need a phone.
- The installer's state is tested in Jest (`tests/installer.test.ts`); its Rust
  core in `NBTFoundry/installer` (`cargo test --workspace`).
- In-car check (pairing, installs, updates, and first install from the phone):
  [docs/car-test.md](docs/car-test.md).

## Release signing

Release builds use a dedicated keystore outside the repository, never the debug
key:

```sh
mkdir -p ~/.local/share/nbt-manager/keys/android && cd ~/.local/share/nbt-manager/keys/android
keytool -genkeypair -keystore nbt-manager-release.jks -alias nbt-manager -keyalg EC \
  -groupname secp256r1 -validity 10000 -dname "CN=NBT Manager"
chmod 600 nbt-manager-release.jks
keytool -list -v -keystore nbt-manager-release.jks -alias nbt-manager | grep SHA256
```

Keep a backup of the keystore and its password: an APK signed with another key
cannot update the installed app. Commit the certificate's SHA-256 in
`android-release-cert.sha256`. Then:

```sh
NBT_ANDROID_KEYSTORE_PASSWORD=… scripts/build-release.sh <version-code>
```

The script builds the installer core with `--release` first, so it needs the
release variables above (the manager's `tools/build_windows_kit.py` sets them,
with the kit's sequence as the version code). It refuses to run without the
keystore or the fingerprint file, and checks the APK's single signer against the
committed fingerprint. Kit APKs update earlier kit installs with the same signing
key. A Play-installed app updates through Google Play, which uses a different
signing certificate. Keep the existing app installed to preserve paired cars and
keys; uninstalling deletes its keys and requires pairing again.

## Store releases (GitHub Actions)

Store releases run on GitHub Actions (`.github/workflows/release.yml`) from a signed
`vMAJOR.MINOR.PATCH` tag whose version matches `package.json` and `app.config.ts` and has
release notes at `release/notes/X.Y.Z.md`. Regular pushes run native Android/iOS CI
(`.github/workflows/ci.yml` → `scripts/ci-platforms.py`) only when their native or config
inputs change, and automatically skip native builds on version-only release bumps; do not put
`[skip ci]` in a release commit message because GitHub Actions ignores `v*` tag pushes on
commits marked `[skip ci]`. Use `yarn store-release` to prepare, check, and dry-run releases
(`workflow_dispatch` defaults to `platform=android` and accepts `android`, `ios`, or `both`
for unsigned dry-run builds without signing or store submission):

```sh
yarn store-release bump                # patch (default), minor, major, or X.Y.Z + release/notes skeleton
# edit release/notes/X.Y.Z.md, commit, and land to main
yarn store-release tag --push          # runs preflight checks, creates signed vX.Y.Z tag, pushes origin
yarn store-release dry-run --platform ios   # optional unsigned CI dry run
```

Both platforms use the monotonic store build number `X*1000000 + Y*1000 + Z` (`NBT_VERSION_CODE`
on Android, `NBT_IOS_BUILD_NUMBER` on iOS). Shared build checks compile the Rust installer core
from `eas/pins.env` with `eas/manager-public.pem` (and no manager release), inject
`expo-channel-name: production` via `app.config.ts`, and verify generated manifests/plists.
On `workflow_dispatch` dry runs, unprivileged `build-android` and `build-ios` upload unsigned
artifacts only. On a signed `v*` tag after maintainer approval on the protected `release`
environment:

- **Android** (`build-android` → `sign-submit-android`) signs the `.aab` with the Google Play
  upload key (verified against `android-play-upload-cert.sha256`), uploads `.aab` + R8
  `mapping.txt` to Google Play closed testing (`alpha`, `scripts/submit-play.py`), registers
  the embedded bundle with Expo (`scripts/upload-embedded-ota.sh` → `eas update:embedded:upload`)
  for bsdiff OTA patches, then fetches the universal APK Play generates from that bundle, signed
  with Play's app-signing key, and checks its signer against `android-play-signing-cert.sha256`
  (`scripts/play-apk.py`).
- **iOS** (`sign-submit-ios`) runs `.github/actions/build-ios-archive` (`skip-archive: "true"`)
  to compile Rust + prebuild + check plists/entitlements, then imports the distribution `.p12`
  and App Store provisioning profile into a temporary keychain, configures manual Release signing
  on the `NBTManager` target (`scripts/ios-configure-signing.js`), archives & exports the `.ipa`
  (`scripts/ios-export-upload.sh`), verifies `Info.plist`, `Expo.plist`, and the
  `HotspotConfiguration` + `multicast` entitlements, uploads to TestFlight via `xcrun altool`,
  and registers the embedded bundle for bsdiff OTA patches on a single `xcode-27` runner.
- **Publish** creates GitHub release `vX.Y.Z` (`build-metadata.json`, never public `.aab`/`.ipa`
  binaries), appends both entries to the rolling `store-builds/builds.json` ledger, attaches
  Play's APK as `nbt-manager-X.Y.Z.apk` and `nbt-manager.apk`, each with a `.sha256`, plus a line
  in the notes (`scripts/attach-apk.sh`), and triggers `NBTFoundry.github.io`'s catalog rebuild
  when configured. `/releases/latest/download/nbt-manager.apk` follows the release marked Latest.

The APK is for phones without Google Play. It is Play's own build and signature, so it and the
Play app install over each other, cars kept, and it gets the same updates between store builds.
Its step does not stop the release; when the run warns that it is missing, attach it from a
machine with the Play service account key:

```sh
ANDROID_HOME=… python3 scripts/play-apk.py --version-code <X*1000000+Y*1000+Z> --version-name X.Y.Z \
  --cert android-play-signing-cert.sha256 --service-account <key.json> --output <dir>/nbt-manager-X.Y.Z.apk
scripts/attach-apk.sh vX.Y.Z <dir>/nbt-manager-X.Y.Z.apk
```

Kit APKs keep their own signing key (`android-release-cert.sha256`) and kit sequence, so a phone
moves between a store build (Play or the release APK) and a kit APK only by uninstalling (and
pairing again).

Between store builds, `yarn ota "What changed"` reads `store-builds/builds.json` and publishes the
committed JavaScript as an update for the two newest store builds, each with its own native side;
phones download it by themselves and start it the next time the app opens.
A native change takes a new `vX.Y.Z` store tag ([docs/updates.md](docs/updates.md)).

iOS details and entitlements: [docs/ios.md](docs/ios.md).

## Layout

| Path | Contents |
| --- | --- |
| `src/protocol/` | Signing text, pairing code, reply and package parsers, head units (`platform.ts`), session, action flows, HA Bridge's page and Home Assistant's REST API |
| `src/car/` | Native link and signer, the action runner, user-facing messages, the Home Assistant forward ([docs/home-assistant.md](docs/home-assistant.md)) |
| `src/crash/` | Shared diagnostic rules, revocable crash-upload policy, recoverable outbox and persistent request budget ([docs/crash-upload.md](docs/crash-upload.md)) |
| `src/bugreport/` | Bug reports a person sends: the report's text, masking, logs from the car, the queue and sending ([docs/bug-reports.md](docs/bug-reports.md)) |
| `src/route.ts` | Where the app is: tab, page, application, section |
| `src/store/` | Cars and the Home Assistant setting (SecureStore), downloaded packages (app storage), online catalog, the merged application list and its categories, who makes each application (ours or a community developer's), preferences, activity, the app's own update and its newer store build, diagnostics |
| `src/screens/`, `src/ui/` | Screens and shared components, icons, animations ([docs/ui.md](docs/ui.md)) |
| `src/i18n/` | The texts in each language, the language shown and its detection |
| `src/installer/` | Manager installer session, state, the release it sends, tools and log panels |
| `modules/device-key/` | P-256 keys in the Android Keystore (Kotlin) |
| `modules/car-link/` | Wi-Fi join, allow-listed HTTP on the car network, file hashing (Kotlin) |
| `modules/car-install/` | Rust transport through UniFFI and downloaded signed JS actions; holds the car network and mobile data (Kotlin) |
| `plugins/` | `withCarApp.js`: backup off, network security config, Wi-Fi permissions, release signing hook; `runtimeVersion.js`: which builds an update reaches |
| `release/notes/` | Release notes (`X.Y.Z.md`) for tagged GitHub Actions store releases |
| `scripts/` | Desk car, contract test, installer core, release build, `store-release` CLI, Play/TestFlight upload and build ledger, README captures, application icons, Lottie animations, publishing an update |

## License

Copyright (c) 2026 Fabien Poussin. Original code, tests, build scripts and documentation are licensed under **MPL-2.0**; see [LICENSE](LICENSE).

Original NBTFoundry logos, artwork and screenshots are under **MPL-2.0**, including copies in other NBTFoundry repositories. Third-party code, fonts, game data and their notices retain their own terms. Copyright permission for artwork does not grant trademark rights or imply endorsement by BMW AG or id Software.

See [legal/README.md](legal/README.md) for third-party license notices.

The installer command flow and coding data are downloaded separately from the
native transport: [downloaded installer actions](docs/installer-core.md).

App-owned artwork is cached in `src/store/appIcons.ts`; `src/protocol/packageIcon.ts`
reads local packages through bounded native file ranges. Native CarLink changes
require a store build. Older native builds retain the letter fallback for local
packages until updated.
