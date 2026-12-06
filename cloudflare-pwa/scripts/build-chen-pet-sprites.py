# Usage: python3 scripts/build-chen-pet-sprites.py "<素材包>/03-透明逐格" web/public/pet/chen ["<素材包>/04-雙飛劍/透明逐格"]
"""Turn 陳平安 transparent frames (310x320, feet at y=287) into the pet sprite set (165x202 / wide 247x202)."""
import sys, os, json
from PIL import Image
SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
S = 0.8          # 241px standing figure -> ~193px, same height as the pug
BASE = 199       # feet baseline in the 202-high canvas
FOOT = 287
def L(clip, n): return Image.open(os.path.join(SRC, clip, f'{n:02d}.png')).convert('RGBA')
def place(im, wide=False, dy=0):
    w = 247 if wide else 165
    sm = im.resize((round(310*S), round(320*S)), Image.LANCZOS)
    c = Image.new('RGBA', (w, 202), (0,0,0,0))
    x = round(w/2 - 155*S); y = round(BASE - FOOT*S) + dy
    c.alpha_composite(sm, (x, y)) if x >= 0 and y >= 0 else c.paste(sm, (x, y), sm)
    return c
def swap(body, head, dx=0, dy=0, cut=181):
    """standing body with another frame's head (cut at the neck, y≈178)"""
    out = body.copy(); out.paste((0,0,0,0), (0,0,310,cut))
    tmp = Image.new('RGBA', (310,320)); tmp.paste(head.crop((0,0,310,cut)), (dx,dy))
    out.alpha_composite(tmp); return out
def save(im, name):
    im.save(os.path.join(OUT, name + '.webp'), 'WEBP', quality=88, method=6)

idle1 = L('idle',1)
pl, pr = (lambda n: L('practice-left',n)), (lambda n: L('practice-right',n))
# poses
save(place(idle1), 'idle')
save(place(L('wave',3)), 'waving')
save(place(L('idle',2)), 'jumping')
save(place(pl(3)), 'review')            # 抱拳閉目：想一想
save(place(L('meditate',1)), 'sleep')   # 閉眼打坐
save(place(L('meditate-snow',1), wide=True), 'sleep-lying')
save(place(pl(4), wide=True), 'hop-left')
save(place(pr(4), wide=True), 'hop-right')
# 16 look directions: head swapped onto the standing body
up = swap(idle1, idle1, 0, -3); down = swap(idle1, idle1, 0, 3)
left, right = swap(idle1, pl(4), 3), swap(idle1, pr(4), 3)
sl, sr = swap(idle1, pl(12)), swap(idle1, pr(12))
sl_d, sr_d = swap(idle1, pl(12), 0, 2), swap(idle1, pr(12), 0, 2)
look = {'000':up,'022':up,'045':sr,'067':right,'090':right,'112':right,'135':sr_d,'157':down,
        '180':down,'202':down,'225':sl_d,'247':left,'270':left,'292':left,'315':sl,'337':up}
for k,v in look.items(): save(place(v), f'look-{k}')
# work: 蹲馬步出拳循環
for i,n in enumerate([5,6,7,8,9,10]): save(place(pl(n)), f'work-{i+1:02d}')
# sad: 閉眼低頭抱拳，停住，再抬頭
for i,(c,n) in enumerate([('idle',1),('idle',4),('practice-left',2),('practice-left',3),('practice-left',3),('practice-left',2),('idle',4),('idle',1)]):
    save(place(L(c,n)), f'sad-{i+1:02d}')
# clips
for i,n in enumerate([1,2,3,4,1,2]): save(place(L('idle',n)), f'idle-{i+1:02d}')
for n in range(1,5): save(place(L('wave',n)), f'wave-{n:02d}')
for n in range(1,5): save(place(L('meditate',n)), f'meditate-{n:02d}')
for n in range(1,13):
    save(place(pl(n)), f'practice-left-{n:02d}'); save(place(pr(n)), f'practice-right-{n:02d}')
for n in range(1,65): save(place(L('meditate-snow',n), wide=True), f'meditate-snow-{n:02d}')
# v2 素材包：陳平安與雙飛劍（640×400，角色中心 x≈320、腳底 y≈364、角色高 295px），畫在 2.5 倍寬的畫布上
if len(sys.argv) > 3:
    SW = os.path.join(sys.argv[3], '陳平安與雙飛劍')
    k = 193 / 295
    for n in range(1, 73):
        im = Image.open(os.path.join(SW, f'{n:03d}.png')).convert('RGBA')
        sm = im.resize((round(640*k), round(400*k)), Image.LANCZOS)
        c = Image.new('RGBA', (413, 202), (0,0,0,0))
        c.paste(sm, (round(206.5 - 320*k), round(BASE - 364*k)), sm)
        save(c, f'swords-{n:02d}')
print(len(os.listdir(OUT)), 'files')
