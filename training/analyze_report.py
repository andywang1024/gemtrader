"""Turn the raw experiment output of run_analysis.py into tables (analysis/结果汇总.md).

Usage: python analyze_report.py --dir analysis [--out analysis/结果汇总.md]
Every win rate is a per-seat win share with a 95% interval; 4-player parity is 25%.
"""

import argparse
import json
import math
import re
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.tree import DecisionTreeClassifier

ROOT = Path(__file__).resolve().parent
DATA_TS = ROOT.parent / "packages" / "engine" / "src" / "data.ts"
COLORS = ["白", "蓝", "绿", "红", "黑"]
COLOR_KEYS = ["diamond", "sapphire", "emerald", "ruby", "onyx"]
POOL_NAMES = {"strong": "强手池", "casual": "休闲池"}
KIND_NAMES = {
    "take3": "拿3色", "double": "拿2同色", "reserve": "保留桌面卡", "reserveDeck": "盲保留",
    "buy": "买桌面卡", "buyReserved": "买保留卡", "swap": "换宝石",
}
KINDS = list(KIND_NAMES)
RULE_NAMES = {
    "none": "不禁用（基准）",
    "no-reserve": "禁止所有保留",
    "no-blind-reserve": "禁止盲保留",
    "no-double": "禁止拿2同色",
    "tier1-cap-5": "1级卡最多买5张",
    "tier1-cap-7": "1级卡最多买7张",
    "no-early-t3": "第10轮前不碰3级卡",
    "always-buy": "能买有分的卡就必须买",
    "token-hoard-cap-8": "宝石最多攒到8个",
}
A_RESERVE_TABLE, A_BUY_TABLE = 30, 45


def load_cards():
    text = DATA_TS.read_text(encoding="utf-8")
    block = text[text.index("const CARD_ROWS") : text.index("];", text.index("const CARD_ROWS"))]
    rows = re.findall(r'\[(\d), "(\w+)", (\d+), (\d+), (\d+), (\d+), (\d+), (\d+)\]', block)
    return [
        {"tier": int(r[0]), "color": COLOR_KEYS.index(r[1]), "points": int(r[2]), "cost": [int(x) for x in r[3:]]}
        for r in rows
    ]


CARDS = load_cards()


def card_desc(cid):
    c = CARDS[cid]
    cost = " ".join(f"{COLORS[i]}{n}" for i, n in enumerate(c["cost"]) if n)
    return f"{COLORS[c['color']]} {c['points']} 分，成本 {cost}"


def read_jsonl(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def mean_ci(values):
    values = np.asarray([v for v in values if v is not None], dtype=float)
    values = values[~np.isnan(values)]
    n = len(values)
    if n == 0:
        return float("nan"), float("nan"), 0
    sd = values.std(ddof=1) if n > 1 else 0.0
    return values.mean(), 1.96 * sd / math.sqrt(n), n


def pct(x, digits=1):
    return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x * 100:.{digits}f}%"


def pm(m, ci):
    return f"{pct(m)} ± {ci * 100:.1f}"


def table(headers, rows):
    out = ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def kind_dist(df, groups, min_n=30):
    """Rows: group label, n, share of each action kind."""
    rows = []
    for label, sub in groups:
        if len(sub) < min_n:
            rows.append([label, len(sub)] + ["样本少"] * len(KINDS))
            continue
        counts = sub["kind"].value_counts(normalize=True)
        rows.append([label, len(sub)] + [pct(counts.get(k, 0.0)) for k in KINDS])
    return table(["情况", "决策数"] + [KIND_NAMES[k] for k in KINDS], rows)


def shortfall(cost, bonus, gems, gold):
    need = sum(max(0, c - b - g) for c, b, g in zip(cost, bonus, gems))
    return max(0, need - gold)


# ---------- experiment 1 ----------


