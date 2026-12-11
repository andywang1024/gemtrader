import { sampleByVisits, search } from "./bot/mcts.js";
import { policyAction } from "./bot/players.js";
import { mulberry32 } from "./bot/rng.js";
import { simFromState } from "./bot/sim.js";
import { mainEvaluator, withReturns } from "./coach.js";
import { applyMove } from "./moves.js";
import { createPrng } from "./prng.js";
import { availableMoves } from "./state.js";
import type { GameState, GemColor, Move, Tier } from "./types.js";

export * from "./coach.js";

export function parseMove(encoded: string): Move {
	const [kind, rest] = encoded.split(":") as [string, string | undefined];
	switch (kind) {
		case "take":
			return { action: "take", gems: (rest ?? "").split(",") as GemColor[] };
		case "take2":
			return { action: "take2", color: rest as GemColor };
		case "reserve":
			return { action: "reserve", cardId: Number(rest) };
		case "reserve-deck":
			return { action: "reserve", tier: Number(rest) as Tier };
		case "buy":
			return { action: "buy", cardId: Number(rest) };
		case "swap": {
			const [give, receive] = (rest ?? "").split(",") as [GemColor, GemColor];
			return { action: "swap", give, receive };
		}
		case "noble":
			return { action: "noble", nobleId: Number(rest) };
		default:
			throw new Error(`cannot parse move ${encoded}`);
	}
}

export const AI_SIMULATIONS = 400;

// Players see "strong" as 大师 and "hard" as 强: the ids predate the fourth level, and the online
// server's rules (ranked tables, stand-ins) mean the top level by "strong".
export type AiLevel = "weak" | "medium" | "hard" | "strong";

export interface AiStrength {
	// 0 skips the search and samples the network's own move probabilities (see policyAction).
	simulations: number;
	// 0 plays the best move; above 0 samples by visit count (or probability)^(1/temperature), so a
	// weaker bot still prefers good moves but sometimes picks a worse one.
	temperature: number;
}

// Evenly spaced on a measured ladder (training/ladder.py, 2026-11-19): in 4-player games one bot
// of each level against three of the level below wins 64%, 56% and 43% (even is 25%). Weak plays
// like the old weak level (23% against three of those).
export const AI_LEVELS: Record<AiLevel, AiStrength> = {
	weak: { simulations: 0, temperature: 1.75 },
	medium: { simulations: 0, temperature: 1.2 },
	hard: { simulations: 0, temperature: 0.5 },
	strong: { simulations: AI_SIMULATIONS, temperature: 0 },
};

function resolveStrength(strength: AiLevel | number): AiStrength {
	return typeof strength === "number" ? { simulations: strength, temperature: 0 } : AI_LEVELS[strength];
}

// Bot players search with MCTS guided by the trained network (src/bot/weights.ts), falling
// back to the hand-written heuristic when no weights are bundled. The search only sees what
// the bot's seat may know. Its randomness is seeded from the game seed and move history so a
// given state always yields the same move (Math.random is banned in the engine: replay
// determinism), which is also why the budget is a simulation count rather than a time limit.
// `strength` is a level, or a plain simulation count that always plays the best move.
export function chooseMove(state: GameState, playerIndex: number, strength: AiLevel | number = "strong"): Move {
	if (availableMoves(state, playerIndex).length === 0) {
		throw new Error(`no legal move available for player ${playerIndex}`);
	}
	const { simulations, temperature } = resolveStrength(strength);
	const evaluate = mainEvaluator(state.players.length);
	const seed = Math.floor(createPrng(`${state.seed}:ai:${state.moveCount}:${playerIndex}`)() * 2 ** 32);
	const rand = mulberry32(seed);
	const sim = simFromState(state);
	if (simulations === 0) {
		const action = policyAction(sim, playerIndex, evaluate, temperature, rand);
		return withReturns(sim, action, playerIndex, 0, rand, evaluate, temperature);
	}
	const result = search(sim, playerIndex, evaluate, { simulations }, rand);
	const action = temperature > 0 ? sampleByVisits(result.visits, temperature, rand) : result.action;
	return withReturns(sim, action, playerIndex, simulations, rand, evaluate);
}

export function moveAI(state: GameState, playerIndex: number, strength: AiLevel | number = "strong"): GameState {
	return applyMove(state, chooseMove(state, playerIndex, strength), playerIndex);
}
