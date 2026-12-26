"""Builds the PWA icons (icons/) and the share image (og-image.png) for Moment Cut.

Run from anywhere:  python3 dist/tools/make_web_assets.py
Reuses the brand drawing in mobile/resources/draw_icon.py (gradient + gold 4-cut strip), so the web icons,
the store icons and the share image all match. Needs Pillow only.
"""
import os, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
SRC = os.path.join(ROOT, 'mobile', 'resources', 'draw_icon.py')
ICONS = os.path.join(ROOT, 'icons')
os.makedirs(ICONS, exist_ok=True)

# Load only the drawing functions from draw_icon.py (everything above its "n = 1024" output section).
code = open(SRC, encoding='utf-8').read().split('\nn = 1024', 1)[0].replace('OUT = sys.argv[1]', 'OUT = None')
brand = {}
exec(compile(code, SRC, 'exec'), brand)
gradient_fast, mark = brand['gradient_fast'], brand['mark']
NAVY, PLUM, GOLD, GOLD_HI = brand['NAVY'], brand['PLUM'], brand['GOLD'], brand['GOLD_HI']

def full_icon(n, scale=1.0):
    bg = gradient_fast(n).convert('RGBA')
    return Image.alpha_composite(bg, mark(n, scale=scale))

def rounded(img, radius_ratio=0.225):
    n = img.size[0]
    S = 4
    m = Image.new('L', (n * S, n * S), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, n * S - 1, n * S - 1], int(n * S * radius_ratio), fill=255)
    m = m.resize((n, n), Image.LANCZOS)
    out = img.copy().convert('RGBA')
    out.putalpha(m)
    return out

big = full_icon(1024, 1.0)
# "any": rounded square with transparent corners (desktop install, Windows/macOS docks, Chrome app list)
for s in (192, 512):
    rounded(big).resize((s, s), Image.LANCZOS).save(os.path.join(ICONS, f'icon-{s}.png'), optimize=True)
# "maskable": full bleed; the mark is shrunk so it stays inside the 80% safe circle
mk = full_icon(1024, 0.86).convert('RGB')
for s in (192, 512):
    mk.resize((s, s), Image.LANCZOS).save(os.path.join(ICONS, f'maskable-{s}.png'), optimize=True)
# Apple touch icon: opaque, full bleed (iOS rounds the corners itself)
big.convert('RGB').resize((180, 180), Image.LANCZOS).save(os.path.join(ICONS, 'apple-touch-icon.png'), optimize=True)
# favicons
for s in (32, 48):
    rounded(big).resize((s, s), Image.LANCZOS).save(os.path.join(ICONS, f'favicon-{s}.png'), optimize=True)

# ---------- Open Graph / Twitter share image, 1200x630 ----------
W, H = 1200, 630
bg = gradient_fast(W).crop((0, (W - H) // 2, W, (W - H) // 2 + H)).convert('RGBA')
# soft gold glow behind the mark
glow = Image.new('L', (W, H), 0)
ImageDraw.Draw(glow).ellipse([60, 40, 560, 590], fill=70)
glow = glow.filter(ImageFilter.GaussianBlur(70))
bg = Image.composite(Image.new('RGBA', (W, H), (242, 193, 78, 255)), bg, glow.point(lambda v: v // 2))
m = mark(1024, scale=1.0).resize((560, 560), Image.LANCZOS)
bg.alpha_composite(m, (40, 35))

def font(paths, size):
    for p in paths:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return None

SERIF_I = ['/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf',
           '/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf']
SERIF_B = ['/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/System/Library/Fonts/Supplemental/Georgia Bold.ttf']
KO = ['/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', '/System/Library/Fonts/AppleSDGothicNeo.ttc']
f1, f2, f3 = font(SERIF_I, 112), font(SERIF_B, 132), font(KO, 40)
d = ImageDraw.Draw(bg)
x = 600
if f1 and f2:
    d.text((x, 168), 'Moment', font=f1, fill=(247, 243, 236, 255))
    d.text((x + 6, 282), 'Cut', font=f2, fill=GOLD + (255,))
    # thin gold rule
    d.rounded_rectangle([x + 8, 446, x + 128, 451], 3, fill=GOLD_HI + (255,))
    if f3:
        d.text((x + 8, 476), '카메라로 찍는 네컷 포토부스', font=f3, fill=(214, 220, 238, 255))
bg.convert('RGB').save(os.path.join(ROOT, 'og-image.png'), optimize=True)
print('icons:', sorted(os.listdir(ICONS)), '\nog-image.png written')
