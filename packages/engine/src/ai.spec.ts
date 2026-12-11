import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzePosition, chooseMove, mainEvaluator, moveAI, parseMove } from "./ai.js";
import { createPrng, shuffle } from "./prng.js";
import { applyMove } from "./moves.js";
import { replay } from "./replay.js";
import { availableMoves, setup } from "./state.js";
import type { GameState, Move } from "./types.js";

function botGame(playerCount: number, seed: string, maxMoves = 2000): GameState {
	let state = setup(playerCount, {}, seed);
	while (!state.ended && state.moveCount < maxMoves) {
		state = moveAI(state, state.current, 24);
	}
	return state;
}

describe("moveAI", () => {
	it("applies a legal move from availableMoves for the current player", () => {
		const state = setup(2, {}, "ai-legal");
		const before = availableMoves(state, 0);
		const after = moveAI(structuredClone(state), 0);
		const entry = after.log[after.log.length - 1];
		assert.ok(entry && entry.type === "move");
		assert.equal(entry.player, 0);
		assert.ok(before.some((encoded) => JSON.stringify(parseMove(encoded)) === JSON.stringify(entry.move)));
		assert.equal(after.current, 1, "the turn advances to the next player");
		assert.equal(after.moveCount, 1);
	});

	it("never uses hidden information: deck order and opponents' blind reserves do not change the move", () => {
		let state = setup(2, {}, "ai-hidden");
		state = applyMove(state, { action: "take", gems: ["diamond", "sapphire", "emerald"] }, 0);
		state = applyMove(state, { action: "reserve", tier: 2 }, 1);
		const baseline = chooseMove(structuredClone(state), 0, 64);
		for (let i = 0; i < 4; i++) {
			const perturbed = structuredClone(state);
			const rand = createPrng(`perturb-${i}`);
			for (const deck of perturbed.decks) {
				deck.splice(0, deck.length, ...shuffle(deck, rand));
			}
			const deck2 = perturbed.decks[1];
			const swapIndex = Math.floor(rand() * deck2.length);
			const blind = perturbed.players[1]!.reserved[0]!;
			perturbed.players[1]!.reserved[0] = deck2[swapIndex]!;
			deck2[swapIndex] = blind;
			assert.notDeepEqual(perturbed.players[1]!.reserved, state.players[1]!.reserved);
			assert.deepEqual(chooseMove(perturbed, 0, 64), baseline);
		}
	});

	it("throws when the player has no legal move (not their turn)", () => {
		const state = setup(2, {}, "ai-not-turn");
		assert.throws(() => moveAI(state, 1), /no legal move/);
	});

	it("is deterministic for a given state", () => {
		const state = setup(3, {}, "ai-determinism");
		const a = moveAI(structuredClone(state), 0);
		const b = moveAI(structuredClone(state), 0);
		assert.deepEqual(a, b);
	});

	it("every AI level plays legal, deterministic moves", () => {
		for (const level of ["weak", "medium"] as const) {
			let state = setup(3, {}, `ai-level-${level}`);
			for (let i = 0; i < 12 && !state.ended; i++) {
				const legal = availableMoves(state, state.current).map((encoded) => JSON.stringify(parseMove(encoded)));
				const move = chooseMove(structuredClone(state), state.current, level);
				assert.deepEqual(chooseMove(structuredClone(state), state.current, level), move);
				const { returns: _, ...base } = move as Move & { returns?: unknown };
				assert.ok(legal.includes(JSON.stringify(base)), `${level} move ${JSON.stringify(move)} is legal`);
				state = applyMove(state, move, state.current);
			}
		}
	});

	it("a full 4-bot game progresses and ends with a result", () => {
		const state = botGame(4, "ai-full-game");
		assert.equal(state.ended, true, `game should end within the move cap (moveCount=${state.moveCount})`);
		assert.ok(state.moveCount > 0);
		assert.ok(state.winner !== null || (state.tied?.length ?? 0) > 1);
	});

	it("every bot move of a full game is legal per availableMoves on the replay path", () => {
		const played = botGame(3, "ai-legality");
		let check = setup(3, {}, "ai-legality");
		for (const entry of played.log) {
			if (entry.type !== "move") {
				continue;
			}
			const legal = availableMoves(check, entry.player);
			const { returns: _returns, ...base } = entry.move as Move & { returns?: unknown };
			assert.ok(
				legal.some((encoded) => JSON.stringify(parseMove(encoded)) === JSON.stringify(base)),
				`move ${JSON.stringify(entry.move)} must be listed by availableMoves`
			);
			check = applyMove(check, entry.move, entry.player);
		}
	});

	it("a bot-only game replays to the identical state", () => {
		const played = botGame(2, "ai-replay");
		played.messages = [];
		const replayed = replay(played);
		assert.deepEqual(replayed, played);
	});
});

describe("mainEvaluator", () => {
	it("uses the 2-player network only for 2-player games", () => {
		assert.notEqual(mainEvaluator(2), mainEvaluator(4));
		assert.equal(mainEvaluator(3), mainEvaluator(4));
		assert.equal(mainEvaluator(2), mainEvaluator(2));
	});
});

