import type { AiLevel } from "gemtrader-engine";
import { unratedReason } from "./rules.js";
import type { TrainingRecord } from "./training.js";

export const START_RATING = 1200;
// The house bots are fixed reference points: playing them moves your rating, never theirs.
// Spaced like the measured AI ladder (training/ladder.py): weak 0, medium ~250, hard ~570, strong ~1040 Elo.
export const AI_RATING: Record<AiLevel, number> = { weak: 1000, medium: 1250, hard: 1550, strong: 2000 };
const K = 32;

export interface RatedSeat {
	rating: number;
	// Only human seats that really played the game are rated (see ratedSeats).
	rated: boolean;
}

// Multiplayer Elo: every pair of seats is a duel decided by final rank (equal rank = draw), and
// a seat's change is the sum over its duels, scaled so a 4-player game weighs like one 2-player game.
export function eloDeltas(seats: RatedSeat[], ranks: number[]): number[] {
	const n = seats.length;
	const k = K / Math.max(1, n - 1);
	return seats.map((seat, i) => {
		if (!seat.rated) {
			return 0;
		}
		let delta = 0;
		for (let j = 0; j < n; j++) {
			if (j === i) {
				continue;
			}
			const expected = 1 / (1 + 10 ** ((seats[j]!.rating - seat.rating) / 400));
			const actual = ranks[i]! < ranks[j]! ? 1 : ranks[i] === ranks[j] ? 0.5 : 0;
			delta += k * (actual - expected);
		}
		return Math.round(delta);
	});
}

// Which seats of a finished game count for rating: the game must qualify (unratedReason), and a
// human seat counts only if the player made at least half of its moves themselves.
export function ratedSeats(record: TrainingRecord): boolean[] {
	const bots = record.seats.filter((s) => s.kind === "ai").map((s) => s.level);
	if (unratedReason({ players: record.players, coach: record.coach, aborted: record.aborted, bots }) !== null) {
		return record.seats.map(() => false);
	}
	return record.seats.map((seat) => {
		if (seat.kind !== "human" || !seat.pid) {
			return false;
		}
		const total = seat.moves.human + seat.moves.timeout + seat.moves.takeover;
		return total > 0 && seat.moves.human * 2 >= total;
	});
}