def exp1(dirpath):
    lines = ["## 实验 1：禁用实验", ""]
    lines.append(
        "被禁版冠军占 1 个座位，另外 3 个座位是对手池；每条规则用同一批随机种子，所以差值按局配对计算。"
        "「显著」= 差值的 95% 区间不含 0。"
    )
    checks = []
    for pool in ("strong", "casual"):
        rows = read_jsonl(dirpath / f"ablate-{pool}.jsonl")
        if not rows:
            continue
        df = pd.DataFrame(rows)
        base = df[df.rule == "none"].set_index("game")
        out = []
        for rule, sub in df.groupby("rule"):
            m, ci, n = mean_ci(sub.share)
            paired = sub.set_index("game").share - base.share.reindex(sub.game).values
            dm, dci, _ = mean_ci(paired.dropna())
            sig = "—" if rule == "none" else ("显著" if abs(dm) > dci else "不显著")
            out.append(
                (dm, [RULE_NAMES.get(rule, rule), n, pm(m, ci), "—" if rule == "none" else f"{dm * 100:+.1f} ± {dci * 100:.1f}",
                      sig, f"{sub.points.mean():.1f}", f"{sub.turns.mean():.1f}", f"{sub.cards.mean():.1f}"])
            )
            if rule == "none":
                parity = 0.25 if pool == "strong" else None
                if parity is not None:
                    ok = abs(m - parity) <= ci
                    checks.append(f"基准检查（{POOL_NAMES[pool]}，none）：{pm(m, ci)}，{'在 25% 的置信区间内，正常' if ok else '不在 25% 的置信区间内，需要排查'}。")
        out.sort(key=lambda r: r[0])
        lines += ["", f"### {POOL_NAMES[pool]}", ""]
        lines.append(table(["规则", "局数", "被禁版胜率", "相对基准（百分点）", "", "平均分", "平均回合", "平均买卡"], [r[1] for r in out]))
    lines += [""] + checks
    return lines


# ---------- experiment 2 ----------


def load_decisions(dirpath, pool):
    rows = read_jsonl(dirpath / f"decisions-{pool}.decisions.jsonl")
    if not rows:
        return None
    df = pd.DataFrame(rows)
    for i in range(3):
        df[f"aff{i + 1}"] = df.affordable.map(lambda a, i=i: a[i])
    for i in range(5):
        df[f"bank{i}"] = df.bank.map(lambda b, i=i: b[i])
    df["bankColors"] = df.bank.map(lambda b: sum(1 for x in b[:5] if x > 0))
    df["bank4"] = df.bank.map(lambda b: sum(1 for x in b[:5] if x >= 4))
    df["choice"] = df.kind.map(lambda k: {"reserveDeck": "reserve", "buyReserved": "buy"}.get(k, k))
    return df


def q1(df):
    buys = df[df.kind.isin(["buy", "buyReserved"]) & (df.tier >= 0)]
    bins = [(0, 2), (3, 4), (5, 6), (7, 8), (9, 10), (11, 99)]
    rows = []
    both = df[(df.aff1 > 0) & (df.aff2 > 0)]
    first = None
    for lo, hi in bins:
        b = buys[(buys.bonusTotal >= lo) & (buys.bonusTotal <= hi)]
        s = both[(both.bonusTotal >= lo) & (both.bonusTotal <= hi)]
        label = f"{lo}+" if hi == 99 else f"{lo}–{hi}"
        t = b.tier.value_counts(normalize=True)
        bt1 = ((s.kind == "buy") & (s.tier == 0)).mean() if len(s) else float("nan")
        bt2 = ((s.kind == "buy") & (s.tier == 1)).mean() if len(s) else float("nan")
        if first is None and len(s) >= 30 and bt2 >= bt1:
            first = label
        rows.append([label, len(b), pct(t.get(0, 0)), pct(t.get(1, 0)), pct(t.get(2, 0)), len(s), pct(bt1), pct(bt2)])
    text = table(
        ["总折扣", "购买次数", "买1级", "买2级", "买3级", "1、2级都买得起的决策", "其中买1级", "其中买2级"], rows
    )
    verdict = (
        f"在 1、2 级都买得起的局面里，总折扣达到 **{first}** 时 AI 买 2 级卡的比例开始不低于 1 级卡。"
        if first
        else "样本里没有出现「2 级不少于 1 级」的折扣区间（或样本太少），结论不显著。"
    )
    return text, verdict


