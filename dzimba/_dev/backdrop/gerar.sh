#!/bin/bash
# gera o backdrop para a gráfica: JPG 8661 px (2,20 m a 100 dpi) e PDF em tamanho real (2200 x 2200 mm)
cd "$(dirname "$0")"
CH="/c/Program Files/Google/Chrome/Application/chrome.exe"
URL="file:///$(cygpath -m "$PWD")/backdrop.html"
"$CH" --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=10000 --force-device-scale-factor=3.937 --window-size=2200,2200 --screenshot="$(cygpath -w "$PWD")\_tmp.png" "$URL" 2>/dev/null
python -c "from PIL import Image; im=Image.open('_tmp.png').convert('RGB'); print(im.size); im.save('backdrop-2,20x2,20m.jpg', quality=95, dpi=(100,100))" && rm -f _tmp.png
# PDF = o próprio JPG numa página de 2200 x 2200 mm (o print do Chrome encolhia a arte)
python -c "from PIL import Image; Image.open('backdrop-2,20x2,20m.jpg').save('backdrop-2,20x2,20m.pdf', resolution=100, quality=95)"
ls -la backdrop-2,20x2,20m.*
