import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzePosition, chooseMove } from "gemtrader-engine";
import { AGREEMENT_VERSION } from "./agreement.js";
import type { ServerMessage, RoomView, Profile } from "./protocol.js";
import {
	AI_DELAY_MS,
	MAX_MISSED,
	OFFLINE_MS,
	Room,
	RoomError,
	TURN_MS,
	type Connection,
	type RoomDeps,
} from "./room.js";
import { buildTrainingRecord } from "./training.js";

function harness() {
	let now = 1_000_000;
	let nextId = 1;
	const timers: { at: number; fn: () => void; id: number }[] = [];
	const consents: string[] = [];
	let ended = 0;
	const deps: RoomDeps = {
		now: () => now,
		setTimer: (fn, ms) => {
			const id = nextId++;
			timers.push({ at: now + ms, fn, id });
			return id;
		},
		clearTimer: (handle) => {
			const i = timers.findIndex((t) => t.id === handle);
			if (i >= 0) {
				timers.splice(i, 1);
			}
		},
		chooseMove: async (state, seat) => chooseMove(state, seat, "weak"),
		analyze: async (state, observer) => analyzePosition(state, observer, 16),
		randomId: () => `id-${nextId++}`,
		save: () => {},
		consent: (key, nickname, version) => consents.push(`${key}:${nickname}:${version}`),
		gameEnded: () => ended++,
	};
	async function advance(ms: number): Promise<void> {
		const target = now + ms;
		for (;;) {
			await new Promise((r) => setImmediate(r));
			timers.sort((a, b) => a.at - b.at);
			const next = timers[0];
			if (!next || next.at > target) {
				break;
			}
			timers.shift();
			now = next.at;
			next.fn();
		}
		now = target;
	}
	return { deps, advance, consents, endedCount: () => ended };
}

function client(key: string) {
	const inbox: ServerMessage[] = [];
	const connection: Connection = { key, send: (m) => inbox.push(m) };
	const lastRoom = (): RoomView => [...inbox].reverse().find((m) => m.t === "room")!.room as RoomView;
	const lastState = () => {
		const m = [...inbox].reverse().find((x) => x.t === "state");
		return m && m.t === "state" ? m.state : null;
	};
	return { connection, inbox, lastRoom, lastState };
}

const profile = (nickname: string, avatar: number): Profile => ({ nickname, avatar, agreedVersion: AGREEMENT_VERSION });

test("joining needs the current agreement, a valid unique name and a free avatar", () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	const b = client("b");
	assert.throws(
		() => room.join(a.connection, { ...profile("小明", 0), agreedVersion: "old" }),
		(e: RoomError) => e.code === "agreement"
	);
	assert.throws(
		() => room.join(a.connection, profile("x", 0)),
		(e: RoomError) => e.code === "nickname"
	);
	assert.throws(
		() => room.join(a.connection, profile("AI·强", 0)),
		(e: RoomError) => e.code === "nickname"
	);
	assert.throws(
		() => room.join(a.connection, profile("小明", 10)),
		(e: RoomError) => e.code === "avatar"
	);
	room.join(a.connection, profile("  小明 ", 0));
	assert.equal(room.data.seats[0]!.nickname, "小明");
	assert.throws(
		() => room.join(b.connection, profile("小明", 1)),
		(e: RoomError) => e.code === "nickname"
	);
	assert.throws(
		() => room.join(b.connection, profile("小红", 0)),
		(e: RoomError) => e.code === "avatar"
	);
	room.join(b.connection, profile("Kaito", 1));
	assert.equal(room.data.seats.length, 2);
	assert.deepEqual(h.consents, [`a:小明:${AGREEMENT_VERSION}`, `b:Kaito:${AGREEMENT_VERSION}`]);
	assert.ok(!JSON.stringify(a.inbox).includes('"key"'), "device keys never reach clients");
});

