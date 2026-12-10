#!/usr/bin/env python3
"""
把一个图标方案一次性应用到 HAM 仓库的所有图标位置（桌面 + 安卓 + 网页）。

用法：
  python3 apply-ham-icon.py --concept ham                     # 使用 resources/icon-source/ham*.svg（当前图标：思维螺旋）
  python3 apply-ham-icon.py --concept 2 --repo /tmp/scratch   # 只改一份临时拷贝（试跑）
  python3 apply-ham-icon.py --concept /path/to/my.svg         # 自定义：同目录需有 my-adaptive-foreground.svg / my-adaptive-background.svg
  选项：--concepts-dir DIR（默认 apps/electron/resources/icon-source） --preview DIR（预览输出，默认与脚本同目录）

输入（每个方案三个 SVG，1024×1024）：
  <name>.svg                      桌面「超椭圆」完整图标（透明圆角）
  <name>-adaptive-foreground.svg  安卓自适应前景（图形在中心安全区内，透明底）
  <name>-adaptive-background.svg  安卓自适应背景（脚本会把透明圆角向外延伸成满版）
依赖：python3 + Pillow + numpy；Google Chrome / Chromium（把 SVG 渲染成 PNG，可用 $CHROME 指定）。

写入的位置（相对仓库根）：
  桌面  apps/electron/resources/{icon.svg,icon.png,icon.ico,icon.icns}
        apps/electron/resources/proma-logos/{icon.svg,iconTemplate*.png,proma-*.png}
        apps/electron/resources/startup-splash/proma-mark-white.svg
        apps/electron/src/renderer/assets/{models/proma.png,bots/proma-logos/proma-*.png,onboarding/proma-mark-white.svg}
  网页  apps/mobile/branding/icon.svg、apps/mobile/web/public/icon.svg
  安卓  apps/android/app/src/main/res/mipmap-*/ic_launcher.png（旧式回退）
        mipmap-anydpi-v26/ic_launcher.xml + drawable-*dpi/ic_launcher_{foreground,background}.png（自适应）
        drawable-*dpi/ic_stat_proma.png（通知小图标，白色剪影；同时删除旧的 ic_stat_proma.xml 矢量）
注意：proma-logos/proma-<配色>.png 的 14 个配色变体对新方案都使用同一张主图标（配色变体需要设计师另出）。
"""
import argparse, base64, io, os, shutil, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

ap = argparse.ArgumentParser()
ap.add_argument('--concept', required=True)
ap.add_argument('--repo', default=str(Path(__file__).resolve().parents[3]))
ap.add_argument('--concepts-dir', default=str(Path(__file__).resolve().parents[1] / 'resources/icon-source'))
ap.add_argument('--preview', default='/tmp/ham-icon-preview')
a = ap.parse_args()
repo = Path(a.repo)
if a.concept.isdigit() or a.concept == 'ham':
    base = Path(a.concepts_dir) / (f'concept-{a.concept}' if a.concept.isdigit() and not (Path(a.concepts_dir) / 'ham.svg').exists() else 'ham')
else:
    base = Path(a.concept).with_suffix('')
SRC = {'main': Path(f'{base}.svg'), 'fg': Path(f'{base}-adaptive-foreground.svg'), 'bg': Path(f'{base}-adaptive-background.svg')}
for k, p in SRC.items():
    if not p.exists(): sys.exit(f'缺少 {k}: {p}')
if not (repo / 'apps/electron/resources').is_dir(): sys.exit(f'{repo} 不像 HAM 仓库')

# ---------- SVG → 1024 PNG（Chrome 无头，透明底） ----------
def chrome():
    for c in [os.environ.get('CHROME'), 'google-chrome', 'chromium', 'chromium-browser', 'chrome']:
        if c and shutil.which(c): return shutil.which(c)
    sys.exit('找不到 Chrome/Chromium（可设置 $CHROME）')

