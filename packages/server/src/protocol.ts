import type { AiLevel, GameState, Move, MoveAdvice, PositionAnalysis } from "gemtrader-engine";

// Shared with the browser client (imported type-only by packages/viewer/src/online).

export const AVATAR_COUNT = 10;
export const MAX_SEATS = 4;
export const MIN_SEATS = 2;

// none: no clock. strict: the AI moves for whoever runs out of time. soft: the clock only
// warns; the game waits.
export type TimerMode = "none" | "strict" | "soft";

export interface RoomSettings {
	timer: TimerMode;
	coach: boolean;
}

export interface Profile {
	nickname: string;
	avatar: number;
	// The user-agreement version the player ticked; the server refuses any other version.
	agreedVersion: string;
}

export type ClientMessage =
	| { t: "hello"; token: string; room?: string }
	| { t: "create"; profile: Profile }
	| { t: "join"; room: string; profile: Profile }
	| { t: "profile"; profile: Profile }
	| { t: "addBot"; level: AiLevel }
	| { t: "removeSeat"; seat: number }
	| { t: "setBot"; seat: number; level: AiLevel }
	// Host only: deal the seats (and so the turn order) in a random order.
	| { t: "shuffle" }
	// In a waiting room: give up the seat. In a running game: hand the seat to the AI and go.
	| { t: "leave" }
	// Host only: end the room for everyone (an unfinished game is kept, marked as aborted).
	| { t: "close" }
	| { t: "settings"; timer?: TimerMode; coach?: boolean }
	| { t: "start" }
	| { t: "move"; move: Move }
	| { t: "resume" }
	| { t: "fetchState" }
	| { t: "stats" }
	| { t: "leaderboard" }
	// After a finished game: the server reviews the sender's moves with the coach (the AI never
	// runs in the browser, so the network weights stay on the server).
	| { t: "review" }
	// After a finished game: open a new room with the same AI seats and settings (or join the
	// one another player already opened). The profile is the sender's, as for "join".
	| { t: "rematch"; profile: Profile }
	| { t: "capacity" };

// One reviewed move: `at` moves were played before it, so the client can rebuild the position.
export interface ReviewEntry {
	at: number;
	logIndex: number;
	move: Move;
	mine: MoveAdvice | null;
	best: MoveAdvice | null;
}

export type RoomStatus = "waiting" | "playing" | "ended";

export interface SeatView {
	kind: "human" | "ai";
	nickname: string;
	avatar: number;
	level?: AiLevel;
	connected: boolean;
	// An AI is playing this human seat (timed out repeatedly, or offline too long).
	takeover: boolean;
	// After a rated game: the seat's new rating and how much it moved.
	rating?: { value: number; delta: number };
}

export interface RecentGame {
	endedAt: number;
	players: number;
	rank: number;
	score: number;
	// null when the game did not count for rating.
	delta: number | null;
}

export interface PlayerStats {
	rating: number;
	games: number;
	wins: number;
	ratedGames: number;
	recent: RecentGame[];
}

export interface LeaderRow {
	nickname: string;
	rating: number;
	games: number;
	wins: number;
	you: boolean;
}

export interface RoomView {
	code: string;
	status: RoomStatus;
	seats: SeatView[];
	host: number;
	// The seat of the receiving client, -1 when it is not seated in this room.
	you: number;
	// Epoch ms when the current human turn times out, null when no clock is running.
	deadline: number | null;
	timer: TimerMode;
	// Whether the coach is on (in a waiting room: would be on if the game started now).
	coach: boolean;
	coachAllowed: boolean;
	// The server clock when this view was sent, so clients can count down on a skewed clock.
	serverNow: number;
	// Connections watching without a seat.
	spectators: number;
	turnSeconds: number;
	// After a finished game: the code of the rematch room someone opened, if any.
	rematch: string | null;
	// A waiting room closes at this time (epoch ms) unless a game has started by then.
	closesAt: number | null;
}

export type ServerMessage =
	| { t: "welcome"; agreementVersion: string }
	| { t: "room"; room: RoomView }
	| { t: "state"; state: GameState }
	// Sent only to the seat it analyses.
	| { t: "coach"; analysis: PositionAnalysis }
	| { t: "stats"; stats: PlayerStats }
	| { t: "leaderboard"; rows: LeaderRow[] }
	| { t: "review"; item: ReviewEntry; done: number; total: number }
	| { t: "reviewDone" }
	// The review waits for others to finish first; `ahead` reviews are before it in line.
	| { t: "reviewQueued"; ahead: number }
	// How many rooms are open and how many this server allows; during maintenance no new rooms
	// or games may start (games already running finish).
	| { t: "capacity"; rooms: number; max: number; maintenance: boolean }
	// The administrator's notice for everyone (null: withdrawn). Sent on connect and on change.
	| { t: "announce"; message: string | null }
	| { t: "error"; code: string; message: string };
