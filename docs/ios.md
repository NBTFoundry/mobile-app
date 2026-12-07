<!-- SPDX-License-Identifier: MPL-2.0 -->
# iOS

In progress, on main since 3 December 2026. `device-key`, `car-link`, and `car-install` all
have their iOS sides (Swift under `modules/<name>/ios/`, plus the Rust installer XCFramework
in `car-install`): pairing, the apps, settings, logs, files, and the in-app installer all work
on iOS. The installer UI is temporarily hidden by `IOS_INSTALLER_VISIBLE` in
`modules/car-install/index.ts` pending approval; the native core stays bundled. Changing
that JavaScript gate can restore the UI through a compatible OTA update. Not yet run with a car.

Build on an iPhone from a Mac: `yarn expo prebuild --platform ios`, `pod install` in `ios/`,
then `yarn expo run:ios --device` (or Xcode, with a team of the Apple Developer Program: free
accounts lack the Hotspot Configuration capability) and `yarn start` for Metro. Built on an
iPhone and on EAS (`--profile simulator`, 3 Dec).
The accepted installer actions are kept in Application Support (`installer-core.nbtc`, excluded
from backup); a copy that fails verification is refused, as on Android.

## Already shared

Screens, texts, stores, the protocol and the action runner are plain TypeScript. The
libraries (camera, updates, analytics, SecureStore, file picker, sharing, Lottie, SVG) have
iOS sides. The one Android call in shared code, the Wi-Fi permission
(`src/car/operations.ts`), is skipped elsewhere.

## On iOS

| Module | On iOS |
| --- | --- |
| `device-key` | Done: a P-256 key per car in the Secure Enclave (Keychain, this device only, while unlocked; reported as `strongbox`); the public key (04‖X‖Y) and DER signatures as on Android |
| `car-link` | Done: joins with `NEHotspotConfiguration` (`joinOnce`), or uses the car's network when the phone is already on it; the allow-listed HTTP (`RouteGuard`, `HttpWire`) on BSD sockets bound to the car's interface (`IP_BOUND_IF`); hashing, saved logs, the installed version. The desk car only in development-signed builds (`get-task-allow`) and the simulator |
| `car-install` | Done: the installer core (`../installer`, Rust static XCFramework via `scripts/build-installer-core-ios.sh`) with its UniFFI Swift binding and `CarInstallModule` (`ActionHost` v1 + `CoreEnvelope` verification); selects USB Ethernet or Wi-Fi ENET interfaces while mobile data stays up |

## Wi-Fi and Ethernet on iOS

Checked against Apple's documentation and developer forums (2 Dec), not on an iPhone:

- **Joining the group**: `NEHotspotConfiguration` with the pairing code's SSID and passphrase,
  the same plain WPA2 join Android makes (`WifiNetworkSpecifier`); iOS asks the user once
  per join, like Android's Connect dialog. The Camera app also joins from the pairing code.
- **Held only in front**: a `joinOnce` network goes 15 s after the app leaves the screen or
  the phone sleeps; actions already keep the screen on.
- **Internet beside the car**: on a Wi-Fi without internet iOS keeps the default route on
  mobile data; car connections ask for the Wi-Fi interface (Network framework, or
  `IP_BOUND_IF` in the installer core instead of `android_setsocknetwork`).
- **Kept on the car's network**: not guaranteed. iOS 26 was seen leaving such a network for a
  known one with internet (home Wi-Fi in the driveway); the app can only notice and rejoin.
- **Wireless CarPlay**: the iPhone is then on the CarPlay hotspot (`uap0`, 172.16.224.1),
  which iOS ranks lowest (a scoped route only). Whether an app reaches the manager there is
  open; if not, joining the group ends CarPlay while the app acts.
- **No scanning** (`NEHotspotHelper` is for hotspot operators): nothing here scans.
- **Ethernet**: USB adapters work (USB-C, or Lightning with the camera adapter) and iOS takes
  a 169.254 address on the ENET cable by itself; no Ethernet sharing. The Wi-Fi ENET
  adapter is joined in Settings, as on Android.

## What each step needs

