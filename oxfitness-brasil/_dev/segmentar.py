"""Gera a máscara de personalização de cada máquina: R = partes móveis (vermelho), G = estrutura, B = estofado.
Partes que não pintam (cromado, torre de placas, pegadores, plataformas, logos) ficam fora das três.
Uso: python segmentar.py CODIGO [CODIGO...]   (pontos em PONTOS abaixo; fotos em config/<COD>.webp)"""
import sys, json, numpy as np
from PIL import Image
from rembg import remove, new_session
from scipy import ndimage

# pontos (x, y) na foto 1000 px: estofado = peças estofadas; fixo = peças que não recebem tinta
PONTOS = json.load(open('config/pontos.json', encoding='utf-8'))

sam = new_session('sam')
fundo = new_session('isnet-general-use')

def sam_mask(img, pos, neg=()):
    prompt = [{"type": "point", "label": 1, "data": list(p)} for p in pos] + [{"type": "point", "label": 0, "data": list(p)} for p in neg]
    m = remove(img, session=sam, sam_prompt=prompt, only_mask=True)
    return np.array(m.convert('L')) > 127

for cod in sys.argv[1:]:
    cfg = PONTOS[cod]
    img = Image.open(f'config/{cod}.webp').convert('RGB')
    a = np.asarray(img).astype(np.float32) / 255
    maquina = np.array(remove(img, session=fundo, only_mask=True).convert('L')) > 110
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(-1), a.min(-1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    # vermelho: tom perto de 0°, saturado
    verm = (r > g * 1.6) & (r > b * 1.6) & (sat > .35) & maquina
    verm = ndimage.binary_closing(verm, iterations=2)
    lab, n = ndimage.label(verm)
    tam = ndimage.sum(verm, lab, range(1, n + 1))
    verm = np.isin(lab, [i + 1 for i, t in enumerate(tam) if t >= cfg.get('min_vermelho', 600)])
    estofado = np.zeros_like(maquina)
    for o in cfg.get('estofado', []):
        estofado |= sam_mask(img, o['pos'], o.get('neg', []))
    fixo = np.zeros_like(maquina)
    for o in cfg.get('fixo', []):
        fixo |= sam_mask(img, o['pos'], o.get('neg', []))
    estofado &= maquina & ~verm
    cromado = (lum > .5) & (sat < .2) & maquina          # cromado / prata / letras brancas
    amarelo = (r > .5) & (g > .45) & (b < .35)           # pinos amarelos da torre
    estrutura = maquina & ~verm & ~estofado & ~fixo & ~cromado & ~amarelo
    verm &= ~fixo
    out = np.zeros(a.shape[:2] + (4,), np.uint8)
    out[..., 0] = verm * 255; out[..., 1] = estrutura * 255; out[..., 2] = estofado * 255; out[..., 3] = maquina * 255
    Image.fromarray(out, 'RGBA').save(f'config/{cod}-mask.png', optimize=True)
    # conferência: vermelho = móveis, verde = estrutura, azul = estofado, cinza = fixo
    dbg = (a * 255).astype(np.uint8).copy()
    cor = np.zeros_like(dbg); cor[verm] = (255, 40, 40); cor[estrutura] = (40, 220, 60); cor[estofado] = (60, 90, 255)
    cor[maquina & ~verm & ~estrutura & ~estofado] = (255, 200, 0)
    m = maquina[..., None]
    dbg = np.where(m, (dbg * .35 + cor * .65).astype(np.uint8), dbg)
    Image.fromarray(dbg).save(f'config/{cod}-confere.jpg', quality=85)
    print(cod, 'móveis', int(verm.sum()), 'estrutura', int(estrutura.sum()), 'estofado', int(estofado.sum()), 'fixo', int((maquina & ~verm & ~estrutura & ~estofado).sum()))
