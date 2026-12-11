import { greedyAction, heuristicPriors, heuristicValues } from "./heuristic.js";
import { sampleByVisits, search, type Evaluator } from "./mcts.js";
import type { Rng } from "./rng.js";
import { N_ACTIONS, determinize, legalActions, type Sim } from "./sim.js";

export type Policy = (s: Sim, rand: Rng) => number;

export const heuristicEvaluator: Evaluator = (s, legal) => ({
	logits: heuristicPriors(s, legal),
	values: heuristicValues(s),
});

export function randomPolicy(s: Sim, rand: Rng): number {
	const legal = legalActions(s);
	return legal[Math.floor(rand() * legal.length)]!;
}

export function greedyPolicy(s: Sim, rand: Rng): number {
	return greedyAction(determinize(s, s.current, rand), rand);
}

// Search-free play for the lower AI levels: the network's move probabilities on a determinized
// copy (only what the mover may know), sampled with temperature; 0 plays the most likely move.
export function policyAction(s: Sim, observer: number, evaluate: Evaluator, temperature: number, rand: Rng): number {
	const d = determinize(s, observer, rand);
	const legal = legalActions(d);
	if (legal.length === 1) {
		return legal[0]!;
	}
	const { logits } = evaluate(d, legal);
	let max = -Infinity;
	for (const a of legal) {
		max = Math.max(max, logits[a]!);
	}
	const weights = new Float32Array(N_ACTIONS);
	let best = legal[0]!;
	for (const a of legal) {
		weights[a] = Math.max(Math.exp(logits[a]! - max), 1e-30);
		if (weights[a]! > weights[best]!) {
			best = a;
		}
	}
	return temperature > 0 ? sampleByVisits(weights, temperature, rand) : best;
}

export function mctsPolicy(evaluate: Evaluator, simulations: number, temperature = 0): Policy {
	if (simulations === 0) {
		return (s, rand) => policyAction(s, s.current, evaluate, temperature, rand);
	}
	return (s, rand) => {
		const result = search(s, s.current, evaluate, { simulations }, rand);
		return temperature > 0 ? sampleByVisits(result.visits, temperature, rand) : result.action;
	};
}
