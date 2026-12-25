# NBT Manager — Android app: working rules

Read `README.md` for build and test steps. The wire protocol is defined in
`NBTFoundry/manager: PROTOCOL.md`; read it before changing `src/protocol/` or a
native module. Test fixtures do not establish compatibility with a car.

- Keep private keys, Wi-Fi credentials, request bodies and raw native errors out
  of logs and git. Map native errors to fixed codes. Device private keys stay in
  the Android Keystore; car records stay in SecureStore with backup disabled.
  A car's pairing key signs only while the phone is unlocked
  (`setUnlockedDeviceRequired`): never loosen that. Its reader key
  (`src/car/haReader.ts`, Android) is the one key that signs while the phone is locked: it
  exists only while the user has sending go on in the background, and native code
  (`ReaderText` in `modules/device-key`) signs nothing with it but the request for HA Bridge's
  page. Give it no other route or body.
- The phone requests actions and displays results. Approval for pairing,
  installation and removal comes only from the car. Expose no approval route,
  command or button on the phone.
  Exception: Install NBT Manager on a car (the installer core over SSH)
  installs, updates and removes NBT Manager itself as root with no confirmation
  on the car, like the desktop installer. It covers NBT Manager only, never
  applications; it enables SSH only after the user agrees, and Remove asks first.
- Bind car sockets to the selected Android Network and enforce the destination
  and route allow-list natively. Release the screen lock on every outcome. Hold
  the car's network between actions (Android drops it as soon as nothing holds
  it) and release it 2 minutes after the app goes to the background, after 5
  minutes without an action, and when the car is forgotten or another car is
  joined. One exception, chosen by the user (Android): while the Home Assistant forward goes on
  in the background its car's network is kept, with a notification and Stop, until 10 minutes
  without values (`src/car/haBackground.ts`); it never joins a network itself.
  Serialize signed requests: nonces are single use.
- Keep production files around 300 lines, with cohesive responsibilities. Treat
  packages, Wi-Fi codes, responses and stored data as untrusted, bounded input.
- Run `yarn typecheck`, `yarn lint`, `yarn test`; after prebuild, run
  `./android/gradlew -p android :car-link:testDebugUnitTest :device-key:testDebugUnitTest`
  and a debug APK build. `yarn test:contract` runs against the manager's host
  worker; Jest's fake car is a fixture. Neither is a car test. Report phone, car
  and release-signing checks separately.
- Debug builds may reach a desk car through the workstation (`setDeskIp`); keep
  that path unavailable in release builds.
- Nothing goes to the car by itself, and the app goes online by itself for five
  things only (a sixth once the user sets up Home Assistant, below): its own
  update (expo-updates: looked for when it opens or comes back to the front,
  downloaded, started the next time; no switch),
  a cold-launch usage ping (expo-insights: `app_version`, `platform`,
  `os_version`, and the installation id, sent once per cold start; no switch),
  the catalog when it opens (no switch either), analytics (Expo Observe;
  log no car, package or file data in them), on until turned off in More,
  and scrubbed car crash reports (no personal data or installation id), on
  until turned off in More. Connecting to the car when the app opens is off
  until chosen. On Android it also asks the Play Store app on the phone
  whether Play has a newer build (In-App Updates, `modules/play-update`).
  The app's texts say "updates" and "analytics", never Expo.
  Home Assistant (More › Home Assistant, `docs/home-assistant.md`) is off until the
  user saves an address and a token and turns it on: then HA Bridge's values go
  to that server, only while the app is in front and already linked to the
  car; its page is read over that link, never joined, opened or kept for it.
  A second switch (Android only, off until chosen) lets it go on in the background,
  started with the app on screen only.
  A bug report (More › Report a problem, `docs/bug-reports.md`) goes only when its sender taps
  Send: logs masked on the phone first, pictures and contact as given.
  The privacy page (NBTFoundry.github.io `site/privacy.html`),
  `store/listing.md`, and `store/app-store.md` must say what the app sends:
  change them with it.
- An update between store builds (`yarn ota`) carries JavaScript only. Native
  changes change `plugins/runtimeVersion.js`'s value by themselves and take a
  store build; never pin the runtime version by hand (`docs/updates.md`).
  `yarn ota` goes to the two newest store builds: JavaScript that needs native
  code the older one lacks checks for it, or raises `updates.oldestBuild`.
- Kit release builds (`scripts/build-release.sh`) use the dedicated external
  keystore matching `android-release-cert.sha256`; Google Play store releases
  (`.github/workflows/release.yml` on `v*` tags with `release/notes/X.Y.Z.md`)
  use the Play upload keystore matching `android-play-upload-cert.sha256`. The
  GitHub release's APK is Play's own, signed by Play's app-signing key
  (`android-play-signing-cert.sha256`); never build or sign it ourselves.
  Preserve commit signing.
