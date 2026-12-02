#!/usr/bin/env python3
"""Generate the KKR POS tablet launcher icons from the desktop icon source.

Source: ../src-tauri/icons/icon.png (512x512, burnt-orange #B45309 + cream
"KKR DESKTOP POS" mark — same branding as the desktop app).

Outputs (under app/src/main/res/):
  mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png        (48..192)
  mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_round.png  (48..192)
  drawable-nodpi/ic_launcher_foreground.png                        (432, adaptive)
  mipmap-anydpi-v26/ic_launcher.xml + ic_launcher_round.xml       (adaptive)
  values/ic_launcher_background.xml                                (adaptive bg color)

Adaptive design: background = the icon's own orange (#B45309); foreground =
the full icon artwork scaled into the adaptive safe zone, so the icon's own
orange margin blends seamlessly into the background under any OEM mask.
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SRC = HERE.parent / "src-tauri" / "icons" / "icon.png"
RES = HERE / "app" / "src" / "main" / "res"

BG = (180, 83, 9)  # #B45309 — sampled from the source icon corners

DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}

ADAPTIVE_XML = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
"""

BG_COLOR_XML = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#B45309</color>
</resources>
"""


def circle_crop(im: Image.Image, size: int) -> Image.Image:
    im = im.resize((size, size), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size, size), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def main() -> None:
    src = Image.open(SRC).convert("RGB")
    assert src.size == (512, 512), f"unexpected source size {src.size}"

    for density, size in DENSITIES.items():
        d = RES / f"mipmap-{density}"
        d.mkdir(parents=True, exist_ok=True)
        src.resize((size, size), Image.LANCZOS).save(d / "ic_launcher.png")
        circle_crop(src, size).save(d / "ic_launcher_round.png")

    # Adaptive foreground: 432x432 (108dp @ xxxhdpi), artwork inside safe zone.
    fg = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
    art = src.resize((300, 300), Image.LANCZOS).convert("RGBA")
    fg.paste(art, ((432 - 300) // 2, (432 - 300) // 2))
    nodpi = RES / "drawable-nodpi"
    nodpi.mkdir(parents=True, exist_ok=True)
    fg.save(nodpi / "ic_launcher_foreground.png")

    anydpi = RES / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    (anydpi / "ic_launcher.xml").write_text(ADAPTIVE_XML)
    (anydpi / "ic_launcher_round.xml").write_text(ADAPTIVE_XML)

    values = RES / "values"
    values.mkdir(parents=True, exist_ok=True)
    (values / "ic_launcher_background.xml").write_text(BG_COLOR_XML)

    print("icons generated under", RES)


if __name__ == "__main__":
    main()
