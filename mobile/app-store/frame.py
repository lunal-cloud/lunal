"""Frames raw/*.png for the App Store: a title over an iPhone that runs off the bottom. Needs Pillow; run it anywhere."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).parent
FONT = HERE.parent / 'node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf'
TITLES = {
    '1-task': 'Agents on Your Phone',
    '2-threads': 'All Your Tasks',
    '3-changes': 'Review Changes',
    '4-diff': 'Read Every Diff',
    '5-agents': 'Bring Your Agents',
    '6-new-task': 'Start a Task',
}
W, H, S = 1320, 2868, 2  # App Store's 6.9-inch size, drawn at twice that
PAGE, INK = '#e8e8ea', '#0b0b0c'
SCREEN_W, TOP, BLACK, METAL = 1104, 462, 27, 11  # the screen's width, the phone's top, its black edge, its metal edge


def box(d, x0, y0, x1, y1, r, fill):
    d.rounded_rectangle([round(v * S) for v in (x0, y0, x1, y1)], radius=round(r * S), fill=fill)


def metal(size, r):
    """A titanium edge: light at the sides' rims, darker between."""
    w, h = size
    row = Image.new('RGB', (w, 1))
    stops = [(0, 92), (0.006, 196), (0.014, 128), (0.5, 150), (0.986, 128), (0.994, 196), (1, 92)]
    for x in range(w):
        t = x / (w - 1)
        for (a, va), (b, vb) in zip(stops, stops[1:]):
            if t <= b:
                v = round(va + (vb - va) * (t - a) / (b - a))
                break
        row.putpixel((x, 0), (v, v, v + 3))
    mask = Image.new('L', size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=255)
    return row.resize(size), mask


def frame(name, title):
    img = Image.new('RGB', (W * S, H * S), PAGE)
    screen_h = round(SCREEN_W * 2868 / 1320)
    edge = BLACK + METAL
    left, r = (W - SCREEN_W) / 2 - edge, SCREEN_W * 0.141
    right, bottom = W - left, TOP + screen_h + 2 * edge

    shadow = Image.new('L', (W, H), 0)
    ImageDraw.Draw(shadow).rounded_rectangle((left, TOP + 14, right, bottom), radius=r + edge, fill=70)
    shadow = shadow.filter(ImageFilter.GaussianBlur(26)).resize(img.size)
    img.paste(Image.new('RGB', img.size, '#000'), (0, 0), shadow.point(lambda v: v * 0.55))

    d = ImageDraw.Draw(img)
    for x, y0, y1 in ((left - 6, 405, 480), (left - 6, 560, 705), (left - 6, 745, 890), (right - 8, 620, 855)):
        box(d, x, TOP + y0, x + 14, TOP + y1, 5, '#7f7f84')
    m, mask = metal((round((right - left) * S), round((bottom - TOP) * S)), round((r + edge) * S))
    img.paste(m, (round(left * S), TOP * S), mask)
    box(d, left + METAL, TOP + METAL, right - METAL, bottom - METAL, r + BLACK, '#050506')

    shot = Image.open(HERE / 'raw' / f'{name}.png').convert('RGB').resize((SCREEN_W * S, screen_h * S), Image.LANCZOS)
    mask = Image.new('L', shot.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, shot.width - 1, shot.height - 1), radius=round(r * S), fill=255)
    img.paste(shot, (round((left + edge) * S), (TOP + edge) * S), mask)

    # The Dynamic Island, which screenshots leave out: 125 x 37 points, 14 from the top of a 440 point screen.
    pt = SCREEN_W / 440
    y = TOP + edge + 14 * pt
    box(d, W / 2 - 62.5 * pt, y, W / 2 + 62.5 * pt, y + 37 * pt, 18.5 * pt, '#000')
    lens = (W / 2 + 44 * pt, y + 18.5 * pt)
    for rad, c in ((6.2, '#0c0d14'), (3.4, '#171a2b'), (1.3, '#2c3355')):
        d.ellipse([round(v * S) for v in (lens[0] - rad * pt, lens[1] - rad * pt, lens[0] + rad * pt, lens[1] + rad * pt)], fill=c)

    font = ImageFont.truetype(str(FONT), 112 * S)
    track = -0.022 * 112 * S
    widths = [font.getlength(title[i : i + 2]) - font.getlength(title[i + 1 : i + 2]) for i in range(len(title))]
    x = (W * S - sum(widths) - track * (len(title) - 1)) / 2
    for ch, w in zip(title, widths):
        d.text((x, 272 * S), ch, font=font, fill=INK, anchor='ls')
        x += w + track
    img.resize((W, H), Image.LANCZOS).save(HERE / f'{name}.png', optimize=True)


for name, title in TITLES.items():
    frame(name, title)
