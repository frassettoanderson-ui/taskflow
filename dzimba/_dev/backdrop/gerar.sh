#!/bin/bash
# gera o backdrop para a gráfica: JPG 8661 px (2,20 m a 100 dpi) e PDF em tamanho real (2200 x 2200 mm)
# captura em 4 quadrantes de 1100 mm e junta (numa captura só o Chrome falhava o canto inferior direito)
cd "$(dirname "$0")"
CH="/c/Program Files/Google/Chrome/Application/chrome.exe"
URL="file:///$(cygpath -m "$PWD")/backdrop.html"
for q in 0,0 1100,0 0,1100 1100,1100; do
  "$CH" --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=10000 --force-device-scale-factor=3.937 --window-size=1100,1100 \
    --screenshot="$(cygpath -w "$PWD")\_q_${q/,/_}.png" "$URL#q=$q" 2>/dev/null
done
python - <<'PY'
from PIL import Image
L = 8661; h = L // 2
out = Image.new('RGB', (L, L), 'white')
for x, y in [(0, 0), (1100, 0), (0, 1100), (1100, 1100)]:
    im = Image.open(f'_q_{x}_{y}.png').convert('RGB')
    out.paste(im, (0 if x == 0 else h, 0 if y == 0 else h))
out.save('backdrop-2,20x2,20m.jpg', quality=95, dpi=(100, 100))
out.save('backdrop-2,20x2,20m.pdf', resolution=100, quality=95)
print(out.size, [Image.open(f'_q_{x}_{y}.png').size for x, y in [(0, 0), (1100, 1100)]])
PY
rm -f _q_*.png
ls -la backdrop-2,20x2,20m.*
