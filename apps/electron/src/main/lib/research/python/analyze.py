# Proma 科研模式 · Python 数据分析后端（pandas / scipy / matplotlib）
# 输入：argv[1] = 任务 JSON {files:[{name,path}], out_dir}；输出：stdout 一行 JSON（与内置引擎 AnalysisResult 同形，engine = "python"）
import json, math, os, sys, warnings
warnings.filterwarnings("ignore")
os.environ.setdefault("MPLBACKEND", "Agg")
import numpy as np
import pandas as pd
from scipy import stats
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

def fnum(x):
    try:
        x = float(x)
        return x if math.isfinite(x) else None
    except Exception:
        return None

def load(name, path):
    low = name.lower()
    if low.endswith((".csv", ".txt")):
        return pd.read_csv(path, sep=None, engine="python")
    if low.endswith(".tsv"):
        return pd.read_csv(path, sep="\t")
    if low.endswith((".xlsx", ".xls")):
        return pd.read_excel(path)
    if low.endswith(".json"):
        j = json.load(open(path, encoding="utf-8"))
        if isinstance(j, dict) and isinstance(j.get("data"), list):
            j = j["data"]
        return pd.DataFrame(j)
    return None

def summarize(df):
    cols = []
    for c in df.columns:
        s = df[c]
        num = pd.to_numeric(s, errors="coerce")
        n_ok = int(num.notna().sum()); n_all = int(s.notna().sum())
        if n_all == 0:
            cols.append({"name": str(c), "kind": "empty", "n": 0, "missing": int(len(s))}); continue
        if n_ok >= max(3, 0.8 * n_all):
            d = num.dropna()
            cols.append({"name": str(c), "kind": "numeric", "n": n_ok, "missing": int(len(s) - n_ok),
                         "mean": fnum(d.mean()), "sd": fnum(d.std(ddof=1)) if len(d) > 1 else 0.0, "median": fnum(d.median()),
                         "min": fnum(d.min()), "max": fnum(d.max()), "q1": fnum(d.quantile(.25)), "q3": fnum(d.quantile(.75))})
        else:
            vc = s.dropna().astype(str).value_counts()
            cols.append({"name": str(c), "kind": "categorical", "n": n_all, "missing": int(len(s) - n_all),
                         "levels": [{"value": k, "count": int(v)} for k, v in vc.head(30).items()]})
    return cols

def fig_png(fig, out_dir, cid):
    p = os.path.join(out_dir, cid + ".png")
    fig.tight_layout(); fig.savefig(p, dpi=160); plt.close(fig)
    return p

