#!/usr/bin/env python3
"""
构建 Proma 安卓工具前缀（bootstrap）。

做法：从 Termux 官方 apt 仓库下载预编译的 bionic 软件包（.deb），解析依赖，
解压到暂存目录，再把所有文件里的 Termux 前缀
  /data/data/com.termux/files   (27 字节)
等长替换为
  /data/data/ai.proma.android   (27 字节)
这样无需重编译即可在包名为 ai.proma.android 的应用里运行（prefix = $DATA/usr, home = $DATA/home）。

输出：bootstrap-<arch>.zip（含 SYMLINKS.txt，与 Termux bootstrap 格式一致）
用法：build_prefix.py <arch: aarch64|x86_64> <out_dir>
"""
import hashlib, io, json, os, re, shutil, stat, sys, tarfile, urllib.request, zipfile

REPO = "https://packages.termux.dev/apt/termux-main"
OLD = b"/data/data/com.termux/files"
NEW = b"/data/data/ai.proma.android"
assert len(OLD) == len(NEW)

ROOT_PKGS = [
    "bash", "coreutils", "findutils", "grep", "sed", "gawk", "tar", "gzip", "xz-utils", "bzip2",
    "zstd", "unzip", "zip", "diffutils", "patch", "less", "procps", "psmisc", "file", "ncurses-utils",
    "ca-certificates", "curl", "openssl-tool", "git", "ripgrep", "fd", "jq", "nano", "openssh",
    "nodejs-lts", "termux-exec", "proot", "tree", "dash", "debianutils", "termux-tools", "libandroid-shmem",
    "make", "lsof", "which", "npm",
]
# 体积裁剪：文档、手册、头文件、翻译（应用内不需要）
PRUNE = ("usr/share/doc/", "usr/share/man/", "usr/share/info/", "usr/share/locale/", "usr/include/",
         "usr/share/gtk-doc/", "usr/lib/pkgconfig/", "usr/share/bash-completion/", "usr/lib/node_modules/npm/docs/",
         "usr/lib/node_modules/npm/man/")
SKIP_DEPS = {"termux-keyring", "termux-am", "termux-am-socket", "apt", "dpkg", "pkg-config"}

def fetch(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    tmp = dest + ".part"
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f)
    os.replace(tmp, dest)
    return dest

def parse_packages(path):
    pkgs, cur = {}, {}
    key = None
    for line in open(path, encoding="utf-8"):
        line = line.rstrip("\n")
        if not line:
            if cur.get("Package"):
                pkgs[cur["Package"]] = cur
            cur = {}
            continue
        if line[0] in " \t" and key:
            cur[key] += "\n" + line
            continue
        key, _, val = line.partition(":")
        cur[key] = val.strip()
    if cur.get("Package"):
        pkgs[cur["Package"]] = cur
    # Provides
    provides = {}
    for p in pkgs.values():
        for prov in (p.get("Provides") or "").split(","):
            prov = prov.strip().split(" ")[0]
            if prov:
                provides.setdefault(prov, p["Package"])
    return pkgs, provides

def deps_of(p):
    out = []
    for field in ("Depends", "Pre-Depends"):
        for alt in (p.get(field) or "").split(","):
            alt = alt.strip()
            if not alt:
                continue
            name = alt.split("|")[0].strip().split(" ")[0].split("(")[0].strip()
            out.append(name)
    return out

def resolve(pkgs, provides, roots):
    seen, order = set(), []
    stack = list(roots)
    while stack:
        n = stack.pop()
        if n in SKIP_DEPS:
            continue
        if n not in pkgs:
            if n in provides:
                n = provides[n]
            else:
                print(f"  ! 缺少软件包 {n}", file=sys.stderr)
                continue
        if n in seen:
            continue
        seen.add(n)
        order.append(n)
        stack.extend(deps_of(pkgs[n]))
    return sorted(order)

def read_ar(path):
    with open(path, "rb") as f:
        assert f.read(8) == b"!<arch>\n"
        while True:
            hdr = f.read(60)
            if len(hdr) < 60:
                break
            name = hdr[:16].decode().strip().rstrip("/")
            size = int(hdr[48:58].decode().strip())
            data = f.read(size)
            if size % 2:
                f.read(1)
            yield name, data

