import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { search, type Evaluator } from "../src/bot/mcts.js";
import type { Policy } from "../src/bot/players.js";
import { mulberry32 } from "../src/bot/rng.js";
import {
	A_BUY_RESERVED,
	A_BUY_TABLE,
	A_NOBLE,
	A_RESERVE_DECK,
	A_RESERVE_TABLE,
	A_SWAP,
	CARD_BONUS,
	CARD_COST,
	CARD_POINTS,
	GOLD_INDEX,
	NOBLE_REQ,
	applyAction,
	canAfford,
	cloneSim,
	determinize,
	goldNeeded,
	legalActions,
	outcome,
	simFromState,
	tokenSum,
	type Sim,
	type SimPlayer,
} from "../src/bot/sim.js";
import { MAX_TOKENS, PRESTIGE_TARGET, setup } from "../src/state.js";
import { resolveEvaluator, resolvePolicy } from "./bots.js";
import { actionKind } from "./gamestats.js";
import { actionTier, opponentNames, roundOf } from "./rules.js";

// Usage: node dist-tools/tools/decisions.js <strong|casual> <games> <outPrefix> <champion.json> [sims] [probeProb]
// The champion (no noise, most visited move) takes one rotating seat against the opponent pool.
// Writes <outPrefix>.decisions.jsonl (one line per champion decision, described with quantities
// a player can count at the table), <outPrefix>.probes.jsonl (how the network's win estimate
// moves when one resource is added to the position) and <outPrefix>.games.jsonl.

interface Job {
	pool: string;
	champion: string;
	sims: number;
	probeProb: number;
	games: number[];
}

interface Output {
	decisions: string[];
	probes: string[];
	games: string[];
}

function shortfall(p: SimPlayer, card: number): number {
	return Math.max(0, goldNeeded(p, card) - p.tokens[GOLD_INDEX]!);
}

function nobleGaps(s: Sim, p: SimPlayer): number[] {
	return s.nobles.map((id) => {
		let gap = 0;
		for (let c = 0; c < 5; c++) {
			gap += Math.max(0, NOBLE_REQ[id * 5 + c]! - p.bonus[c]!);
		}
		return gap;
	});
}

function cardOf(s: Sim, a: number): number | null {
	const p = s.players[s.current]!;
	if (a >= A_RESERVE_TABLE && a < A_RESERVE_DECK) {
		const slot = a - A_RESERVE_TABLE;
		return s.table[slot >> 2]![slot & 3]!;
	}
	if (a >= A_BUY_TABLE && a < A_BUY_RESERVED) {
		const slot = a - A_BUY_TABLE;
		return s.table[slot >> 2]![slot & 3]!;
	}
	if (a >= A_BUY_RESERVED && a < A_SWAP) {
		return p.reserved[a - A_BUY_RESERVED]!;
	}
	return null;
}

function describe(s: Sim, seat: number, a: number, visits: Float32Array, value: number, legal: number): object {
	const p = s.players[seat]!;
	const others = s.players.filter((_, i) => i !== seat);
	const oppMax = Math.max(...others.map((o) => o.points));
	const affordable = [0, 0, 0];
	const affordableIds: number[] = [];
	const oppAffordIds: number[] = [];
	s.table.forEach((row, tier) => {
		for (const card of row) {
			if (canAfford(p, card)) {
				affordable[tier]!++;
				affordableIds.push(card);
			}
			if (others.some((o) => canAfford(o, card))) {
				oppAffordIds.push(card);
			}
		}
	});
	let total = 0;
	for (const v of visits) {
		total += v;
	}
	const card = cardOf(s, a);
	const kind = actionKind(a);
	return {
		round: roundOf(s),
		points: p.points,
		oppMax,
		lead: p.points - oppMax,
		lastRound: s.lastRound,
		bonus: p.bonus,
		bonusTotal: p.bonus.reduce((x, y) => x + y, 0),
		tierCards: p.tierCards,
		gems: p.tokens.slice(0, 5),
		tokens: tokenSum(p),
		gold: p.tokens[GOLD_INDEX]!,
		reserved: p.reserved.length,
		reservedIds: p.reserved,
		affordable,
		affordableReserved: p.reserved.filter((id) => canAfford(p, id)).length,
		nobleGap: Math.min(99, ...nobleGaps(s, p)),
		oppCanBuy: oppAffordIds.length > 0,
		oppCanBuyPoints: Math.max(0, ...oppAffordIds.map((id) => CARD_POINTS[id]!)),
		bank: s.bank,
		action: a,
		kind: kind === "take2" ? "double" : kind,
		legal,
		tier: actionTier(s, a),
		card,
		color: card === null ? null : CARD_BONUS[card]!,
		cardPoints: card === null ? null : CARD_POINTS[card]!,
		costTotal: card === null ? null : [0, 1, 2, 3, 4].reduce((x, c) => x + CARD_COST[card * 5 + c]!, 0),
		selfShortfall: card === null ? null : shortfall(p, card),
		oppShortfall: card === null ? null : Math.min(...others.map((o) => shortfall(o, card))),
		visitShare: total > 0 ? visits[a]! / total : 1,
		value,
		table: s.table.flat(),
		affordableIds,
		oppAffordIds,
	};
}

function eligibleCount(s: Sim, p: SimPlayer): number {
	return nobleGaps(s, p).filter((gap) => gap === 0).length;
}

