import sys, glob
from rembg import remove, new_session
from PIL import Image
s = new_session('isnet-general-use')
for f in sorted(glob.glob('*.webp')):
    im = Image.open(f).convert('RGB')
    out = remove(im, session=s)
    out = out.crop(out.getbbox())
    out.save(f.replace('.webp', '.png')); print(f, out.size)
