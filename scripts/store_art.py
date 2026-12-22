#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Draws the App Store's product page header and search result artwork: a car screen from the
website with the phone app beside it, in the colours of the store screenshots.

    python3 scripts/store_art.py <captures> [--site ../NBTFoundry.github.io]

<captures> is the folder store_screens.py takes (apps-dark-stable and gauges-settings-dark are used).
Writes store/app-store/header.png (3840x1646, 21:9) and store/app-store/search.png (3840x2560, 3:2).
What matters stays inside Apple's safe areas (header: 1646x661 centred; search: 2168x1030 centred);
the rest is background that a device may crop away.

Also writes Google Play's feature graphic, store/feature-graphic.png (1024x500): the app's mark,
name and headline beside a car screen and the phone (the stable Apps tab, so no beta-only app and
no other mobile platform named: it suits either store).
"""
import argparse
import tempfile
from pathlib import Path

from store_screens import APP_ROOT, LICENSE, render, screen_png

OUT = APP_ROOT / 'store/app-store'
FEATURE = APP_ROOT / 'store/feature-graphic.png'
RATIO = 0.956 * 2400 / 1080 + 0.044     # a framed phone's height over its width

CSS = """
* { box-sizing: border-box; margin: 0; }
html, body { width: %(w)dpx; height: %(h)dpx; overflow: hidden; }
body {
  position: relative; font-family: "Noto Sans", sans-serif; color: #f4f6f9;
  background:
    radial-gradient(ellipse 55%% 70%% at 30%% 10%%, rgb(28 105 212 / 30%%), transparent 70%%),
    radial-gradient(ellipse 45%% 60%% at 80%% 100%%, rgb(255 106 26 / 14%%), transparent 70%%),
    #07090c;
}
.car, .side { position: absolute; border-radius: 22px; overflow: hidden; background: #1b1e24; padding: 14px;
  box-shadow: 0 0 0 2px #2c313a, 0 40px 100px rgb(0 0 0 / 60%%); }
.car img, .side img { display: block; width: 100%%; aspect-ratio: 8 / 3; object-fit: cover; border-radius: 10px; }
.side { opacity: 0.32; }
.phone { position: absolute; background: #1b1e24; padding: var(--b); border-radius: var(--r);
  box-shadow: 0 0 0 2px #2c313a, 0 40px 90px rgb(0 0 0 / 65%%); }
.screen { position: relative; border-radius: calc(var(--r) - var(--b)); overflow: hidden; }
.screen img { display: block; width: 100%%; }
.island { position: absolute; left: 50%%; top: 2.4%%; width: 29%%; height: 0; padding-top: 8.4%%;
  transform: translateX(-50%%); background: #000; border-radius: 999px; }
.caption { position: absolute; text-align: center; }
h1 { font-size: %(title)dpx; line-height: 1.06; font-weight: 700; letter-spacing: -0.02em; }
p { margin-top: 0.5em; font-size: %(sub)dpx; line-height: 1.3; color: #a7b1bd; }
"""


def box(cls, x, y, w, inner, extra=''):
    return f'<div class="{cls}" style="left:{x}px;top:{y}px;width:{w}px;{extra}">{inner}</div>'


def car(x, y, w, src, cls='car'):
    return box(cls, x, y, w, f'<img src="{src.as_uri()}">')


def phone(x, y, h, src, camera='island'):
    w = round(h / RATIO)
    return box('phone', x, y, w, f'<div class="screen"><img src="{src.as_uri()}"><div class="{camera}"></div></div>',
               f'--b:{round(w * 0.022)}px;--r:{round(w * 0.12)}px')


def car_height(w):
    return round((w - 28) * 3 / 8) + 28


def header(shots, screens):
    """3840x1646; safe area x 1097-2743, y 493-1154. No text: the app's name and icon sit below."""
    w, h = 3840, 1646
    cw, ph = 1360, 640
    cx, cy = 1110, 493 + (661 - car_height(cw)) // 2
    body = (car(-260, 620, 1240, screens / 'gauges-drive.webp', 'side')
            + car(2860, 620, 1240, screens / 'engine-drive.webp', 'side')
            + car(cx, cy, cw, screens / 'gauges.webp')
            + phone(2743 - round(ph / RATIO), 493 + (661 - ph) // 2, ph, shots['gauges-settings-dark']))
    return w, h, CSS % dict(w=w, h=h, title=0, sub=0), body


def search(shots, screens):
    """3840x2560; safe area x 836-3004, y 765-1795: the headline, the car screen and the phone."""
    w, h = 3840, 2560
    title, sub = 132, 72
    caption = ('<h1>New apps for your iDrive screen</h1>'
               '<p>For NBT and NBT EVO head units, installed from your phone.</p>')
    top = 765 + round(title * 1.06 + sub * 1.8) + 70          # below the caption
    ph = 1795 - top
    pw = round(ph / RATIO)
    cw = 1560
    group = cw + pw - 100                                     # the phone overlaps the car screen
    cx = (w - group) // 2
    cy = top + (ph - car_height(cw)) // 2
    body = (car(cx - 1500 - 60, cy + 60, 1500, screens / 'gauges-drive.webp', 'side')
            + car(cx + group + 60, cy + 60, 1500, screens / 'engine-drive.webp', 'side')
            + box('caption', 836, 765, 2168, caption)
            + car(cx, cy, cw, screens / 'gauges.webp')
            + phone(cx + group - pw, top, ph, shots['apps-dark-stable']))
    return w, h, CSS % dict(w=w, h=h, title=title, sub=sub), body


def feature(shots, screens):
    """1024x500 for Google Play: the mark, the name and the headline left, a car screen and the
    phone right (the phone runs off the bottom edge)."""
    w, h = 1024, 500
    mark = (APP_ROOT / 'assets/icon-dark.png').as_uri()
    text = (f'<div style="position:absolute;left:56px;top:92px;width:500px">'
            f'<div style="display:flex;align-items:center;gap:22px">'
            f'<img src="{mark}" style="width:92px;height:92px;margin:-10px">'
            f'<div style="font-size:58px;font-weight:700;letter-spacing:-0.01em">NBT Manager</div></div>'
            f'<div class="eyebrow">NBTFoundry</div>'
            f'<h1>New apps for your<br>iDrive screen</h1>'
            f'<p>For NBT and NBT EVO head units:<br>installed from your phone, approved on the car.</p></div>')
    cw = 430
    ph = 560
    body = (text
            + box('car', 560, 64, cw, f'<img src="{(screens / "gauges.webp").as_uri()}">',
                  'padding:8px;border-radius:14px')
            + phone(744, 150, ph, shots['apps-dark-stable'], 'dot'))
    css = CSS % dict(w=w, h=h, title=40, sub=19) + """
body { background:
    radial-gradient(ellipse 70% 90% at 20% 0%, rgb(28 105 212 / 26%), transparent 70%),
    radial-gradient(ellipse 60% 70% at 70% 100%, rgb(255 106 26 / 14%), transparent 70%), #07090c; }
.eyebrow { display: flex; align-items: center; gap: 12px; margin-top: 34px; font-weight: 700; font-size: 15px;
  letter-spacing: 0.24em; text-transform: uppercase; color: #c9d2dd; }
.eyebrow::before { content: ""; width: 34px; height: 4px; background: #ff6a1a; border-radius: 2px; }
h1 { margin-top: 14px; } p { margin-top: 12px; }
.car img { border-radius: 7px; }
.dot { position: absolute; left: 50%; top: 2.6%; width: 3.4%; height: 0; padding-top: 3.4%;
  transform: translateX(-50%); background: #000; border-radius: 50%; }
"""
    return w, h, css, body


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('captures', type=Path)
    parser.add_argument('--site', type=Path, default=APP_ROOT.parent / 'NBTFoundry.github.io')
    args = parser.parse_args()
    screens = args.site.resolve() / 'site/screens'
    with tempfile.TemporaryDirectory(prefix='nbt-art-') as temporary:
        tmp = Path(temporary)
        shots = {}
        for name in ('apps-dark-stable', 'gauges-settings-dark'):
            shots[name] = tmp / f'{name}.png'
            screen_png(args.captures / f'{name}.png', shots[name])
        for name, draw in (('header', header), ('search', search), ('feature', feature)):
            w, h, css, body = draw(shots, screens)
            dst = FEATURE if name == 'feature' else OUT / f'{name}.png'
            render(f'<!doctype html><html><head><meta charset="utf-8"><style>{css}</style></head>'
                   f'<body>{body}</body></html>', (w, h), dst, tmp)
            Path(f'{dst}.license').write_text(LICENSE)
            print(dst.relative_to(APP_ROOT))


if __name__ == '__main__':
    main()