def render(svg: Path) -> Image.Image:
    with tempfile.TemporaryDirectory() as d:
        html = Path(d) / 'p.html'; png = Path(d) / 'o.png'
        s = svg.read_text().replace('<svg ', '<svg style="width:1024px;height:1024px;display:block" ', 1)
        html.write_text(f'<html><body style="margin:0;background:transparent">{s}</body></html>')
        subprocess.run([chrome(), '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
                        '--force-device-scale-factor=1', '--window-size=1024,1024', f'--screenshot={png}', f'file://{html}'],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        im = Image.open(png).convert('RGBA'); im.load()
    return im.crop((0, 0, 1024, 1024))

main, fg, bg = (render(SRC[k]) for k in ('main', 'fg', 'bg'))

def bleed(im: Image.Image) -> Image.Image:
    """透明区域用最近的不透明像素颜色填满 → 满版背景（自适应背景层不允许有透明角）"""
    arr = np.array(im); op = arr[..., 3] > 250
    if op.all(): return im
    ys, xs = np.nonzero(op); pts = np.stack([ys, xs], 1)
    # 近似最近邻：逐步膨胀
    out = arr.copy(); filled = op.copy()
    while not filled.all():
        grown = np.zeros_like(filled); acc = np.zeros_like(out, dtype=np.int64); cnt = np.zeros(filled.shape, dtype=np.int64)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            sh = np.roll(np.roll(filled, dy, 0), dx, 1); col = np.roll(np.roll(out, dy, 0), dx, 1)
            m = sh & ~filled; acc[m] += col[m]; cnt[m] += 1
        m = cnt > 0
        if not m.any(): break
        out[m] = (acc[m] // cnt[m][:, None]).astype(np.uint8); out[m, 3] = 255; filled |= m
    out[..., 3] = 255
    return Image.fromarray(out)

bg_full = bleed(bg)

def silhouette(im: Image.Image, rgb=(255, 255, 255)) -> Image.Image:
    """图形的单色剪影（去掉阴影的低透明度部分）"""
    al = np.array(im.split()[3]).astype(np.float32) / 255
    al = np.clip((al - 0.45) / 0.25, 0, 1)
    out = np.zeros((*al.shape, 4), np.uint8); out[..., :3] = rgb; out[..., 3] = (al * 255).astype(np.uint8)
    return Image.fromarray(out)

sil = silhouette(fg)
bbox = sil.getbbox()
def rs(im, n): return im.resize((n, n), Image.LANCZOS)

written = []
def save(img, rel, **kw):
    p = repo / rel; p.parent.mkdir(parents=True, exist_ok=True); img.save(p, **kw); written.append(rel)
def copy_text(src: Path, rel):
    p = repo / rel; p.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(src, p); written.append(rel)

R = 'apps/electron/resources'; A = 'apps/electron/src/renderer/assets'
# ---------- 桌面 ----------
copy_text(SRC['main'], f'{R}/icon.svg'); copy_text(SRC['main'], f'{R}/proma-logos/icon.svg')
save(main, f'{R}/icon.png')
save(main, f'{R}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
# icns：Pillow 需要正方形 RGBA；含 16..1024 全部尺寸
main.save(repo / f'{R}/icon.icns', format='ICNS', sizes=[(16, 16), (32, 32), (64, 64), (128, 128), (256, 256), (512, 512), (1024, 1024)]); written.append(f'{R}/icon.icns')
# 托盘模板图标（macOS：黑色剪影 + alpha）
tb = silhouette(fg, (0, 0, 0)).crop(bbox)
def fit(im, n, pad=0.08):
    s = int(n * (1 - 2 * pad)); w, h = im.size; k = s / max(w, h)
    t = im.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS); o = Image.new('RGBA', (n, n), (0, 0, 0, 0)); o.paste(t, ((n - t.width) // 2, (n - t.height) // 2)); return o
for n, suf in ((22, ''), (44, '@2x'), (66, '@3x')): save(fit(tb, n), f'{R}/proma-logos/iconTemplate{suf}.png')
VARIANTS = ['8bit', 'black', 'blue', 'coral', 'cyberpunk', 'emerald', 'futuristic', 'gradient', 'mocha-mousse', 'purple', 'transparent', 'veri-peri', 'viva-magenta', 'white']
for v in VARIANTS:
    save(main, f'{R}/proma-logos/proma-{v}.png'); save(main, f'{A}/bots/proma-logos/proma-{v}.png')
save(main, f'{A}/models/proma.png')
# 纯白无背景标志（引导页 / 启动页）：把剪影以 PNG 内嵌进 SVG
mark = fit(sil.crop(bbox), 512, 0.0)
b64 = base64.b64encode(((lambda b: (mark.save(b, 'PNG'), b.getvalue())[1])(io.BytesIO()))).decode()
svg = f'<svg width="120" height="120" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg"><image width="512" height="512" href="data:image/png;base64,{b64}"/></svg>\n'
for rel in (f'{R}/startup-splash/proma-mark-white.svg', f'{A}/onboarding/proma-mark-white.svg'):
    p = repo / rel; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(svg); written.append(rel)
# ---------- 网页 / 品牌 ----------
copy_text(SRC['main'], 'apps/mobile/branding/icon.svg'); copy_text(SRC['main'], 'apps/mobile/web/public/icon.svg')
# ---------- 安卓 ----------
RES = 'apps/android/app/src/main/res'
sq = main.getbbox()  # 超椭圆外接框，裁掉透明边后铺满旧式图标
legacy = main.crop(sq)
for d, n in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
    save(legacy.resize((n, n), Image.LANCZOS), f'{RES}/mipmap-{d}/ic_launcher.png')
    save(rs(fg, n * 108 // 48), f'{RES}/drawable-{d}/ic_launcher_foreground.png')
    save(rs(bg_full, n * 108 // 48).convert('RGB'), f'{RES}/drawable-{d}/ic_launcher_background.png')
    s = round(24 * {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}[d])
    save(fit(sil.crop(bbox), s, 0.08), f'{RES}/drawable-{d}/ic_stat_proma.png')
xml = repo / RES / 'drawable/ic_stat_proma.xml'
if xml.exists(): xml.unlink(); written.append(f'{RES}/drawable/ic_stat_proma.xml (已删除)')
ad = repo / RES / 'mipmap-anydpi-v26/ic_launcher.xml'; ad.parent.mkdir(parents=True, exist_ok=True)
ad.write_text('<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
              '    <background android:drawable="@drawable/ic_launcher_background"/>\n    <foreground android:drawable="@drawable/ic_launcher_foreground"/>\n</adaptive-icon>\n'); written.append(f'{RES}/mipmap-anydpi-v26/ic_launcher.xml')
# ---------- 预览 ----------
pv = Path(a.preview); pv.mkdir(parents=True, exist_ok=True)
sheet = Image.new('RGBA', (1536, 512), (40, 40, 44, 255))
sheet.alpha_composite(rs(main, 400), (56, 56))
for i, mask in enumerate(('circle', 'squircle')):
    comp = Image.alpha_composite(bg_full.convert('RGBA'), fg).resize((400, 400), Image.LANCZOS)
    m = Image.new('L', (400, 400), 0); dr = ImageDraw.Draw(m)
    if mask == 'circle': dr.ellipse((40, 40, 360, 360), fill=255)
    else: dr.rounded_rectangle((40, 40, 360, 360), 90, fill=255)
    comp.putalpha(m); sheet.alpha_composite(comp, (528 + i * 480, 56))
sheet.save(pv / 'apply-icon-preview.png')
print(f'应用方案 {base.name} → {repo}\n写入 {len(written)} 个文件；预览 {pv/"apply-icon-preview.png"}')
