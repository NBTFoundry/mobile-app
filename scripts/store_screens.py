#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Composes the store screenshots from raw captures of the app: a caption over a framed phone,
in the colours of the website. Renders each image with headless Chromium.

    python3 scripts/store_screens.py <captures> [--store ios|play|both] [--site ../NBTFoundry.github.io]

<captures> holds full-screen PNGs of the app (1080x2400, Pixel 6 emulator with the desk car,
scripts/host_car.py --manager <a real version>, packages with the apps' own release/package.args
and catalog versions; capture_screens.py --frame names the rest): apps-dark, apps-light,
discover-tools-dark (Discover, Tools unfolded), gauges-store-dark (Gauges' page in Discover),
car-dark, confirm-dark, gauges-settings-dark, theme-BMW, theme-MINI and theme-Supra (the car
renamed My BMW, My MINI, My Supra in Car › Rename), plus the same Apps tab captures with Beta
releases off and Android Auto uninstalled, suffixed -stable (the iPhone set: no beta-only apps, no
other mobile platform named). The status bar is painted over with the app's own background, so
neither set shows Android's.

Writes store/app-store/6.3/<n>-<name>.png (1206x2622, iPhone 6.3"), store/app-store/6.9/ (1320x2868,
iPhone 6.9") and store/screenshots/<n>-<name>.png (1080x1920, Google Play), each with its .license
file.
"""
import argparse
import html
import shutil
import subprocess
import tempfile
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1]
STATUS_BAR = 130          # device pixels of the Android status bar at the top of a capture
# Each set: the store its captures and camera follow, its size, its folder.
SETS = {'ios-6.3': ('ios', (1206, 2622), APP_ROOT / 'store/app-store/6.3'),
        'ios-6.9': ('ios', (1320, 2868), APP_ROOT / 'store/app-store/6.9'),
        'play': ('play', (1080, 1920), APP_ROOT / 'store/screenshots')}
LICENSE = 'SPDX-FileCopyrightText: 2026 Fabien Poussin\nSPDX-License-Identifier: MPL-2.0\n'

# kind, name, eyebrow, title, subtitle, captures per store, how far down each capture shows (device
# pixels; phones run off the bottom), and a car screen from the website above the phone.
SLIDES = [
    ('single', 'apps', 'NBT Manager', 'New apps for your iDrive screen',
     'For NBT and NBT EVO head units. Installed from your phone, approved on the car.',
     {'ios': 'apps-dark-stable', 'play': 'apps-dark'}, {'ios': 1390, 'play': 1390}, 'screens/gauges.webp'),
    ('single', 'discover', 'Discover', 'Find your next app',
     'Tools, games and emulators from the NBTFoundry catalog.',
     {'ios': 'gauges-store-dark', 'play': 'discover-tools-dark'}, {'ios': 1560, 'play': 1720}, None),
    ('single', 'car', 'Your car', 'Your car at a glance',
     'NBT Manager’s version, self test, crash reports and logs, over the car’s Wi-Fi or USB.',
     {'ios': 'car-dark', 'play': 'car-dark'}, {'ios': 1560, 'play': 1560}, 'screens/gauges-drive.webp'),
    ('single', 'confirm', 'Installs', 'Nothing installs without you',
     'The car checks every package, and you confirm it on iDrive.',
     {'ios': 'confirm-dark', 'play': 'confirm-dark'}, {'ios': 1760, 'play': 1760}, None),
    ('single', 'settings', 'Settings', 'Change settings while an app runs',
     'Each app’s options, its log and crash reports, from the phone.',
     {'ios': 'gauges-settings-dark', 'play': 'gauges-settings-dark'}, {'ios': 2080, 'play': 2080}, None),
    ('trio', 'themes', 'Themes', 'Takes your car’s look',
     'BMW, MINI or Supra: the app follows the car you select.',
     {'ios': ['theme-MINI-stable', 'theme-BMW-stable', 'theme-Supra-stable'],
      'play': ['theme-MINI', 'theme-BMW', 'theme-Supra']}, None, None),
    ('duo', 'light-dark', 'Appearance', 'Light or dark, like your phone',
     'Thirteen languages. No account, no ads.',
     {'ios': ['apps-light-stable', 'apps-dark-stable'], 'play': ['apps-light', 'apps-dark']}, None, None),
]

CSS = """
* { box-sizing: border-box; margin: 0; }
html, body { width: %(w)dpx; height: %(h)dpx; overflow: hidden; }
body {
  position: relative; font-family: "Noto Sans", sans-serif; color: #f4f6f9;
  background:
    radial-gradient(ellipse 90%% 45%% at 30%% 0%%, rgb(28 105 212 / 26%%), transparent 70%%),
    radial-gradient(ellipse 70%% 35%% at 85%% 100%%, rgb(255 106 26 / 12%%), transparent 70%%),
    #07090c;
}
.caption { position: absolute; left: %(pad)dpx; right: %(pad)dpx; top: %(top)dpx; }
.eyebrow { display: flex; align-items: center; gap: %(gap)dpx; font-weight: 700; font-size: %(eyebrow)dpx;
  letter-spacing: 0.24em; text-transform: uppercase; color: #c9d2dd; }
.eyebrow::before { content: ""; width: %(bar)dpx; height: %(barh)dpx; background: #ff6a1a; border-radius: 2px; }
h1 { margin-top: %(gap)dpx; font-size: %(title)dpx; line-height: 1.06; font-weight: 700; letter-spacing: -0.02em; }
p { margin-top: %(gap)dpx; font-size: %(sub)dpx; line-height: 1.35; color: #a7b1bd; }
.car { position: absolute; left: %(pad)dpx; right: %(pad)dpx; border-radius: %(radius)dpx; overflow: hidden;
  border: 2px solid #252a32; box-shadow: 0 24px 60px rgb(0 0 0 / 50%%); }
.car img { display: block; width: 100%%; aspect-ratio: 8 / 3; object-fit: cover; }
.phone { position: absolute; background: #1b1e24; border-radius: var(--r); padding: var(--b);
  box-shadow: 0 0 0 2px #2c313a, 0 40px 90px rgb(0 0 0 / 55%%); }
.screen { position: relative; border-radius: calc(var(--r) - var(--b)); overflow: hidden; }
.screen img { display: block; width: 100%%; }
.island { position: absolute; left: 50%%; top: 2.4%%; width: 29%%; height: 0; padding-top: 8.4%%;
  transform: translateX(-50%%); background: #000; border-radius: 999px; }
.dot { position: absolute; left: 50%%; top: 2.6%%; width: 3.4%%; height: 0; padding-top: 3.4%%;
  transform: translateX(-50%%); background: #000; border-radius: 50%%; }
.label { position: absolute; font-weight: 700; letter-spacing: 0.24em; color: #8e99a6; text-align: center; }
"""


def screen_png(src: Path, dst: Path):
    """The capture with its status bar painted in the app's background, sampled just below it."""
    colour = subprocess.run(['magick', str(src), '-format', f'%[pixel:p{{6,{STATUS_BAR + 12}}}]', 'info:'],
                            check=True, capture_output=True, text=True).stdout.strip()
    subprocess.run(['magick', str(src), '-fill', colour, '-draw', f'rectangle 0,0 1079,{STATUS_BAR - 1}',
                    str(dst)], check=True)


def phone(store, src):
    camera = '<div class="island"></div>' if store == 'ios' else '<div class="dot"></div>'
    return f'<div class="phone"><div class="screen"><img src="{src.as_uri()}">{camera}</div></div>'


# Places the phones under the caption once the browser has laid it out: as large as the room allows,
# and a single phone so that its capture shows down to `show` at the bottom edge.
LAYOUT = """
const [W, H, G, kind, show, maxW] = %s;
const capBottom = document.querySelector('.caption').getBoundingClientRect().bottom;
const phones = [...document.querySelectorAll('.phone')];
const labels = [...document.querySelectorAll('.label')];
const ratio = 0.956 * 2400 / 1080 + 0.044;          // a phone's height over its width
function place(el, w, left, top) {
  el.style.width = w + 'px'; el.style.left = left + 'px'; el.style.top = top + 'px';
  el.style.setProperty('--b', Math.round(w * 0.022) + 'px');
  el.style.setProperty('--r', Math.round(w * 0.12) + 'px');
}
if (kind === 'single') {
  let top = capBottom + 2 * G;
  const car = document.querySelector('.car');
  const carH = car ? car.getBoundingClientRect().height + 2 * G : 0;
  top += carH;
  let w = (H - top) / (0.022 + show * 0.956 / 1080);
  if (w > maxW) { w = maxW; top = H - w * (0.022 + show * 0.956 / 1080); }
  if (car) car.style.top = (capBottom + 2 * G + (top - capBottom - 2 * G - carH) / 2) + 'px';
  place(phones[0], w, (W - w) / 2, top);
} else if (kind === 'trio') {
  const room = H - capBottom - 3 * G - 1.6 * G - 2 * G;
  const mid = Math.min(room / ratio, maxW * 0.62), side = mid * 0.84;
  const top = capBottom + 3 * G;
  const lefts = [W * 0.035, (W - mid) / 2, W - side - W * 0.035];
  place(phones[0], side, lefts[0], top + mid * 0.1);
  place(phones[1], side, lefts[2], top + mid * 0.1);
  place(phones[2], mid, lefts[1], top);
  // Under the middle phone, each label centred on what shows of its phone.
  const spans = [[lefts[0], lefts[1]], [lefts[1], lefts[1] + mid], [lefts[1] + mid, lefts[2] + side]];
  spans.forEach(([a, b], i) => {
    labels[i].style.left = a + 'px'; labels[i].style.width = (b - a) + 'px';
    labels[i].style.top = (top + mid * ratio + G) + 'px';
  });
} else {
  const drop = W * 0.1;
  const room = H - capBottom - 3 * G - drop - G;
  const w = Math.min(room / ratio, maxW * 0.68);
  const top = capBottom + 3 * G;
  place(phones[0], w, W * 0.05, top);
  place(phones[1], w, W - w - W * 0.05, top + drop);
}
"""


def page(store, size, slide, shots, site):
    kind, name, eyebrow, title, sub, captures, show, car = slide
    w, h = size
    pad = round(w * 0.075)
    gap = round(w * 0.022)
    css = CSS % dict(w=w, h=h, pad=pad, top=round(w * 0.1), gap=gap, eyebrow=round(w * 0.031),
                     bar=round(w * 0.045), barh=max(4, round(w * 0.0045)), title=round(w * 0.078),
                     sub=round(w * 0.037), radius=round(w * 0.018))
    body = (f'<div class="caption"><div class="eyebrow">{html.escape(eyebrow)}</div>'
            f'<h1>{html.escape(title)}</h1><p>{html.escape(sub)}</p></div>')
    names = captures[store] if isinstance(captures[store], list) else [captures[store]]
    if kind == 'trio':                             # the middle phone last, in front
        names = [names[0], names[2], names[1]]
        body += ''.join(f'<div class="label" style="font-size:{round(w * 0.03)}px">{label}</div>'
                        for label in ('MINI', 'BMW', 'SUPRA'))
    if car:
        body += f'<div class="car"><img src="{(site / car).as_uri()}"></div>'
    body += ''.join(phone(store, shots[n]) for n in names)
    params = [w, h, gap, kind, show[store] if show else 0, round(w * 0.86)]
    script = LAYOUT % repr(params).replace("'", '"')
    return (f'<!doctype html><html><head><meta charset="utf-8"><style>{css}</style></head>'
            f'<body>{body}<script>{script}</script></body></html>')


def render(page_html, size, dst, tmp):
    source = tmp / f'{dst.stem}.html'
    source.write_text(page_html)
    chromium = shutil.which('chromium-browser') or shutil.which('chromium') or 'google-chrome'
    # A short window leaves its bottom unpainted in headless Chromium: at least 1000 high, cropped below.
    subprocess.run([chromium, '--headless=new', '--hide-scrollbars', '--allow-file-access-from-files',
                    '--force-device-scale-factor=1', f'--window-size={size[0]},{max(size[1], 1000)}',
                    f'--screenshot={dst}', source.as_uri()], check=True, capture_output=True)
    subprocess.run(['magick', str(dst), '-crop', f'{size[0]}x{size[1]}+0+0', '+repage', '-alpha', 'off',
                    '-strip', str(dst)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('captures', type=Path)
    parser.add_argument('--store', choices=('ios', 'play', 'both'), default='both')
    parser.add_argument('--site', type=Path, default=APP_ROOT.parent / 'NBTFoundry.github.io')
    args = parser.parse_args()
    sets = [name for name, (store, _, _) in SETS.items() if args.store in ('both', store)]
    with tempfile.TemporaryDirectory(prefix='nbt-store-') as temporary:
        tmp = Path(temporary)
        shots = {}
        for capture in sorted(args.captures.glob('*.png')):
            shots[capture.stem] = tmp / capture.name
            screen_png(capture, shots[capture.stem])
        for name in sets:
            store, size, out = SETS[name]
            out.mkdir(parents=True, exist_ok=True)
            for old in out.glob('*.png*'):
                old.unlink()
            for n, slide in enumerate(SLIDES, 1):
                dst = out / f'{n}-{slide[1]}.png'
                render(page(store, size, slide, shots, args.site.resolve() / 'site'), size, dst, tmp)
                if shutil.which('pngquant'):
                    subprocess.run(['pngquant', '--force', '--skip-if-larger', '--output', str(dst), '--', str(dst)])
                Path(f'{dst}.license').write_text(LICENSE)
                print(dst.relative_to(APP_ROOT))


if __name__ == '__main__':
    main()
