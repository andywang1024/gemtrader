import { readFileSync } from "node:fs";
import { search, type Evaluator } from "../src/bot/mcts.js";
import { loadNet, netEvaluator, type WeightsJson } from "../src/bot/net.js";
import { greedyPolicy, heuristicEvaluator, mctsPolicy, randomPolicy, type Policy } from "../src/bot/players.js";
import { N_ACTIONS, legalActions } from "../src/bot/sim.js";
import { BOT_WEIGHTS } from "../src/bot/weights.js";
import { AI_LEVELS, type AiLevel } from "../src/ai.js";
import { ablationFilter } from "./rules.js";

function bundledEvaluator(): Evaluator {
	return BOT_WEIGHTS ? netEvaluator(loadNet(BOT_WEIGHTS)) : heuristicEvaluator;
}

export async function resolveEvaluator(name: string): Promise<Evaluator> {
	if (name === "heuristic") {
		return heuristicEvaluator;
	}
	// Flat priors and even values: only used by the Rust engine parity test (training/parity_rs.py).
	if (name === "uniform") {
		return (s) => ({ logits: new Float32Array(N_ACTIONS), values: Array.from({ length: s.n }, () => 1 / s.n) });
	}
	if (name.startsWith("nn:")) {
		return netEvaluator(loadNet(JSON.parse(readFileSync(name.slice(3), "utf8")) as WeightsJson));
	}
	throw new Error(`unknown evaluator ${name}`);
}

// Bot names: random | greedy | mcts-h:<sims> | mcts-nn:<sims>:<weights.json> | policy-nn:<weights.json>
// | mcts-nn-ablate:<sims>:<rule>:<weights.json> (rules in tools/rules.ts)
// | level:<weak|medium|strong>[:<weights.json>] (the game's AI levels, bundled weights by default)
export async function resolvePolicy(name: string): Promise<Policy> {
	const [kind, ...args] = name.split(":");
	switch (kind) {
		case "level": {
			const { simulations, temperature } = AI_LEVELS[args[0] as AiLevel];
			const evaluate = args.length > 1 ? await resolveEvaluator(`nn:${args.slice(1).join(":")}`) : bundledEvaluator();
			return mctsPolicy(evaluate, simulations, temperature);
		}
		case "random":
			return randomPolicy;
		case "greedy":
			return greedyPolicy;
		case "mcts-h":
			return mctsPolicy(heuristicEvaluator, Number(args[0] ?? 200));
		case "mcts-nn":
			return mctsPolicy(await resolveEvaluator(`nn:${args.slice(1).join(":")}`), Number(args[0] ?? 200));
		case "mcts-nn-ablate": {
			const evaluate = await resolveEvaluator(`nn:${args.slice(2).join(":")}`);
			const simulations = Number(args[0]);
			const actionFilter = ablationFilter(args[1]!);
			return (s, rand) => search(s, s.current, evaluate, { simulations, actionFilter }, rand).action;
		}
		case "policy-nn": {
			const evaluate = await resolveEvaluator(`nn:${args.join(":")}`);
			return (s) => {
				const legal = legalActions(s);
				const { logits } = evaluate(s, legal);
				return legal.reduce((best, a) => (logits[a]! > logits[best]! ? a : best), legal[0]!);
			};
		}
		default:
			throw new Error(`unknown bot ${name}`);
	}
}
