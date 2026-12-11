import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMove } from "../ai.js";
import { applyMove } from "../moves.js";
import { availableMoves, setup } from "../state.js";
import { mulberry32 } from "./rng.js";
import {
	MAX_SIM_MOVES,
	actionToMove,
	applyAction,
	determinize,
	encodeMove,
	legalActions,
	returnColor,
	simFromState,
} from "./sim.js";
import type { Move, TokenColor } from "../types.js";

function sorted(items: string[]): string[] {
	return [...items].sort();
}

describe("bot sim mirrors the engine", () => {
	for (const players of [2, 3, 4]) {
		it(`random ${players}-player games stay identical move by move`, () => {
			for (let game = 0; game < 150; game++) {
				const seed = `sim-${players}-${game}`;
				const rand = mulberry32(game * 7919 + players);
				let state = setup(players, {}, seed);
				const sim = simFromState(state);
				while (!state.ended && sim.moveCount < MAX_SIM_MOVES - 1) {
					const legal = legalActions(sim);
					const simMoves = sorted(legal.map((a) => encodeMove(actionToMove(sim, a))));
					const engineMoves = sorted(availableMoves(state).map((m) => encodeMove(parseMove(m))));
					assert.deepEqual(simMoves, engineMoves, `${seed} move ${state.moveCount}`);
					const action = legal[Math.floor(rand() * legal.length)]!;
					const move = actionToMove(sim, action);
					applyAction(sim, action);
					const returns: TokenColor[] = [];
					while (sim.returning > 0) {
						const options = legalActions(sim);
						const back = options[Math.floor(rand() * options.length)]!;
						returns.push(returnColor(back));
						applyAction(sim, back);
					}
					const full = (returns.length > 0 ? { ...move, returns } : move) as Move;
					state = applyMove(state, full, state.current);
					assert.deepEqual(sim, simFromState(state), `${seed} state after move ${state.moveCount}`);
				}
			}
		});
	}

	it("going above 10 tokens opens a return phase that does not count as a move", () => {
		const state = setup(2, {}, "sim-return");
		state.players[0]!.tokens = { diamond: 4, sapphire: 4, emerald: 0, ruby: 1, onyx: 1, gold: 0 };
		const sim = simFromState(state);
		const take = legalActions(sim).find((a) => a < 10)!;
		applyAction(sim, take);
		assert.equal(sim.returning, 3);
		assert.equal(sim.current, 0, "the same player returns");
		assert.equal(sim.moveCount, 1);
		const returns = legalActions(sim);
		assert.ok(returns.every((a) => a >= 90 && a < 96));
		applyAction(sim, returns[0]!);
		applyAction(sim, legalActions(sim)[0]!);
		assert.equal(sim.returning, 1);
		applyAction(sim, legalActions(sim)[0]!);
		assert.equal(sim.returning, 0);
		assert.equal(sim.current, 1);
		assert.equal(sim.moveCount, 1);
	});

	it("determinization hides decks and blind reserves but keeps everything public", () => {
		let state = setup(2, {}, "sim-hidden");
		state = applyMove(state, { action: "reserve", tier: 3 }, 0);
		const secret = state.players[0]!.reserved[0]!;
		const views = Array.from({ length: 20 }, (_, i) => determinize(simFromState(state), 1, mulberry32(i)));
		assert.ok(
			views.some((v) => v.players[0]!.reserved[0] !== secret),
			"opponent blind reserve is resampled"
		);
		for (const v of views) {
			assert.deepEqual(v.table, state.table);
			assert.equal(v.decks[2]!.length, state.decks[2].length);
		}
		const own = determinize(simFromState(state), 0, mulberry32(1));
		assert.equal(own.players[0]!.reserved[0], secret, "the observer knows their own reserved card");
	});
});
