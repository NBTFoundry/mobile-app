---
name: app-catalog
description: Maintain the online application catalog, landing page and phone app artwork. Use when listing or withdrawing apps, changing catalog fields, resolving release icons or updating the Apps tab's catalog behavior.
---
<!-- SPDX-License-Identifier: MPL-2.0 -->
# The online catalog

| Side | Files |
| --- | --- |
| `NBTFoundry/NBTFoundry.github.io` (checkout `../NBTFoundry.github.io`) | `apps.json` (the allowlist), `tools/build_catalog.py` (writes `catalog.json`), `tools/play_build.py` and `tools/testflight_build.py` (read `NBTFoundry/mobile-app`'s `store-builds/builds.json`), `tools/nbt_files.py` (verifies packages), `tools/catalog_icons.py` (copies repository PNGs), `site/`, `tools/render_site.py`, `.github/workflows/pages.yml` |
| Phone (this repository) | `src/store/catalog.ts` (parse, cache, `releaseFor`, `onlineUpdate`), `src/store/appIcons.ts` (artwork validation/cache), `src/store/appCovers.ts` (screenshots), `src/protocol/packageIcon.ts` (local package presentation), `src/car/appIcons.ts` (installed car icons), `src/store/appList.ts`, `src/ui/AppIcon.tsx`, `tests/catalog.test.ts`, `tests/appIcons.test.ts` |

The workflow runs on push, when a release run starts it (the manager's
`update-catalog` action, last job of `release.yml` and `app-release.yml`, with
the catalog application's secrets in the repository's `catalog` environment,
including `NBTFoundry/mobile-app` `v*` releases when configured), every 30
minutes when GitHub's schedule allows, and by hand. It lists, per app, the
newest six releases: stable ones and the pre-releases newer than the newest
stable one (every new app release is one until marked stable by hand), the older ones for the phone's Versions page,
each with its capabilities (`uses`), verifying every file against the
manager's `release/*.pem` on its `main`.
The phone downloads only `https://github.com/<repo>/releases/download/…`,
checks size, SHA-256, app id and sequence, then adds it to the library like
a picked file; the car verifies the signature.

## App-owned artwork

The source is the app repository's `release/icon.png`, with its editable artwork
and licence alongside (port-package). The Manager mark is the phone's only
bundled app artwork; the other apps use supplied PNGs or a letter fallback.
An app-only icon update ships with that app and a catalog rebuild.

- **Catalog:** `iconSource: "release/icon.png"` in the website's `apps.json`.
  Fetch it directly from the app's release tag. The builder writes a
  content-addressed PNG and `icon`/`iconSha256` on the release and app records;
  rendering copies those files into `icons/`. Keep the lookup independent of
  `.nbt` extraction, and prefer per-release artwork on the phone.
- **Community:** keep `repo: "NBTFoundry/community-apps"`. Resolve
  `apps/<id>.json` at `<id>-vX.Y.Z`, check its version matches, then read the PNG
  from its author repository and pinned commit. `iconSource` belongs to the
  website allowlist, not the community submission JSON. Author instructions:
  [community app icon guide](https://github.com/NBTFoundry/community-apps/blob/main/docs/app-icons.md).
- **Phone cache:** catalog artwork is restricted to the catalog origin and
  checked against its full SHA-256. `src/store/appIcons.ts` bounds and validates
  the PNG. Installed artwork is keyed by car/app/sequence and fetched during an
  explicit inventory refresh through `/v1/apps/icon`; rendering never connects
  to the car. Preserve old-Manager unsupported-route and missing-icon fallback.
- **Local packages:** use the bounded native `CarLink.readRange` and streaming
  parser in `packageIcon.ts`. Check the Zstd window bound before allocation and
  read only the reserved presentation entries within the scan limit; keep game
  data out of preview decoding. Native reader changes require a store build
  (phone-build).

- **Screenshots:** `cover: "screens/<name>.webp"` in the website's `apps.json` (8:3, in
  `site/screens/`, with its `.license` file) is the landing page's capture and the phone's
  screenshot on the application's page in Discover. The builder adds `coverSha256` from the
  file; the phone (`src/store/appCovers.ts`, `src/ui/AppCover.tsx`) takes WebP only, at most
  400 KB, from the catalog origin's `screens/`, checked against that digest, fetched when the
  page opens. Tests: `tests/appCovers.test.ts`.

Check missing, malformed, oversized and stale-version artwork with
`tests/appIcons.test.ts`; repository lookup changes also run the website's
`tests/test_catalog_icons.py`. On publication, compare the released source PNG,
catalog digest and served PNG; older releases may retain fallback artwork.

## Tasks

- **List an app:** add it to `apps.json` (fields: that repository's README),
  including `iconSource` when it has app-owned artwork, commit, push. It shows
  "Coming soon" until its first release.
- **Withdraw a version:** its version in the app's `withdrawn`.
- **Rebuild now** (a release edited by hand, a release run whose `catalog`
  job warned or failed): `gh workflow run pages -R NBTFoundry/NBTFoundry.github.io`,
  then `curl -s https://nbtfoundry.github.io/catalog.json`. A release left out
  shows as a `::warning::` in the run's Catalog step.
- **Locally:** `python3 -I -m unittest discover -s tests`, then
  `GITHUB_TOKEN=$(gh auth token) python3 -I tools/build_catalog.py --keys
  ../manager/release --output out/catalog.json` (writes PNGs in `out/icons`), then
  `python3 -I tools/render_site.py --catalog out/catalog.json --output _site`.
- **Format change:** both sides in step: the writer, `site/apps.js`, the
  phone's `parseCatalog` (unknown fields are ignored, so adding one is safe;
  removing or retyping one breaks installed phones: bump `schema` and say so),
  the repository README's "Catalog" section, then refresh
  `tests/fixtures/catalog.json` from the live URL.
- **Landing page:** edit `site/`, render, and look at it with
  `chromium-browser --headless=new --allow-file-access-from-files --screenshot`
  (`apps.js` fetches `catalog.json`) in light
  (`--blink-settings=preferredColorScheme=1`) and dark; headless windows are
  at least 500 px wide.
- **Schedule stopped:** GitHub pauses it after 60 days without a commit
  there; re-enable it under Actions.
