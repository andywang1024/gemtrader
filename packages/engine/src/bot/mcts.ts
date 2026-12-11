import type { Rng } from "./rng.js";
import { N_ACTIONS, applyAction, determinize, legalActions, outcome, type Sim } from "./sim.js";

export interface Evaluation {
	// Logits over the whole action space; only the legal entries are read.
	logits: Float32Array;
	// Expected win share per seat (absolute seat indices).
	values: number[];
}

export type Evaluator = (s: Sim, legal: number[]) => Evaluation;

export interface SearchOptions {
	simulations: number;
	cPuct?: number;
	// Dirichlet-style exploration noise at the root, used for self-play only.
	rootNoise?: number;
	// Restricts the observer's own moves (root and in-tree) for ablation experiments; when it
	// rejects every legal move the filter is ignored for that position.
	actionFilter?: (s: Sim, a: number) => boolean;
}

export interface SearchResult {
	action: number;
	visits: Float32Array;
	rootValues: number[];
	// Mean value of each visited root action for the seat to move at the root.
	actionValues: Float32Array;
}

class Node {
	readonly logits: Float32Array;
	readonly visits = new Float32Array(N_ACTIONS);
	readonly valueSums: Float64Array;
	readonly children: (Node | undefined)[] = Array.from({ length: N_ACTIONS });
	total = 0;

	constructor(
		evaluation: Evaluation,
		readonly seats: number
	) {
		this.logits = evaluation.logits;
		this.valueSums = new Float64Array(N_ACTIONS * seats);
	}
}

function gammaSample(rand: Rng): number {
	return -Math.log(1 - rand());
}

function legalPriors(node: Node, legal: number[], noise: number[] | null): number[] {
	let max = -Infinity;
	for (const a of legal) {
		max = Math.max(max, node.logits[a]!);
	}
	const priors = legal.map((a) => Math.exp(node.logits[a]! - max));
	const sum = priors.reduce((x, y) => x + y, 0);
	return priors.map((p, i) => {
		const prior = p / sum;
		return noise ? 0.75 * prior + 0.25 * noise[i]! : prior;
	});
}

function select(node: Node, legal: number[], seat: number, cPuct: number, noise: number[] | null): number {
	const priors = legalPriors(node, legal, noise);
	const sqrtTotal = Math.sqrt(node.total + 1);
	let visitedValue = 0;
	let visitedCount = 0;
	for (const a of legal) {
		const n = node.visits[a]!;
		if (n > 0) {
			visitedValue += node.valueSums[a * node.seats + seat]!;
			visitedCount += n;
		}
	}
	const fpu = visitedCount > 0 ? visitedValue / visitedCount - 0.1 : 0.5;
	let best = -Infinity;
	let choice = legal[0]!;
	for (let i = 0; i < legal.length; i++) {
		const a = legal[i]!;
		const n = node.visits[a]!;
		const q = n > 0 ? node.valueSums[a * node.seats + seat]! / n : fpu;
		const score = q + (cPuct * priors[i]! * sqrtTotal) / (1 + n);
		if (score > best) {
			best = score;
			choice = a;
		}
	}
	return choice;
}

// Information-set MCTS with PUCT selection and a value vector per seat (max^n backup).
// Every simulation samples a fresh determinization of the hidden cards from the observer's
// point of view, so the search never peeks at decks or opponents' blind reserves.
export function search(
	position: Sim,
	observer: number,
	evaluate: Evaluator,
	options: SearchOptions,
	rand: Rng
): SearchResult {
	const seats = position.n;
	// 0.4 beat the earlier 1.4 by 34.6% to 25% per seat in 4-player games (training/训练提速与变强方案.md).
	const cPuct = options.cPuct ?? 0.4;
	const legalFor = (s: Sim): number[] => {
		const legal = legalActions(s);
		if (!options.actionFilter || s.current !== observer) {
			return legal;
		}
		const allowed = legal.filter((a) => options.actionFilter!(s, a));
		return allowed.length > 0 ? allowed : legal;
	};
	const rootSim = determinize(position, observer, rand);
	const rootLegal = legalFor(rootSim);
	if (rootLegal.length === 1) {
		const visits = new Float32Array(N_ACTIONS);
		visits[rootLegal[0]!] = 1;
		const rootValues = evaluate(rootSim, rootLegal).values;
		const actionValues = new Float32Array(N_ACTIONS);
		actionValues[rootLegal[0]!] = rootValues[rootSim.current]!;
		return { action: rootLegal[0]!, visits, rootValues, actionValues };
	}
	const root = new Node(evaluate(rootSim, rootLegal), seats);
	let rootNoise: number[] | null = null;
	if (options.rootNoise) {
		const g = rootLegal.map(() => gammaSample(rand) ** (1 / options.rootNoise!));
		const sum = g.reduce((a, b) => a + b, 0);
		rootNoise = g.map((x) => x / sum);
	}
	const path: { node: Node; action: number }[] = [];
	for (let sim = 0; sim < options.simulations; sim++) {
		const s = determinize(position, observer, rand);
		let node = root;
		path.length = 0;
		let values: number[];
		for (;;) {
			if (s.ended) {
				values = outcome(s);
				break;
			}
			const legal = node === root ? rootLegal : legalFor(s);
			const action = select(node, legal, s.current, cPuct, node === root ? rootNoise : null);
			path.push({ node, action });
			applyAction(s, action);
			const child = node.children[action];
			if (child) {
				node = child;
				continue;
			}
			if (s.ended) {
				values = outcome(s);
			} else {
				const evaluation = evaluate(s, legalActions(s));
				node.children[action] = new Node(evaluation, seats);
				values = evaluation.values;
			}
			break;
		}
		for (const step of path) {
			step.node.visits[step.action]!++;
			step.node.total++;
			const base = step.action * seats;
			for (let i = 0; i < seats; i++) {
				step.node.valueSums[base + i]! += values[i]!;
			}
		}
	}
	let action = rootLegal[0]!;
	for (const a of rootLegal) {
		if (root.visits[a]! > root.visits[action]!) {
			action = a;
		}
	}
	const rootValues = Array.from({ length: seats }, () => 0);
	const actionValues = new Float32Array(N_ACTIONS);
	for (const a of rootLegal) {
		for (let i = 0; i < seats; i++) {
			rootValues[i]! += root.valueSums[a * seats + i]! / Math.max(1, root.total);
		}
		const n = root.visits[a]!;
		if (n > 0) {
			actionValues[a] = root.valueSums[a * seats + rootSim.current]! / n;
		}
	}
	return { action, visits: root.visits, rootValues, actionValues };
}

export function sampleByVisits(visits: Float32Array, temperature: number, rand: Rng): number {
	const weights = Array.from(visits, (v) => (v > 0 ? v ** (1 / temperature) : 0));
	const sum = weights.reduce((a, b) => a + b, 0);
	let r = rand() * sum;
	for (let a = 0; a < weights.length; a++) {
		r -= weights[a]!;
		if (r <= 0 && weights[a]! > 0) {
			return a;
		}
	}
	return weights.findIndex((w) => w > 0);
}
