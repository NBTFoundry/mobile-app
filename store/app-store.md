<!-- SPDX-License-Identifier: MPL-2.0 -->
# App Store listing (iPhone)

Paste into App Store Connect. Screenshots, in order, `1-apps.png` to `7-light-dark.png`: the
iPhone 6.1"/6.3" slot takes `app-store/6.3/` (1206×2622), the 6.9" slot `app-store/6.9/`
(1320×2868). Header and Search Results (iOS 27 App Store): `app-store/header.png` (3840×1646)
and `app-store/search.png` (3840×2560), from `scripts/store_art.py`. No iPad set: `supportsTablet` is false. `scripts/store_screens.py` makes them and the
Play set from emulator captures. The iPhone set lists no beta-only apps (Beta releases off) and
no Android Auto (uninstalled from the desk car, Discover shown by an app's page): Apple refuses
screenshots and text that name another mobile platform
(guideline 2.3.10). The listing below doesn't name one either.

TestFlight (external testers) needs only the Test Information and Beta App Review sections, no
screenshots.

## App Information

- **Name** (30): NBT Manager
- **Subtitle** (30): Apps for your iDrive screen
- **Category:** Utilities
- **Content rights:** contains third-party content (the catalog's open-source packages, from
  github.com/NBTFoundry, under their own licences), with the rights to use it.
- **Age rating:** every answer None or No (4+).

## Pricing and Availability

Free, all countries.

## App Privacy

Tracking: no. Data collected, none linked to the user's identity:

- **Diagnostics › Crash data, Performance data:** analytics (start-up times, errors, crashes;
  turned off in More › Settings) and scrubbed car crash reports. Purposes: Analytics, App
  functionality.
- **Usage Data › Product Interaction:** basic cold-launch counts (`APP_LAUNCH`: app version and
  iOS version; always sent once on cold start). Purpose: Analytics.
- **Identifiers › Device ID:** a random number for this installation, sent with update checks,
  cold-launch usage pings, and analytics. Purposes: App functionality, Analytics.
- **Home Assistant** (More › Home Assistant, added after 0.11.0): off until the user enters their
  own server's address and token and turns it on; then the car's values and GPS position go over
  HTTPS from the phone to that server only, while the app is open (sending in the background is
  Android's only). Neither NBTFoundry nor its partners can access them:
  not collected under Apple's definition, nothing to declare.
- **Bug reports** (More › Report a problem), only when the user sends one, purpose App
  functionality: Contact Info › Email Address (the contact, if given), User Content › Photos or
  Videos (pictures the user picks), User Content › Customer Support (the description),
  Diagnostics › Other Diagnostic Data (masked logs and head unit type when known).

Privacy policy: https://nbtfoundry.github.io/privacy.html

## Version

**Promotional text** (170):
Install, update and manage apps on the iDrive screen of your BMW, MINI or Toyota GR Supra: live gauges, diagnostics, classic games. Free and open source.

**Description:**

NBT Manager puts new apps on the iDrive screen of a BMW, a MINI or a Toyota GR Supra: live engine gauges, fault codes, classic games and emulators. This app is the phone side. It installs, updates and manages them over the car's own Wi-Fi.

• Pair once, with a code shown on the car's screen.
• One list of apps: what your car runs, what has an update, and what you can add from the NBTFoundry catalog.
• Install, update and remove them over the car's Wi-Fi. The car checks every package's signature and you confirm each install on iDrive. A bad update rolls back by itself.
• Change an application's settings while it runs, send it files such as games you own, read logs and crash reports.
• Your car's look: the app takes the BMW, MINI or Supra theme of the car you select, in light or dark, or the one you choose.
• First install: put NBT Manager on a car over a Wi-Fi ENET adapter, or an ENET cable with a USB Ethernet adapter.
• With the HA Bridge app on the car: your car's values in your own Home Assistant, sent from the phone while this app is open and linked to the car.
• English, French, German, Italian, Spanish, Portuguese, Polish, Czech, Russian, Chinese (Simplified and Traditional), Japanese and Korean.

Requires a car with a BMW NBT EVO head unit (iDrive 6, the home screen of large tiles) or, in beta, an NBT (iDrive 4, the home screen of a vertical list) or EntryNav2 head unit. Install NBT Manager on it from this app or with the free desktop installer (Windows, macOS, Linux) and an ENET cable. Some cars, the Toyota GR Supra among them, must be coded for apps first, and an EntryNav2 needs its SSH access unlocked first, which this app does not do. No account, no ads. Basic app launch counts are sent on start. Start-up times, crashes and scrubbed car crash reports are shared to fix problems and can be turned off in More › Settings. Home Assistant is off until you enter your own server: the car's values, its position included, then go only there. PCSX crash diagnostics can include emulation settings, disc slot, save-state status, and emulated memory access addresses.

Warning: installing or modifying head-unit software can brick your head unit. Recovery may require professional service or replacement, at your expense. Provided as is; use at your own risk. Use applications only while parked.

Open source (MPL-2.0): https://github.com/NBTFoundry

NBTFoundry is not affiliated with or endorsed by BMW AG, Toyota Motor Corporation or the Open Home Foundation. BMW, MINI, iDrive and NBT are trademarks of BMW AG; Toyota and Supra of Toyota Motor Corporation; Home Assistant of the Open Home Foundation.

**Keywords** (100): BMW,MINI,Supra,iDrive,NBT EVO,head unit,car apps,gauges,diagnostics,OBD,emulator,retro games,Doom

- **Support URL:** https://github.com/NBTFoundry/mobile-app/issues
- **Marketing URL:** https://nbtfoundry.github.io
- **Copyright:** 2026 Fabien Poussin
- **Version release:** manually.

## App Review Information

Sign-in required: no. Contact: the developer account's.

**Notes** (also TestFlight's Beta App Review notes):
The app has no account. It installs and manages apps on a car's BMW NBT EVO head unit (iDrive 6), NBT head unit (iDrive 4) or EntryNav2 head unit:
- Over the car's own Wi-Fi (`NEHotspotConfiguration`, Hotspot Configuration entitlement) or a USB data cable once NBT Manager is paired.
- First-time head-unit installation (`Install NBT Manager` over SSH) connects via a Wi-Fi ENET adapter or a USB Ethernet adapter on the car's OBD-II port (`Local Network` permission + `com.apple.developer.networking.multicast` entitlement for standard BMW vehicle identification UDP broadcast to port 6811 when enabling SSH).
- The installer uses open-source Rust SSH/TLS libraries (`russh`, `rustls`; source in `NBTFoundry/installer`) to transfer signed NBT Manager releases and run head-unit checks only when initiated by the user.
Most car functions require physical access to one of these head units. Without a car you can open Apps (the online catalog of signed packages from github.com/NBTFoundry; a download goes to the Library), an app's page, More › Settings (themes, languages, beta releases), and the first steps of Car › Install NBT Manager. The packages are programs for the head unit: the phone verifies, stores, and forwards them and never executes head-unit binaries. Source: https://github.com/NBTFoundry/mobile-app

## TestFlight › Test Information

- **Beta App Description:** NBT Manager is the phone side of NBTFoundry, a free, open-source project that adds apps to cars with a BMW NBT EVO (iDrive 6), NBT (iDrive 4) or EntryNav2 head unit: BMW, MINI and the Toyota GR Supra. Pair the phone with the car once, with a code shown on the car's screen. Then install, update and remove the car's apps over the car's own Wi-Fi, change their settings and read their logs. The car checks every package's signature and asks the driver to confirm each install.
- **Feedback email:** the developer account's. **Marketing URL:** https://nbtfoundry.github.io.
  **Privacy Policy URL:** https://nbtfoundry.github.io/privacy.html
- **What to Test** (per build, external group): Build 10 adds in-app NBT Manager installation (`Car › Install NBT Manager`) over a Wi-Fi ENET adapter or a USB Ethernet ENET cable. Please try: installing or updating NBT Manager on the car if needed; pairing (`Car › Pair a car`: scan the code on the iDrive screen, allow joining the car's Wi-Fi and Local Network access, compare the six digits, or try a USB data cable); installing an app from Apps and confirming it on iDrive; `Car › Self test` and `Car › Logs`. Tell us whether wireless CarPlay was connected at the time.