// Each probe edits a determinized copy of the position and re-evaluates it; edits that would make
// the state impossible (more than 10 tokens, an unclaimed eligible noble, a finished race) are skipped.
function probe(s: Sim, seat: number, evaluate: Evaluator, rand: () => number): object {
	const d = determinize(s, seat, rand);
	const value = (x: Sim): number => evaluate(x, legalActions(x)).values[seat]!;
	const base = value(d);
	const delta = (edit: (x: Sim, p: SimPlayer) => boolean): number | null => {
		const x = cloneSim(d);
		const p = x.players[seat]!;
		const nobles = eligibleCount(x, p);
		if (!edit(x, p) || eligibleCount(x, p) > nobles) {
			return null;
		}
		return value(x) - base;
	};
	const addBonus = (c: number) => (_: Sim, p: SimPlayer) => {
		p.bonus[c]!++;
		p.cards++;
		return true;
	};
	const mean = (xs: (number | null)[]): number | null => {
		const ok = xs.filter((x): x is number => x !== null);
		return ok.length > 0 ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
	};
	const me = d.players[seat]!;
	const gaps = nobleGaps(d, me);
	const target = gaps.reduce((best, gap, i) => (gap >= 2 && (best < 0 || gap < gaps[best]!) ? i : best), -1);
	const nobleColors =
		target < 0 ? [] : [0, 1, 2, 3, 4].filter((c) => NOBLE_REQ[d.nobles[target]! * 5 + c]! > me.bonus[c]!);
	return {
		round: roundOf(s),
		points: me.points,
		base,
		bonus: [0, 1, 2, 3, 4].map((c) => delta(addBonus(c))),
		gold: delta((x, p) => {
			if (tokenSum(p) >= MAX_TOKENS || x.bank[GOLD_INDEX]! === 0) {
				return false;
			}
			p.tokens[GOLD_INDEX]!++;
			x.bank[GOLD_INDEX]!--;
			return true;
		}),
		gem: mean(
			[0, 1, 2, 3, 4].map((c) =>
				delta((x, p) => {
					if (tokenSum(p) >= MAX_TOKENS || x.bank[c]! === 0) {
						return false;
					}
					p.tokens[c]!++;
					x.bank[c]!--;
					return true;
				})
			)
		),
		point: delta((_, p) => {
			if (p.points + 1 >= PRESTIGE_TARGET) {
				return false;
			}
			p.points++;
			return true;
		}),
		noble: mean(nobleColors.map((c) => delta(addBonus(c)))),
	};
}

async function play(job: Job): Promise<Output> {
	const evaluate = await resolveEvaluator(`nn:${job.champion}`);
	const cache = new Map<string, Promise<Policy>>();
	const policy = (name: string): Promise<Policy> => {
		if (!cache.has(name)) {
			cache.set(name, resolvePolicy(name));
		}
		return cache.get(name)!;
	};
	const out: Output = { decisions: [], probes: [], games: [] };
	for (const game of job.games) {
		const seat = game % 4;
		const opponents = await Promise.all(opponentNames(job.pool, job.champion, game).map(policy));
		const s = simFromState(setup(4, {}, `decisions-${job.pool}-${game}`));
		const rand = mulberry32(game * 2246822519 + 777);
		while (!s.ended) {
			if (s.current !== seat) {
				applyAction(s, opponents[(s.current - seat + 3) % 4]!(s, rand));
				continue;
			}
			const legal = legalActions(s).length;
			const result = search(s, seat, evaluate, { simulations: job.sims }, rand);
			if (result.action < A_NOBLE) {
				const row = describe(s, seat, result.action, result.visits, result.rootValues[seat]!, legal);
				out.decisions.push(JSON.stringify({ pool: job.pool, game, ...row }));
				if (legal > 1 && rand() < job.probeProb) {
					out.probes.push(JSON.stringify({ pool: job.pool, game, ...probe(s, seat, evaluate, rand) }));
				}
			}
			applyAction(s, result.action);
		}
		const me = s.players[seat]!;
		out.games.push(
			JSON.stringify({ pool: job.pool, game, seat, share: outcome(s)[seat], points: me.points, rounds: roundOf(s) })
		);
	}
	return out;
}

if (isMainThread) {
	const [pool = "strong", games = "100", prefix = "decisions", champion = "", sims = "400", probeProb = "0.15"] =
		process.argv.slice(2);
	const total = Number(games);
	const workers = Math.min(availableParallelism(), total);
	const started = performance.now();
	const results = await Promise.all(
		Array.from(
			{ length: workers },
			(_, w) =>
				new Promise<Output>((resolve, reject) => {
					const job: Job = {
						pool,
						champion,
						sims: Number(sims),
						probeProb: Number(probeProb),
						games: Array.from({ length: total }, (_, g) => g).filter((g) => g % workers === w),
					};
					const worker = new Worker(new URL(import.meta.url), { workerData: job });
					worker.once("message", resolve);
					worker.once("error", reject);
				})
		)
	);
	for (const key of ["decisions", "probes", "games"] as const) {
		writeFileSync(`${prefix}.${key}.jsonl`, results.flatMap((r) => r[key]).join("\n") + "\n");
	}
	const shares = results.flatMap((r) => r.games.map((g) => (JSON.parse(g) as { share: number }).share));
	const rate = shares.reduce((a, b) => a + b, 0) / shares.length;
	console.log(
		`${pool}: ${total} games, ${results.reduce((a, r) => a + r.decisions.length, 0)} decisions, ` +
			`${results.reduce((a, r) => a + r.probes.length, 0)} probes in ${((performance.now() - started) / 1000).toFixed(1)}s, ` +
			`champion share ${(rate * 100).toFixed(1)}% +- ${(196 * Math.sqrt((rate * (1 - rate)) / total)).toFixed(1)}`
	);
} else {
	parentPort!.postMessage(await play(workerData as Job));
}
