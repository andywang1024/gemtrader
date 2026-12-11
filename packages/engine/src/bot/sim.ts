import { CARDS, NOBLES } from "../data.js";
import { MAX_RESERVED, MAX_TOKENS, PRESTIGE_TARGET, SWAP_MIN_TOKENS, TAKE2_MIN_BANK } from "../state.js";
import { GEM_COLORS, type GameState, type Move, type Tier, type TokenColor } from "../types.js";
import { shuffleInPlace, type Rng } from "./rng.js";

// Compact mirror of the engine rules for search and self-play. Gem colors are indices 0-4 in
// GEM_COLORS order, gold is index 5. Moves are integers in a fixed 90-action space so the
// network's policy head can address them. Going above MAX_TOKENS opens a return phase: the same
// player then hands back one token per action (A_RETURN + token index) until back at the limit;
// return actions are part of the engine move that caused them, so they do not count as moves.

export const GOLD_INDEX = 5;
export const N_ACTIONS = 96;
export const A_TAKE3 = 0;
export const A_TAKE2_DIFF = 10;
export const A_TAKE1 = 20;
export const A_DOUBLE = 25;
export const A_RESERVE_TABLE = 30;
export const A_RESERVE_DECK = 42;
export const A_BUY_TABLE = 45;
export const A_BUY_RESERVED = 57;
export const A_SWAP = 60;
export const A_NOBLE = 85;
export const A_RETURN = 90;
export const MAX_SIM_MOVES = 600;

const TOKEN_COLORS: TokenColor[] = [...GEM_COLORS, "gold"];

export const CARD_COST: Int8Array = new Int8Array(CARDS.length * 5);
export const CARD_BONUS: Int8Array = new Int8Array(CARDS.length);
export const CARD_POINTS: Int8Array = new Int8Array(CARDS.length);
export const CARD_TIER: Int8Array = new Int8Array(CARDS.length);
for (const card of CARDS) {
	GEM_COLORS.forEach((color, c) => {
		CARD_COST[card.id * 5 + c] = card.cost[color];
	});
	CARD_BONUS[card.id] = GEM_COLORS.indexOf(card.bonus);
	CARD_POINTS[card.id] = card.points;
	CARD_TIER[card.id] = card.tier - 1;
}
export const NOBLE_REQ: Int8Array = new Int8Array(NOBLES.length * 5);
export const NOBLE_POINTS: Int8Array = new Int8Array(NOBLES.length);
for (const noble of NOBLES) {
	GEM_COLORS.forEach((color, c) => {
		NOBLE_REQ[noble.id * 5 + c] = noble.requirement[color];
	});
	NOBLE_POINTS[noble.id] = noble.points;
}

function combos(k: number): number[] {
	const masks: number[] = [];
	for (let mask = 0; mask < 32; mask++) {
		let bits = 0;
		for (let c = 0; c < 5; c++) {
			bits += (mask >> c) & 1;
		}
		if (bits === k) {
			masks.push(mask);
		}
	}
	return masks;
}
export const TAKE3_MASKS = combos(3);
export const TAKE2_MASKS = combos(2);
const MASK_TO_TAKE3 = new Int8Array(32).fill(-1);
const MASK_TO_TAKE2 = new Int8Array(32).fill(-1);
TAKE3_MASKS.forEach((mask, i) => {
	MASK_TO_TAKE3[mask] = i;
});
TAKE2_MASKS.forEach((mask, i) => {
	MASK_TO_TAKE2[mask] = i;
});

export interface SimPlayer {
	tokens: number[];
	bonus: number[];
	points: number;
	cards: number;
	tierCards: number[];
	reserved: number[];
	reservedPublic: boolean[];
	nobles: number;
	dropped: boolean;
}

export interface Sim {
	n: number;
	bank: number[];
	decks: number[][];
	table: number[][];
	nobles: number[];
	current: number;
	pending: number[];
	lastRound: boolean;
	lastPlayer: number;
	ended: boolean;
	moveCount: number;
	// Tokens the current player still has to return before their turn can end.
	returning: number;
	players: SimPlayer[];
}

