"""Turn self-play statistics and evaluation results into a plain-language Chinese learning log.

Usage: python report.py [--run runs/main] [--out 学习日志.md] [--players 4]
Rewrites the whole log each time from everything on disk (idempotent, cheap).
"""

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TIER = ["1级", "2级", "3级"]
KIND_NAME = {
    "take3": "拿3个不同宝石",
    "take2": "拿2个同色宝石",
    "reserve": "保留桌上的卡",
    "reserveDeck": "盲保留牌堆顶",
    "buy": "买桌上的卡",
    "buyReserved": "买保留的卡",
    "swap": "换宝石",
}


def load_games(data_dir, players):
    games = []
    for f in sorted(Path(data_dir).glob("*.games.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                g = json.loads(line)
                if g["players"] == players:
                    games.append(g)
    return games


def mean(xs):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else 0.0


def pct(x):
    return f"{x * 100:.0f}%"


def win_rate(seats):
    seats = list(seats)
    return mean(s["share"] for s in seats) if seats else None


def analyze(games):
    seats = [s for g in games for s in g["seats"]]
    winners = [s for s in seats if s["share"] > 0]
    losers = [s for s in seats if s["share"] == 0]
    players = games[0]["players"] if games else 4
    a = {"games": len(games), "players": players, "baseline": 1 / players}
    a["rounds"] = mean(g["rounds"] for g in games)
    a["win_points"] = mean(s["points"] for s in winners)
    a["win_cards"] = mean(s["cards"] for s in winners)
    pts = max(a["win_points"], 1e-9)
    a["win_tier_points"] = [mean(s["tierPoints"][t] for s in winners) for t in range(3)]
    a["win_noble_points"] = mean(s["nobles"] * 3 for s in winners)
    a["win_tier_share"] = [p / pts for p in a["win_tier_points"]]
    a["win_noble_share"] = a["win_noble_points"] / pts
    a["win_tier_cards"] = [mean(s["tierCards"][t] for s in winners) for t in range(3)]
    a["seat_win"] = [win_rate(s for s in seats if s["seat"] == k) for k in range(players)]
    a["noble_win"] = win_rate(s for s in seats if s["nobles"] > 0)
    a["no_noble_win"] = win_rate(s for s in seats if s["nobles"] == 0)
    a["reserve_win"] = mean(s["actions"]["reserve"] + s["actions"]["reserveDeck"] for s in winners)
    a["reserve_lose"] = mean(s["actions"]["reserve"] + s["actions"]["reserveDeck"] for s in losers)
    a["gold_win"] = mean(s["goldSpent"] for s in winners)
    a["gold_lose"] = mean(s["goldSpent"] for s in losers)
    a["take2_win"] = mean(s["actions"]["take2"] for s in winners)
    a["take2_lose"] = mean(s["actions"]["take2"] for s in losers)
    a["first_buy_win"] = mean(s["firstBuyTurn"] for s in winners if s["firstBuyTurn"])
    a["first_buy_lose"] = mean(s["firstBuyTurn"] for s in losers if s["firstBuyTurn"])
    a["first_t3_win"] = mean(s["firstTier3Turn"] for s in winners if s["firstTier3Turn"])
    early_t3 = [s for s in seats if s["firstTier3Turn"] and s["firstTier3Turn"] <= 12]
    a["early_t3_win"] = win_rate(early_t3)
    a["early_t3_count"] = len(early_t3)
    early_kinds = {k: mean(s["earlyActions"][k] for s in winners) for k in KIND_NAME}
    total_early = sum(early_kinds.values()) or 1
    a["win_early_mix"] = {k: v / total_early for k, v in early_kinds.items()}
    openings = {}
    for s in winners:
        if s["opening"]:
            key = s["opening"][0]
            openings[key] = openings.get(key, 0) + 1
    a["win_opening"] = sorted(((k, v / max(len(winners), 1)) for k, v in openings.items()), key=lambda kv: -kv[1])
    return a


def insights(a):
    out = []
    base = a["baseline"]
    out.append(
        f"{a['players']} 人局平均 **{a['rounds']:.1f} 回合**就结束了。赢家平均 {a['win_points']:.1f} 分、"
        f"买了 {a['win_cards']:.1f} 张卡（1/2/3 级分别 {a['win_tier_cards'][0]:.1f} / {a['win_tier_cards'][1]:.1f} / {a['win_tier_cards'][2]:.1f} 张）。"
    )
    parts = [f"{TIER[t]}卡 {pct(a['win_tier_share'][t])}" for t in range(3)] + [f"贵族 {pct(a['win_noble_share'])}"]
    main_src = max(range(4), key=lambda i: (a["win_tier_share"] + [a["win_noble_share"]])[i])
    src_name = (TIER + ["贵族"])[main_src] + ("卡" if main_src < 3 else "")
    out.append(f"赢家的分数来源：{'、'.join(parts)}。主要靠**{src_name}**拿分。")
    if a["noble_win"] is not None and a["no_noble_win"] is not None:
        ratio = a["noble_win"] / max(a["no_noble_win"], 1e-9)
        verdict = "贵族非常关键，要早点规划卡牌颜色去接贵族" if ratio > 2 else "贵族有帮助，但不是决定性的"
        out.append(
            f"拿到至少一位贵族的玩家胜率 {pct(a['noble_win'])}，一位都没拿到的只有 {pct(a['no_noble_win'])}"
            f"（平均水平是 {pct(base)}）→ {verdict}。"
        )
    seat_txt = "、".join(f"{k + 1}号位 {pct(w)}" for k, w in enumerate(a["seat_win"]) if w is not None)
    best_seat = max(range(len(a["seat_win"])), key=lambda k: a["seat_win"][k] or 0)
    out.append(f"座位胜率：{seat_txt}。{best_seat + 1}号位最占便宜（先后手的影响）。")
    out.append(
        f"赢家平均第 **{a['first_buy_win']:.1f}** 回合买第一张卡，输家是第 {a['first_buy_lose']:.1f} 回合"
        + ("→ 早点开始买便宜卡、积累折扣很重要。" if a["first_buy_win"] < a["first_buy_lose"] - 0.3 else "，差别不大。")
    )
    out.append(
        f"保留卡：赢家每局平均保留 {a['reserve_win']:.1f} 次，输家 {a['reserve_lose']:.1f} 次；"
        f"赢家每局花掉 {a['gold_win']:.1f} 个黄金，输家 {a['gold_lose']:.1f} 个。"
        + ("赢家更爱保留卡/用黄金。" if a["reserve_win"] > a["reserve_lose"] + 0.2 else "")
        + ("输家保留得更多，说明乱保留会拖慢节奏。" if a["reserve_lose"] > a["reserve_win"] + 0.2 else "")
    )
    out.append(f"拿 2 个同色宝石：赢家每局 {a['take2_win']:.1f} 次，输家 {a['take2_lose']:.1f} 次。")
    if a["early_t3_count"] >= 20:
        out.append(
            f"前 12 回合内就买下 3 级卡的玩家胜率 {pct(a['early_t3_win'])}（共 {a['early_t3_count']} 人次）"
            + ("→ 早冲 3 级卡收益高。" if a["early_t3_win"] > base * 1.5 else "。")
        )
    mix = sorted(a["win_early_mix"].items(), key=lambda kv: -kv[1])
    out.append("赢家前 8 回合的行动分布：" + "、".join(f"{KIND_NAME[k]} {pct(v)}" for k, v in mix if v >= 0.03) + "。")
    if a["win_opening"]:
        out.append("赢家第一步最常见：" + "、".join(f"{KIND_NAME[k]} {pct(v)}" for k, v in a["win_opening"][:3]) + "。")
    return out


def changes(prev, cur):
    out = []

    def note(label, before, after, fmt, threshold):
        if abs(after - before) >= threshold:
            trend = "上升" if after > before else "下降"
            out.append(f"{label}从 {fmt(before)} {trend}到 {fmt(after)}")

    note("平均回合数", prev["rounds"], cur["rounds"], lambda x: f"{x:.1f}", 0.5)
    note("赢家分数中 3 级卡的占比", prev["win_tier_share"][2], cur["win_tier_share"][2], pct, 0.05)
    note("赢家分数中贵族的占比", prev["win_noble_share"], cur["win_noble_share"], pct, 0.05)
    note("赢家的保留次数", prev["reserve_win"], cur["reserve_win"], lambda x: f"{x:.1f}", 0.3)
    note("赢家买第一张卡的回合", prev["first_buy_win"], cur["first_buy_win"], lambda x: f"{x:.1f}", 0.3)
    note("赢家拿 2 个同色宝石的次数", prev["take2_win"], cur["take2_win"], lambda x: f"{x:.1f}", 0.3)
    return out


def eval_lines(evals):
    out = []
    for e in evals:
        rate, base = e["share"], 1 / e["players"]
        if rate > base + e["margin"]:
            verdict = "明显更强"
        elif rate < base - e["margin"]:
            verdict = "反而更弱"
        else:
            verdict = "差不多"
        out.append(
            f"{e['players']} 人局 vs {e['label']}：新 AI 每个座位胜率 {pct(rate)}（均势是 {pct(base)}，误差约 ±{pct(e['margin'])}）→ {verdict}"
        )
    return out


def champion_label(c):
    return c if isinstance(c, str) else f"第 {c} 轮"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default=str(ROOT / "runs" / "main"))
    ap.add_argument("--out", default=str(ROOT / "学习日志.md"))
    ap.add_argument("--players", type=int, default=4)
    ap.add_argument("--min-games", type=int, default=30)
    ap.add_argument("--first-teacher", default="启发式搜索（冷启动）", help="who self-played iteration 0")
    ap.add_argument("--no-bundle", action="store_true", help="promotions were not bundled into the game")
    ap.add_argument("--bundled-iter", type=int, help="iteration bundled into the game by hand")
    args = ap.parse_args()
    run = Path(args.run)

    evals = {}
    evals_file = run / "evals.jsonl"
    if evals_file.exists():
        for line in evals_file.read_text(encoding="utf-8").splitlines():
            if line.strip():
                e = json.loads(line)
                evals.setdefault(e["iter"], []).append(e)
    champions = {}
    champ_file = run / "champions.jsonl"
    if champ_file.exists():
        for line in champ_file.read_text(encoding="utf-8").splitlines():
            if line.strip():
                c = json.loads(line)
                champions[c["iter"]] = c

    sections = []
    prev = None
    for it in sorted({int(d.name[2:]) for d in (run / "data").glob("it*")} | set(champions)):
        data_dir = run / "data" / f"it{it:03d}"
        lines = [f"## 第 {it} 轮"]
        if not data_dir.exists():
            lines.append("本轮没有新的自我对弈，直接用上一阶段最近的对局数据训练一个更大的新网络。")
        else:
            games = load_games(data_dir, args.players)
            teacher = args.first_teacher if it == 0 else f"第 {it - 1} 轮的 AI"
            lines.append(f"本轮由{teacher}自我对弈。")
        if not data_dir.exists():
            pass
        elif len(games) < args.min_games:
            lines.append(f"（本轮 {args.players} 人局只有 {len(games)} 局，样本太少，跳过统计。）")
        else:
            a = analyze(games)
            lines.append(f"\n**AI 自我对弈 {a['games']} 局 {args.players} 人局，观察到：**\n")
            lines += [f"- {x}" for x in insights(a)]
            if prev:
                diff = changes(prev, a)
                if diff:
                    lines.append("\n**和上一轮相比，AI 的打法变化：**\n")
                    lines += [f"- {x}。" for x in diff]
            prev = a
        if it in evals:
            lines.append("\n**实力评测：**\n")
            lines += [f"- {x}" for x in eval_lines(evals[it])]
        if it in champions:
            c = champions[it]
            if not c["promoted"]:
                lines.append(f"\n本轮没有超过冠军（{champion_label(c['champion'])}），继续由冠军版本迎战下一轮。")
            elif it == args.bundled_iter:
                lines.append("\n**本轮 AI 成为新的冠军，训练结束后已打包进游戏。**")
            elif args.no_bundle:
                lines.append("\n**本轮 AI 成为新的冠军**（本阶段训练时不自动打包进游戏）。")
            else:
                lines.append("\n**本轮 AI 成为新的冠军，已打包进游戏。**")
        sections.append("\n".join(lines))

    header = (
        f"# 中国有宝石 AI 学习日志\n\n"
        f"每一轮 AI 先自我对弈，再从对局中学习。下面的统计都来自 AI 自己的 {args.players} 人局对局，"
        f"可以当作「高手们是怎么赢的」来参考。数字越往后越可信（后面的 AI 更强）。\n"
        f"「胜率」= 平均每个座位分到的胜利（平局时平分），{args.players} 人局的均势是 {pct(1 / args.players)}。\n"
        f"注意：为了探索，AI 每局前 6 回合会按偏好随机挑选走法，所以开局相关的数字带一些噪声。\n"
    )
    Path(args.out).write_text(header + "\n" + "\n\n".join(reversed(sections)) + "\n", encoding="utf-8")
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
