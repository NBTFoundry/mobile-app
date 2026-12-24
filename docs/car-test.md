<!-- SPDX-License-Identifier: MPL-2.0 -->
# Phone app car test

In-car check for **NBT Manager for Android** (`0.4.0` and later): pairing, app installs and manager updates from the tabs, the phone app's own update bar, and a first install of NBT Manager from the phone over a Wi-Fi ENET adapter and over an ENET cable on a USB Ethernet adapter using the downloaded release.

Do everything parked, ignition on, with a battery charger connected when running installer steps. Stop at the first failure and save the log (**Share** / **Show log**).

## What you need

- An Android 10+ phone with the release / closed-testing build of **NBT Manager** installed.
- Internet access on the phone (Wi-Fi or mobile data) before heading out to the car, and mobile data kept on in the car if SSH needs to be enabled.
- A car with a BMW NBT EVO (iDrive 6) head unit.
- For Part D (first install from the phone): a **Wi-Fi ENET adapter** and/or an **ENET cable with a USB-C Ethernet adapter**, plus a laptop with the desktop installer as a fallback.

## A. App update bar (before or between car checks)

If an over-the-air JavaScript update is available for your installed build:

1. Open **NBT Manager** with internet access, or open **More › About › Check for an app update**.
2. Once downloaded, leave the app and return, or check that the **App update ready** banner appears over the tabs with **Later** and **Restart**.
3. Tap **Restart** (do not tap while an action with the car is running; the bar stays hidden while one is active).
4. **Expected:** The app restarts quickly into the new update, and **More › About › App update** shows the update date (`Updated …`).

## B. Pairing, installs and manager update from the tabs

Start with **App Manager** open on the car (or **Open from phone** off/on as tested).

1. **Pair (if not already paired):**
   - On the car: **Settings › Pairing › Add phone**.
   - On the phone: **Car › Pair a car** (or **Car › Switch or manage cars › Pair another car**), scan the car's QR code, accept Android's local-network prompt, verify the six digits match on both screens, and choose **Yes, pair** on the car.
   - **Expected:** **Car** shows `Connected` and lists the car's apps; mobile data stays available.
2. **Download and install or update an app from Apps:**
   - On the **Apps** tab, pick an app with **Get** (or **Update**) and download its package while online, then send it to the car (**Install** / **Update**).
   - **Expected:** The car shows the review screen with permissions (`Uses:` / `Can:`). Approve on the car; **Activity** and the **Apps** tab follow verification, install, health check and completion.
3. **Update NBT Manager from the tabs:**
   - When a newer NBT Manager release is in the catalog, open **Car › NBT Manager** (tagged `Update available`) and send the update, then approve **Install** on the car.
   - **Expected:** The car shows **Update ready**, restarts **App Manager** after 3 s into the new version, and **Car › NBT Manager** shows the updated version (`Up to date`).

## C. Prepare the downloaded NBT Manager release (online)

Phone app `0.3.0` and later no longer embed a manager release inside the APK; the installer sends the release downloaded from the catalog.

1. While the phone has internet access, open **More › Install NBT Manager on a car** (also shown on **Car** when no car is paired yet).
2. If the screen says `Download NBT Manager first`, tap **Download …** and wait for it to complete.
3. **Expected:** The screen reads `Installs NBT Manager <version>` (matching the catalog's release, e.g. `0.8.1`). Do this **before** joining a Wi-Fi ENET adapter's network.

## D. First install from the phone (Wi-Fi ENET & USB Ethernet cable)

If NBT Manager is already installed on the test car and you want to test a true first install, back up any app data you care about, tap **More tools › Remove NBT Manager** once connected, restart the head unit, and verify **App Manager** is gone before running **Install**. Otherwise you can test **Connect**, **More tools › Collect everything**, and **Update** non-destructively.

### D1. Over a Wi-Fi ENET adapter

1. Plug the Wi-Fi ENET adapter into the OBD port (ignition on) and join the adapter's Wi-Fi in Android's Wi-Fi settings. Stay connected when Android warns that the network has no internet. Keep mobile data on.
2. Open **Install NBT Manager on a car** and tap **Connect**.
3. If prompted **Turn on SSH?**, tap **Turn on** (uses mobile data to reach the activation service).
4. **Expected:** The log shows the phone's Wi-Fi address, finds the head unit on the adapter's network (`SSH answers at …`), and ends with `QNX and host processor responded`.
   - On an already-installed head unit whose plugin is not loaded after a restart (not coded for apps), confirm the uncoded-car warning appears with the link to the coding step. On a coded car with the plugin loaded, confirm **no** false uncoded-car warning appears.
5. Tap **Install** (or **Update** on an existing install). Watch both progress bars (5 steps + bytes/speed/ETA).
6. When prompted **Restart the head unit?**, tap **Restart head unit**.
7. **Expected:** The head unit restarts; **App Manager** appears in iDrive's menu once it boots. Tap **Show log** and share/save the installer log.

### D2. Over the ENET cable on a USB Ethernet adapter

1. Turn off Wi-Fi (or disconnect from the adapter's Wi-Fi) so only the wired interface and mobile data are active.
2. Plug the ENET cable into the OBD port and connect it to the phone via the USB-C Ethernet adapter (ignition on).
3. Turn on **Ethernet tethering** (Android settings › Hotspot & tethering): the car has no DHCP server, so the phone gives the car's modules their addresses.
4. Open **Install NBT Manager on a car** and tap **Connect**.
5. **Expected:** The log reports the phone's address on the cable (`This phone is … on the cable`), finds the head unit without manual IP settings, enables SSH if needed over mobile data, and ends with `QNX and host processor responded`.
6. Run **More tools › Collect everything** (read-only) or **Install** / **Update** and verify transfers complete cleanly over the USB Ethernet link. Share the log.

## Result

| Step | Result (`pass` / `fail` / `skip`) | Notes (phone, Android version, head unit firmware) |
| --- | --- | --- |
| A. App update bar (`Restart`) | | |
| B1. Pairing from phone + car | | |
| B2. App download + install/update from `Apps` | | |
| B3. NBT Manager update from `Car` | | |
| C. Manager release downloaded while online | | |
| D1. Connect & Install/Update over Wi-Fi ENET | | |
| D1. Coding check (no false warning on coded car) | | |
| D2. Connect & Install/tools over USB Ethernet cable | | |
