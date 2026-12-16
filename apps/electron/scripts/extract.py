"""抽取界面中文字符串（渲染层 + 移动端 + 主进程非日志字符串），输出 keys.json"""
import re, os, json, sys
ROOTS = ['apps/electron/src/renderer', 'apps/mobile/src', 'apps/electron/src/main', 'apps/server/src', 'packages/shared/src']
CJK = re.compile(r'[\u4e00-\u9fff]')
STR = re.compile(r"""(['"])((?:(?!\1)[^\\\n]|\\.)*)\1""")
TPL = re.compile(r"`((?:[^`\\]|\\.)*)`", re.S)
JSXT = re.compile(r"""(?:>|\})([^<>{}`]*?[\u4e00-\u9fff][^<>{}`]*?)(?=<|\{)""")
def strip_comments(t):
    t = re.sub(r'/\*[\s\S]*?\*/', lambda m: '\n' * m.group(0).count('\n'), t)
    t = re.sub(r'(^|[^:\'"\\])//[^\n]*', r'\1', t)
    return t
def tpl_key(body):
    if '\n' in body and len(body) > 300: return None
    n = [0]
    def rep(m):
        k = '{%d}' % n[0]; n[0] += 1; return k
    # 嵌套 ${} 简单处理
    out = re.sub(r'\$\{(?:[^{}]|\{[^{}]*\})*\}', rep, body)
    return out
keys = {}
def add(s, kind, src):
    s = s.strip()
    if not s or not CJK.search(s) or len(s) > 400: return
    if s.startswith('[') and ']' in s[:20] and kind != 'jsx': pass
    keys.setdefault(s, {'kind': kind, 'src': src})
for root in ROOTS:
    for dp, dn, fn in os.walk(root):
        if 'node_modules' in dp or '__fixtures__' in dp: continue
        for f in fn:
            if not f.endswith(('.ts', '.tsx')) or '.test.' in f or f.endswith('.d.ts'): continue
            p = os.path.join(dp, f)
            main = '/main/' in p or p.startswith('apps/server') or p.startswith('packages')
            t = strip_comments(open(p, encoding='utf8').read())
            lines = t.split('\n')
            if main:
                # 去掉日志 / 提示词等明显不展示给用户的行
                t = '\n'.join(l for l in lines if not re.search(r'console\.(log|warn|error|info|debug)|logger\.|log\(', l))
            for m in TPL.finditer(t):
                k = tpl_key(m.group(1))
                if k and CJK.search(k) and len(k) <= 300: add(k.replace('\\n', '\n'), 'template' if '{0}' in k else 'exact', p)
            t2 = TPL.sub('``', t)
            for m in STR.finditer(t2): add(m.group(2).replace("\\'", "'").replace('\\"', '"').replace('\\n', '\n'), 'exact', p)
            if f.endswith('.tsx'):
                for m in JSXT.finditer(t2):
                    s = m.group(1)
                    if '=' in s and '"' in s: continue
                    add(s, 'jsx', p)
out = [{'zh': k, **v} for k, v in keys.items()]
json.dump(out, open('/workspace/ham-i18n/keys.json', 'w'), ensure_ascii=False, indent=0)
from collections import Counter
print(len(out), Counter(o['kind'] for o in out), sum(len(o['zh']) for o in out))