def q2(df):
    sub = df[df.bank4 > 0]
    rows = []
    for colors in (5, 4, 3, 2, 1):
        s = sub[sub.bankColors == colors] if colors > 1 else sub[sub.bankColors <= 1]
        rows.append([f"{colors} 种" if colors > 1 else "≤1 种", len(s), pct((s.kind == "double").mean() if len(s) else float("nan"))])
    text = table(["银行里还有几种颜色", "可拿2同色的决策", "AI 拿2同色的比例"], rows)
    doubles = df[df.kind == "double"]
    closes = 0
    for r in doubles.itertuples():
        c = r.action - 25
        gems2 = list(r.gems)
        gems2[c] += 2
        cards = list(r.table) + list(r.reservedIds)
        before = [shortfall(CARDS[x]["cost"], r.bonus, r.gems, r.gold) for x in cards]
        after = [shortfall(CARDS[x]["cost"], r.bonus, gems2, r.gold) for x in cards]
        closes += any(b > 0 and a == 0 for b, a in zip(before, after))
    rate = closes / len(doubles) if len(doubles) else float("nan")
    text += f"\n\n拿2同色共 {len(doubles)} 次，其中 {pct(rate)} 在拿完后正好能买下某张桌面卡或保留卡（补缺口）。"
    by_round = [
        [f"{lo}–{hi}" if hi < 99 else f"{lo}+", pct((df[(df["round"] >= lo) & (df["round"] <= hi)].kind == "double").mean())]
        for lo, hi in ((1, 6), (7, 12), (13, 18), (19, 99))
    ]
    text += "\n\n" + table(["回合", "拿2同色占所有决策"], by_round)
    verdict = f"拿2同色时有 {pct(rate)} 是为了补齐买某张卡的最后缺口。"
    return text, verdict


def q3(df):
    res = df[df.kind == "reserve"].copy()
    res["why"] = np.where(
        res.oppShortfall == 0, "截牌（有对手现在就买得起）", np.where(res.selfShortfall <= 3, "自用（自己差 ≤3 个就能买）", "远期目标")
    )
    rows = []
    for why, s in res.groupby("why"):
        rows.append([why, len(s), pct(len(s) / len(res)), f"{s.cardPoints.mean():.1f}", f"{s.tier.mean() + 1:.1f}", f"{s['round'].mean():.1f}"])
    text = table(["保留的原因", "次数", "占比", "卡平均分", "平均等级", "平均回合"], rows) if len(res) else "（没有保留桌面卡的决策）"
    deck = (df.kind == "reserveDeck").sum()
    text += f"\n\n另有盲保留 {deck} 次（保留桌面卡 {len(res)} 次）。"
    snipe = (res.oppShortfall == 0).mean() if len(res) else float("nan")
    own = (res.selfShortfall <= 3).mean() if len(res) else float("nan")
    verdict = f"保留桌面卡里约 {pct(snipe)} 是截对手现在就买得起的卡，{pct(own)} 是自己差 3 个以内的卡（两者可重叠）。"
    return text, verdict


def q4(df):
    late = df[df["round"] >= 15]
    groups = [
        ("对手最高 <12 分", df[df.oppMax < 12]),
        ("对手最高 ≥12 分", df[df.oppMax >= 12]),
        ("第15回合后，对手最高 <12 分", late[late.oppMax < 12]),
        ("第15回合后，对手最高 ≥12 分", late[late.oppMax >= 12]),
    ]
    text = kind_dist(df, groups)
    a = df[df.oppMax >= 12]
    b = df[df.oppMax < 12]
    pa = ((a.kind.isin(["buy", "buyReserved"])) & (a.cardPoints > 0)).mean()
    pb = ((b.kind.isin(["buy", "buyReserved"])) & (b.cardPoints > 0)).mean()
    verdict = f"对手到 12 分以上后，AI「买有分的卡」从 {pct(pb)} 变为 {pct(pa)}（受回合数混杂，看第15回合后的两行更公平）。"
    return text, verdict


