import { PRESTIGE_TARGET } from "../state.js";
import type { Rng } from "./rng.js";
import {
	CARD_COST,
	CARD_POINTS,
	GOLD_INDEX,
	N_ACTIONS,
	NOBLE_REQ,
	applyAction,
	cloneSim,
	goldNeeded,
	legalActions,
	outcome,
	type Sim,
	type SimPlayer,
} from "./sim.js";

function cardProgress(p: SimPlayer, card: number): number {
	let short = 0;
	let total = 0;
	const base = card * 5;
	for (let c = 0; c < 5; c++) {
		const need = Math.max(0, CARD_COST[base + c]! - p.bonus[c]!);
		total += need;
		short += Math.max(0, need - p.tokens[c]!);
	}
	short = Math.max(0, short - p.tokens[GOLD_INDEX]!);
	return total === 0 ? 1 : 1 - short / total;
}

// Hand-tuned position score for one seat, in "prestige-equivalent" units.
export function seatScore(s: Sim, seat: number): number {
	const p = s.players[seat]!;
	let score = p.points;
	let bonusTotal = 0;
	for (let c = 0; c < 5; c++) {
		bonusTotal += p.bonus[c]!;
	}
	const earlyGame = Math.max(0, 1 - p.points / PRESTIGE_TARGET);
	score += bonusTotal * 0.55 * earlyGame;
	for (let c = 0; c < 5; c++) {
		score += Math.min(p.tokens[c]!, 4) * 0.18;
	}
	score += p.tokens[GOLD_INDEX]! * 0.3;
	// Mid-return the mover still holds tokens they are about to hand back.
	if (seat === s.current && s.returning > 0) {
		score -= s.returning * 0.3;
	}
	for (const noble of s.nobles) {
		let missing = 0;
		for (let c = 0; c < 5; c++) {
			missing += Math.max(0, NOBLE_REQ[noble * 5 + c]! - p.bonus[c]!);
		}
		score += 3 / (1 + missing) ** 1.6;
	}
	for (const card of p.reserved) {
		score += CARD_POINTS[card]! * 0.45 * cardProgress(p, card) ** 2;
	}
	for (const row of s.table) {
		let best = 0;
		for (const card of row) {
			if (goldNeeded(p, card) <= p.tokens[GOLD_INDEX]!) {
				best = Math.max(best, CARD_POINTS[card]! * 0.25 + 0.15);
			}
		}
		score += best;
	}
	return score;
}

export function heuristicValues(s: Sim): number[] {
	if (s.ended) {
		return outcome(s);
	}
	const scores = s.players.map((p, i) => (p.dropped ? -Infinity : seatScore(s, i)));
	const max = Math.max(...scores);
	const exps = scores.map((v) => Math.exp((v - max) / 2.2));
	const sum = exps.reduce((a, b) => a + b, 0);
	return exps.map((e) => e / sum);
}

// One-ply look-ahead: how much better the mover's score gets relative to the best opponent.
export function heuristicActionScores(s: Sim, legal: number[]): number[] {
	const me = s.current;
	return legal.map((a) => {
		const next = cloneSim(s);
		applyAction(next, a);
		if (next.ended) {
			return outcome(next)[me]! * 20;
		}
		let bestOther = -Infinity;
		for (let i = 0; i < next.n; i++) {
			if (i !== me && !next.players[i]!.dropped) {
				bestOther = Math.max(bestOther, seatScore(next, i));
			}
		}
		return seatScore(next, me) - 0.5 * bestOther;
	});
}

export function heuristicPriors(s: Sim, legal: number[]): Float32Array {
	const logits = new Float32Array(N_ACTIONS).fill(-1e9);
	const scores = heuristicActionScores(s, legal);
	legal.forEach((a, i) => {
		logits[a] = scores[i]! * 1.5;
	});
	return logits;
}

export function greedyAction(s: Sim, rand: Rng): number {
	const legal = legalActions(s);
	const scores = heuristicActionScores(s, legal);
	let best = -Infinity;
	let choice = legal[0]!;
	legal.forEach((a, i) => {
		const value = scores[i]! + rand() * 1e-6;
		if (value > best) {
			best = value;
			choice = a;
		}
	});
	return choice;
}
