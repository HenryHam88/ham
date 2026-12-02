#!/usr/bin/env python3
"""zip 小工具（box 上没有 zip 命令）：
  ziptool.py create <out.zip> <dir>          递归打包目录（不跟随符号链接以外的特殊文件）
  ziptool.py delete <zip> <entry>...         删除条目（重写压缩包）"""
import os, sys, zipfile, shutil
cmd = sys.argv[1]
if cmd == 'create':
    out, d = sys.argv[2], sys.argv[3]
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for root, dirs, files in os.walk(d):
            dirs.sort()
            for f in sorted(files):
                p = os.path.join(root, f)
                if not os.path.isfile(p):
                    continue
                z.write(p, os.path.relpath(p, d))
elif cmd == 'delete':
    src, names = sys.argv[2], set(sys.argv[3:])
    tmp = src + '.tmp'
    with zipfile.ZipFile(src) as zi, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zo:
        for item in zi.infolist():
            if item.filename in names:
                continue
            zo.writestr(item, zi.read(item.filename), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    shutil.move(tmp, src)
