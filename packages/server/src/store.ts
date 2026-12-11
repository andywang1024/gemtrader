import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LeaderRow, PlayerStats } from "./protocol.js";
import { AI_RATING, eloDeltas, ratedSeats, START_RATING } from "./rating.js";
import type { RoomData } from "./room.js";
import type { TrainingRecord } from "./training.js";

export function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

export class Store {
	private readonly db: DatabaseSync;

	constructor(dir: string) {
		mkdirSync(dir, { recursive: true });
		this.db = new DatabaseSync(join(dir, "gemtrader.sqlite"));
		this.db.exec(`
			PRAGMA journal_mode = WAL;
			CREATE TABLE IF NOT EXISTS players (key TEXT PRIMARY KEY, pid TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS consents (
				id INTEGER PRIMARY KEY AUTOINCREMENT, pid TEXT NOT NULL, nickname TEXT NOT NULL,
				version TEXT NOT NULL, agreed_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, ended_at INTEGER NOT NULL, record TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS ratings (pid TEXT PRIMARY KEY, rating REAL NOT NULL, games INTEGER NOT NULL, updated_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS results (
				game_id TEXT NOT NULL, pid TEXT NOT NULL, seat INTEGER NOT NULL, rank INTEGER NOT NULL, players INTEGER NOT NULL,
				score INTEGER NOT NULL, delta REAL, ended_at INTEGER NOT NULL, PRIMARY KEY (game_id, seat));
			CREATE INDEX IF NOT EXISTS results_pid ON results (pid, ended_at);
		`);
	}

	// A stable random id per device token: training data links a player's games without
	// carrying the token or the nickname.
	pidFor(key: string): string {
		const row = this.db.prepare("SELECT pid FROM players WHERE key = ?").get(key) as { pid: string } | undefined;
		if (row) {
			return row.pid;
		}
		const pid = randomUUID();
		this.db.prepare("INSERT INTO players (key, pid, created_at) VALUES (?, ?, ?)").run(key, pid, Date.now());
		return pid;
	}

	recordConsent(key: string, nickname: string, version: string): void {
		const pid = this.pidFor(key);
		const last = this.db
			.prepare("SELECT nickname, version FROM consents WHERE pid = ? ORDER BY id DESC LIMIT 1")
			.get(pid) as { nickname: string; version: string } | undefined;
		if (last?.nickname === nickname && last.version === version) {
			return;
		}
		this.db
			.prepare("INSERT INTO consents (pid, nickname, version, agreed_at) VALUES (?, ?, ?, ?)")
			.run(pid, nickname, version, Date.now());
	}

	saveRoom(data: RoomData): void {
		this.db
			.prepare(
				"INSERT INTO rooms (code, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(code) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
			)
			.run(data.code, JSON.stringify(data), data.updatedAt);
	}

	deleteRoom(code: string): void {
		this.db.prepare("DELETE FROM rooms WHERE code = ?").run(code);
	}

	loadRooms(): RoomData[] {
		const rows = this.db.prepare("SELECT data FROM rooms").all() as { data: string }[];
		return rows.map((row) => JSON.parse(row.data) as RoomData);
	}

	saveGame(record: TrainingRecord): void {
		this.db
			.prepare("INSERT OR REPLACE INTO games (id, ended_at, record) VALUES (?, ?, ?)")
			.run(record.id, record.endedAt, JSON.stringify(record));
	}

	private ratingOf(pid: string): number {
		const row = this.db.prepare("SELECT rating FROM ratings WHERE pid = ?").get(pid) as { rating: number } | undefined;
		return row?.rating ?? START_RATING;
	}

