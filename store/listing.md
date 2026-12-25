<!-- SPDX-License-Identifier: MPL-2.0 -->
# Google Play listing

Paste into Play Console. Graphics: `icon-512.png` (the app's icon), `feature-graphic.png`
(1024×500, `scripts/store_art.py`); phone screenshots (1080×1920, in order): `screenshots/1-apps.png` to
`7-light-dark.png`, captioned captures of the emulator against the desk car
(`scripts/store_screens.py`, which also makes the iPhone set: `app-store.md`).

## Main store listing

**App name** (30): NBT Manager

**Short description** (80):
Apps for BMW, MINI and Supra iDrive screens, installed from your phone.

**Full description:**

NBT Manager puts new apps on the iDrive screen of a BMW, a MINI or a Toyota GR Supra: Android Auto, live engine gauges, classic games and emulators. This app is the phone side. It installs, updates and manages them over the car's Wi-Fi or, on compatible Android phones and head units, USB.

• Pair once: choose USB with a Yes/No prompt on the car, or Wi-Fi with its pairing code.
• One list of apps: what your car runs, what has an update, and what you can add from the NBTFoundry catalog. Or add a package file yourself.
• Install, update and remove them using each car's saved USB or Wi-Fi connection. The car checks every package's signature and you confirm each install on iDrive. A bad update rolls back by itself.
• Change an application's settings while it runs, send it files such as games you own, read logs and crash reports.
• Your car's look: the app takes the BMW, MINI or Supra theme of the car you select, in light or dark, or the one you choose.
• First install: put NBT Manager on a car over a Wi-Fi ENET adapter, or the ENET cable on a USB Ethernet adapter.
• With the HA Bridge app on the car: your car's values in your own Home Assistant, sent from the phone while this app is open and linked to the car, or in the background too if you turn that on.
• English, French, German, Italian, Spanish, Portuguese, Polish, Czech, Russian, Chinese (Simplified and Traditional), Japanese and Korean.

Requires a car with a BMW NBT EVO head unit (iDrive 6, the home screen of large tiles) or, in beta, an NBT head unit (iDrive 4, the home screen of a vertical list). Some cars, the Toyota GR Supra among them, must be coded for apps first. No account, no ads. Start-up times, crashes and scrubbed car crash reports are shared to fix problems; switches in More › Settings turn them off. Home Assistant is off until you enter your own server: the car's values, its position included, then go only there.

Warning: installing or modifying head-unit software can brick your head unit. Recovery may require professional service or replacement, at your expense. Provided as is; use at your own risk. Use applications only while parked.

Open source (MPL-2.0): https://github.com/NBTFoundry

NBTFoundry is not affiliated with or endorsed by BMW AG, Toyota Motor Corporation, Google LLC or the Open Home Foundation. BMW, MINI, iDrive and NBT are trademarks of BMW AG; Toyota and Supra of Toyota Motor Corporation; Android and Android Auto of Google LLC; Home Assistant of the Open Home Foundation.

## Store settings

- App or game: App. Category: Auto & Vehicles. Free.
- Contact email: the developer account's. Website: https://nbtfoundry.github.io
- Privacy policy: https://nbtfoundry.github.io/privacy.html

## App content

- **Ads:** no.
- **App access:** "All functionality requires a car with a BMW NBT EVO or NBT head unit running NBT Manager; pairing needs the code shown on the car's screen. Without a car, Apps, More › Downloads and the settings can be opened: Apps downloads signed packages into Downloads. The packages are programs for the car's head unit (QNX); the phone stores and forwards them and never executes them."
- **Data safety** (changed with 0.2.0, car crash report upload and bug reports):
  collects data: yes. Encrypted in transit: yes. Deletion request: no.
  - App info and performance → Crash logs: collected, not shared, optional (Analytics and
    Send crash reports from the car, both on by default with separate switches in More › Settings),
    purpose Analytics / App functionality. Car crash reports from all valid applications use a diagnostic-only format filtered on the phone before upload,
    after the crash disclosure. They carry no user or installation identifier; unknown log prose is omitted.
    PCSX crash diagnostics can include emulation settings, disc slot, save-state status, and emulated memory access addresses.
  - Bug reports (More › Report a problem), only when the user sends one, all optional, collected, not
    shared, purpose App functionality: Personal info → Email address (the contact, if given);
    Photos and videos → Photos (pictures the user picks); App activity → Other user-generated
    content (the description); App info and performance → Diagnostics (masked logs and head unit type when known) and Other app
    performance data; Device or other IDs: none.
  - Location → Precise location (Home Assistant, added after 0.11.0): the car's GPS position, with
    its other values (fuel, ranges, mileage, battery, temperatures, speed, open doors), sent over
    HTTPS only to the Home Assistant server whose address the user enters (More › Home Assistant),
    only after they turn it on, while the app is open and linked to the car, and in the background
    only if they also turn on Keep sending in the background (while the phone is locked too; a
    notification with Stop shows the whole time). The position is the car's, read from the car: the app asks for no location
    permission for it and never reads the phone's. NBTFoundry and its
    providers receive none of it; declared as collected, optional, not shared (the user's own
    server, at their request), purpose App functionality.
  - App activity → App interactions: collected, not shared, required (cold-launch usage
    count with app version, platform, and Android version sent once on cold start via
    `expo-insights`; no switch), purpose Analytics.
  - App info and performance → Diagnostics: collected, not shared, purpose Analytics. Required
    for Google's ML Kit (the QR scanner sends device information); the app's own start-up
    times and car crash diagnostics are optional.
  - Device or other IDs: collected, not shared, purpose Analytics and App functionality: a
    random id of the installation, sent to Expo with an app update check (when the app opens or comes back to the front,
    always), with a cold-launch usage ping (always), and with analytics. (Car crash report uploads send no installation id.)
- **Foreground service permissions** (App content › Foreground service permissions; from the first
  build with Keep sending in the background): `FOREGROUND_SERVICE_CONNECTED_DEVICE`, draft:
  - Type: Connected device. Use case: the console's closest entry for keeping a connection to an
    external device over Wi-Fi or USB, else Other.
  - Description: "The user's car is an external device the phone is linked to over the car's own
    Wi-Fi or a USB cable. With 'Keep sending in the background' turned on in More › Home Assistant,
    the app keeps reading the values the car's HA Bridge application publishes (fuel, range,
    mileage, battery, temperatures, speed, position, open doors) every 5 seconds and sends those
    that changed to the user's own Home Assistant server. It starts only while the app is on
    screen, after the user turned on both switches and linked the car, and goes on while the
    phone is locked. A notification shows the whole time what it does and has a Stop button. It ends on Stop, when either switch is turned
    off, or 10 minutes after the car stops giving values."
  - Impact if deferred or interrupted: "The task must start at once and run without interruption:
    the car is reachable only while its link is held, and Android drops the car's Wi-Fi as soon as
    no running app holds it. Deferred, the car's values would be missing from the user's home
    automations for that drive and cannot be read later."
  - Video (a link the reviewer can open): More › Home Assistant, both switches turned on, the car
    linked, the notification appearing, the app left for another one, the phone locked, a value
    changing in Home Assistant, the phone unlocked, Stop tapped and the notification gone.
- **Advertising ID:** no.
- **Target audience:** 18 and over.
- **Content rating:** utility; no user-generated content shown to others, no sharing of location, no purchases.
- **News, health, financial, government:** no.

When you open the installer, the app downloads a signed installer action package
from NBTFoundry's GitHub releases and caches it for offline use. GitHub receives
the network request, including the public IP address. This download contains
no car details or credentials.