def q5(df):
    groups = [(f"手上宝石 {lo}–{hi}" if hi < 10 else "手上宝石 10", df[(df.tokens >= lo) & (df.tokens <= hi)]) for lo, hi in ((0, 4), (5, 7), (8, 9), (10, 10))]
    text = kind_dist(df, groups)
    hi = df[df.tokens >= 8]
    verdict = f"宝石 ≥8 时，AI 买卡 {pct(hi.kind.isin(['buy', 'buyReserved']).mean())}、保留 {pct(hi.kind.isin(['reserve', 'reserveDeck']).mean())}、继续拿宝石 {pct(hi.kind.isin(['take3', 'double']).mean())}。"
    return text, verdict


def q6(df):
    def summary(label, s):
        if len(s) < 30:
            return [label, len(s)] + ["样本少"] * 5
        buy = s.kind.isin(["buy", "buyReserved"])
        return [
            label, len(s), pct((buy & (s.cardPoints > 0)).mean()), pct((buy & (s.cardPoints == 0)).mean()),
            pct(s.kind.isin(["take3", "double"]).mean()), pct(s.kind.isin(["reserve", "reserveDeck"]).mean()),
            f"{s[buy].cardPoints.mean():.1f}" if buy.any() else "—",
        ]
    rows = [
        summary("最后一轮", df[df.lastRound]),
        summary("非最后一轮，有人 ≥12 分且分差 ≤3", df[~df.lastRound & (df.oppMax >= 12) & (df.lead.abs() <= 3)]),
        summary("非最后一轮，有人 ≥12 分且分差 >3", df[~df.lastRound & (df.oppMax >= 12) & (df.lead.abs() > 3)]),
        summary("其余", df[~df.lastRound & (df.oppMax < 12)]),
    ]
    text = table(["情况", "决策数", "买有分的卡", "买0分卡", "拿宝石", "保留", "买卡平均分"], rows)
    lr = df[df.lastRound]
    verdict = f"最后一轮里 AI {pct((lr.kind.isin(['buy', 'buyReserved']) & (lr.cardPoints > 0)).mean())} 的决策是直接买有分的卡。"
    return text, verdict


FEATURES = {
    "round": "回合", "points": "自己分数", "oppMax": "对手最高分", "lead": "领先对手最高分", "bonusTotal": "总折扣",
    "tokens": "手上宝石数", "gold": "黄金数", "reserved": "保留卡数", "aff1": "买得起的1级卡数", "aff2": "买得起的2级卡数",
    "aff3": "买得起的3级卡数", "affordableReserved": "买得起的保留卡数", "nobleGap": "离最近贵族差几张",
    "oppCanBuyPoints": "对手现在能买到的最高分卡", "bankColors": "银行剩几种颜色",
}
CHOICE_NAMES = {"take3": "拿3色", "double": "拿2同色", "reserve": "保留", "buy": "买卡"}


