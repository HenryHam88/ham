#!/usr/bin/env python3
"""
生成「科研 · Python 数据分析」可选下载的安装清单（固定版本 + SHA256）。

与 build_prefix.py 同一来源（Termux 官方 apt 仓库）、同一格式（.deb → 等长替换前缀路径
/data/data/com.termux/files → /data/data/ai.proma.android）。不打包进 APK：首次需要 Python 分析时，
应用内按本清单一键下载，逐个校验 SHA256、断点续传，解压到 $PREFIX（见 apps/electron/src/main/lib/research/python-installer.ts）。

清单只包含 bootstrap（ROOT_PKGS）里还没有的软件包；构建期依赖（ninja、patchelf、X 头文件）
和 Pillow 的 AVIF 编解码库不下载。
用法：build_python_plan.py <aarch64|x86_64> <Packages 索引路径> <输出 json>
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_prefix as bp

PY_ROOTS = ["python", "python-numpy", "python-pandas", "python-scipy", "matplotlib"]
PY_SKIP = {"ninja", "patchelf", "xorg-util-macros", "xorgproto", "libavif", "libaom", "libdav1d", "librav1e", "svt-av1"}
# 安装时裁剪（正则，路径相对 usr/ 的上一级）：文档、头文件、Python 自带测试集、各库的 tests 目录、IDLE / tkinter
PY_PRUNE = [p for p in bp.PRUNE] + [
    r"usr/lib/python3\.\d+/(test|idlelib|tkinter|turtledemo|ensurepip|lib2to3)/",
    r"usr/lib/python3\.\d+/site-packages/[^/]+(/[^/]+)*/tests?/",
    r"usr/lib/python3\.\d+/config-[^/]+/",
    r"/__pycache__/",
]

def main():
    arch, index, out = sys.argv[1], sys.argv[2], sys.argv[3]
    pkgs, provides = bp.parse_packages(index)
    base = set(bp.resolve(pkgs, provides, bp.ROOT_PKGS))
    bp.SKIP_DEPS = set(bp.SKIP_DEPS) | PY_SKIP
    need = [n for n in bp.resolve(pkgs, provides, PY_ROOTS) if n not in base]
    plan = []
    for n in need:
        p = pkgs[n]
        plan.append({"name": n, "version": p["Version"], "filename": p["Filename"], "sha256": p["SHA256"],
                     "size": int(p["Size"]), "installedSize": int(p.get("Installed-Size", "0")) * 1024})
    doc = {"arch": arch, "repo": bp.REPO, "generatedAt": time.strftime("%Y-%m-%d"), "roots": PY_ROOTS,
           "skip": sorted(PY_SKIP), "prune": [x if x.startswith("usr/") and "\\" in x else "^" + x.replace(".", "\\.") for x in PY_PRUNE],
           "base": sorted(base), "packages": plan,
           "downloadBytes": sum(x["size"] for x in plan), "installedBytes": sum(x["installedSize"] for x in plan)}
    with open(out, "w") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    print(f"[{arch}] {len(plan)} 个软件包，下载 {doc['downloadBytes']/1e6:.1f} MB，安装（裁剪前）{doc['installedBytes']/1e6:.0f} MB → {out}")

if __name__ == "__main__":
    main()
