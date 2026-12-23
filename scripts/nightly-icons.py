#!/usr/bin/env python3
"""Build Ouijit Nightly's icon.icns, icon.ico and icon.png from a square source image.

Usage: scripts/nightly-icons.py [source.png]   (needs Pillow)

Laid out like src/assets/icons/icon.png: a rounded square over 80% of the canvas,
the margin macOS expects of a Dock icon.
"""

import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "src" / "assets" / "icons-nightly"
SIZE = 1024
TILE = round(SIZE * 0.8)
RADIUS = round(TILE * 0.225)
SUPERSAMPLE = 4

source = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT / "source-256.png"
image = Image.open(source).convert("RGB")
if image.width != image.height:
    sys.exit(f"{source} is not square")
if image.width < SIZE:
    print(f"warning: {source.name} is {image.width}px, so the icon is upscaled; ship from at least {SIZE}px")

mask = Image.new("L", (TILE * SUPERSAMPLE,) * 2)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, *(TILE * SUPERSAMPLE - 1,) * 2), RADIUS * SUPERSAMPLE, fill=255)

icon = Image.new("RGBA", (SIZE, SIZE))
offset = (SIZE - TILE) // 2
icon.paste(
    image.resize((TILE, TILE), Image.Resampling.LANCZOS),
    (offset, offset),
    mask.resize((TILE, TILE), Image.Resampling.LANCZOS),
)

icon.save(OUT / "icon.icns")
icon.save(OUT / "icon.ico", sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
icon.resize((512, 512), Image.Resampling.LANCZOS).save(OUT / "icon.png", optimize=True)