describe("analyzePosition", () => {
	it("reports legal moves, most preferred first, and win rates that sum to 1", () => {
		let state = setup(4, {}, "coach-basic");
		state = applyMove(state, { action: "take", gems: ["diamond", "sapphire", "emerald"] }, 0);
		const analysis = analyzePosition(state, 0, 64);
		assert.equal(analysis.current, 1);
		assert.equal(analysis.moveCount, state.moveCount);
		assert.ok(Math.abs(analysis.winRates.reduce((a, b) => a + b, 0) - 1) < 1e-3);
		const legal = availableMoves(state, 1).map((encoded) => JSON.stringify(parseMove(encoded)));
		assert.ok(analysis.moves.length > 0);
		for (const advice of analysis.moves) {
			assert.ok(legal.includes(JSON.stringify(advice.move)), `${JSON.stringify(advice.move)} must be legal`);
			assert.ok(advice.winRate >= 0 && advice.winRate <= 1);
		}
		for (let i = 1; i < analysis.moves.length; i++) {
			assert.ok(analysis.moves[i - 1]!.share >= analysis.moves[i]!.share);
		}
	});

	it("never uses hidden information", () => {
		let state = setup(2, {}, "coach-hidden");
		state = applyMove(state, { action: "take", gems: ["diamond", "sapphire", "emerald"] }, 0);
		state = applyMove(state, { action: "reserve", tier: 2 }, 1);
		const baseline = analyzePosition(structuredClone(state), 0, 64);
		const perturbed = structuredClone(state);
		const rand = createPrng("coach-perturb");
		for (const deck of perturbed.decks) {
			deck.splice(0, deck.length, ...shuffle(deck, rand));
		}
		assert.deepEqual(analyzePosition(perturbed, 0, 64), baseline);
	});
});

describe("swap escape hatch", () => {
	function stuck(overrides: (state: GameState) => void): GameState {
		const state = setup(2, {}, "ai-stuck");
		state.players[0]!.tokens = { diamond: 10, sapphire: 0, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		// reserved: three expensive tier-3 cards; table: only expensive tier-3 cards
		state.players[0]!.reserved = [80, 81, 82];
		state.players[0]!.reservedFrom = ["deck", "deck", "deck"];
		state.table = [
			[83, 84, 85, 86],
			[87, 88, 89, 0],
			[1, 2, 3, 4],
		];
		state.bank = { diamond: 0, sapphire: 2, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		overrides(state);
		const moves = availableMoves(state, 0);
		assert.ok(moves.length > 0, "the stuck player must have moves");
		assert.ok(
			moves.every((m) => m.startsWith("swap:")),
			`the stuck player must only have swaps, got ${moves}`
		);
		return state;
	}

	it("with gems in the bank, a full hand takes and returns instead of swapping", () => {
		const state = setup(2, {}, "ai-full-hand");
		state.players[0]!.tokens = { diamond: 10, sapphire: 0, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		state.players[0]!.reserved = [80, 81, 82];
		state.players[0]!.reservedFrom = ["deck", "deck", "deck"];
		state.table = [
			[83, 84, 85, 86],
			[87, 88, 89, 0],
			[1, 2, 3, 4],
		];
		state.bank = { diamond: 0, sapphire: 2, emerald: 0, ruby: 0, onyx: 0, gold: 0 };
		const moves = availableMoves(state, 0);
		assert.deepEqual(moves, ["take:sapphire"]);
		const next = moveAI(state, 0);
		const entry = next.log[next.log.length - 1];
		assert.ok(entry && entry.type === "move" && entry.move.action === "take");
		assert.equal(entry.move.returns?.length, 1);
		assert.equal(
			Object.values(next.players[0]!.tokens).reduce((a, b) => a + b, 0),
			10
		);
		assert.equal(next.current, 1);
	});

	it("rejects swaps while other moves exist", () => {
		const state = setup(2, {}, "ai-swap-normal");
		state.players[0]!.tokens.diamond = 1;
		assert.throws(
			() => applyMove(state, { action: "swap", give: "diamond", receive: "sapphire" }, 0),
			/no other legal move/
		);
	});

	it("falls back to returning 2 gems when the gem bank is empty", () => {
		const state = stuck((s) => {
			s.bank.sapphire = 0;
		});
		assert.deepEqual(availableMoves(state, 0), ["swap:diamond,diamond"]);
		const next = applyMove(state, { action: "swap", give: "diamond", receive: "diamond" }, 0);
		assert.equal(next.players[0]?.tokens.diamond, 8);
		assert.equal(next.bank.diamond, 2);
	});

	it("a bot stuck without moves still advances the game", () => {
		const state = stuck((s) => {
			s.bank.sapphire = 0;
		});
		const next = moveAI(state, 0);
		const entry = next.log[next.log.length - 1];
		assert.ok(entry && entry.type === "move" && entry.move.action === "swap");
		assert.equal(next.current, 1);
	});
});