export function cloneSim(s: Sim): Sim {
	return {
		n: s.n,
		bank: s.bank.slice(),
		decks: [s.decks[0]!.slice(), s.decks[1]!.slice(), s.decks[2]!.slice()],
		table: [s.table[0]!.slice(), s.table[1]!.slice(), s.table[2]!.slice()],
		nobles: s.nobles.slice(),
		current: s.current,
		pending: s.pending.slice(),
		lastRound: s.lastRound,
		lastPlayer: s.lastPlayer,
		ended: s.ended,
		moveCount: s.moveCount,
		returning: s.returning,
		players: s.players.map((p) => ({
			tokens: p.tokens.slice(),
			bonus: p.bonus.slice(),
			points: p.points,
			cards: p.cards,
			tierCards: p.tierCards.slice(),
			reserved: p.reserved.slice(),
			reservedPublic: p.reservedPublic.slice(),
			nobles: p.nobles,
			dropped: p.dropped,
		})),
	};
}

export function tokenSum(p: SimPlayer): number {
	const t = p.tokens;
	return t[0]! + t[1]! + t[2]! + t[3]! + t[4]! + t[5]!;
}

export function goldNeeded(p: SimPlayer, card: number): number {
	let gold = 0;
	const base = card * 5;
	for (let c = 0; c < 5; c++) {
		const missing = CARD_COST[base + c]! - p.bonus[c]! - p.tokens[c]!;
		if (missing > 0) {
			gold += missing;
		}
	}
	return gold;
}

export function canAfford(p: SimPlayer, card: number): boolean {
	return goldNeeded(p, card) <= p.tokens[GOLD_INDEX]!;
}

function nobleEligible(p: SimPlayer, noble: number): boolean {
	const base = noble * 5;
	for (let c = 0; c < 5; c++) {
		if (p.bonus[c]! < NOBLE_REQ[base + c]!) {
			return false;
		}
	}
	return true;
}

export function legalActions(s: Sim): number[] {
	const out: number[] = [];
	if (s.ended) {
		return out;
	}
	if (s.returning > 0) {
		const p = s.players[s.current]!;
		for (let c = 0; c < 6; c++) {
			if (p.tokens[c]! > 0) {
				out.push(A_RETURN + c);
			}
		}
		return out;
	}
	if (s.pending.length > 0) {
		for (const id of s.pending) {
			out.push(A_NOBLE + s.nobles.indexOf(id));
		}
		return out;
	}
	const p = s.players[s.current]!;
	let takeMask = 0;
	let takeable = 0;
	for (let c = 0; c < 5; c++) {
		if (s.bank[c]! > 0) {
			takeMask |= 1 << c;
			takeable++;
		}
	}
	if (takeable >= 3) {
		for (let i = 0; i < TAKE3_MASKS.length; i++) {
			const mask = TAKE3_MASKS[i]!;
			if ((mask & takeMask) === mask) {
				out.push(A_TAKE3 + i);
			}
		}
	} else if (takeable === 2) {
		out.push(A_TAKE2_DIFF + MASK_TO_TAKE2[takeMask]!);
	} else if (takeable === 1) {
		out.push(A_TAKE1 + Math.log2(takeMask));
	}
	for (let c = 0; c < 5; c++) {
		if (s.bank[c]! >= TAKE2_MIN_BANK) {
			out.push(A_DOUBLE + c);
		}
	}
	if (p.reserved.length < MAX_RESERVED) {
		for (let t = 0; t < 3; t++) {
			const row = s.table[t]!;
			for (let i = 0; i < row.length; i++) {
				out.push(A_RESERVE_TABLE + t * 4 + i);
			}
		}
		for (let t = 0; t < 3; t++) {
			if (s.decks[t]!.length > 0) {
				out.push(A_RESERVE_DECK + t);
			}
		}
	}
	for (let t = 0; t < 3; t++) {
		const row = s.table[t]!;
		for (let i = 0; i < row.length; i++) {
			if (canAfford(p, row[i]!)) {
				out.push(A_BUY_TABLE + t * 4 + i);
			}
		}
	}
	for (let i = 0; i < p.reserved.length; i++) {
		if (canAfford(p, p.reserved[i]!)) {
			out.push(A_BUY_RESERVED + i);
		}
	}
	if (out.length === 0) {
		const bankrupt = takeable === 0;
		for (let give = 0; give < 5; give++) {
			if (p.tokens[give]! <= 0) {
				continue;
			}
			if (bankrupt) {
				if (p.tokens[give]! >= SWAP_MIN_TOKENS) {
					out.push(A_SWAP + give * 5 + give);
				}
				continue;
			}
			for (let receive = 0; receive < 5; receive++) {
				if (receive !== give && s.bank[receive]! > 0) {
					out.push(A_SWAP + give * 5 + receive);
				}
			}
		}
	}
	return out;
}

