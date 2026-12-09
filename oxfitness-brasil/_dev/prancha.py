"""Gera a prancha de conferência do configurador (mesma conta do configurador.js)."""
import json, sys, numpy as np
from PIL import Image, ImageDraw, ImageFont
pal = json.load(open('site/assets/config/paleta.json', encoding='utf-8'))
T = {c['nome']: c['hex'] for c in pal['tinta']}; E = {c['nome']: c['hex'] for c in pal['estofado']}
def rgb(h): n = int(h[1:], 16); return np.array([(n >> 16) & 255, (n >> 8) & 255, n & 255]) / 255
def pintar(cod, est, mov, esto):
    a = np.asarray(Image.open(f'site/assets/config/{cod}.webp').convert('RGB')).astype(np.float32) / 255
    m = np.asarray(Image.open(f'site/assets/config/{cod}-mask.png').convert('RGBA'))
    out = a.copy(); L = a @ np.array([.2126, .7152, .0722])
    for canal, hexc in ((1, est), (0, mov), (2, esto)):
        if not hexc: continue
        sel = m[..., canal] > 127; l = L[sel]; o = np.sort(l)
        q = lambda f: o[min(len(o) - 1, int(f * len(o)))]
        p5, p50, p95 = q(.03), q(.5), q(.985); faixa = max(1e-3, p95 - p5)
        tm = min(.85, max(.15, (p50 - p5) / faixa)); c = rgb(hexc); lc = c @ np.array([.2126, .7152, .0722]); br = .5 - lc * .25
        t = np.clip((l - p5) / faixa, 0, 1)[:, None]
        esc = c * (.3 + .7 * (t / tm)); cla = c + (1 - c) * (br * np.power(np.clip((t - tm) / (1 - tm), 0, 1), 1.6))
        out[sel] = np.where(t < tm, esc, cla)
    return Image.fromarray((out * 255).astype(np.uint8))
combos = [(None, None, None, 'Original'), ('GLOSSY WHITE', 'GLOSSY BLUE', 'Vermelho', 'Branco · azul · vermelho'),
          ('MATT BLACK', 'BRASS', 'Preto', 'Preto · latão · preto'), ('SILVER MATT WRINKLE', 'GLOSSY RED', 'Cinza', 'Prata · vermelho · cinza')]
for nome in [c[1] for c in combos if c[1]]: assert nome in T, nome
S = 420; prancha = Image.new('RGB', (S * 4, S * 3 + 40), 'white'); d = ImageDraw.Draw(prancha)
f = ImageFont.truetype('arial.ttf', 22)
for j, (e, mv, es, rot) in enumerate(combos): d.text((j * S + 12, 8), rot, fill='black', font=f)
for i, cod in enumerate(['A7066', 'A7075', 'A7086']):
    for j, (e, mv, es, rot) in enumerate(combos):
        im = pintar(cod, T.get(e), T.get(mv), E.get(es) if es != 'Preto' else None).resize((S, S), Image.LANCZOS)
        prancha.paste(im, (j * S, 40 + i * S))
prancha.save(sys.argv[1], quality=88)