| Step | Needs |
| --- | --- |
| Compiling anything | A Mac with Xcode, or a cloud build: `npx eas-cli build -p ios --profile simulator` needs no Apple account |
| Running the screens | A Mac's simulator: no Secure Enclave (software keys) and no Wi-Fi join |
| Joining the car's Wi-Fi | An iPhone and the Apple Developer Program: the Hotspot Configuration capability is not given to free accounts |
| Testers and the store | The Apple Developer Program: TestFlight, App Store Connect |

## Differences to settle

- App Store Connect asks what Play's Data safety form asks (`store/listing.md`): the account
  owner's answers. `ITSAppUsesNonExemptEncryption` is temporarily `false` while the installer
  UI is hidden. The bundled core still embeds `russh`/`rustls` for SSH and activation relay
  TLS; hiding the UI does not establish an export-compliance exemption. Approval and the
  appropriate declaration must be settled before release. Info.plist changes, including
  `ITSEncryptionExportComplianceCode`, require a new native build and cannot travel through OTA.
- An application's package picked from Files, a log shared, and an in-car installer run: check on a real device.

## In place

- `app.config.ts`: `ios` in `platforms` and the `ios` block (bundle identifier
  `org.nbtfoundry.manager`, the local network text, `ITSAppUsesNonExemptEncryption: false`, and
  the Hotspot Configuration and Multicast Networking entitlements:
  `com.apple.developer.networking.HotspotConfiguration` and
  `com.apple.developer.networking.multicast`); no Face ID text (SecureStore without
  authentication); the permission texts in the seven languages (`locales`).
- `scripts/build-installer-core-ios.sh` & `eas/build-core.sh`: builds `nbt_installerFFI.xcframework`
  and the UniFFI Swift binding for iOS builds on EAS and macOS CI.
- Privacy and storage (`src/store/cars.ts`, `src/store/iosStorage.ts`, `src/store/library.ts`,
  `CarLink.excludeFromBackup`, `DeviceKey.removeAll`): paired cars use
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; fresh iOS installs wipe leftover Keychain cars and keys
  while upgrades tighten existing records in place; `Documents/` and `library/` are marked
  excluded from backups.
- Car tab onboarding (`src/screens/CarScreen.tsx`): iOS copy in seven languages pointing to the
  desktop installer, with Wi-Fi QR and USB pairing.
- Navigation (`src/ui/EdgeSwipeBack.tsx`): left-edge swipe-back on pushed screens on iOS.
- The home-screen icon in light, dark and tinted (iOS 18 and later; `scripts/ios_icons.py` draws
  the last two from the website's mark).
- The Google Play bar (`StoreBar`) stays off on iOS: the catalog's `phone` is the Play build.
- `plugins/runtimeVersion.js`: a runtime version per platform, so that Swift work does not
  cut Android phones off from updates. `yarn ota` publishes for Android and iOS builds.
- `eas.json`: the `simulator` build profile (`npx eas-cli build -p ios --profile simulator`) and `submit.production.ios` (`yarn testflight` builds and submits to TestFlight).

## USB (beta)

`car-link` listens on loopback TCP 17651 while a cable action runs
(`UsbListener`), with framed HTTP (`UsbWire`, `UsbHttp`) and clean-up when the
phone locks or the app leaves the foreground. Cable operations share the saved
per-car method, signatures, sessions and car approval with Android.
`device-key` accepts NBT-REQ-USB-1 only with a USB car identity.

- The listener and the car's stream stay while the app is in front; `closeUsb` ends the
  session only, and the next action sends HELLO again on the same stream (`UsbWire.reset`).
- The link stays open while idle: the car's heartbeat, not a read timeout,
  decides it is gone. A car that says nothing after connecting is dropped
  after 5 s.
- `yarn test:ios-usb`: portable Swift framing, uploads, early replies, repeated
  requests, malformed input, signing domains; CI runs it before the simulator
  build. `NBT_MANAGER_DIR=../manager yarn test:ios-usb` adds pairing, approval,
  signed requests and revocation against the real Manager.
- Not yet run on an iPhone in a car:
  [what the car does and how to read a test](../../manager/docs/usb-phone-apple-access.md).