	// Stores each human seat's result and updates ratings; returns per seat the new rating and
	// change, or null for AI seats and seats that did not count.
	recordResults(record: TrainingRecord): ({ value: number; delta: number } | null)[] {
		if (record.aborted) {
			return record.seats.map(() => null);
		}
		const rated = ratedSeats(record);
		const seats = record.seats.map((seat, i) => ({
			rating:
				seat.kind === "ai" ? AI_RATING[seat.level ?? "strong"] : seat.pid ? this.ratingOf(seat.pid) : START_RATING,
			rated: rated[i]!,
		}));
		const deltas = eloDeltas(seats, record.rankings);
		const out: ({ value: number; delta: number } | null)[] = [];
		this.db.exec("BEGIN");
		try {
			record.seats.forEach((seat, i) => {
				if (seat.kind !== "human" || !seat.pid) {
					out.push(null);
					return;
				}
				const delta = rated[i] ? deltas[i]! : null;
				this.db
					.prepare(
						"INSERT OR REPLACE INTO results (game_id, pid, seat, rank, players, score, delta, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
					)
					.run(record.id, seat.pid, i, record.rankings[i]!, record.players, record.scores[i]!, delta, record.endedAt);
				if (delta === null) {
					out.push(null);
					return;
				}
				const value = Math.round(seats[i]!.rating + delta);
				this.db
					.prepare(
						"INSERT INTO ratings (pid, rating, games, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(pid) DO UPDATE SET rating = excluded.rating, games = games + 1, updated_at = excluded.updated_at"
					)
					.run(seat.pid, value, record.endedAt);
				out.push({ value, delta });
			});
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		return out;
	}

	// Applies the storage policy to records saved before it existed; returns how many shrank.
	trimGames(policy: (record: TrainingRecord) => TrainingRecord): number {
		const rows = this.db.prepare("SELECT id, record FROM games").all() as { id: string; record: string }[];
		let count = 0;
		for (const row of rows) {
			const record = JSON.parse(row.record) as TrainingRecord;
			if (record.detail !== undefined) {
				continue;
			}
			const stored = policy({ ...record, detail: "full", keepReason: "" });
			this.db.prepare("UPDATE games SET record = ? WHERE id = ?").run(JSON.stringify(stored), row.id);
			if (stored.detail === "summary") {
				count++;
			}
		}
		return count;
	}

	// Rates finished games saved before results were tracked, oldest first.
	backfillResults(): number {
		const rows = this.db
			.prepare(
				"SELECT record FROM games g WHERE NOT EXISTS (SELECT 1 FROM results r WHERE r.game_id = g.id) ORDER BY ended_at"
			)
			.all() as { record: string }[];
		let count = 0;
		for (const row of rows) {
			const record = JSON.parse(row.record) as TrainingRecord;
			if (!record.aborted && record.seats.some((s) => s.kind === "human" && s.pid)) {
				this.recordResults(record);
				count++;
			}
		}
		return count;
	}

	stats(key: string): PlayerStats {
		const pid = this.pidFor(key);
		const totals = this.db
			.prepare(
				"SELECT COUNT(*) AS games, SUM(CASE WHEN rank = 1 THEN 1 ELSE 0 END) AS wins, SUM(CASE WHEN delta IS NULL THEN 0 ELSE 1 END) AS rated FROM results WHERE pid = ?"
			)
			.get(pid) as { games: number; wins: number | null; rated: number | null };
		const recent = this.db
			.prepare(
				"SELECT ended_at AS endedAt, players, rank, score, delta FROM results WHERE pid = ? ORDER BY ended_at DESC LIMIT 10"
			)
			.all(pid) as { endedAt: number; players: number; rank: number; score: number; delta: number | null }[];
		return {
			rating: Math.round(this.ratingOf(pid)),
			games: totals.games,
			wins: totals.wins ?? 0,
			ratedGames: totals.rated ?? 0,
			recent: recent.map((r) => ({ ...r })),
		};
	}

	// Top players by rating, each shown under the nickname they last agreed to the terms with.
	leaderboard(key: string, limit = 20): LeaderRow[] {
		const me = this.pidFor(key);
		const rows = this.db
			.prepare(
				`SELECT r.pid AS pid, r.rating AS rating, r.games AS games,
					(SELECT COUNT(*) FROM results x WHERE x.pid = r.pid AND x.rank = 1 AND x.delta IS NOT NULL) AS wins,
					(SELECT c.nickname FROM consents c WHERE c.pid = r.pid ORDER BY c.id DESC LIMIT 1) AS nickname
				FROM ratings r ORDER BY r.rating DESC LIMIT ?`
			)
			.all(limit) as { pid: string; rating: number; games: number; wins: number; nickname: string | null }[];
		return rows.map((r) => ({
			nickname: r.nickname ?? "玩家",
			rating: Math.round(r.rating),
			games: r.games,
			wins: r.wins,
			you: r.pid === me,
		}));
	}

	*games(since = 0): Generator<TrainingRecord> {
		const statement = this.db.prepare("SELECT record FROM games WHERE ended_at >= ? ORDER BY ended_at");
		for (const row of statement.iterate(since) as Iterable<{ record: string }>) {
			yield JSON.parse(row.record) as TrainingRecord;
		}
	}

	close(): void {
		this.db.close();
	}
}
