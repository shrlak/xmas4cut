import math, sys
from PIL import Image, ImageDraw, ImageFilter
OUT = sys.argv[1]
NAVY = (14, 22, 58); PLUM = (96, 38, 92)
GOLD_HI = (255, 222, 140); GOLD = (242, 193, 78); GOLD_LO = (196, 140, 40)
WIN = (24, 26, 58)

def gradient(n, c1=NAVY, c2=PLUM):
    g = Image.new('RGB', (n, n))
    px = g.load()
    for y in range(n):
        for x in range(n):
            t = (x * 0.35 + y * 0.65) / n
            t = max(0, min(1, t))
            px[x, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
    return g

def gradient_fast(n, c1=NAVY, c2=PLUM):
    small = gradient(256, c1, c2)
    g = small.resize((n, n), Image.BICUBIC)
    # soft glow top-left
    glow = Image.new('L', (n, n), 0)
    d = ImageDraw.Draw(glow)
    d.ellipse([-n*0.25, -n*0.35, n*0.85, n*0.6], fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(n * 0.12))
    light = Image.new('RGB', (n, n), (70, 80, 150))
    return Image.composite(light, g, glow)

def shutter(d, cx, cy, r, fill, bg):
    # camera aperture: dark ring, 6 pinwheel blades in two gold shades, dark hexagonal opening
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fill)
    ri = r * 0.80
    hole = r * 0.30
    shades = [(255, 214, 120, 255), (222, 166, 56, 255)]
    for k in range(6):
        a0 = math.radians(60 * k)
        a1 = math.radians(60 * (k + 1))
        h0 = (cx + hole * math.cos(a0), cy + hole * math.sin(a0))
        h1 = (cx + hole * math.cos(a1), cy + hole * math.sin(a1))
        r1 = (cx + ri * math.cos(a1 + math.radians(38)), cy + ri * math.sin(a1 + math.radians(38)))
        r0 = (cx + ri * math.cos(a0 + math.radians(38)), cy + ri * math.sin(a0 + math.radians(38)))
        mid = (cx + ri * math.cos((a0 + a1) / 2 + math.radians(38)), cy + ri * math.sin((a0 + a1) / 2 + math.radians(38)))
        d.polygon([h0, h1, r1, mid, r0], fill=shades[k % 2])
    hx = [(cx + hole * math.cos(math.radians(60 * k)), cy + hole * math.sin(math.radians(60 * k))) for k in range(6)]
    d.polygon(hx, fill=fill)

def mark(n, scale=1.0):
    """Gold 4-cut strip + shutter, on transparent layer of size n (drawn at 4x for AA)."""
    S = 4
    N = n * S
    layer = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    sw = N * 0.34 * scale; sh = N * 0.80 * scale
    cx, cy = N / 2, N / 2
    x0, y0 = cx - sw / 2, cy - sh / 2
    rad = sw * 0.10
    # shadow
    sh_l = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    ds = ImageDraw.Draw(sh_l)
    ds.rounded_rectangle([x0 + N*0.012, y0 + N*0.02, x0 + sw + N*0.012, y0 + sh + N*0.02], rad, fill=(0, 0, 0, 120))
    sh_l = sh_l.filter(ImageFilter.GaussianBlur(N * 0.018))
    layer = Image.alpha_composite(layer, sh_l)
    d = ImageDraw.Draw(layer)
    # strip body: vertical gold gradient
    body = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    bm = Image.new('L', (N, N), 0)
    ImageDraw.Draw(bm).rounded_rectangle([x0, y0, x0 + sw, y0 + sh], rad, fill=255)
    gcol = Image.new('RGBA', (1, 256))
    for i in range(256):
        t = i / 255
        c = [int(GOLD_HI[k] + (GOLD_LO[k] - GOLD_HI[k]) * t) for k in range(3)]
        gcol.putpixel((0, i), tuple(c) + (255,))
    gcol = gcol.resize((N, N))
    body = Image.composite(gcol, body, bm)
    layer = Image.alpha_composite(layer, body)
    d = ImageDraw.Draw(layer)
    # 4 windows
    pad = sw * 0.11
    footer = sh * 0.17
    wh = (sh - pad * 5 - footer + pad) / 4
    ww = sw - pad * 2
    for i in range(4):
        wy = y0 + pad + i * (wh + pad)
        d.rounded_rectangle([x0 + pad, wy, x0 + pad + ww, wy + wh], sw * 0.04, fill=WIN + (255,))
        # tiny highlight in each window
        d.ellipse([x0 + pad + ww*0.62, wy + wh*0.18, x0 + pad + ww*0.80, wy + wh*0.40], fill=(70, 74, 130, 255))
    # shutter mark in the footer
    fy = y0 + sh - footer / 2 - pad * 0.2
    shutter(d, cx, fy, footer * 0.40, WIN + (255,), None)
    # slight tilt
    layer = layer.rotate(-8, resample=Image.BICUBIC, center=(cx, cy))
    return layer.resize((n, n), Image.LANCZOS)

n = 1024
bg = gradient_fast(n)
bg.save(f'{OUT}/icon-background.png')
fg = mark(n, scale=0.90)           # @capacitor/assets insets it 16.7%, so this lands inside the adaptive-icon safe circle
fg.save(f'{OUT}/icon-foreground.png')
full = bg.convert('RGBA')
full = Image.alpha_composite(full, mark(n, scale=1.0))
full.convert('RGB').save(f'{OUT}/icon.png')   # no alpha (App Store requirement)

for name, c1, c2 in [('splash', NAVY, PLUM), ('splash-dark', (8, 10, 28), (40, 18, 48))]:
    S = 2732
    sp = gradient_fast(S, c1, c2).convert('RGBA')
    m = mark(1024, scale=0.9).resize((820, 820), Image.LANCZOS)
    sp.alpha_composite(m, ((S - 820) // 2, (S - 820) // 2))
    sp.convert('RGB').save(f'{OUT}/{name}.png')
print('done')