test("only the host manages seats and starts; a lone seat cannot start", () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	const b = client("b");
	room.join(a.connection, profile("房主", 0));
	room.join(b.connection, profile("客人", 1));
	assert.throws(
		() => room.handle(b.connection, { t: "start" }),
		(e: RoomError) => e.code === "not-host"
	);
	room.handle(b.connection, { t: "leave" });
	assert.throws(
		() => room.handle(a.connection, { t: "start" }),
		(e: RoomError) => e.code === "seats"
	);
	room.handle(a.connection, { t: "addBot", level: "weak" });
	assert.equal(room.data.seats[1]!.kind, "ai");
	assert.equal(room.data.seats[1]!.nickname, "墨客");
	room.handle(a.connection, { t: "setBot", seat: 1, level: "strong" });
	assert.equal(room.data.seats[1]!.level, "strong");
	assert.throws(
		() => room.handle(a.connection, { t: "setBot", seat: 0, level: "weak" }),
		(e: RoomError) => e.code === "seat"
	);
	room.handle(a.connection, { t: "addBot", level: "weak" });
	for (let i = 0; i < 20; i++) {
		room.handle(a.connection, { t: "shuffle" });
		assert.equal(room.data.seats[room.data.host]!.key, "a", "the host stays host wherever they sit");
	}
	assert.equal(new Set(room.data.seats.map((x) => x.avatar)).size, room.data.seats.length, "bots get free avatars");
});

test("a full game: the seed stays secret until the end, every move is attributed, the game is exported", async () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	room.join(a.connection, profile("玩家甲", 0));
	room.handle(a.connection, { t: "addBot", level: "weak" });
	room.handle(a.connection, { t: "start" });
	const seed = room.data.state!.seed;
	assert.ok(seed.length > 0);
	let guard = 0;
	while (room.data.status === "playing" && guard++ < 400) {
		const state = room.data.state!;
		if (state.current === 0) {
			const seen = a.lastState()!;
			assert.equal(seen.seed, "");
			assert.ok(!JSON.stringify(seen).includes(seed), "seed must not leak to players mid-game");
			assert.ok(seen.decks.every((d) => d.every((c) => c === -1)));
			room.handle(a.connection, { t: "move", move: chooseMove(state, 0, "weak") });
		} else {
			await h.advance(AI_DELAY_MS);
		}
	}
	assert.equal(room.data.status, "ended");
	assert.equal(h.endedCount(), 1);
	assert.equal(a.lastState()!.seed, seed, "the finished game is replayable");
	const moves = room.data.state!.log.filter((e) => e.type === "move");
	assert.equal(room.data.moveBy.length, moves.length);
	moves.forEach((entry, i) => assert.equal(room.data.moveBy[i], entry.player === 0 ? "human" : "ai"));
	const record = buildTrainingRecord(room.data, (key) => `pid-${key}`);
	assert.equal(record.seats[0]!.pid, "pid-a");
	assert.equal(record.seats[1]!.pid, null);
	assert.ok(!JSON.stringify(record).includes("玩家甲"), "training data carries no nicknames");
	assert.equal(record.mostlyStandIn, false);
});

test("timeouts are played by the AI and repeated ones hand the seat over until the player resumes", async () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	const b = client("b");
	room.join(a.connection, profile("甲甲", 0));
	room.join(b.connection, profile("乙乙", 1));
	assert.equal(a.lastRoom().timer, "none", "rooms default to no clock");
	room.handle(a.connection, { t: "settings", timer: "strict" });
	room.handle(a.connection, { t: "start" });
	assert.ok(a.lastRoom().deadline !== null);
	for (let i = 0; i < MAX_MISSED * 2; i++) {
		await h.advance(TURN_MS);
	}
	assert.ok(room.data.moveBy.includes("timeout"));
	assert.equal(room.data.seats[0]!.takeover, true);
	assert.equal(a.lastRoom().seats[0]!.takeover, true);
	room.handle(a.connection, { t: "resume" });
	assert.equal(room.data.seats[0]!.takeover, false);
	assert.equal(room.data.seats[0]!.missed, 0);
});

test("a player offline too long is taken over, and gets the seat back on reconnect", async () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	const b = client("b");
	room.join(a.connection, profile("甲甲", 0));
	room.join(b.connection, profile("乙乙", 1));
	room.handle(a.connection, { t: "start" });
	room.detach(b.connection);
	assert.equal(a.lastRoom().seats[1]!.connected, false);
	await h.advance(OFFLINE_MS);
	assert.equal(room.data.seats[1]!.takeover, true);
	room.handle(a.connection, { t: "move", move: chooseMove(room.data.state!, 0, "weak") });
	await h.advance(AI_DELAY_MS);
	assert.deepEqual(room.data.moveBy, ["human", "takeover"]);
	const b2 = client("b");
	room.attach(b2.connection);
	assert.equal(room.data.seats[1]!.takeover, false);
	assert.equal(b2.lastRoom().you, 1);
	assert.ok(b2.lastState());
});

