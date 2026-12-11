import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { CARDS, NOBLES, rankings, scores, type AiLevel, type GameState } from "gemtrader-engine";
import { AGREEMENT_VERSION } from "./agreement.js";
import type { TimerMode } from "./protocol.js";
import type { MoveSource, RoomData } from "./room.js";

const ENGINE_VERSION = (createRequire(import.meta.url)("gemtrader-engine/package.json") as { version: string }).version;
// Fingerprint of the card and noble tables: games played on different rules data must never be
// mixed up in training (the 2026-10-30 deck fix made earlier games unusable).
export const RULES_HASH = createHash("sha256").update(JSON.stringify({ CARDS, NOBLES })).digest("hex").slice(0, 16);

export interface TrainingSeat {
	kind: "human" | "ai";
	// Random per-device id for human seats; no nickname or device token is ever exported.
	pid: string | null;
	level: AiLevel | null;
	// How this seat's moves were chosen, by source.
	moves: Record<MoveSource, number>;
}

export interface TrainingRecord {
	id: string;
	endedAt: number;
	startedAt: number;
	engineVersion: string;
	rulesHash: string;
	agreementVersion: string;
	players: number;
	// "full": the whole game is kept for training. "summary": only who played and the result.
	detail: "full" | "summary";
	// Why the game was (or was not) kept in full.
	keepReason: string;
	// Present only on full records.
	seed?: string;
	options?: Record<string, unknown>;
	log?: GameState["log"];
	// One entry per "move" log entry, in order.
	moveBy?: MoveSource[];
	seats: TrainingSeat[];
	scores: number[];
	rankings: number[];
	timer: TimerMode;
	// The human saw the coach's suggestions, so their moves are not unaided play.
	coach: boolean;
	// Some human seat had more than half of its moves played by the AI.
	mostlyStandIn: boolean;
	// The host closed the room before the game finished.
	aborted: boolean;
}

export function buildTrainingRecord(room: RoomData, pidFor: (key: string) => string): TrainingRecord {
	const state = room.state!;
	const seats: TrainingSeat[] = room.seats.map((seat) => ({
		kind: seat.kind,
		pid: seat.kind === "human" && seat.key ? pidFor(seat.key) : null,
		level: seat.level ?? null,
		moves: { human: 0, ai: 0, timeout: 0, takeover: 0 },
	}));
	let index = 0;
	for (const entry of state.log) {
		if (entry.type === "move") {
			const source = room.moveBy[index++] ?? "human";
			seats[entry.player]!.moves[source]++;
		}
	}
	const mostlyStandIn = seats.some((seat) => {
		if (seat.kind !== "human") {
			return false;
		}
		const total = seat.moves.human + seat.moves.timeout + seat.moves.takeover;
		return total > 0 && seat.moves.human * 2 < total;
	});
	return {
		id: room.gameId!,
		endedAt: room.updatedAt,
		startedAt: room.startedAt ?? room.createdAt,
		engineVersion: ENGINE_VERSION,
		rulesHash: RULES_HASH,
		agreementVersion: AGREEMENT_VERSION,
		players: state.players.length,
		detail: "full",
		keepReason: "",
		seed: state.seed,
		options: state.options,
		log: state.log,
		moveBy: room.moveBy,
		seats,
		scores: scores(state),
		rankings: rankings(state),
		timer: room.settings.timer,
		coach: room.coachActive,
		mostlyStandIn,
		aborted: !state.ended,
	};
}

// A human seat played cleanly: no AI takeover and at most one move in ten timed out.
function cleanSeat(seat: TrainingSeat): boolean {
	const total = seat.moves.human + seat.moves.timeout + seat.moves.takeover;
	return total > 0 && seat.moves.takeover === 0 && seat.moves.timeout * 10 <= total;
}

// Only games that can teach the AI something are kept move by move: humans playing on their
// own, either among themselves or beating the strongest bots. Everything else keeps a summary.
export function trainingValue(record: TrainingRecord): { keep: boolean; reason: string } {
	if (record.aborted) {
		return { keep: false, reason: "中途结束" };
	}
	if (record.coach) {
		return { keep: false, reason: "开了军师" };
	}
	const humans = record.seats.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === "human");
	if (humans.length === 0) {
		return { keep: false, reason: "没有真人" };
	}
	if (!humans.every(({ s }) => cleanSeat(s))) {
		return { keep: false, reason: "有 AI 托管或频繁超时" };
	}
	const bots = record.seats.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === "ai");
	if (bots.length === 0) {
		return { keep: true, reason: "全真人对局" };
	}
	if (bots.some(({ s }) => s.level !== "strong")) {
		return { keep: false, reason: "有非大师档 AI" };
	}
	const bestBot = Math.min(...bots.map(({ i }) => record.rankings[i]!));
	if (humans.some(({ i }) => record.rankings[i]! < bestBot)) {
		return { keep: true, reason: "真人赢了大师 AI" };
	}
	return { keep: false, reason: "真人没有赢过大师 AI" };
}

// Decides how the record is stored: in full, or reduced to who played and how it ended.
export function forStorage(record: TrainingRecord): TrainingRecord {
	const { keep, reason } = trainingValue(record);
	if (keep) {
		return { ...record, detail: "full", keepReason: reason };
	}
	const { seed: _seed, options: _options, log: _log, moveBy: _moveBy, ...summary } = record;
	return { ...summary, detail: "summary", keepReason: reason };
}
