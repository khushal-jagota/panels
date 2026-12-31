"""Make every Regular Staff app icon file from one master picture.

Usage: python3 scripts/app-icons/make_app_icons.py helmet-95
       python3 scripts/app-icons/make_app_icons.py centered-83-original
       python3 scripts/app-icons/make_app_icons.py side-glance-edge
       python3 scripts/app-icons/make_app_icons.py deadpan-helmet-22
       python3 scripts/app-icons/make_app_icons.py emerald-drape-17

The masters are the 1024px pictures beside this script. They stay out of
assets/, which the desktop app packs and the server serves. Runs on a Mac,
because the Mac icon needs actool from Xcode 26 or later. Requires Pillow.
The written files are committed build inputs; nothing else needs Python.
"""

import base64
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parents[2]
MASTERS = Path(__file__).resolve().parent
APP_ICON_SET = ROOT / "ios/RegularStaff/Assets.xcassets/AppIcon.appiconset"
UPDATE_ICON = ROOT / "ios/RegularStaff/Assets.xcassets/update-app-icon.imageset/icon-192.png"
DESKTOP = ROOT / "desktop/resources"
STATIC = ROOT / "static"
SITE = ROOT / "site/index.html"
CANVAS = 1024
LANCZOS = Image.Resampling.LANCZOS

HELMET = {"background": (252, 203, 4)}
ICONS = {
    "helmet-95": {"file": "helmet-95.png", **HELMET},
    "centered-83-original": {"file": "centered-83-original.png", **HELMET},
    "side-glance-edge": {"file": "side-glance-edge.png", **HELMET},
    "deadpan-helmet-22": {"file": "deadpan-helmet-22.jpg", **HELMET},
    "emerald-drape-17": {"file": "emerald-drape-17.jpg", "background": None},
}


