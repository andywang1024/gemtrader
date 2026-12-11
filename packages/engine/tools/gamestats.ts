import {
	A_BUY_RESERVED,
	A_BUY_TABLE,
	A_DOUBLE,
	A_NOBLE,
	A_RESERVE_DECK,
	A_RESERVE_TABLE,
	A_SWAP,
	CARD_POINTS,
	CARD_TIER,
	GOLD_INDEX,
	outcome,
	type Sim,
} from "../src/bot/sim.js";

// Per-seat summary of one self-play game, written as JSON lines for training/report.py.

export type ActionKind = "take3" | "take2" | "reserve" | "reserveDeck" | "buy" | "buyReserved" | "swap" | "noble";

export interface SeatStats {
	seat: number;
	share: number;
	points: number;
	cards: number;
	tierCards: number[];
	tierPoints: number[];
	nobles: number;
	turns: number;
	actions: Record<ActionKind, number>;
	earlyActions: Record<ActionKind, number>;
	goldSpent: number;
	firstBuyTurn: number | null;
	firstTier3Turn: number | null;
	opening: ActionKind[];
}

export interface GameStats {
	players: number;
	rounds: number;
	seats: SeatStats[];
}

const EARLY_TURNS = 8;

function emptyActions(): Record<ActionKind, number> {
	return { take3: 0, take2: 0, reserve: 0, reserveDeck: 0, buy: 0, buyReserved: 0, swap: 0, noble: 0 };
}

export function actionKind(a: number): ActionKind {
	// Gem returns (A_RETURN, above A_NOBLE) finish the move that caused them: like noble picks,
	// they are not turns of their own.
	if (a >= A_NOBLE) {
		return "noble";
	}
	if (a >= A_SWAP) {
		return "swap";
	}
	if (a >= A_BUY_RESERVED) {
		return "buyReserved";
	}
	if (a >= A_BUY_TABLE) {
		return "buy";
	}
	if (a >= A_RESERVE_DECK) {
		return "reserveDeck";
	}
	if (a >= A_RESERVE_TABLE) {
		return "reserve";
	}
	return a >= A_DOUBLE ? "take2" : "take3";
}

export class StatsTracker {
	private readonly seats: SeatStats[];

	constructor(players: number) {
		this.seats = Array.from({ length: players }, (_, seat) => ({
			seat,
			share: 0,
			points: 0,
			cards: 0,
			tierCards: [0, 0, 0],
			tierPoints: [0, 0, 0],
			nobles: 0,
			turns: 0,
			actions: emptyActions(),
			earlyActions: emptyActions(),
			goldSpent: 0,
			firstBuyTurn: null,
			firstTier3Turn: null,
			opening: [],
		}));
	}

	// Call before applying `a` to `s`.
	record(s: Sim, a: number): void {
		const stats = this.seats[s.current]!;
		const kind = actionKind(a);
		if (kind === "noble") {
			return;
		}
		stats.turns++;
		stats.actions[kind]++;
		if (stats.turns <= EARLY_TURNS) {
			stats.earlyActions[kind]++;
		}
		if (stats.opening.length < 3) {
			stats.opening.push(kind);
		}
		if (kind === "buy" || kind === "buyReserved") {
			const p = s.players[s.current]!;
			const card =
				kind === "buy" ? s.table[(a - A_BUY_TABLE) >> 2]![(a - A_BUY_TABLE) & 3]! : p.reserved[a - A_BUY_RESERVED]!;
			const tier = CARD_TIER[card]!;
			stats.tierCards[tier]!++;
			stats.tierPoints[tier]! += CARD_POINTS[card]!;
			stats.firstBuyTurn ??= stats.turns;
			if (tier === 2) {
				stats.firstTier3Turn ??= stats.turns;
			}
			const goldBefore = p.tokens[GOLD_INDEX]!;
			this.pendingGold = { seat: s.current, before: goldBefore };
		}
	}

	private pendingGold: { seat: number; before: number } | null = null;

	// Call after applying the action.
	after(s: Sim): void {
		if (this.pendingGold) {
			const stats = this.seats[this.pendingGold.seat]!;
			stats.goldSpent += this.pendingGold.before - s.players[this.pendingGold.seat]!.tokens[GOLD_INDEX]!;
			this.pendingGold = null;
		}
	}

	finish(s: Sim): GameStats {
		const shares = outcome(s);
		s.players.forEach((p, i) => {
			const stats = this.seats[i]!;
			stats.share = shares[i]!;
			stats.points = p.points;
			stats.cards = p.cards;
			stats.nobles = p.nobles;
		});
		return { players: s.n, rounds: Math.max(...this.seats.map((x) => x.turns)), seats: this.seats };
	}
}