def analyze(name, df, out_dir, tid):
    tests, charts, warns = [], [], []
    cols = summarize(df)
    if len(df) < 5:
        warns.append(f"「{name}」只有 {len(df)} 行，统计检验的可信度很低")
    nums = [c["name"] for c in cols if c["kind"] == "numeric"]
    cats = [c["name"] for c in cols if c["kind"] == "categorical" and 2 <= len(c.get("levels", [])) <= 12]
    N = lambda c: pd.to_numeric(df[c], errors="coerce")
    def add(kind, label, variables, stat, sname, p, n, df_=None, effect=None, note=None):
        tid[0] += 1
        t = {"id": f"t{tid[0]}", "kind": kind, "label": label, "variables": variables, "statistic": fnum(stat) or 0.0,
             "statisticName": sname, "p": fnum(p) if fnum(p) is not None else 1.0, "n": int(n)}
        if df_ is not None: t["df"] = df_
        if effect: t["effect"] = effect
        if note: t["note"] = note
        tests.append(t)
    # 数值两两 Pearson（最多 6 列）
    for i, a in enumerate(nums[:6]):
        for b in nums[i + 1:6]:
            d = pd.DataFrame({"a": N(a), "b": N(b)}).dropna()
            if len(d) < 4 or d["a"].std() == 0 or d["b"].std() == 0: continue
            r, p = stats.pearsonr(d["a"], d["b"])
            add("pearson", f"{a} 与 {b} 的相关", [a, b], r, "r", p, len(d), len(d) - 2, {"name": "r", "value": fnum(r)})
    # 最强相关做回归与散点
    best = max((t for t in tests if t["kind"] == "pearson"), key=lambda t: abs(t["statistic"]), default=None)
    if best:
        a, b = best["variables"]
        d = pd.DataFrame({"x": N(a), "y": N(b)}).dropna()
        lr = stats.linregress(d["x"], d["y"])
        add("linear-regression", f"{b} 对 {a} 的线性回归", [a, b], lr.slope, "斜率", lr.pvalue, len(d), len(d) - 2, {"name": "R²", "value": fnum(lr.rvalue ** 2)},
            f"{b} = {lr.intercept:.3g} + {lr.slope:.3g} × {a}")
        cid = f"c{len(charts) + 1}-{tid[0]}"
        fig, ax = plt.subplots(figsize=(6.4, 3.6)); ax.scatter(d["x"], d["y"], s=14, alpha=.7)
        xs = np.linspace(d["x"].min(), d["x"].max(), 50); ax.plot(xs, lr.intercept + lr.slope * xs, color="#c2410c")
        ax.set_xlabel(a); ax.set_ylabel(b); ax.set_title(f"{b} vs {a}")
        charts.append({"id": cid, "type": "scatter", "title": f"{b} 与 {a}", "xLabel": a, "yLabel": b,
                       "data": [{"x": fnum(x), "y": fnum(y)} for x, y in zip(d["x"].head(400), d["y"].head(400))], "png": fig_png(fig, out_dir, cid)})
    # 分组比较：Welch t / ANOVA + 箱线图
    for g in cats[:2]:
        for v in nums[:3]:
            d = pd.DataFrame({"g": df[g].astype(str), "v": N(v)}).dropna()
            groups = [(k, x["v"].values) for k, x in d.groupby("g") if len(x) >= 2]
            if len(groups) < 2: continue
            if len(groups) == 2:
                t, p = stats.ttest_ind(groups[0][1], groups[1][1], equal_var=False)
                s1, s2 = groups[0][1].std(ddof=1), groups[1][1].std(ddof=1)
                sp = math.sqrt((s1 ** 2 + s2 ** 2) / 2) or 1
                add("welch-t", f"{v} 在 {g} 两组间的差异", [g, v], t, "t", p, len(d), None, {"name": "Cohen's d", "value": fnum((groups[0][1].mean() - groups[1][1].mean()) / sp)})
            else:
                f, p = stats.f_oneway(*[x for _, x in groups])
                grand = d["v"].mean(); ssb = sum(len(x) * (x.mean() - grand) ** 2 for _, x in groups); sst = ((d["v"] - grand) ** 2).sum() or 1
                add("anova", f"{v} 在 {g} 各组间的差异", [g, v], f, "F", p, len(d), [len(groups) - 1, len(d) - len(groups)], {"name": "η²", "value": fnum(ssb / sst)})
            cid = f"c{len(charts) + 1}-{tid[0]}"
            fig, ax = plt.subplots(figsize=(6.4, 3.6)); ax.boxplot([x for _, x in groups]); ax.set_xticks(range(1, len(groups) + 1)); ax.set_xticklabels([k for k, _ in groups]); ax.set_xlabel(g); ax.set_ylabel(v); ax.set_title(f"{v} by {g}")
            charts.append({"id": cid, "type": "box", "title": f"{v} 按 {g} 分组", "xLabel": g, "yLabel": v,
                           "data": [{"label": k, "min": fnum(np.min(x)), "q1": fnum(np.quantile(x, .25)), "median": fnum(np.median(x)), "q3": fnum(np.quantile(x, .75)), "max": fnum(np.max(x))} for k, x in groups], "png": fig_png(fig, out_dir, cid)})
            break
    # 两个分类变量：卡方
    if len(cats) >= 2:
        ct = pd.crosstab(df[cats[0]].astype(str), df[cats[1]].astype(str))
        if ct.shape[0] >= 2 and ct.shape[1] >= 2:
            chi2, p, dof, _ = stats.chi2_contingency(ct)
            n = ct.values.sum(); k = min(ct.shape) - 1
            add("chi-square", f"{cats[0]} 与 {cats[1]} 的关联", cats[:2], chi2, "χ²", p, n, dof, {"name": "Cramér's V", "value": fnum(math.sqrt(chi2 / (n * k))) if k > 0 else 0})
    # 第一个数值列直方图
    if nums:
        v = nums[0]; d = N(v).dropna()
        if len(d) >= 3:
            counts, edges = np.histogram(d, bins=min(12, max(4, int(math.sqrt(len(d))))))
            cid = f"c{len(charts) + 1}-h"
            fig, ax = plt.subplots(figsize=(6.4, 3.6)); ax.hist(d, bins=edges, color="#2563eb", alpha=.85); ax.set_xlabel(v); ax.set_ylabel("count"); ax.set_title(v)
            charts.insert(0, {"id": cid, "type": "histogram", "title": f"{v} 的分布", "xLabel": v, "yLabel": "频数",
                              "data": [{"label": f"{edges[i]:.3g}", "value": int(c)} for i, c in enumerate(counts)], "png": fig_png(fig, out_dir, cid)})
    return {"name": name, "rows": int(len(df)), "columns": cols}, tests, charts, warns

def main():
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    out = {"engine": "python", "datasets": [], "tests": [], "charts": [], "warnings": []}
    tid = [0]
    os.makedirs(job["out_dir"], exist_ok=True)
    for f in job["files"]:
        try:
            df = load(f["name"], f["path"])
            if df is None or df.empty:
                out["warnings"].append(f"「{f['name']}」不是可分析的表格（支持 CSV、TSV、Excel、JSON 数组）"); continue
            ds, t, c, w = analyze(f["name"], df, job["out_dir"], tid)
            out["datasets"].append(ds); out["tests"] += t; out["charts"] += c; out["warnings"] += w
        except Exception as e:
            out["warnings"].append(f"读取「{f['name']}」失败：{e}")
    out["tests"] = out["tests"][:12]
    print(json.dumps(out, ensure_ascii=False, allow_nan=False, default=lambda o: None))

if __name__ == "__main__":
    main()
