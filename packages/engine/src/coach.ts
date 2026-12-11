import { search, type Evaluator } from "./bot/mcts.js";
import { loadNet, netEvaluator } from "./bot/net.js";
import { heuristicEvaluator, policyAction } from "./bot/players.js";
import { mulberry32, type Rng } from "./bot/rng.js";
import { actionToMove, applyAction, cloneSim, returnColor, simFromState, type Sim } from "./bot/sim.js";
import { BOT_WEIGHTS } from "./bot/weights.js";
import { BOT_WEIGHTS_2P } from "./bot/weights2p.js";
import { createPrng } from "./prng.js";
import type { GameState, Move, TokenColor } from "./types.js";

// The coach and every AI level share these networks: one trained only on 2-player games
// (r2p v1336, 2026-11-26) for 2-player tables, the main one (r1 v1000) for 3 and 4 players. The
// coach lives apart from ai.ts so the browser's coach worker can import just "gemtrader-engine/coach".

let main: Evaluator | undefined;
let twoPlayer: Evaluator | undefined;

export function mainEvaluator(players = 4): Evaluator {
	if (players === 2 && BOT_WEIGHTS_2P) {
		twoPlayer ??= netEvaluator(loadNet(BOT_WEIGHTS_2P));
		return twoPlayer;
	}
	main ??= BOT_WEIGHTS ? netEvaluator(loadNet(BOT_WEIGHTS)) : heuristicEvaluator;
	return main;
}

// A move that takes the player above 10 tokens is followed by the sim's return phase: search
// each return in turn (the player now knows everything the move revealed, such as a blind
// reserve) and attach them to the engine move.
export function withReturns(
	sim: Sim,
	action: number,
	observer: number,
	simulations: number,
	rand: Rng,
	evaluate: Evaluator = mainEvaluator(sim.n),
	// Only used without search (simulations 0): the temperature policyAction samples with.
	temperature = 0
): Move {
	const move = actionToMove(sim, action);
	const after = cloneSim(sim);
	applyAction(after, action);
	if (after.returning === 0) {
		return move;
	}
	const returns: TokenColor[] = [];
	while (after.returning > 0) {
		const step =
			simulations > 0
				? search(after, observer, evaluate, { simulations }, rand).action
				: policyAction(after, observer, evaluate, temperature, rand);
		returns.push(returnColor(step));
		applyAction(after, step);
	}
	return { ...move, returns } as Move;
}

// 800 with the larger r1 network (2026-11-19) takes about as long as 1600 did with the old one.
export const COACH_SIMULATIONS = 800;
const COACH_DETAILED_MOVES = 5;

export interface MoveAdvice {
	move: Move;
	// Fraction of the search spent on this move: how strongly the bot prefers it.
	share: number;
	// Expected win share of the player to move after playing it.
	winRate: number;
}

export interface PositionAnalysis {
	moveCount: number;
	// Seat whose information the search was limited to.
	observer: number;
	// The player to move; `moves` are their options.
	current: number;
	// Expected win share per seat (sums to 1).
	winRates: number[];
	// Searched moves of the player to move, most preferred first.
	moves: MoveAdvice[];
}

// Same search as the strong bot, from `observer`'s information set, with every searched move
// reported. Seeded apart from the bots so a coach run never mirrors a bot's private rollouts.
export function analyzePosition(state: GameState, observer: number, simulations = COACH_SIMULATIONS): PositionAnalysis {
	const seed = Math.floor(createPrng(`${state.seed}:coach:${state.moveCount}:${observer}`)() * 2 ** 32);
	const rand = mulberry32(seed);
	const sim = simFromState(state);
	const evaluate = mainEvaluator(sim.n);
	const result = search(sim, observer, evaluate, { simulations }, rand);
	let total = 0;
	for (const v of result.visits) {
		total += v;
	}
	const searched: { action: number; share: number; winRate: number }[] = [];
	result.visits.forEach((visits, action) => {
		if (visits > 0) {
			searched.push({ action, share: visits / total, winRate: result.actionValues[action]! });
		}
	});
	searched.sort((a, b) => b.share - a.share);
	// Only the moves a player is likely to look at get their returns searched (it costs a search each).
	const moves: MoveAdvice[] = searched.map((entry, i) => ({
		move:
			i < COACH_DETAILED_MOVES && state.current === observer
				? withReturns(sim, entry.action, observer, simulations / 4, rand, evaluate)
				: actionToMove(sim, entry.action),
		share: entry.share,
		winRate: entry.winRate,
	}));
	return { moveCount: state.moveCount, observer, current: state.current, winRates: result.rootValues, moves };
}
