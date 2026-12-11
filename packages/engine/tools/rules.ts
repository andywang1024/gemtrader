import {
	A_BUY_RESERVED,
	A_BUY_TABLE,
	A_DOUBLE,
	A_RESERVE_DECK,
	A_RESERVE_TABLE,
	A_SWAP,
	A_TAKE1,
	A_TAKE2_DIFF,
	CARD_POINTS,
	CARD_TIER,
	canAfford,
	tokenSum,
	type Sim,
} from "../src/bot/sim.js";

// Ablation rules for tools/ablate.ts: each one forbids a family of moves for the ablated bot so
// the win-share drop measures how much the bot relies on that family.

export type ActionFilter = (s: Sim, a: number) => boolean;

export const ABLATION_RULES = [
	"none",
	"no-reserve",
	"no-blind-reserve",
	"no-double",
	"tier1-cap-5",
	"tier1-cap-7",
	"no-early-t3",
	"always-buy",
	"token-hoard-cap-8",
] as const;

export type AblationRule = (typeof ABLATION_RULES)[number];

// Moves are numbered per seat turn plus the occasional noble choice, so this is the round
// within one move of accuracy.
export function roundOf(s: Sim): number {
	return Math.floor(s.moveCount / s.n) + 1;
}

// Tier (0-2) of the card a buy or reserve action touches, or -1.
export function actionTier(s: Sim, a: number): number {
	if (a >= A_RESERVE_TABLE && a < A_RESERVE_DECK) {
		return (a - A_RESERVE_TABLE) >> 2;
	}
	if (a >= A_RESERVE_DECK && a < A_BUY_TABLE) {
		return a - A_RESERVE_DECK;
	}
	if (a >= A_BUY_TABLE && a < A_BUY_RESERVED) {
		return (a - A_BUY_TABLE) >> 2;
	}
	if (a >= A_BUY_RESERVED && a < A_SWAP) {
		return CARD_TIER[s.players[s.current]!.reserved[a - A_BUY_RESERVED]!]!;
	}
	return -1;
}

function isBuy(a: number): boolean {
	return a >= A_BUY_TABLE && a < A_SWAP;
}

function tokensGained(a: number): number {
	if (a < A_TAKE2_DIFF) {
		return 3;
	}
	if (a < A_TAKE1) {
		return 2;
	}
	if (a < A_DOUBLE) {
		return 1;
	}
	return a < A_RESERVE_TABLE ? 2 : 0;
}

function canBuyPoints(s: Sim): boolean {
	const p = s.players[s.current]!;
	for (const row of s.table) {
		for (const card of row) {
			if (CARD_POINTS[card]! >= 1 && canAfford(p, card)) {
				return true;
			}
		}
	}
	return p.reserved.some((card) => CARD_POINTS[card]! >= 1 && canAfford(p, card));
}

export function ablationFilter(rule: string): ActionFilter | undefined {
	switch (rule as AblationRule) {
		case "none":
			return undefined;
		case "no-reserve":
			return (_, a) => a < A_RESERVE_TABLE || a >= A_BUY_TABLE;
		case "no-blind-reserve":
			return (_, a) => a < A_RESERVE_DECK || a >= A_BUY_TABLE;
		case "no-double":
			return (_, a) => a < A_DOUBLE || a >= A_RESERVE_TABLE;
		case "tier1-cap-5":
		case "tier1-cap-7": {
			const cap = Number(rule.slice("tier1-cap-".length));
			return (s, a) => !isBuy(a) || actionTier(s, a) !== 0 || s.players[s.current]!.tierCards[0]! < cap;
		}
		case "no-early-t3":
			return (s, a) => actionTier(s, a) !== 2 || roundOf(s) >= 10;
		case "always-buy":
			return (s, a) => isBuy(a) || a >= A_SWAP || !canBuyPoints(s);
		case "token-hoard-cap-8":
			return (s, a) => tokenSum(s.players[s.current]!) + tokensGained(a) <= 8 || tokensGained(a) === 0;
	}
	throw new Error(`unknown ablation rule ${rule}`);
}

// Strong pool: three copies of the champion. Casual pool: greedy and heuristic search, half each
// over the games, as a stand-in for players who count but do not look ahead.
export function opponentNames(pool: string, champion: string, game: number): string[] {
	if (pool === "strong") {
		return [0, 1, 2].map(() => `mcts-nn:200:${champion}`);
	}
	if (pool === "casual") {
		return [0, 1, 2].map((k) => ((game + k) % 2 === 0 ? "greedy" : "mcts-h:200"));
	}
	throw new Error(`unknown pool ${pool}`);
}