def patch_bytes(b):
    return b.replace(OLD, NEW) if OLD in b else b

def main():
    arch, out_dir = sys.argv[1], os.path.abspath(sys.argv[2])
    work = os.path.join(out_dir, f"work-{arch}")
    debs = os.path.join(out_dir, "debs", arch)
    os.makedirs(debs, exist_ok=True)
    idx = os.path.join(out_dir, f"Packages-{arch}")
    fetch(f"{REPO}/dists/stable/main/binary-{arch}/Packages", idx)
    pkgs, provides = parse_packages(idx)
    names = resolve(pkgs, provides, ROOT_PKGS)
    print(f"[{arch}] {len(names)} 个软件包: {' '.join(names)}")
    stage = os.path.join(work, "stage")
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(stage)
    symlinks, manifest = [], {}
    prefix_rel = "data/data/com.termux/files/"
    for n in names:
        p = pkgs[n]
        deb = fetch(f"{REPO}/{p['Filename']}", os.path.join(debs, os.path.basename(p["Filename"])))
        files = []
        for name, data in read_ar(deb):
            if not name.startswith("data.tar"):
                continue
            mode = "r:xz" if name.endswith(".xz") else "r:gz" if name.endswith(".gz") else "r:zst" if name.endswith(".zst") else "r:"
            if mode == "r:zst":
                import subprocess
                data = subprocess.run(["zstd", "-dc"], input=data, capture_output=True, check=True).stdout
                mode = "r:"
            with tarfile.open(fileobj=io.BytesIO(data), mode=mode) as t:
                for m in t.getmembers():
                    path = m.name.lstrip("./")
                    if not path.startswith(prefix_rel):
                        continue
                    rel = path[len(prefix_rel):]
                    if not rel or not (rel.startswith("usr/") or rel.startswith("home/")):
                        continue
                    if any(rel.startswith(x) for x in PRUNE):
                        continue
                    dest = os.path.join(stage, rel)
                    if m.isdir():
                        os.makedirs(dest, exist_ok=True)
                        continue
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    if m.issym():
                        target = m.linkname.replace(OLD.decode(), NEW.decode())
                        symlinks.append((target, rel))
                        files.append(rel)
                        continue
                    if m.islnk():
                        src = m.linkname.lstrip("./")[len(prefix_rel):]
                        symlinks.append(("HARD:" + src, rel))
                        files.append(rel)
                        continue
                    if not m.isfile():
                        continue
                    content = patch_bytes(t.extractfile(m).read())
                    with open(dest, "wb") as f:
                        f.write(content)
                    os.chmod(dest, 0o700 if (m.mode & 0o111) else 0o600)
                    files.append(rel)
        manifest[n] = {"version": p["Version"], "files": len(files)}
    # 硬链接改成复制
    real_links = []
    for target, rel in symlinks:
        if target.startswith("HARD:"):
            # 硬链接改为相对符号链接（git-core 下大量硬链接，复制会多占 20MB）
            src = target[5:]
            real_links.append((os.path.relpath(src, os.path.dirname(rel)), rel))
        else:
            real_links.append((target, rel))
    # 输出 zip（与 Termux bootstrap 格式一致：SYMLINKS.txt 每行 target←linkpath，路径相对前缀根）
    zpath = os.path.join(out_dir, f"bootstrap-{arch}.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for dirpath, dirnames, filenames in os.walk(stage):
            for fn in filenames:
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, stage)
                zi = zipfile.ZipInfo(rel)
                zi.compress_type = zipfile.ZIP_DEFLATED
                st = os.stat(full)
                zi.external_attr = (stat.S_IFREG | (0o700 if st.st_mode & 0o100 else 0o600)) << 16
                with open(full, "rb") as f:
                    z.writestr(zi, f.read(), compresslevel=9)
        z.writestr("SYMLINKS.txt", "\n".join(f"{t}←{r}" for t, r in real_links) + "\n")
        z.writestr("PACKAGES.json", json.dumps({"arch": arch, "repo": REPO, "packages": manifest}, indent=1))
    print(f"[{arch}] 完成 {zpath} {os.path.getsize(zpath)/1e6:.1f} MB，符号链接 {len(real_links)}")

if __name__ == "__main__":
    main()
