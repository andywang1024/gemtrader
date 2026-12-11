import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setup } from "../state.js";
import { search, type SearchOptions } from "./mcts.js";
import { heuristicEvaluator } from "./players.js";
import { mulberry32 } from "./rng.js";
import { A_RESERVE_TABLE, applyAction, legalActions, simFromState, type Sim } from "./sim.js";

function midgame(): Sim {
	const s = simFromState(setup(4, {}, "mcts-spec"));
	const rand = mulberry32(7);
	for (let i = 0; i < 12; i++) {
		const legal = legalActions(s);
		applyAction(s, legal[Math.floor(rand() * legal.length)]!);
	}
	return s;
}

function run(options: SearchOptions) {
	const s = midgame();
	return search(s, s.current, heuristicEvaluator, options, mulberry32(11));
}

describe("search action filter", () => {
	it("leaves the search unchanged when it accepts every move", () => {
		const plain = run({ simulations: 80 });
		const accepting = run({ simulations: 80, actionFilter: () => true });
		assert.equal(accepting.action, plain.action);
		assert.deepEqual(Array.from(accepting.visits), Array.from(plain.visits));
	});

	it("keeps rejected moves out of the root", () => {
		const result = run({ simulations: 80, actionFilter: (_, a) => a >= A_RESERVE_TABLE });
		assert.ok(result.action >= A_RESERVE_TABLE);
		for (let a = 0; a < A_RESERVE_TABLE; a++) {
			assert.equal(result.visits[a], 0);
		}
	});

	it("falls back to all legal moves when the filter rejects everything", () => {
		const s = midgame();
		const result = run({ simulations: 40, actionFilter: () => false });
		assert.ok(legalActions(s).includes(result.action));
	});
});
