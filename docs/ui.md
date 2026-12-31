<!-- SPDX-License-Identifier: MPL-2.0 -->
# User interface

Four tabs, each an icon over a label: **Apps**, **Discover**, **Car**, **More**. Everything else is a
page over a tab, with a Back button; an application's page opens further pages. Android
Back closes a dialog first, then goes up one page, then to Apps, then leaves the app.
Without a paired car the app opens on Car, which pairs one.

```mermaid
flowchart TD
  APPS["Apps<br/>updates · on the car"] --> APP["An application<br/>its next step: download, install, update"]
  DISC["Discover<br/>the catalog by category · search"] --> STORE["An application in Discover<br/>next step · screenshot · description"]
  STORE --> VER
  APP --> SET["Settings<br/>values · Start with the car"]
  APP --> FILES["Files<br/>list · add · delete<br/>(an application that takes files)"]
  APP --> PAGE["Phone page<br/>(an application that has one)"]
  APP --> VER["Versions<br/>download · install · go back"]
  APP --> ABOUT["About<br/>description · permissions · source"]
  APP --> HELP["Troubleshoot<br/>log · crash reports"]
  CAR["Car<br/>link · NBT Manager · health · tools"] --> TOOL["Self test · Crash reports · Logs"]
  CAR --> KEYS["Developer keys"]
  CAR --> CARS["Your cars<br/>choose · pair another · rename · forget"]
  CAR --> PAIR["Pair a car<br/>scan the car's code · confirm digits<br/>or a USB cable (Android)"]
  CAR --> INST["Install NBT Manager on a car<br/>5-step wizard: Wi-Fi ENET or Ethernet tethering"]
  MORE["More<br/>settings · this phone · About"] --> ACT["Activity<br/>every action and its result"]
  MORE --> DL["Downloads<br/>packages on this phone"]
  MORE --> HA["Home Assistant<br/>address · token · test · send the car's values · status · send now"]
  MORE --> INST
```

## The screens