function takeMaskTokens(s: Sim, p: SimPlayer, mask: number): void {
	for (let c = 0; c < 5; c++) {
		if ((mask >> c) & 1) {
			s.bank[c]!--;
			p.tokens[c]!++;
		}
	}
}

function takeFromTable(s: Sim, tier: number, index: number): number {
	const row = s.table[tier]!;
	const card = row[index]!;
	row.splice(index, 1);
	const next = s.decks[tier]!.shift();
	if (next !== undefined) {
		row.push(next);
	}
	return card;
}

function addReserved(s: Sim, p: SimPlayer, card: number, visible: boolean): void {
	p.reserved.push(card);
	p.reservedPublic.push(visible);
	if (s.bank[GOLD_INDEX]! > 0) {
		s.bank[GOLD_INDEX]!--;
		p.tokens[GOLD_INDEX]!++;
	}
}

function payFor(s: Sim, p: SimPlayer, card: number): void {
	const base = card * 5;
	for (let c = 0; c < 5; c++) {
		const need = Math.max(0, CARD_COST[base + c]! - p.bonus[c]!);
		const spent = Math.min(need, p.tokens[c]!);
		p.tokens[c]! -= spent;
		s.bank[c]! += spent;
		const gold = need - spent;
		p.tokens[GOLD_INDEX]! -= gold;
		s.bank[GOLD_INDEX]! += gold;
	}
	p.bonus[CARD_BONUS[card]!]!++;
	p.points += CARD_POINTS[card]!;
	p.cards++;
	p.tierCards[CARD_TIER[card]!]!++;
}

function visitNoble(s: Sim, p: SimPlayer, noble: number): void {
	s.nobles.splice(s.nobles.indexOf(noble), 1);
	p.points += NOBLE_POINTS[noble]!;
	p.nobles++;
}

export function finishSim(s: Sim): void {
	s.ended = true;
}

function postAction(s: Sim): void {
	if (!s.lastRound) {
		for (const p of s.players) {
			if (!p.dropped && p.points >= PRESTIGE_TARGET) {
				s.lastRound = true;
				break;
			}
		}
	}
	if ((s.lastRound && s.current === s.lastPlayer) || s.moveCount >= MAX_SIM_MOVES) {
		finishSim(s);
		return;
	}
	// Mirrors advanceTurn in moves.ts: a player with no legal move passes; if all are stuck the game ends.
	const alive = s.players.filter((p) => !p.dropped).length;
	let passes = 0;
	for (;;) {
		let next = s.current;
		do {
			next = (next + 1) % s.n;
		} while (s.players[next]!.dropped);
		s.current = next;
		if (!stuck(s)) {
			return;
		}
		passes++;
		if (passes >= alive || (s.lastRound && s.current === s.lastPlayer)) {
			finishSim(s);
			return;
		}
	}
}

function stuck(s: Sim): boolean {
	for (let c = 0; c < 5; c++) {
		if (s.bank[c]! > 0) {
			return false;
		}
	}
	return legalActions(s).length === 0;
}

