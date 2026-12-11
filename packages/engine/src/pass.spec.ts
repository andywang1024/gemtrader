import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chooseMove } from "./ai.js";
import { applyMove } from "./moves.js";
import { availableMoves, setup } from "./state.js";
import type { GameState, Move } from "./types.js";

// Player 1 is stuck: the gem bank is empty, they hold a single gem (too few to swap or buy), have
// three reserved cards and so cannot reserve either.
function stuckSecondPlayer(): GameState {
	const state = setup(2, {}, "pass");
	state.bank = { diamond: 0, sapphire: 0, emerald: 0, ruby: 0, onyx: 0, gold: 5 };
	const p1 = state.players[1]!;
	p1.tokens = { diamond: 1, sapphire: 0, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
	const reserved = state.decks[2].splice(0, 3);
	p1.reserved = reserved;
	p1.reservedFrom = ["deck", "deck", "deck"];
	return state;
}

const RESERVE_BLIND: Move = { action: "reserve", tier: 1 };

describe("no legal move", () => {
	it("skips a player who cannot do anything", () => {
		const state = stuckSecondPlayer();
		applyMove(state, RESERVE_BLIND, 0);
		assert.equal(state.current, 0, "player 1 passes, so it is player 0 again");
		assert.ok(state.log.some((e) => e.type === "pass" && e.player === 1));
		assert.ok(availableMoves(state, 0).length > 0);
		assert.equal(state.ended, false);
	});

	it("counts the pass as the last turn of the final round", () => {
		const state = stuckSecondPlayer();
		state.lastRound = true;
		applyMove(state, RESERVE_BLIND, 0);
		assert.equal(state.ended, true);
		assert.ok(state.log.some((e) => e.type === "pass" && e.player === 1));
		assert.ok(state.log.some((e) => e.type === "end"));
	});

	it("ends the game when every player is stuck", () => {
		const state = stuckSecondPlayer();
		const p0 = state.players[0]!;
		p0.tokens = { diamond: 1, sapphire: 0, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		p0.reserved = state.decks[2].splice(0, 2);
		p0.reservedFrom = ["deck", "deck"];
		state.bank.gold = 0;
		applyMove(state, RESERVE_BLIND, 0);
		assert.equal(state.ended, true);
		assert.equal(state.log.filter((e) => e.type === "pass").length, 2);
	});

	it("logs exactly one pass per skipped turn", () => {
		const state = stuckSecondPlayer();
		applyMove(state, RESERVE_BLIND, 0);
		assert.deepEqual(
			state.log.slice(-2).map((e) => e.type),
			["move", "pass"]
		);
	});

	it("lets the AI move after an opponent passes", () => {
		const state = stuckSecondPlayer();
		applyMove(state, RESERVE_BLIND, 0);
		const move = chooseMove(state, 0, 8);
		applyMove(state, move, 0);
		assert.ok(state.log.filter((e) => e.type === "move").length === 2);
	});
});
