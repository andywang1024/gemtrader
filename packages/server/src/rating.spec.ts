import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AI_RATING, eloDeltas, ratedSeats, START_RATING } from "./rating.js";
import { forStorage, trainingValue } from "./training.js";
import { hashToken, Store } from "./store.js";
import type { TrainingRecord } from "./training.js";

test("Elo: beating an equal gains what the loser drops; upsets pay more; ties between equals are neutral", () => {
	const even = eloDeltas(
		[
			{ rating: 1200, rated: true },
			{ rating: 1200, rated: true },
		],
		[1, 2]
	);
	assert.deepEqual(even, [16, -16]);
	const upset = eloDeltas(
		[
			{ rating: 1000, rated: true },
			{ rating: 1600, rated: false },
		],
		[1, 2]
	);
	assert.ok(upset[0]! > 16);
	assert.equal(upset[1], 0, "unrated seats (the bots) never move");
	assert.deepEqual(
		eloDeltas(
			[
				{ rating: 1200, rated: true },
				{ rating: 1200, rated: true },
			],
			[1, 1]
		),
		[0, 0]
	);
});

function record(id: string, over: Partial<TrainingRecord> = {}): TrainingRecord {
	return {
		id,
		endedAt: Date.now(),
		startedAt: Date.now(),
		engineVersion: "t",
		rulesHash: "t",
		agreementVersion: "t",
		players: 4,
		detail: "full",
		keepReason: "",
		seed: "s",
		options: {},
		log: [],
		moveBy: [],
		seats: [
			{ kind: "human", pid: null, level: null, moves: { human: 20, ai: 0, timeout: 0, takeover: 0 } },
			{ kind: "ai", pid: null, level: "strong", moves: { human: 0, ai: 20, timeout: 0, takeover: 0 } },
			{ kind: "ai", pid: null, level: "strong", moves: { human: 0, ai: 20, timeout: 0, takeover: 0 } },
			{ kind: "ai", pid: null, level: "strong", moves: { human: 0, ai: 20, timeout: 0, takeover: 0 } },
		],
		scores: [15, 9, 8, 7],
		rankings: [1, 2, 3, 4],
		timer: "none",
		coach: false,
		mostlyStandIn: false,
		aborted: false,
		...over,
	};
}

test("only finished, uncoached games where the player mostly played themselves are rated", () => {
	const base = record("a");
	base.seats[0]!.pid = "p";
	const none = [false, false, false, false];
	assert.deepEqual(ratedSeats(base), [true, false, false, false]);
	assert.deepEqual(ratedSeats({ ...base, coach: true }), none);
	assert.deepEqual(ratedSeats({ ...base, aborted: true }), none);
	const idle = structuredClone(base);
	idle.seats[0]!.moves = { human: 4, ai: 0, timeout: 2, takeover: 10 };
	assert.deepEqual(ratedSeats(idle), none);
	const weakBot = structuredClone(base);
	weakBot.seats[2]!.level = "medium";
	assert.deepEqual(ratedSeats(weakBot), none, "a medium or weak bot at the table makes the game unrated");
	const duel = {
		...structuredClone(base),
		players: 2,
		seats: base.seats.slice(0, 2),
		rankings: [1, 2],
		scores: [15, 9],
	};
	assert.deepEqual(ratedSeats(duel), [false, false], "only 4-player games are rated");
});

test("results, stats and the leaderboard", () => {
	const dir = mkdtempSync(join(tmpdir(), "gt-store-"));
	const store = new Store(dir);
	try {
		const key = hashToken("tester-token-0123456789");
		const pid = store.pidFor(key);
		store.recordConsent(key, "测试员", "v");
		const win = record("g1");
		win.seats[0]!.pid = pid;
		const out = store.recordResults(win);
		assert.deepEqual(out.slice(1), [null, null, null]);
		assert.ok(out[0] && out[0].delta > 0 && out[0].value === START_RATING + out[0].delta);
		const coached = record("g2", { coach: true, rankings: [2, 1, 3, 4], scores: [8, 15, 5, 4] });
		coached.seats[0]!.pid = pid;
		assert.deepEqual(store.recordResults(coached), [null, null, null, null]);
		const stats = store.stats(key);
		assert.equal(stats.games, 2);
		assert.equal(stats.wins, 1);
		assert.equal(stats.ratedGames, 1);
		assert.equal(stats.rating, out[0]!.value);
		assert.equal(stats.recent[0]!.delta, null);
		const board = store.leaderboard(key);
		assert.deepEqual(board, [{ nickname: "测试员", rating: out[0]!.value, games: 1, wins: 1, you: true }]);
		assert.ok(AI_RATING.medium > START_RATING);
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("only games that can teach the AI are stored move by move", () => {
	const humanWin = record("w");
	assert.deepEqual(trainingValue(humanWin), { keep: true, reason: "真人赢了大师 AI" });
	const stored = forStorage(humanWin);
	assert.equal(stored.detail, "full");
	assert.ok(stored.log);

	const lost = record("l", { rankings: [4, 1, 2, 3] });
	assert.equal(trainingValue(lost).keep, false);
	const summary = forStorage(lost);
	assert.equal(summary.detail, "summary");
	assert.equal(summary.log, undefined);
	assert.equal(summary.seed, undefined);
	assert.deepEqual(summary.rankings, [4, 1, 2, 3], "the result is kept");

	const allHuman = record("h");
	allHuman.seats = allHuman.seats.map((s) => ({
		...s,
		kind: "human" as const,
		level: null,
		moves: { human: 20, ai: 0, timeout: 1, takeover: 0 },
	}));
	assert.deepEqual(trainingValue(allHuman), { keep: true, reason: "全真人对局" });
	allHuman.seats[2]!.moves.takeover = 1;
	assert.equal(trainingValue(allHuman).keep, false, "any takeover spoils the game for training");

	const weak = record("k");
	weak.seats[1]!.level = "weak";
	assert.equal(trainingValue(weak).keep, false);
	assert.equal(trainingValue(record("c", { coach: true })).keep, false);
	assert.equal(trainingValue(record("a", { aborted: true })).keep, false);
});