test("restoring after a restart resumes the clocks", async () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	room.join(a.connection, profile("甲甲", 0));
	room.handle(a.connection, { t: "addBot", level: "weak" });
	room.handle(a.connection, { t: "start" });
	room.dispose();
	const restored = Room.restore(structuredClone(room.data), h.deps);
	const before = restored.data.state!.moveCount;
	await h.advance(OFFLINE_MS + TURN_MS + AI_DELAY_MS * 4);
	assert.ok(restored.data.state!.moveCount > before, "an absent player's seat keeps the game moving");
	restored.dispose();
});

test("timer modes: none has no clock, soft only warns, strict lets a weak AI move", async () => {
	for (const timer of ["none", "soft", "strict"] as const) {
		const h = harness();
		const room = Room.create("ABCDE", h.deps);
		const a = client("a");
		const b = client("b");
		room.join(a.connection, profile("甲甲", 0));
		room.join(b.connection, profile("乙乙", 1));
		room.handle(a.connection, { t: "settings", timer });
		assert.throws(
			() => room.handle(b.connection, { t: "settings", timer: "none" }),
			(e: RoomError) => e.code === "not-host"
		);
		room.handle(a.connection, { t: "start" });
		assert.equal(a.lastRoom().timer, timer);
		assert.equal(a.lastRoom().deadline === null, timer === "none");
		await h.advance(TURN_MS * 2);
		assert.equal(room.data.state!.moveCount > 0, timer === "strict", timer);
		room.dispose();
	}
});

test("the coach is only for one human against three AI seats, and only that human gets it", async () => {
	const h = harness();
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	room.join(a.connection, profile("甲甲", 0));
	room.handle(a.connection, { t: "addBot", level: "weak" });
	assert.throws(
		() => room.handle(a.connection, { t: "settings", coach: true }),
		(e: RoomError) => e.code === "coach"
	);
	room.handle(a.connection, { t: "addBot", level: "weak" });
	room.handle(a.connection, { t: "addBot", level: "weak" });
	assert.equal(a.lastRoom().coachAllowed, true);
	room.handle(a.connection, { t: "settings", coach: true });
	assert.equal(a.lastRoom().coach, true);
	room.handle(a.connection, { t: "start" });
	await h.advance(0);
	const coach = a.inbox.find((m) => m.t === "coach");
	assert.ok(coach && coach.t === "coach" && coach.analysis.observer === 0 && coach.analysis.moveCount === 0);
	const record = buildTrainingRecord(room.data, (key) => key);
	assert.equal(record.coach, true);
	room.dispose();

	const other = Room.create("FGHJK", h.deps);
	const x = client("x");
	const y = client("y");
	other.join(x.connection, profile("甲甲", 0));
	other.join(y.connection, profile("乙乙", 1));
	other.handle(x.connection, { t: "addBot", level: "weak" });
	other.handle(x.connection, { t: "addBot", level: "weak" });
	assert.equal(x.lastRoom().coachAllowed, false);
	assert.throws(
		() => other.handle(x.connection, { t: "settings", coach: true }),
		(e: RoomError) => e.code === "coach"
	);
});

test("the host can close a running room (the game is kept as aborted); a guest who leaves is taken over", async () => {
	const h = harness();
	const saved: ReturnType<typeof buildTrainingRecord>[] = [];
	h.deps.gameEnded = (r) => saved.push(buildTrainingRecord(r.data, (key) => key));
	const room = Room.create("ABCDE", h.deps);
	const a = client("a");
	const b = client("b");
	room.join(a.connection, profile("甲甲", 0));
	room.join(b.connection, profile("乙乙", 1));
	room.handle(a.connection, { t: "start" });
	room.handle(a.connection, { t: "move", move: chooseMove(room.data.state!, 0, "weak") });
	assert.throws(
		() => room.handle(b.connection, { t: "close" }),
		(e: RoomError) => e.code === "not-host"
	);
	room.handle(b.connection, { t: "leave" });
	assert.equal(room.data.seats[1]!.takeover, true);
	assert.equal(room.abandoned, false);
	room.handle(a.connection, { t: "close" });
	assert.equal(room.data.status, "ended");
	assert.equal(saved.length, 1);
	assert.equal(saved[0]!.aborted, true);
});