def tree_rules(df):
    data = df[(df.legal > 1) & df.choice.isin(CHOICE_NAMES)]
    if len(data) < 200:
        return "样本太少，不训练决策树。", []
    x = data[list(FEATURES)].astype(float).values
    y = data.choice.values
    leaf = max(50, len(data) // 50)
    model = DecisionTreeClassifier(max_depth=4, min_samples_leaf=leaf, random_state=0).fit(x, y)
    prior = data.choice.value_counts(normalize=True)
    t = model.tree_
    names = list(FEATURES.values())
    rules = []

    def cond(f, thr, left):
        v = math.floor(thr)
        return f"{names[f]} ≤ {v}" if left else f"{names[f]} ≥ {v + 1}"

    def walk(node, path):
        if t.children_left[node] == -1:
            counts = t.value[node][0]
            k = int(np.argmax(counts))
            cls = model.classes_[k]
            hit = counts[k] / counts.sum()
            n = int(t.n_node_samples[node])
            if hit >= 0.5 and hit - prior[cls] >= 0.15:
                rules.append((hit, n, "如果 " + "，且 ".join(path) + f"，就 **{CHOICE_NAMES[cls]}**", prior[cls]))
            return
        f, thr = t.feature[node], t.threshold[node]
        walk(t.children_left[node], path + [cond(f, thr, True)])
        walk(t.children_right[node], path + [cond(f, thr, False)])

    walk(0, [])
    rules.sort(key=lambda r: -r[0] * math.sqrt(r[1]))
    acc = model.score(x, y)
    header = f"决策树：深度 4，每片叶子至少 {leaf} 个样本，训练集准确率 {pct(acc)}（{len(data)} 个非强制决策）。只保留命中率 ≥50% 且比该动作的先验高 15 个百分点以上的叶子。"
    rows = [[r[2], r[1], pct(r[0]), pct(r[3])] for r in rules]
    return header + "\n\n" + (table(["规则", "样本数", "命中率", "该动作先验"], rows) if rows else "（没有叶子满足条件）"), rules


def exp2(dirpath, pools):
    lines = ["## 实验 2：局面决策", ""]
    for pool, df in pools.items():
        games = pd.DataFrame(read_jsonl(dirpath / f"decisions-{pool}.games.jsonl"))
        m, ci, n = mean_ci(games.share)
        lines += [f"### {POOL_NAMES[pool]}", "", f"冠军（400 次模拟）在 {n} 局里的每座位胜率 {pm(m, ci)}；共 {len(df)} 个决策（其中只有一个合法动作的 {int((df.legal == 1).sum())} 个）。", ""]
        free = df[df.legal > 1]
        for title, fn in (
            ("Q1 什么时候开始优先买 2 级卡", q1),
            ("Q2 什么时候拿 2 个同色", q2),
            ("Q3 什么时候保留、保留什么", q3),
            ("Q4 有对手到 12 分以上时", q4),
            ("Q5 手上宝石 ≥8 时", q5),
            ("Q6 最后一轮 / 分差很近时", q6),
        ):
            text, verdict = fn(free)
            lines += [f"#### {title}", "", text, "", f"**结论：** {verdict}", ""]
        text, _ = tree_rules(df)
        lines += ["#### 决策树规则", "", text, ""]
    return lines


# ---------- experiment 3 ----------


def exp3(pools):
    lines = ["## 实验 3：单卡排名", ""]
    lines.append("「买得起时被买」= 冠军买得起这张桌面卡的决策里，它真的买下的比例。买得起少于 30 次的卡不排名。排名按两个池合计。")
    stats = {}
    for pool, df in pools.items():
        for r in df.itertuples():
            aff = set(r.affordableIds)
            bought = r.card if r.kind == "buy" else None
            reserved = r.card if r.kind == "reserve" else None
            for cid in r.table:
                s = stats.setdefault(cid, {p: [0] * 6 for p in pools})[pool]
                s[0] += 1
                s[1] += cid in aff
                s[2] += cid in aff and cid == bought
                s[3] += cid == reserved
                if r.round <= 10:
                    s[4] += cid in aff
                    s[5] += cid in aff and cid == bought
    for tier in (1, 2, 3):
        rows = []
        for cid, by_pool in stats.items():
            if CARDS[cid]["tier"] != tier:
                continue
            tot = [sum(by_pool[p][i] for p in pools) for i in range(6)]
            if tot[1] < 30:
                continue
            per_pool = [pct(by_pool[p][2] / by_pool[p][1]) if by_pool[p][1] >= 30 else "样本少" for p in pools]
            rows.append((tot[2] / tot[1], [card_desc(cid), tot[1], pct(tot[2] / tot[1]), *per_pool, pct(tot[3] / tot[0]), pct(tot[5] / tot[4]) if tot[4] >= 30 else "样本少"]))
        rows.sort(key=lambda r: -r[0])
        headers = ["卡", "买得起次数", "买得起时被买", *[f"{POOL_NAMES[p]}" for p in pools], "在桌上时被保留", "前10回合买得起时被买"]
        lines += [f"### {tier} 级卡", ""]
        if not rows:
            lines += ["（样本太少）", ""]
            continue
        lines += ["**最优先的 10 张**", "", table(headers, [r[1] for r in rows[:10]]), ""]
        lines += ["**最常被忽略的 10 张**", "", table(headers, [r[1] for r in rows[::-1][:10]]), ""]
    return lines


# ---------- experiment 4 ----------


def exp4(dirpath):
    lines = ["## 实验 4：价值换算", ""]
    lines.append(
        "在冠军的决策点上把某样资源 +1，再用冠军的网络重新估计自己的胜率，看胜率涨多少。"
        "「换算成分」= 该资源的效果 ÷ +1 分的效果。+1 折扣同时算作多 1 张卡，不加分。不合法的修改（超过 10 个宝石、刚好凑满贵族、已到 15 分）跳过。"
    )
    for pool in ("strong", "casual"):
        rows = read_jsonl(dirpath / f"decisions-{pool}.probes.jsonl")
        if not rows:
            continue
        df = pd.DataFrame(rows)
        df["bonusMean"] = df.bonus.map(lambda b: np.mean([x for x in b if x is not None]) if any(x is not None for x in b) else None)
        df["bonusBest"] = df.bonus.map(lambda b: max([x for x in b if x is not None]) if any(x is not None for x in b) else None)
        items = [("+1 折扣（平均颜色）", "bonusMean"), ("+1 折扣（最有用的颜色）", "bonusBest"), ("+1 黄金", "gold"), ("+1 普通宝石", "gem"), ("+1 分", "point"), ("+1 贵族进度", "noble")]
        out = []
        for lo, hi in ((1, 8), (9, 16), (17, 99)):
            seg = df[(df["round"] >= lo) & (df["round"] <= hi)]
            label = f"{lo}–{hi} 回合" if hi < 99 else f"{lo}+ 回合"
            pm_point = mean_ci(seg.point)[0]
            row = [label, len(seg)]
            for _, col in items:
                m, ci, n = mean_ci(seg[col])
                ratio = m / pm_point if pm_point and pm_point > 0.002 and n else float("nan")
                if n == 0:
                    row.append("—")
                    continue
                row.append(f"{m * 100:+.1f} ± {ci * 100:.1f}" + ("" if math.isnan(ratio) else f"（≈{ratio:.1f} 分）"))
            out.append(row)
        lines += ["", f"### {POOL_NAMES[pool]}", "", "单位：胜率百分点（括号里是相当于多少分）。", ""]
        lines.append(table(["回合段", "样本"] + [name for name, _ in items], out))
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(ROOT / "analysis"))
    ap.add_argument("--out")
    args = ap.parse_args()
    dirpath = Path(args.dir)
    out = Path(args.out) if args.out else dirpath / "结果汇总.md"
    pools = {p: d for p in ("strong", "casual") if (d := load_decisions(dirpath, p)) is not None}
    timing = json.loads((dirpath / "timing.json").read_text()) if (dirpath / "timing.json").exists() else {}
    lines = ["# 心法实验结果汇总", "", f"冠军：{timing.get('champion', 'runs/v2 champion')}。所有对局都没有探索噪声（直接选访问最多的动作）。", ""]
    lines += exp1(dirpath) + [""] + exp2(dirpath, pools) + [""] + exp3(pools) + [""] + exp4(dirpath)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
