import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyMove } from "./moves.js";
import { setup } from "./state.js";
import { GEM_COLORS } from "./types.js";

describe("take gems", () => {
	it("takes 3 gems of different colors", () => {
		const state = setup(2, {}, "take");
		const next = applyMove(state, { action: "take", gems: ["diamond", "ruby", "onyx"] }, 0);
		assert.equal(next.players[0]?.tokens.diamond, 1);
		assert.equal(next.players[0]?.tokens.ruby, 1);
		assert.equal(next.players[0]?.tokens.onyx, 1);
		assert.equal(next.bank.diamond, 3);
		assert.equal(next.bank.emerald, 4);
		assert.equal(next.current, 1);
		assert.equal(next.moveCount, 1);
	});

	it("rejects duplicate colors, wrong counts, gold, and unknown colors", () => {
		const state = setup(2, {}, "take-invalid");
		assert.throws(() => applyMove(state, { action: "take", gems: ["ruby", "ruby", "onyx"] }, 0), /different/);
		assert.throws(() => applyMove(state, { action: "take", gems: ["ruby", "onyx"] }, 0), /3 different/);
		assert.throws(() => applyMove(state, { action: "take", gems: [] }, 0), /1 to 3/);
		assert.throws(() => applyMove(state, { action: "take", gems: ["ruby", "onyx", "gold"] as never }, 0));
	});

	it("rejects a malformed (double-wrapped) move without mutating state or logging", () => {
		const state = setup(2, {}, "take-malformed");
		const logBefore = state.log.length;
		const tokensBefore = { ...state.players[0]!.tokens };
		// { move: { action: "take", ... } } — the shape a buggy viewer produced.
		const malformed = { move: { action: "take", gems: ["ruby", "onyx", "diamond"] } } as never;
		assert.throws(() => applyMove(state, malformed, 0), /Illegal move/);
		assert.equal(state.log.length, logBefore, "no log entry for a rejected move");
		assert.deepEqual(state.players[0]!.tokens, tokensBefore, "no token change for a rejected move");
		assert.equal(state.current, 0, "turn does not advance on a rejected move");
	});

	it("allows a reduced take only when fewer bank colors remain", () => {
		const state = setup(2, {}, "take-reduced");
		state.bank.diamond = 0;
		state.bank.sapphire = 0;
		state.bank.emerald = 0;
		assert.throws(
			() => applyMove(state, { action: "take", gems: ["ruby"] }, 0),
			/3 different/,
			"2 colors left, 1 is not enough"
		);
		const next = applyMove(state, { action: "take", gems: ["ruby", "onyx"] }, 0);
		assert.equal(next.players[0]?.tokens.ruby, 1);
		assert.equal(next.players[0]?.tokens.onyx, 1);
		assert.equal(next.bank.ruby, 3);

		const oneLeft = setup(2, {}, "take-reduced-one");
		oneLeft.bank.diamond = 0;
		oneLeft.bank.sapphire = 0;
		oneLeft.bank.emerald = 0;
		oneLeft.bank.ruby = 0;
		const after = applyMove(oneLeft, { action: "take", gems: ["onyx"] }, 0);
		assert.equal(after.players[0]?.tokens.onyx, 1);
	});

	it("rejects gems the bank does not have", () => {
		const state = setup(2, {}, "take-empty");
		state.bank.emerald = 0;
		assert.throws(() => applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"] }, 0), /no emerald/);
	});

	it("takes 2 of the same color only when the bank has >= 4", () => {
		const state = setup(2, {}, "take2");
		const next = applyMove(state, { action: "take2", color: "sapphire" }, 0);
		assert.equal(next.players[0]?.tokens.sapphire, 2);
		assert.equal(next.bank.sapphire, 2);
	});

	it("rejects take2 when the bank drops below 4", () => {
		const state = setup(2, {}, "take2-low");
		state.bank.onyx = 3;
		assert.throws(() => applyMove(state, { action: "take2", color: "onyx" }, 0), /at least 4/);
	});

	it("going above 10 gems requires returning exactly the excess", () => {
		const state = setup(2, {}, "take-cap");
		const player = state.players[0];
		assert.ok(player);
		player.tokens = { diamond: 4, sapphire: 4, emerald: 0, ruby: 1, onyx: 0, gold: 0 };
		assert.throws(() => applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"] }, 0), /return exactly 2/);
		assert.throws(
			() => applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"], returns: ["diamond"] }, 0),
			/return exactly 2/
		);
		assert.throws(
			() => applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"], returns: ["gold", "gold"] }, 0),
			/more gold than you hold/
		);
		player.tokens = { diamond: 4, sapphire: 3, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		assert.throws(
			() => applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"], returns: ["diamond"] }, 0),
			/only return gems when going above 10/
		);
		const ok = applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"] }, 0);
		assert.equal(
			Object.values(ok.players[0]?.tokens ?? {}).reduce((a, b) => a + b, 0),
			10
		);
	});

	it("returns can include the gems just taken and go back to the bank", () => {
		const state = setup(2, {}, "take-return");
		state.players[0]!.tokens = { diamond: 4, sapphire: 4, emerald: 0, ruby: 1, onyx: 1, gold: 0 };
		const next = applyMove(
			state,
			{ action: "take", gems: ["emerald", "ruby", "onyx"], returns: ["diamond", "emerald", "ruby"] },
			0
		);
		assert.deepEqual(next.players[0]?.tokens, { diamond: 3, sapphire: 4, emerald: 0, ruby: 1, onyx: 2, gold: 0 });
		assert.equal(next.bank.diamond, 5);
		assert.equal(next.bank.emerald, 4);
		assert.equal(next.bank.ruby, 4);
		assert.equal(next.current, 1);
	});

	it("rejects malformed returns", () => {
		const state = setup(2, {}, "take-bad-returns");
		const bad = (returns: unknown) =>
			applyMove(state, { action: "take", gems: ["emerald", "ruby", "onyx"], returns } as never, 0);
		assert.throws(() => bad("diamond"), /returns must be/);
		assert.throws(() => bad(["pearl"]), /returns must be/);
		assert.throws(() => bad(["diamond", "diamond", "diamond", "diamond"]), /returns must be/);
		assert.equal(state.moveCount, 0);
	});

	it("take2 above 10 gems with returns", () => {
		const state = setup(2, {}, "take2-return");
		state.players[0]!.tokens = { diamond: 4, sapphire: 5, emerald: 0, ruby: 0, onyx: 0, gold: 1 };
		const next = applyMove(state, { action: "take2", color: "emerald", returns: ["sapphire", "gold"] }, 0);
		assert.deepEqual(next.players[0]?.tokens, { diamond: 4, sapphire: 4, emerald: 2, ruby: 0, onyx: 0, gold: 0 });
		assert.equal(next.bank.gold, 6);
	});

	it("rejects moves out of turn", () => {
		const state = setup(2, {}, "turn");
		assert.throws(() => applyMove(state, { action: "take", gems: ["diamond", "ruby", "onyx"] }, 1), /turn/);
	});

	it("accepts every color in take2 with a full bank", () => {
		for (const color of GEM_COLORS) {
			const state = setup(4, {}, `take2-${color}`);
			const next = applyMove(state, { action: "take2", color }, 0);
			assert.equal(next.players[0]?.tokens[color], 2);
		}
	});
});
