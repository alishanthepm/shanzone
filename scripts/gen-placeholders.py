#!/usr/bin/env python3
"""Generate clearly-marked placeholder images for seed products whose
AliExpress photos could not be downloaded. Each image states plainly that
it is a placeholder so it is never mistaken for a real product photo."""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'seed')
os.makedirs(OUT, exist_ok=True)

PRODUCTS = {
    'turbo-fan.jpg': 'Turbo Jet Fan Blower',
    'garlic-press.jpg': 'Garlic Press Crusher',
    'car-holder.jpg': 'Magnetic Car Phone Holder',
    'nano-tape.jpg': 'Nano Double-Sided Tape',
    'peeler.jpg': 'Peeler / Zester / Grater 3-in-1',
}

def font(size):
    for p in ('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
              '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'):
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

for fname, name in PRODUCTS.items():
    img = Image.new('RGB', (800, 800), (25, 25, 112))
    d = ImageDraw.Draw(img)
    d.rectangle([24, 24, 776, 776], outline=(201, 162, 39), width=8)
    d.text((400, 300), 'SHANZONE', font=font(54), fill=(201, 162, 39), anchor='mm')
    d.text((400, 380), name, font=font(36), fill=(255, 255, 255), anchor='mm')
    d.text((400, 470), 'PRODUCT PHOTO', font=font(40), fill=(255, 210, 90), anchor='mm')
    d.text((400, 525), 'PLACEHOLDER', font=font(40), fill=(255, 210, 90), anchor='mm')
    d.text((400, 590), 'Real supplier photo to be added', font=font(24), fill=(220, 220, 235), anchor='mm')
    img.save(os.path.join(OUT, fname), quality=88)
    print('wrote', fname)
