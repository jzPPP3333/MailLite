#!/usr/bin/env python3
"""
Generate cross-platform MailLite desktop icons from web/public/icon-512.png:
- macOS: Apple HIG .icns (with comfortable margin) + 44x44 (@2x) template & unread menu bar PNGs
- Windows: Full-bleed (~94% canvas) multi-size .ico + sharp color & unread-dot tray .ico/.png (fixes small-icon issue)
- Linux: 512x512 PNG & tray icons
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_PNG = ROOT / "web" / "public" / "icon-512.png"
ASSETS_ICONS = ROOT / "desktop" / "assets" / "icons"
BUILD_ICONS = ROOT / "desktop" / "build" / "icons"


def trim_alpha(img: Image.Image) -> Image.Image:
    rgba = img.convert("RGBA")
    bbox = rgba.getbbox()
    if not bbox:
        return rgba
    return rgba.crop(bbox)


def fit_square(img: Image.Image, canvas_size: int, fill_ratio: float) -> Image.Image:
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    target = max(1, int(round(canvas_size * fill_ratio)))
    w, h = img.size
    scale = min(target / w, target / h)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
    x = (canvas_size - nw) // 2
    y = (canvas_size - nh) // 2
    canvas.alpha_composite(resized, (x, y))
    return canvas


def add_unread_badge(base: Image.Image) -> Image.Image:
    out = base.copy().convert("RGBA")
    size = out.size[0]
    draw = ImageDraw.Draw(out)
    r = max(4, int(round(size * 0.21)))
    cx = size - r - max(1, int(round(size * 0.04)))
    cy = r + max(1, int(round(size * 0.04)))
    border = max(2, int(round(size * 0.05)))
    # Crisp white halo + vivid red unread dot
    draw.ellipse(
        (cx - r - border, cy - r - border, cx + r + border, cy + r + border),
        fill=(255, 255, 255, 245),
    )
    draw.ellipse(
        (cx - r, cy - r, cx + r, cy + r),
        fill=(239, 68, 68, 255),
    )
    return out


def render_mac_menubar_template(size: int = 44, unread: bool = False) -> Image.Image:
    """Render a crisp 4x supersampled monochrome envelope icon for macOS Menu Bar."""
    s = size * 4
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    ink = (0, 0, 0, 255)
    pad_x = int(s * 0.10)
    pad_y = int(s * 0.20)
    x0, y0 = pad_x, pad_y
    x1, y1 = s - pad_x, s - pad_y
    radius = int(s * 0.13)
    stroke = max(4, int(s * 0.075))

    draw.rounded_rectangle((x0, y0, x1, y1), radius=radius, outline=ink, width=stroke)

    # Envelope V-flap
    mid_x = s // 2
    mid_y = int(y0 + (y1 - y0) * 0.52)
    flap_inset = int(s * 0.06)
    draw.line(
        [(x0 + flap_inset, y0 + flap_inset), (mid_x, mid_y), (x1 - flap_inset, y0 + flap_inset)],
        fill=ink,
        width=stroke,
        joint="curve",
    )

    if unread:
        r = int(s * 0.16)
        cx = s - r - int(s * 0.04)
        cy = r + int(s * 0.06)
        halo = int(s * 0.05)
        draw.ellipse(
            (cx - r - halo, cy - r - halo, cx + r + halo, cy + r + halo),
            fill=(0, 0, 0, 0),
        )
        draw.ellipse(
            (cx - r, cy - r, cx + r, cy + r),
            fill=(239, 68, 68, 255),
        )

    return img.resize((size, size), Image.Resampling.LANCZOS)


def build_macos_icns(mac_master: Image.Image, dst_icns: Path) -> None:
    if shutil.which("iconutil") is None:
        return
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "MailLite.iconset"
        iconset.mkdir(parents=True, exist_ok=True)
        specs = [
            (16, "icon_16x16.png"),
            (32, "icon_16x16@2x.png"),
            (32, "icon_32x32.png"),
            (64, "icon_32x32@2x.png"),
            (128, "icon_128x128.png"),
            (256, "icon_128x128@2x.png"),
            (256, "icon_256x256.png"),
            (512, "icon_256x256@2x.png"),
            (512, "icon_512x512.png"),
            (1024, "icon_512x512@2x.png"),
        ]
        for px, fname in specs:
            resized = mac_master.resize((px, px), Image.Resampling.LANCZOS)
            resized.save(iconset / fname, format="PNG")
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(dst_icns)],
            check=True,
        )


def main() -> int:
    if not SRC_PNG.exists():
        print(f"Source icon not found: {SRC_PNG}", file=sys.stderr)
        return 1

    ASSETS_ICONS.mkdir(parents=True, exist_ok=True)
    BUILD_ICONS.mkdir(parents=True, exist_ok=True)

    raw = Image.open(SRC_PNG).convert("RGBA")
    trimmed = trim_alpha(raw)

    # 1. Windows app icon: full-bleed 94% fill, multi-resolution ICO (never tiny in taskbar/tray)
    win_256 = fit_square(trimmed, 256, fill_ratio=0.94)
    win_256.save(
        BUILD_ICONS / "appicon.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    # 2. Universal 512x512 PNG for Linux / Wails metadata
    linux_512 = fit_square(trimmed, 512, fill_ratio=0.92)
    linux_512.save(BUILD_ICONS / "appicon.png", format="PNG")
    linux_512.save(ASSETS_ICONS / "appicon.png", format="PNG")

    # 3. macOS .icns with Apple HIG breathing room (~84% visual body)
    mac_1024 = fit_square(trimmed, 1024, fill_ratio=0.84)
    build_macos_icns(mac_1024, BUILD_ICONS / "appicon.icns")

    # 4. Windows / Linux Tray icons (normal + unread red dot)
    tray_64 = fit_square(trimmed, 64, fill_ratio=0.96)
    tray_64_unread = add_unread_badge(tray_64)

    tray_64.save(ASSETS_ICONS / "tray-color.png", format="PNG")
    tray_64_unread.save(ASSETS_ICONS / "tray-color-unread.png", format="PNG")
    tray_64.save(
        ASSETS_ICONS / "tray-color.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)],
    )
    tray_64_unread.save(
        ASSETS_ICONS / "tray-color-unread.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)],
    )

    # 5. macOS Menu Bar template icon (44x44 @2x) + unread red-dot icon
    mac_tpl = render_mac_menubar_template(44, unread=False)
    mac_unread = render_mac_menubar_template(44, unread=True)
    mac_tpl.save(ASSETS_ICONS / "tray-mac-template.png", format="PNG")
    mac_unread.save(ASSETS_ICONS / "tray-mac-unread.png", format="PNG")

    print(f"Generated desktop icons in {ASSETS_ICONS} and {BUILD_ICONS}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
