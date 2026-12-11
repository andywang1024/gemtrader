import {
	SWAP_MIN_TOKENS,
	cardById,
	scores,
	type GameState,
	type LogEntry,
	type Move,
	type TokenColor,
} from "gemtrader-engine";

export const GEM_NAME: Record<TokenColor, string> = {
	diamond: "白玉",
	sapphire: "青金",
	emerald: "翡翠",
	ruby: "赤玉",
	onyx: "墨玉",
	gold: "黄金",
};

export const TIER_NAME: Record<1 | 2 | 3, string> = { 1: "一级", 2: "二级", 3: "三级" };

export function gemList(colors: readonly TokenColor[]): string {
	return colors.map((c) => GEM_NAME[c]).join("、");
}

export const START_PREFIX = "游戏开始";

function returned(move: Move): string {
	return "returns" in move && move.returns?.length ? `，退回 ${gemList(move.returns)}` : "";
}

function describeEntry(state: GameState, entry: LogEntry): string {
	const name = (i: number) => state.players[i]?.name ?? `玩家 ${i + 1}`;
	switch (entry.type) {
		case "start":
			return `${START_PREFIX}，共 ${entry.players} 名玩家`;
		case "move": {
			const move = entry.move;
			const who = name(entry.player);
			switch (move.action) {
				case "take":
					return `${who} 拿取 ${gemList(move.gems)}${returned(move)}`;
				case "take2":
					return `${who} 拿取 2 枚${GEM_NAME[move.color]}${returned(move)}`;
				case "reserve": {
					if (move.cardId === undefined) {
						return `${who} 从${move.tier ? TIER_NAME[move.tier] : ""}牌堆盲抽保留一张${returned(move)}`;
					}
					const card = cardById(move.cardId);
					return `${who} 保留${TIER_NAME[card.tier]}${GEM_NAME[card.bonus]}卡${returned(move)}`;
				}
				case "buy": {
					const card = cardById(move.cardId);
					return `${who} 购买${TIER_NAME[card.tier]}${GEM_NAME[card.bonus]}卡${card.points > 0 ? `，+${card.points} 分` : ""}`;
				}
				case "swap":
					return move.give === move.receive
						? `${who} 向公库退回 ${SWAP_MIN_TOKENS} 枚${GEM_NAME[move.give]}`
						: `${who} 用 1 枚${GEM_NAME[move.give]}换取 1 枚${GEM_NAME[move.receive]}`;
				case "noble":
					return `贵族拜访了 ${who}`;
			}
			return "";
		}
		case "noble":
			return `贵族拜访了 ${name(entry.player)}`;
		case "trigger":
			return `${name(entry.player)} 达到 15 分，进入最后一轮`;
		case "end":
			return `游戏结束：${scores(state).join(" / ")}`;
		case "drop":
			return `${name(entry.player)} 离开了游戏`;
		case "pass":
			return `${name(entry.player)} 无路可走，跳过本回合`;
	}
}

export function describeLog(state: GameState, entries: LogEntry[]): string[] {
	return entries.map((entry) => describeEntry(state, entry));
}
