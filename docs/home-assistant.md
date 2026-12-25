<!-- SPDX-License-Identifier: MPL-2.0 -->
# Home Assistant

More › Home Assistant sends the values of the car application HA Bridge
([nf-ha-bridge](https://github.com/NBTFoundry/nf-ha-bridge)) to the user's own
Home Assistant, through its REST API. Off until the user saves an address, a
token and turns it on. Nothing goes to NBTFoundry.

## Setting

- Address: HTTPS only, no user name or password, no query, an address of the
  internet (private, loopback and link-local IPs, `localhost`, single-label
  names and `.local`, `.lan`, `.internal`, `.home.arpa` refused): the phone is
  on the car's Wi-Fi, which has no internet, and reaches Home Assistant on
  mobile data. `https://` is added when no scheme is typed; the trailing `/`
  dropped (`protocol/homeAssistant.ts` `checkHaUrl`).
- Long-lived access token (profile › Security in Home Assistant): in
  SecureStore (this device only, no backup), never shown again, logged or
  sent anywhere but in the `Authorization` header to that address. Address and
  switch are in SecureStore too (`store/homeAssistant.ts`); a fresh iOS install
  deletes all three (`store/iosStorage.ts`).
- Test: `GET <address>/api/`, which answers `{"message": "API running."}`.
- One setting for every car.

## What goes

- The car's page: HA Bridge's phone page, read with the companion route
  (`/v1/companion`). After a text `nbt-ha=1`, each text `key=value`
  (`^[a-z][a-z0-9_]{0,31}=-?[0-9]+(\.[0-9]+)?$`) is a value; anything else is
  left out, so is a key this app does not know (`protocol/haBridge.ts`).
- Each value: `POST <address>/api/states/sensor.<car>_<key>` with
  `{state, attributes}`: `friendly_name` (`<car name> <key words>`),
  `unit_of_measurement`, `device_class`, `state_class` (`HA_SENSORS`).
  `<car>` is the car's name in lower case, `_` for each run of other
  characters, `nbt_car` when none is left.
- With latitude and longitude: `device_tracker.<car>`, attributes `latitude`,
  `longitude`, `source_type: gps`, `friendly_name`. Its state is what Home
  Assistant gives its own trackers: `home` in `zone.home`, the zone's name in
  another (the smallest around the car), else `not_home`. Home Assistant does
  not work a posted state out itself, so the phone does, from the zones
  (`POST <address>/api/template`, read with a position only, every 5 minutes,
  kept in memory, never to the car or NBTFoundry). It is `unknown` only while
  the zones cannot be read: such a tracker has no history, and a person
  linked to it ignores it.

## When (`car/haForward.ts`, `car/homeAssistant.ts`)

- Only while: on, an address and a token saved, the app in front (or going on
  in the background, below), and the phone already linked to a car (Car tab,
  an action) whose applications include `ha-bridge`.
- The page is read every 5 s over that link (`transport.ts` `onHeldLink`),
  in the actions' queue. It never joins the car's Wi-Fi or opens its cable,
  and it is no action: the link is let go as without it, 5 minutes after the
  last action or 2 after the app left the front (`AGENTS.md`). Keeping the
  car's Wi-Fi for this would also take the phone's Wi-Fi from Android Auto
  (`car/networkHold.ts`). Values stop with the link.
- A value goes when it changed, and again every 5 minutes; one request per
  entity at a time; 8 s timeout.
- The car gives no values (HA Bridge not running, no page, no answer): read
  again after 30 s. Home Assistant fails: nothing read or sent for a minute;
  the page shows the failure as a fixed text (`car/messages.ts`).
- The page shows when a value last went, the last failure and when (kept once
  values go again, cleared with another address or token) and these
  intervals (`car/haStatus.ts`). Send now reads the car at once and sends
  every value, unchanged too, the minute after a failure cut short; it is
  off while the forward waits (switch, link, HA Bridge). It is still no
  action: it never makes a link.

## In the background (Android: `car/haBackground.ts`, `car/haBackgroundHost.ts`)

A second switch, Keep sending in the background, off until the user turns it
on. iPhones do not have it: iOS stops the app soon after it leaves the front,
so an iPhone sends only while the app is open. A build without the native part
(older store builds that take this JavaScript) does not show it either.

- What runs: `ForwardService` (`modules/car-link`), a `connectedDevice`
  foreground service with a notification (what it does now, Stop) and a wake
  lock. A headless JavaScript task keeps the app's timers running; reading and
  sending are the same code as in front.
- Start: only with the app on screen (checked natively too), both switches on,
  notifications allowed, and once the linked car gave values. Nothing starts
  it in the background, at boot, or after Android ended it.
- While it runs, the car's link is kept: the 5-minute and 2-minute releases
  wait (`transport.ts` `keepCarLink`). Forgetting the car or joining another
  still lets go. Swiping the app away does not end it.
- The link lost: every 30 s it looks for the car on a Wi-Fi another app joined
  (Android Auto) and uses it. It never asks Android to join one, which could
  show a dialog over what the driver looks at.
- The phone locked: the page is read with a second key, the reader key (below).
  Without one (an NBT Manager before 0.58.0) nothing can be read: the
  notification says so, and it goes on within 30 s of unlocking.
- End: either switch off, Stop, the car forgotten or without HA Bridge,
  another car linked behind the screen, 10 minutes without values (a locked
  phone's car that still answers counts as there), or the app restarting. The
  link then goes at once in the background, after 5 minutes in front. After
  Stop it waits for the next link to the car.

### The reader key (`car/haReader.ts`, `car/haReaderHost.ts`)

The key that pairs the phone signs only while the phone is unlocked
(`setUnlockedDeviceRequired`, `modules/device-key`), and stays so. To read while
the phone is locked there is a second Keystore key per car, without that
requirement, which can do one thing: `POST /v1/companion` for `ha-bridge`.

- Both ends hold it to that. Natively (`ReaderText`), the phone signs nothing
  else with it, whatever JavaScript asks; the car refuses any other route or
  body from it (the manager's PROTOCOL.md, "Reader keys").
- It is made, and given to the car with `POST /v1/reader` signed by the pairing
  key, once a read of the unlocked phone gave values and the service runs. The
  car does not ask: it can do less than the key that vouches for it.
- Every read tries the pairing key first; only when the phone is locked does the
  reader key sign.
- It is deleted on the phone when either switch goes off, the token is removed
  or the car is forgotten; on the car, at the next link an action makes with the
  phone unlocked (nothing is linked for it). Unpairing the phone on the car
  ends it there too.
- The car refuses it: deleted, and a new one made after the next unlocked read.
  An NBT Manager without the route is asked once per version; the switch then
  says that sending with the phone locked needs 0.58.0.
- SecureStore keeps, per car, its id or what is still to be removed
  (`store/haReader.ts`), never a key.

Someone holding the locked phone gains nothing: the values go only to the saved
Home Assistant, as they do unlocked.

Home Assistant is a trademark of the Open Home Foundation; NBTFoundry is not
affiliated with or endorsed by it.