export function applyAction(s: Sim, a: number): void {
	const p = s.players[s.current]!;
	if (a >= A_RETURN) {
		const c = a - A_RETURN;
		p.tokens[c]!--;
		s.bank[c]!++;
		s.returning--;
		if (s.returning === 0) {
			endTurn(s, p);
		}
		return;
	}
	s.moveCount++;
	if (a >= A_NOBLE) {
		visitNoble(s, p, s.nobles[a - A_NOBLE]!);
		s.pending.length = 0;
		postAction(s);
		return;
	}
	if (a < A_TAKE2_DIFF) {
		takeMaskTokens(s, p, TAKE3_MASKS[a - A_TAKE3]!);
	} else if (a < A_TAKE1) {
		takeMaskTokens(s, p, TAKE2_MASKS[a - A_TAKE2_DIFF]!);
	} else if (a < A_DOUBLE) {
		takeMaskTokens(s, p, 1 << (a - A_TAKE1));
	} else if (a < A_RESERVE_TABLE) {
		const c = a - A_DOUBLE;
		s.bank[c]! -= 2;
		p.tokens[c]! += 2;
	} else if (a < A_RESERVE_DECK) {
		const slot = a - A_RESERVE_TABLE;
		addReserved(s, p, takeFromTable(s, slot >> 2, slot & 3), true);
	} else if (a < A_BUY_TABLE) {
		addReserved(s, p, s.decks[a - A_RESERVE_DECK]!.shift()!, false);
	} else if (a < A_BUY_RESERVED) {
		const slot = a - A_BUY_TABLE;
		const tier = slot >> 2;
		payFor(s, p, s.table[tier]![slot & 3]!);
		takeFromTable(s, tier, slot & 3);
	} else if (a < A_SWAP) {
		const index = a - A_BUY_RESERVED;
		payFor(s, p, p.reserved[index]!);
		p.reserved.splice(index, 1);
		p.reservedPublic.splice(index, 1);
	} else {
		const give = Math.floor((a - A_SWAP) / 5);
		const receive = (a - A_SWAP) % 5;
		if (give === receive) {
			p.tokens[give]! -= SWAP_MIN_TOKENS;
			s.bank[give]! += SWAP_MIN_TOKENS;
		} else {
			p.tokens[give]!--;
			s.bank[give]!++;
			s.bank[receive]!--;
			p.tokens[receive]!++;
		}
	}
	const excess = tokenSum(p) - MAX_TOKENS;
	if (excess > 0) {
		s.returning = excess;
		return;
	}
	endTurn(s, p);
}

function endTurn(s: Sim, p: SimPlayer): void {
	let eligible = 0;
	let only = -1;
	for (const id of s.nobles) {
		if (nobleEligible(p, id)) {
			eligible++;
			only = id;
		}
	}
	if (eligible === 1) {
		visitNoble(s, p, only);
		postAction(s);
	} else if (eligible > 1) {
		s.pending = s.nobles.filter((id) => nobleEligible(p, id));
	} else {
		postAction(s);
	}
}

// Win share per seat: winners (most prestige, then fewest cards) split 1 equally.
export function outcome(s: Sim): number[] {
	let best = -1;
	for (const p of s.players) {
		if (!p.dropped && p.points > best) {
			best = p.points;
		}
	}
	let fewest = Infinity;
	for (const p of s.players) {
		if (!p.dropped && p.points === best) {
			fewest = Math.min(fewest, p.cards);
		}
	}
	const winners = s.players.map((p) => !p.dropped && p.points === best && p.cards === fewest);
	const count = winners.filter(Boolean).length;
	return winners.map((w) => (w ? 1 / count : 0));
}

function bonusVector(cards: number[]): number[] {
	const bonus = [0, 0, 0, 0, 0];
	for (const id of cards) {
		bonus[CARD_BONUS[id]!]!++;
	}
	return bonus;
}

export function simFromState(state: GameState): Sim {
	const players: SimPlayer[] = state.players.map((player) => {
		let points = 0;
		for (const id of player.cards) {
			points += CARD_POINTS[id]!;
		}
		for (const id of player.nobles) {
			points += NOBLE_POINTS[id]!;
		}
		return {
			tokens: TOKEN_COLORS.map((color) => player.tokens[color]),
			bonus: bonusVector(player.cards),
			points,
			cards: player.cards.length,
			tierCards: [0, 1, 2].map((tier) => player.cards.filter((id) => CARD_TIER[id] === tier).length),
			reserved: player.reserved.slice(),
			reservedPublic: player.reservedFrom.map((from) => from === "table"),
			nobles: player.nobles.length,
			dropped: player.dropped,
		};
	});
	return {
		n: state.players.length,
		bank: TOKEN_COLORS.map((color) => state.bank[color]),
		decks: [state.decks[0].slice(), state.decks[1].slice(), state.decks[2].slice()],
		table: [state.table[0].slice(), state.table[1].slice(), state.table[2].slice()],
		nobles: state.nobles.slice(),
		current: state.current,
		pending: state.pendingNobles.slice(),
		lastRound: state.lastRound,
		lastPlayer: state.lastPlayer,
		ended: state.ended,
		moveCount: state.moveCount,
		returning: 0,
		players,
	};
}