- **Apps** (`AppsScreen`, `appRows.tsx`, `store/appList.ts`): what the selected car runs, each
  application once with its next step as a button (*Get* the newer release, then *Update*).
  Sections: updates (NBT Manager's too; the tab carries a dot while there is one), then on the
  car. A car with no application offers *Find apps*, which opens Discover. Before a car is
  paired, a setup card guides to the Car tab and NBT Manager can be downloaded for the installer
  when the installer is available. The row opens the application's page.
  With more than six applications on the car they fold by category (`AppFolders`,
  `store/appGroups.ts`), open until folded, and a folded one stays folded (`preferences.ts`);
  a search field (`AppSearch`) then stands over them.
  With two or more application updates, *Update all* under them downloads what is missing,
  then sends every package in one action (`installRun`): from NBT Manager 0.34.0 all of them
  first, each checked by the car, then one review on the car listing them all and one Install
  (PROTOCOL.md, "Update batches"); before, one after the other with one approval ("Update runs"). An
  application whose package cannot be downloaded (no internet, and the car cannot use its patch)
  is left out and named at the end; the others go on. With an NBT Manager update to take, it shows
  with one application update or one waiting for that manager, and asks first: *Update NBT Manager*
  installs it alone (it can restart iDrive; the applications follow with Update all once it is back),
  *Applications only* runs the rest.
- **Who makes an application** (`store/appMaker.ts`, `ui/AppMaker.tsx`): a community application
  (the catalog's `repo` NBTFoundry/community-apps, or a repository of another owner) is another
  developer's, the owner of its source repository (the catalog's `source`). Wherever it shows
  (Apps, Discover, search, crash reports, the choice in Report a problem) a *Community* mark in the
  status colour `warn` and *By* its developer stand under its name; NBTFoundry's own are unmarked
  in lists and say *By NBTFoundry* on their pages. Its About and Troubleshoot pages and Report a
  problem about it add a note: made by another developer, report its problems to them, with
  *Report to* its developer (its repository's issues). Source code opens its developer's
  repository. Applications the catalog does not list are not marked.
- **Discover** (`DiscoverScreen`): the catalog, with the packages on this phone it does not
  list: every application in the catalog's order, *Get* then *Install* as its button; a row
  opens the application's page in Discover. What the car already runs is marked *Installed*
  in place of a button. With more than six
  applications they fold by category (the catalog's `tool`, `game`, `emulator`, in its order;
  anything else under *Other*): one line per category with its first icons, its applications'
  names and their count; a press shows its rows; they start folded and fold again when the app
  closes (`store/folds.ts`). The search field (`searchApps`: name, id, summary or category, any
  case or accent) replaces the list with the applications found; it is kept until the app
  closes. With betas off, a row counts the applications that have only betas. Before a car is
  paired the pages open all the same, and the buttons say to pair one.
- **An application in Discover** (`StoreScreen`): as a store shows it. Its icon, name, the
  catalog's `title` and its category; its next step (`NextStep`, the panel the application's
  page has: download, then install); its screenshot when the catalog has one (`AppCover`,
  `store/appCovers.ts`: the catalog's `cover`, a WebP of the site's `screens/`, fetched when
  the page opens, checked against `coverSha256`, cached); what it says about itself, what is
  new, its permissions, licence, size and source; then Versions. Once the car runs it, *Open in
  Apps* leads to its page there.
- **An application** (`AppScreen`, `AppSections`), from Apps or Car: its icon, where it stands on the car, and
  one panel for the next step (`NextStep`). The rest is behind rows; Uninstall (confirmed on the car) ends the page. Settings, files and the phone page
  are read when their page opens. Files shows unless the version on the car takes none
  (capability `files`, from its package on the phone or the catalog's `uses`; unknown: shown).
- **Settings** and a phone page's choices (`ChoiceField`, `fieldKind`): each in the field its
  declared values call for: on and off a switch, a scale of numbers (after `off` at most) − and
  +, up to four short values side by side, the others a list in a dialog.
- **Versions** (`VersionsPanel`, `versionsOf`): the catalog's releases (the newest six, betas
  when chosen, and the one the car runs), the package on the phone and the car's version,
  newest first. Tap the installed version to read its available release notes and package
  details. For another version, download it first (it replaces the application's package on the phone:
  Downloads keeps one, the last added), then installed. An older one is approved on the car
  with "Install, even if older", then "Yes, install"; the application's data and files stay.
  NBT Manager only goes forward: its older releases are listed, not offered.
- **Car** (`CarScreen`, `CarToolScreen`): when no car is paired, presents two setup cards:
  starting the NBT Manager installer wizard or pairing an already-installed car. Once paired,
  shows a clickable link card (a drawing that moves while joining Wi-Fi or sending HTTP requests,
  with centered status and refresh cue; tapping reads or refreshes the car's applications), NBT
  Manager's version and update, then Health and Tools (including the installer). Self test and
  Crash reports show what was read last (`CarRecord.health`). Self test's
  "Take part in the test" reads the car's three test pages every second, for five minutes at
  most, and presses the button each shows (`car/selfTest.ts`): the driver then runs the test
  on the car. The car's name opens Your cars.
- **More** (`MoreScreen`, `AboutCard`): Settings (language, appearance, theme, betas,
  analytics, car crash reports, Home Assistant), When the app opens (connect to the car, off),
  This phone (Activity, Downloads, Your cars, the installer), Help (Report a problem), About
  (versions, the app's own update, links, Share details).
- **Home Assistant** (`HomeAssistantScreen`, [home-assistant.md](home-assistant.md)): what it
  does, the address (HTTPS, reachable on mobile data), the long-lived access token (typed hidden,
  then only "a token is saved", Remove the token), Save, Test (`GET /api/`), Send the car's values
  (on only with both saved), and a status: what it waits for (the switch, a link to the car, HA
  Bridge on it), what the car said, when a value last went (with the seconds) and how many, the
  last failure and when, how often it reads and sends, and Send now (every value at once). A
  selected car whose applications lack HA Bridge shows Get HA Bridge (Discover).
- **Report a problem** (`ReportScreen`, `ReportAttachments`, `ReportQueue`;
  [bug-reports.md](bug-reports.md)): what it is about (this app, NBT Manager, installing it, an
  application on the car), the description, attachments (the car's logs read with Add and
  readable before sending, this app's activity, up to three pictures), an optional contact,
  Send. Then the report's code; a report without a connection waits in the list below.
- On the NBT the installer shows the coding hint for HU_NBT when available. After a restart it points to Multimedia › App Manager and explains pairing over iDrive Wi-Fi or Android USB. The desktop installer can also start pairing.
- On the EntryNav2 likewise, under Media/Radio, over iDrive Wi-Fi only (`installer/UnitNotes.tsx`). Before Connect the wizard says that its SSH needs a paid unlock first, which the app cannot do, and links the compatibility page.
- **Install NBT Manager on a car** (`InstallerScreen`, `installer/wizard.ts`): a 5-step guided
  wizard with Lottie animations and discreet header access to debug logs and connection
  settings: Prepare (release status and download), Connection method (Wi-Fi ENET adapter vs
  ENET cable with Ethernet tethering), Connect (method-specific checklist, system settings
  shortcuts, SSH confirmation), Install & coding (`CodingPanel`, `ToolsPanel`), and Finish
  (head-unit restart and pairing handoff). Coding is read only: Code for apps and Restore
  coding are off (`installer/coding.ts` `CODING_WRITES`, after a car's coding turned faulty);
  an uncoded head unit gets the BimmerCode or E-Sys steps, one the installer coded before a
  note to check its coding. Coding checked (asks first) has the core delete its record on the
  head unit, never the coding, so the note goes for good; shown only when the installed core
  sends `dismissible` (installer cores before it keep the note without the button).
- **Activity bar** (`ActivityBar`): over the tabs while an action runs (its picture, a line
  for its progress) and after one failed, until Activity is opened.
- **Action dialog** (`ActivityDialog`): one action followed where it was started: its
  picture, a line for what happens now, its bar and percentage while something is measured,
  then how it ended; Stop following while it runs. A package being installed or updated also
  shows the steps of the car's own install screen, in the car's words (`InstallTimeline`,
  `src/car/installSteps.ts`): Receive, Unpack and Check for an update, no Check for a new
  application, Receive and Install for NBT Manager. Each is to come, under way, done (a tick)
  or failed (a cross). Receive runs with the upload's percentage, then while the car checks
  the package; "Confirm on the car." shows only while the car waits for the driver, with
  Receive done; Unpack and Check have a moving bar, since the car gives no measure of them
  (the step is read from `/v1/status`'s state and message, which is never shown). "Update
  all" keeps the picture and one bar.

## Conventions

- The look is nbtfoundry.github.io's: near-black or light surfaces, one accent for actions
  and updates, small capital labels after a slanted bar (`src/ui/palettes.ts`).
- Three themes, one per make: BMW (blue, an orange bar, square corners), MINI (blue, round)
  and Supra (orange-red, sharp). Theme "Like the car" takes the selected car's
  (`GET /v1/theme`, kept with the car), BMW's without one; or the user picks one.
  Appearance follows the phone, or is light or dark.
- Pictures: application icons are the website's, bundled (`yarn icons`, `src/ui/appIcons.ts`);
  an application without one shows its first letter. Line icons are drawn in `src/ui/icons.tsx`.
  Nothing is fetched for them.
- Motion (`src/ui/motion.tsx`, `src/ui/Lottie.tsx`): each movement says a state. Lottie
  animations (drawn by `yarn lottie`, painted in the theme's colours) show what an action is
  at: joining the car, sending, waiting for the driver, the car working, done, failed.
  Screens slide in; a list being read shows placeholder rows. With Android's "Remove
  animations", nothing moves.
- Progress is measured wherever there is something to measure: a download (the row's bar,
  the button filling), an install or a file being sent (the dialog's bar and percentage,
  the activity bar's line), the installer's steps. Where the car gives no measure (it unpacks
  or checks a package), the dialog's bar moves without one.
- Going online: the app's own update is looked for when the app opens or comes back to the
  front, with no switch. So is the catalog when the app opens, and when the user asks
  (Apps › Check for new versions or a pull on the list). Analytics and scrubbed car crash
  reports ([crash-upload.md](crash-upload.md)) are on until turned off in More › Settings
  ([updates.md](updates.md)). Home Assistant is off until set up in More: then HA Bridge's
  values go to the user's own server while the app is in front and linked to the car
  ([home-assistant.md](home-assistant.md)). Nothing else goes online by itself.
- An app update that is downloaded shows a bar over the tabs (`UpdateBar`): Later, or Restart,
  which starts it now. Not while something runs with the car.
- A newer build on Google Play than the one running (what Play would install now, or the
  catalog's `phone` on another runtime) shows a bar over the tabs (`StoreBar`): Update (Play's
  update screen, else the store page), or Dismiss, which hides it until a newer build
  (`store/storeBuild.ts`, `store/playUpdate.ts`). On iOS the same bar names TestFlight (the
  catalog's `ios`) and Update opens it.
- The car: opening the app makes no connection. Reading its applications, an install, a
  setting or a tool page requests the network; Connect at start-up is the user's choice.
- A package's details list its permissions as the car's review does: "Uses: …" and
  "Can: …" (`src/protocol/permissions.ts`).
- The catalog (`https://nbtfoundry.github.io/catalog.json`) is kept; one read within a day
  can say *Up to date* (`listsNewest`). Betas (pre-releases) are opt-in: off by default, and
  turning them on asks first (`BetaOptIn`, from More or the Apps tab's row). A
  download is checked against the catalog's size and SHA-256 and lands in Downloads like a
  picked file; downloads run one at a time (`store/downloads.ts`).
- Patches (`store/patches.ts`, the manager's PROTOCOL.md "Patch updates"): when the car's NBT
  Manager takes them and the catalog has one made from the version the car runs (for NBT
  Manager itself, also the whole release compressed), only the patch is downloaded, kept in
  Downloads (*update from 1.6.0*) in the package's place, and sent. The button says its size.
  The package takes its place by itself when the patch does not check, when it is sent to
  another car, and when the car answers that it cannot use it: then it is downloaded and sent
  in the same action, and that patch is not tried again. The installer sends whole releases only.
- Head units: a car's NBT Manager names its unit when it is not an NBT EVO (`GET /v1/manager`,
  a fifth field; `src/protocol/platform.ts`). The catalog's `apps` are NBT EVO's, its
  `platforms.<id>.apps` another unit's (the NBT, `qnx6.5-x86`; the EntryNav2,
  `linux3.12-armv7hf`): a car is offered its
  own unit's list only, Discover saying *No apps for this head unit yet* when it is empty, and
  without a car NBT EVO's. Downloads keep one version per application and unit (another
  unit's marked with its name); a file that does not run on the car is never offered, and
  sending one anyway is refused before the car is joined. An EntryNav2 also takes NBT EVO
  packages that declare `runner` (`runsOn`): the catalog lists the same file for both.
- Applications download once a car is paired and its NBT Manager version read (it says which
  packages it reads); until then they show with a greyed Get or Update (`waitFor`). So does a
  version, from the catalog or this phone, that the car's NBT Manager cannot read (a newer
  package format, `managerReads`). Pressed, the greyed step says why and leads on: Pair a car,
  Read applications, or NBT Manager's page with the version it needs (`managerReading`). The
  app's page and its Versions say the same instead of Download. NBT Manager's own releases
  never wait.
- Installs, removals, pairing and developer keys are approved on the car, never on the
  phone. NBT Manager releases use their own update flow; from 0.5.2 the car starts the new
  one at once.
- Phone page (an installed application whose package declares `companion`): read every 2 s
  while shown; a malformed widget is left out (`src/protocol/companion.ts`). A list (bridge
  1.11) shows the rows the application gave, "21–40 of 312", Previous and Next: the phone asks
  for another window. After any tap the phone reads the page again after 0.3 s. A search
  widget is a button that opens a Google search in the browser; nothing goes to the car.
- A car paired over USB uses the cable for every request and never tries Wi-Fi (`car/transport.ts`).
  A car that stops answering fails the request after 5 s ("usb-lost"); with App Manager closed
  the handshake reports "Open App Manager" after 5 s (`UsbWire`).
- A Wi-Fi code another app hands over (`nbtmanager://pair?wifi=…`) opens Pair a car with it;
  nothing starts until the user taps.
- "What's new" (`src/whatsNew.ts`): once after an update that brings something, and again
  from About.
- Touch targets are at least 48 dp. Labels wrap, dialogs scroll, status always includes text.
- Thirteen languages (`src/i18n/`), following the phone's, English for any other; More ›
  Language chooses one. Each language is typed against the English keys; counts have a
  `.one` and an `.other` form, Czech, Polish and Russian a `.few` one too (`tn`). Application names, their settings and the car's own
  messages are shown as sent; the installer core's log stays English.

## State

The route is state in `App.tsx` (`src/route.ts`: tab, page, application, section, tool).
A screen starts afresh when its route or the selected car changes. Car writes are
serialized; late reads merge into the current record and never recreate a forgotten
pairing. Signed requests are queued; the car's network is held for 2 minutes after the app
goes to the background and 5 minutes without an action; the Home Assistant forward reads over
it without holding it. Preferences live in `preferences.json`; a default is not written. The
Home Assistant address, switch and token live in SecureStore.

Crash reporting has a dedicated disclosure acknowledgment, independent of the general update-list revision. Fresh and existing installations see the explanation before automatic collection starts; More retains its separate opt-out switch and shows a storage error if saving fails.

The installer first prepares its signed action package, showing a preparing
state and a retry action when downloading or verification fails. Once ready,
the existing Prepare, Method, Connect, Install and Finish steps are shown.
An accepted cached package works offline.

App icons come from the application's signed package or release catalog. The
Apps tab prefers the selected car's exact installed version; Downloads uses the
local package digest. Missing artwork uses a letter. Catalog artwork is cached
after its digest and PNG bounds are checked. Inventory refresh reads installed
icons over the authenticated link; rendering an icon never connects to a car.
Local import reads bounded ranges through CarLink and streams the reserved PNG
from the asset frame, without extracting game data. All package information on
the phone remains unverified until the car verifies and approves installation.

### Saved car connections

Your cars → Manage → Connection chooses USB or Wi-Fi on Android accessory-capable
phones. Adding Wi-Fi to a USB car scans the car's Wi-Fi code; adding USB verifies
the attached Manager with the existing key. After a successful signed read, the
saved preference changes and the other connection is retained for later switches.
A failure or cancellation keeps the current preference. The Manager listens on
both transports; this setting controls only the phone. Wi-Fi failures show a short
availability hint and, on supported Android phones, the path to switch to USB.

On Android the phone follows the cable for the selected car (`car/cableFollow.ts`):
when the car's NBT Manager accessory is plugged in (at start, on the attach intent,
back in the foreground), the car switches to USB as above, the attached Manager
verified with the car's key; when it is unplugged, a car with a saved Wi-Fi goes
back to it, joined at the next action. A failed switch (the phone locked, no
answer) is tried again at the next plugging in or when the app comes back to the
front, never in a loop. It waits while an action runs or waits, except for an action
still joining the car's Wi-Fi: that join stops at once, the car moves to the cable and
the action goes on there (`giveJoinToCable`). Every action takes the car's saved
connection when it starts, so queued ones follow a move; and an action that starts
while the car's cable is in goes by cable whatever the saved choice (Connect too):
the car moves to the cable first (`setCableFirst`), and only a cable that is not this
car's, or does not answer, leaves the action on the Wi-Fi. Needs the native `usbAttached` (the store builds after 1031 and
later); iOS keeps the chosen connection.
