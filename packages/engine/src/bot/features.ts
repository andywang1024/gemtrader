import {
	CARD_BONUS,
	CARD_COST,
	CARD_POINTS,
	CARD_TIER,
	GOLD_INDEX,
	NOBLE_REQ,
	type Sim,
	type SimPlayer,
} from "./sim.js";

// Network input, always seen from the player to move: seat slot k is the k-th player after
// them in turn order (slot 0 = mover), padded to 4 seats. Opponents' blind reserves are
// encoded as "unknown card of tier t" so the network only gets what the mover knows.
// Every feature lies in [0, 1] so self-play samples can be stored as bytes.

export const MAX_SEATS = 4;
const SEAT_FEATURES = 16;
const CARD_FEATURES = 24;
const NOBLE_FEATURES = 1 + 5 + MAX_SEATS;
const GLOBAL_FEATURES = 3 + 2 + 6 + 3 + MAX_SEATS;
const TABLE_OFFSET = GLOBAL_FEATURES + MAX_SEATS * SEAT_FEATURES;
const RESERVED_OFFSET = TABLE_OFFSET + 12 * CARD_FEATURES;
const NOBLE_OFFSET = RESERVED_OFFSET + MAX_SEATS * 3 * CARD_FEATURES;
// Appended last so networks trained before the return phase existed keep their input layout.
const RETURN_OFFSET = NOBLE_OFFSET + 5 * NOBLE_FEATURES;
export const FEATURE_SIZE = RETURN_OFFSET + 2;

function clip(x: number): number {
	return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function seatOrder(s: Sim): number[] {
	return Array.from({ length: s.n }, (_, k) => (s.current + k) % s.n);
}

function writeCard(out: Float32Array, at: number, card: number, seats: (SimPlayer | undefined)[]): void {
	out[at] = 1;
	out[at + 2 + CARD_TIER[card]!] = 1;
	out[at + 5 + CARD_BONUS[card]!] = 1;
	out[at + 10] = CARD_POINTS[card]! / 5;
	const base = card * 5;
	for (let c = 0; c < 5; c++) {
		out[at + 11 + c] = CARD_COST[base + c]! / 7;
	}
	for (let k = 0; k < MAX_SEATS; k++) {
		const p = seats[k];
		if (!p) {
			continue;
		}
		let short = 0;
		for (let c = 0; c < 5; c++) {
			short += Math.max(0, CARD_COST[base + c]! - p.bonus[c]! - p.tokens[c]!);
		}
		out[at + 16 + k * 2] = clip(short / 10);
		out[at + 17 + k * 2] = short <= p.tokens[GOLD_INDEX]! ? 1 : 0;
	}
}

export function encode(s: Sim, out: Float32Array = new Float32Array(FEATURE_SIZE)): Float32Array {
	out.fill(0);
	const order = seatOrder(s);
	const seats = Array.from({ length: MAX_SEATS }, (_, k) => (k < s.n ? s.players[order[k]!] : undefined));
	out[s.n - 2] = 1;
	out[3] = s.lastRound ? 1 : 0;
	out[4] = s.pending.length > 0 ? 1 : 0;
	for (let c = 0; c < 6; c++) {
		out[5 + c] = s.bank[c]! / 7;
	}
	out[11] = s.decks[0]!.length / 40;
	out[12] = s.decks[1]!.length / 30;
	out[13] = s.decks[2]!.length / 20;
	for (let k = 0; k < s.n; k++) {
		out[14 + k] = order[k] === s.lastPlayer ? 1 : 0;
	}
	for (let k = 0; k < MAX_SEATS; k++) {
		const p = seats[k];
		if (!p) {
			continue;
		}
		const at = GLOBAL_FEATURES + k * SEAT_FEATURES;
		out[at] = p.dropped ? 0 : 1;
		for (let c = 0; c < 5; c++) {
			out[at + 1 + c] = p.tokens[c]! / 7;
			out[at + 7 + c] = clip(p.bonus[c]! / 7);
		}
		out[at + 6] = p.tokens[GOLD_INDEX]! / 5;
		out[at + 12] = clip(p.points / 20);
		out[at + 13] = clip(p.cards / 25);
		out[at + 14] = p.reserved.length / 3;
		out[at + 15] = p.nobles / 3;
	}
	for (let t = 0; t < 3; t++) {
		const row = s.table[t]!;
		for (let i = 0; i < row.length; i++) {
			writeCard(out, TABLE_OFFSET + (t * 4 + i) * CARD_FEATURES, row[i]!, seats);
		}
	}
	for (let k = 0; k < s.n; k++) {
		const p = seats[k]!;
		for (let i = 0; i < p.reserved.length; i++) {
			const at = RESERVED_OFFSET + (k * 3 + i) * CARD_FEATURES;
			const card = p.reserved[i]!;
			if (k === 0 || p.reservedPublic[i]) {
				writeCard(out, at, card, seats);
			} else {
				out[at] = 1;
				out[at + 1] = 1;
				out[at + 2 + CARD_TIER[card]!] = 1;
			}
		}
	}
	for (let i = 0; i < s.nobles.length; i++) {
		const at = NOBLE_OFFSET + i * NOBLE_FEATURES;
		const noble = s.nobles[i]!;
		out[at] = 1;
		for (let c = 0; c < 5; c++) {
			out[at + 1 + c] = NOBLE_REQ[noble * 5 + c]! / 4;
		}
		for (let k = 0; k < MAX_SEATS; k++) {
			const p = seats[k];
			if (!p) {
				continue;
			}
			let missing = 0;
			for (let c = 0; c < 5; c++) {
				missing += Math.max(0, NOBLE_REQ[noble * 5 + c]! - p.bonus[c]!);
			}
			out[at + 6 + k] = missing / 9;
		}
	}
	if (s.returning > 0) {
		out[RETURN_OFFSET] = 1;
		out[RETURN_OFFSET + 1] = s.returning / 3;
	}
	return out;
}
