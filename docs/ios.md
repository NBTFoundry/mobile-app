<!-- SPDX-License-Identifier: MPL-2.0 -->
# iOS

In progress on branch `ios`: `platforms` names iOS and EAS builds a simulator app, without
the native modules' iOS side yet (the app stops at start-up: `requireNativeModule` finds none).
Nothing was run on an iPhone.

## Already shared

Screens, texts, stores, the protocol and the action runner are plain TypeScript. The
libraries (camera, updates, analytics, SecureStore, file picker, sharing, Lottie, SVG) have
iOS sides. The one Android call in shared code, the Wi-Fi permission
(`src/car/operations.ts`), is skipped elsewhere.

## To write

The three native modules, in Swift under `modules/<name>/ios/`, each behind the interface
of its `index.ts`, then `"apple"` in its `expo-module.config.json`.

| Module | On iOS |
| --- | --- |
| `device-key` | A P-256 key per car in the Secure Enclave (Keychain, this device only); the public key and signatures in the formats the car already checks |
| `car-link` | Joins the car's Wi-Fi with `NEHotspotConfiguration`; the allow-listed HTTP (`RouteGuard`, `HttpWire`) over connections held on Wi-Fi; hashing, saved logs, the installed version |
| `car-install` | The installer core (`../installer`, Rust) built for iOS with its UniFFI Swift binding; the adapter's Wi-Fi held while mobile data stays up |

Then, in this order: a simulator build with them (EAS compiles the Swift: no Mac needed), a
build on an iPhone, a car.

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

- No back button on the phone: every page has Back; a swipe from the edge is to add.
- The permission texts (camera, local network) in the seven languages: `locales` in
  `app.config.ts`.
- The QR scanner is the system's, not Google's ML Kit: the privacy page gets an iOS part.
- App Store Connect asks what Play's Data safety form asks (`store/listing.md`), and about
  encryption (the installer core carries SSH): the account owner's answers.
- An application's package picked from Files, a log shared: check both on a device.

## In place

- `app.config.ts`: `ios` in `platforms` and the `ios` block (bundle identifier
  `org.nbtfoundry.manager`, the local network text, the Hotspot Configuration entitlement);
  no Face ID text (SecureStore without authentication).
- `plugins/runtimeVersion.js`: a runtime version per platform, so that Swift work does not
  cut Android phones off from updates.
- `eas.json`: the `simulator` build profile (`npx eas-cli build -p ios --profile simulator`).