def cut_out(art, background):
    """Return the figure's alpha mask: everything not joined to the border background."""
    distance = ImageChops.difference(art, Image.new("RGB", art.size, background)).convert("L")
    near = distance.point(lambda value: 255 if value < 70 else 0)
    mask = near.copy()
    for seed in [(0, 0), (CANVAS - 1, 0), (0, CANVAS // 2), (CANVAS - 1, CANVAS // 2)]:
        if mask.getpixel(seed) == 255:
            ImageDraw.floodfill(mask, seed, 128)
    figure = mask.point(lambda value: 0 if value == 128 else 255)
    figure = figure.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(5))
    return figure.filter(ImageFilter.GaussianBlur(1.2))


def dark(art, figure):
    """The figure on a transparent ground, lifted so it reads on the system's dark tile."""
    lifted = ImageEnhance.Brightness(art).enhance(1.45)
    lifted = ImageEnhance.Color(lifted).enhance(1.1).convert("RGBA")
    lifted.putalpha(figure)
    return lifted


def tinted(art, figure):
    """A grayscale figure on transparency. iOS colours it by brightness."""
    gray = ImageOps.autocontrast(art.convert("L"), cutoff=1)
    gray = gray.point(lambda value: round(110 + value * 145 / 255))
    out = Image.merge("RGBA", (gray, gray, gray, figure))
    return out


def mac(art):
    """The pre-26 macOS shape: an 824px rounded body with a soft shadow. Only icon.png uses it."""
    body, corner, scale = 824, 185, 4
    margin = (CANVAS - body) // 2
    mask = Image.new("L", (CANVAS * scale, CANVAS * scale))
    ImageDraw.Draw(mask).rounded_rectangle(
        (margin * scale, margin * scale, (margin + body) * scale - 1, (margin + body) * scale - 1),
        radius=corner * scale,
        fill=255,
    )
    mask = mask.resize((CANVAS, CANVAS), LANCZOS)
    shadow_mask = Image.new("L", (CANVAS, CANVAS))
    shadow_mask.paste(mask, (0, 12))
    shadow_mask = shadow_mask.filter(ImageFilter.GaussianBlur(12)).point(lambda value: round(value * 0.3))
    shadow = Image.new("RGBA", (CANVAS, CANVAS), "black")
    shadow.putalpha(shadow_mask)
    body_art = Image.new("RGBA", (CANVAS, CANVAS))
    body_art.paste(art.convert("RGBA").resize((body, body), LANCZOS), (margin, margin))
    body_art.putalpha(mask)
    return Image.alpha_composite(shadow, body_art)


def maskable(art, scale=0.93):
    """Android can cut an icon to a circle and keeps only the middle 80%. The figure still stands on the lower edge."""
    side = round(CANVAS * scale)
    left, top = (CANVAS - side) // 2, CANVAS - side
    out = Image.new("RGB", (CANVAS, CANVAS))
    small_art = art.resize((side, side), LANCZOS)
    mirrored = ImageOps.mirror(small_art)
    # The felt goes on past the picture as its own mirror image.
    row = Image.new("RGB", (CANVAS, side))
    row.paste(mirrored, (left - side, 0))
    row.paste(mirrored, (left + side, 0))
    row.paste(small_art, (left, 0))
    out.paste(ImageOps.flip(row), (0, top - side))
    out.paste(row, (0, top))
    return out


def write_mac_icon(art, folder):
    """Compile the Mac app icon the way Xcode does: an Icon Composer file through actool.

    macOS 26 and later draw an icon that comes only as a pre-shaped icns inside a grey
    plate at 16 and 32 px. From the asset catalog's square art, macOS cuts the shape
    itself at every size and appearance. The app names the catalog's icon in
    CFBundleIconName (desktop/electron-builder.yml). The catalog also holds flat images
    for earlier macOS, and actool writes a fallback icns.
    """
    with tempfile.TemporaryDirectory() as scratch:
        source = Path(scratch) / "RegularStaff.icon"
        (source / "Assets").mkdir(parents=True)
        save(art, source / "Assets/art.png")
        # Translucency lets the system fill show through, which paled the art in light mode.
        (source / "icon.json").write_text(json.dumps({
            "groups": [{
                "layers": [{"image-name": "art.png", "name": "art"}],
                "translucency": {"enabled": False, "value": 0.5},
            }],
            "supported-platforms": {"squares": ["macOS"]},
        }, indent=2) + "\n")
        compiled = Path(scratch) / "compiled"
        compiled.mkdir()
        subprocess.run([
            "xcrun", "actool", str(source), "--compile", str(compiled),
            "--output-format", "human-readable-text", "--errors", "--warnings",
            "--output-partial-info-plist", str(compiled / "partial.plist"),
            "--app-icon", "RegularStaff", "--enable-on-demand-resources", "NO",
            "--development-region", "en", "--target-device", "mac",
            "--minimum-deployment-target", "12.0", "--platform", "macosx",
        ], check=True, stdout=subprocess.DEVNULL)
        (folder / "Assets.car").write_bytes((compiled / "Assets.car").read_bytes())
        (folder / "icon.icns").write_bytes((compiled / "RegularStaff.icns").read_bytes())


def small(art, size):
    face = art.resize((size * 4, size * 4), LANCZOS)
    return face.resize((size, size), LANCZOS).filter(ImageFilter.UnsharpMask(1, 60, 2))


def save(image, path, size=None):
    if size:
        image = image.resize((size, size), LANCZOS)
    image.save(path, format="PNG", optimize=True)


def app_icon_set(has_variants):
    def entry(filename, appearance=None):
        image = {"filename": filename, "idiom": "universal", "platform": "ios", "size": "1024x1024"}
        if appearance:
            image["appearances"] = [{"appearance": "luminosity", "value": appearance}]
        return image

    images = [entry("AppIcon.png")]
    if has_variants:
        images += [entry("AppIcon-dark.png", "dark"), entry("AppIcon-tinted.png", "tinted")]
    return json.dumps({"images": images, "info": {"author": "xcode", "version": 1}}, indent=2) + "\n"


def main(name):
    config = ICONS[name]
    with Image.open(MASTERS / config["file"]) as source:
        art = source.convert("RGB")
    assert art.size == (CANVAS, CANVAS), art.size
    figure = cut_out(art, config["background"]) if config["background"] else None

    for stale in APP_ICON_SET.glob("AppIcon*.png"):
        stale.unlink()
    save(art, APP_ICON_SET / "AppIcon.png")
    if figure:
        save(dark(art, figure), APP_ICON_SET / "AppIcon-dark.png")
        save(tinted(art, figure), APP_ICON_SET / "AppIcon-tinted.png")
    (APP_ICON_SET / "Contents.json").write_text(app_icon_set(figure is not None))
    save(art, UPDATE_ICON, 192)

    save(mac(art), DESKTOP / "icon.png")
    write_mac_icon(art, DESKTOP)

    save(art, STATIC / "apple-touch-icon.png", 180)
    save(art, STATIC / "icon-192.png", 192)
    save(art, STATIC / "icon-512.png", 512)
    save(maskable(art), STATIC / "icon-maskable-512.png", 512)
    favicon = small(art, 32)
    save(favicon, STATIC / "favicon-32.png")
    favicon.save(
        STATIC / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32)],
        append_images=[small(art, 16)],
    )

    for icon in ("apple-touch-icon.png", "icon-192.png", "icon-512.png", "favicon-32.png", "favicon.ico"):
        (SITE.parent / icon).write_bytes((STATIC / icon).read_bytes())

    page = SITE.read_text()
    picture = BytesIO()
    art.resize((96, 96), LANCZOS).save(picture, format="WEBP", quality=90)
    inline = "data:image/webp;base64," + base64.b64encode(picture.getvalue()).decode()
    for tag in ('<a class="brand" href="./"><img src="',):
        page, count = re.subn(
            re.escape(tag) + r"data:image/[a-z]+;base64,[A-Za-z0-9+/=]+",
            tag + inline, page,
        )
        assert count == 1, f"expected one {tag} in {SITE}, found {count}"
    SITE.write_text(page)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ICONS:
        sys.exit(f"usage: make_app_icons.py {{{'|'.join(ICONS)}}}")
    main(sys.argv[1])
