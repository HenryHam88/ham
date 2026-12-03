"""把一组截图拼成联系表：python3 contact-sheet.py <目录> <glob> <每张宽> <每行张数> <输出前缀>"""
import sys, glob
from PIL import Image
d, pat, w, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
fs = sorted(glob.glob(f'{d}/{pat}'))
ims = [Image.open(f) for f in fs]
ims = [im.resize((w, int(im.height * w / im.width))) for im in ims]
h = max(im.height for im in ims)
for k in range(0, len(ims), n):
    part = ims[k:k + n]
    s = Image.new('RGB', (w * len(part), h), 'white')
    for i, im in enumerate(part): s.paste(im, (w * i, 0))
    s.save(f'{out}{k // n}.jpg', quality=82)
print('\n'.join(fs))
