#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Draws the iPhone icon's dark and tinted variants (iOS 18 and later, `ios.icon` in
app.config.ts) from the NBTFoundry mark, placed as in assets/icon.png: the mark's 64-unit square
at 640 px, centred on 1024 px.

    python3 scripts/ios_icons.py [--site ../NBTFoundry.github.io]

- assets/icon-dark.png: the website's dark mark (site/assets/mark-dark.svg) on transparency;
  iOS puts its dark backdrop behind it.
- assets/icon-tinted.png: the mark in grey levels on black, opaque; iOS tints the light parts
  with the colour the user picked.
"""
import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1]
SIZE, MARK = 1024, 640
LIGHT, ACCENT = '#e8eef4', '#4d8fe0'   # mark-dark.svg's colours
# Tinted: white where the mark is light, the accent tile mid-grey so that it still stands apart.
VARIANTS = {
    'icon-dark': ({}, 'transparent'),
    'icon-tinted': ({LIGHT: '#ffffff', ACCENT: '#7a7a7a'}, '#000000'),
}
LICENSE = 'SPDX-FileCopyrightText: 2026 Fabien Poussin\nSPDX-License-Identifier: MPL-2.0\n'


def render(svg, background, dst, tmp):
    page = tmp / f'{dst.stem}.html'
    page.write_text(f'<!doctype html><body style="margin:0;background:{background}">'
                    f'<div style="width:{SIZE}px;height:{SIZE}px;display:grid;place-items:center">'
                    f'{svg}</div></body>')
    chromium = shutil.which('chromium-browser') or shutil.which('chromium') or 'google-chrome'
    subprocess.run([chromium, '--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1',
                    '--default-background-color=00000000', f'--window-size={SIZE},{SIZE}',
                    f'--screenshot={dst}', page.as_uri()], check=True, capture_output=True)
    opaque = [] if background == 'transparent' else ['-background', background, '-alpha', 'remove', '-alpha', 'off']
    subprocess.run(['magick', str(dst), '-crop', f'{SIZE}x{SIZE}+0+0', '+repage', *opaque, '-strip', str(dst)],
                   check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--site', type=Path, default=APP_ROOT.parent / 'NBTFoundry.github.io')
    args = parser.parse_args()
    mark = (args.site / 'site/assets/mark-dark.svg').read_text()
    mark = mark[mark.index('<svg'):].replace('width="64" height="64"', f'width="{MARK}" height="{MARK}"')
    with tempfile.TemporaryDirectory(prefix='nbt-icons-') as temporary:
        for name, (colours, background) in VARIANTS.items():
            svg = mark
            for old, new in colours.items():
                svg = svg.replace(old, new)
            dst = APP_ROOT / 'assets' / f'{name}.png'
            render(svg, background, dst, Path(temporary))
            dst.with_name(dst.name + '.license').write_text(LICENSE)
            print(dst.relative_to(APP_ROOT))


if __name__ == '__main__':
    main()
