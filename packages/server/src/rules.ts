import type { AiLevel } from "gemtrader-engine";

// Shared with the browser client (packages/viewer/src/online.ts), so it must stay free of
// Node-only imports.

export const RATED_PLAYERS = 4;

// The bots and the coach search from one seat's information only: every simulation reshuffles
// the deck order and the opponents' blind reserves (tested in engine src/ai.spec.ts).
export const AI_FAIR_NOTE =
	"AI 和军师只知道你也能看到的信息：牌堆的顺序、对手从牌堆盲扣的牌，它们一样看不到，每次思考都会随机设想这些暗牌的各种可能。没有开天眼，也不会作弊。";

// Shown wherever a game with fewer players is set up (online waiting room, offline lobby, stats).
export const FOUR_PLAYER_NOTE =
	"AI 主要针对 4 人局训练，所以天梯只开放 4 人局。2、3 人局可以正常玩，但 AI 不保证很强，也不提供军师。";
// The same for the offline game, which has no ladder.
export const FOUR_PLAYER_NOTE_OFFLINE = "AI 主要针对 4 人局训练，2、3 人局可以正常玩，但 AI 不保证很强，也不提供军师。";

// Why a game does not count for rating, or null when it does (seat by seat, see ratedSeats).
// Only 4-player games count, and any bot at the table must be the strongest one: a win over
// weaker bots says little about a player.
export function unratedReason(game: {
	players: number;
	coach: boolean;
	aborted?: boolean;
	bots: (AiLevel | null)[];
}): string | null {
	if (game.aborted) {
		return "中途结束";
	}
	if (game.players !== RATED_PLAYERS) {
		return "只有 4 人局计入天梯";
	}
	if (game.bots.some((level) => level !== "strong")) {
		return "有 AI 时只有大师档 AI 才计入天梯";
	}
	if (game.coach) {
		return "开了军师";
	}
	return null;
}