// A copy as the observer could imagine it: the face-down decks and the opponents' blind
// reserves are reshuffled, so search never uses hidden information. Blind reserves keep
// their tier (the reserve-from-deck move is public in the log), and cards reserved from the
// table are known to everyone who saw them there, even with the hideReserved option.
export function determinize(source: Sim, observer: number, rand: Rng): Sim {
	const s = cloneSim(source);
	const slots: { player: SimPlayer; index: number; tier: number }[] = [];
	for (let i = 0; i < s.n; i++) {
		if (i === observer) {
			continue;
		}
		const player = s.players[i]!;
		player.reserved.forEach((id, index) => {
			if (!player.reservedPublic[index]) {
				const tier = CARD_TIER[id]!;
				s.decks[tier]!.push(id);
				slots.push({ player, index, tier });
			}
		});
	}
	// Sorting first makes the sample depend only on which cards are unknown, never on their
	// true order or on which unknown card an opponent actually holds.
	for (const deck of s.decks) {
		shuffleInPlace(
			deck.sort((a, b) => a - b),
			rand
		);
	}
	for (const slot of slots) {
		slot.player.reserved[slot.index] = s.decks[slot.tier]!.pop()!;
	}
	return s;
}

function maskColors(mask: number): (typeof GEM_COLORS)[number][] {
	return GEM_COLORS.filter((_, c) => (mask >> c) & 1);
}

// Return actions have no engine move of their own: they become the `returns` of the move that
// opened the return phase (see returnColor).
export function actionToMove(s: Sim, a: number): Move {
	const p = s.players[s.current]!;
	if (a >= A_RETURN) {
		throw new Error("return actions are part of the previous move");
	}
	if (a >= A_NOBLE) {
		return { action: "noble", nobleId: s.nobles[a - A_NOBLE]! };
	}
	if (a < A_TAKE2_DIFF) {
		return { action: "take", gems: maskColors(TAKE3_MASKS[a - A_TAKE3]!) };
	}
	if (a < A_TAKE1) {
		return { action: "take", gems: maskColors(TAKE2_MASKS[a - A_TAKE2_DIFF]!) };
	}
	if (a < A_DOUBLE) {
		return { action: "take", gems: [GEM_COLORS[a - A_TAKE1]!] };
	}
	if (a < A_RESERVE_TABLE) {
		return { action: "take2", color: GEM_COLORS[a - A_DOUBLE]! };
	}
	if (a < A_RESERVE_DECK) {
		const slot = a - A_RESERVE_TABLE;
		return { action: "reserve", cardId: s.table[slot >> 2]![slot & 3]! };
	}
	if (a < A_BUY_TABLE) {
		return { action: "reserve", tier: (a - A_RESERVE_DECK + 1) as Tier };
	}
	if (a < A_BUY_RESERVED) {
		const slot = a - A_BUY_TABLE;
		return { action: "buy", cardId: s.table[slot >> 2]![slot & 3]! };
	}
	if (a < A_SWAP) {
		return { action: "buy", cardId: p.reserved[a - A_BUY_RESERVED]! };
	}
	const give = Math.floor((a - A_SWAP) / 5);
	const receive = (a - A_SWAP) % 5;
	return { action: "swap", give: GEM_COLORS[give]!, receive: GEM_COLORS[receive]! };
}

export function returnColor(a: number): TokenColor {
	return TOKEN_COLORS[a - A_RETURN]!;
}

export function encodeMove(move: Move): string {
	switch (move.action) {
		case "take":
			return `take:${move.gems.join(",")}`;
		case "take2":
			return `take2:${move.color}`;
		case "reserve":
			return move.cardId !== undefined ? `reserve:${move.cardId}` : `reserve-deck:${move.tier}`;
		case "buy":
			return `buy:${move.cardId}`;
		case "swap":
			return `swap:${move.give},${move.receive}`;
		case "noble":
			return `noble:${move.nobleId}`;
	}
}
