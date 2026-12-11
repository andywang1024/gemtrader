import { randomInt } from "node:crypto";
import { applyMove, setup, type AiLevel, type GameState, type Move, type PositionAnalysis } from "gemtrader-engine";
import { stripSecret } from "gemtrader-engine/wrapper.js";
import { AGREEMENT_VERSION } from "./agreement.js";
import { BOT_NAMES, nicknameProblem, normalizeNickname } from "./names.js";
import {
	AVATAR_COUNT,
	MAX_SEATS,
	MIN_SEATS,
	type ClientMessage,
	type Profile,
	type RoomStatus,
	type RoomSettings,
	type RoomView,
	type ServerMessage,
	type TimerMode,
} from "./protocol.js";

export const TURN_MS = 60_000;
export const OFFLINE_MS = 5 * 60_000;
// Consecutive timeouts before the seat is handed to the AI for good (until the player resumes).
export const MAX_MISSED = 3;
export const AI_DELAY_MS = 900;
// A room that has not started a game this long after it was opened is closed (Lobby.sweep),
// people in it or not: rooms left open and never played only take up the server's room slots.
export const WAITING_TTL_MS = Math.max(1, Number(process.env.WAITING_TTL_MINUTES) || 15) * 60_000;
const AI_LEVELS: AiLevel[] = ["weak", "medium", "hard", "strong"];
// Timeouts and takeovers both play at full strength, so a player who steps away is not punished.
const STAND_IN_LEVEL: AiLevel = "strong";
const TIMER_MODES: TimerMode[] = ["none", "strict", "soft"];
export const DEFAULT_SETTINGS: RoomSettings = { timer: "none", coach: false };

// Who actually chose each logged move: the seat's own player, an AI seat, the AI standing in
// for one turn after a timeout, or the AI holding a human seat (offline or repeatedly idle).
export type MoveSource = "human" | "ai" | "timeout" | "takeover";

export interface SeatData {
	kind: "human" | "ai";
	// sha256 of the player's device token; raw tokens never reach storage or other clients.
	key: string | null;
	nickname: string;
	avatar: number;
	level?: AiLevel;
	offlineSince: number | null;
	takeover: boolean;
	missed: number;
}

export interface RoomData {
	code: string;
	status: RoomStatus;
	host: number;
	seats: SeatData[];
	state: GameState | null;
	moveBy: MoveSource[];
	settings: RoomSettings;
	// Fixed when the game starts: the coach runs only for a lone human against three AI seats.
	coachActive: boolean;
	gameId: string | null;
	// Per seat after a finished game: the new rating and its change (null: not rated).
	ratings?: ({ value: number; delta: number } | null)[];
	startedAt: number | null;
	createdAt: number;
	updatedAt: number;
	// After the game: the room a player opened to play again with the same table.
	rematch?: string;
	// Device keys the administrator removed from this room; they may not come back in.
	kicked?: string[];
}

export interface Connection {
	key: string;
	send(message: ServerMessage): void;
}

export interface RoomDeps {
	now(): number;
	setTimer(fn: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
	chooseMove(state: GameState, seat: number, level: AiLevel): Promise<Move>;
	analyze(state: GameState, observer: number): Promise<PositionAnalysis>;
	randomId(): string;
	save(room: Room): void;
	consent(key: string, nickname: string, version: string): void;
	gameEnded(room: Room): void;
}

export class RoomError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
	}
}

export class Room {
	readonly connections = new Set<Connection>();
	private turnTimer: unknown = null;
	private deadline: number | null = null;
	private readonly offlineTimers = new Map<number, unknown>();
	// Bumped on every turn change so a late AI answer for an old position is dropped.
	private turnToken = 0;
	private coachRequested = -1;
	private coach: PositionAnalysis | null = null;

	constructor(
		readonly data: RoomData,
		private readonly deps: RoomDeps
	) {}

	static create(code: string, deps: RoomDeps): Room {
		const now = deps.now();
		return new Room(
			{
				code,
				status: "waiting",
				host: 0,
				seats: [],
				state: null,
				moveBy: [],
				settings: { ...DEFAULT_SETTINGS },
				coachActive: false,
				gameId: null,
				startedAt: null,
				createdAt: now,
				updatedAt: now,
			},
			deps
		);
	}

	// After a server restart nobody is connected yet: start their offline clocks and resume play.
	static restore(data: RoomData, deps: RoomDeps): Room {
		data.settings ??= { ...DEFAULT_SETTINGS };
		data.coachActive ??= false;
		const room = new Room(data, deps);
		const now = deps.now();
		data.seats.forEach((seat, i) => {
			if (seat.kind === "human" && seat.offlineSince === null) {
				seat.offlineSince = now;
			}
			if (data.status === "playing" && seat.kind === "human" && !seat.takeover) {
				room.startOfflineClock(i);
			}
		});
		if (data.status === "playing") {
			room.advance();
		}
		return room;
	}

	get code(): string {
		return this.data.code;
	}

	get empty(): boolean {
		return this.data.seats.every((seat) => seat.kind === "ai");
	}

	// The coach is a training aid, not an edge over other people: only a lone human facing
	// three AI seats may use it.
	get coachAllowed(): boolean {
		const humans = this.data.seats.filter((s) => s.kind === "human").length;
		return this.data.seats.length === MAX_SEATS && humans === 1;
	}

	seatOf(key: string): number {
		return this.data.seats.findIndex((seat) => seat.kind === "human" && seat.key === key);
	}

	attach(connection: Connection): void {
		this.connections.add(connection);
		const seat = this.seatOf(connection.key);
		if (seat >= 0) {
			this.markOnline(seat);
		}
		this.sendTo(connection);
	}

	detach(connection: Connection): void {
		if (!this.connections.delete(connection)) {
			return;
		}
		const seat = this.seatOf(connection.key);
		if (seat < 0 || [...this.connections].some((c) => c.key === connection.key)) {
			return;
		}
		this.data.seats[seat]!.offlineSince = this.deps.now();
		if (this.data.status === "playing") {
			this.startOfflineClock(seat);
		}
		this.changed(false);
	}

	handle(connection: Connection, message: ClientMessage): void {
		const seat = this.seatOf(connection.key);
		switch (message.t) {
			case "join":
				this.join(connection, message.profile);
				return;
			case "profile":
				this.requireWaiting();
				this.requireSeat(seat);
				Object.assign(this.data.seats[seat]!, this.checkProfile(connection.key, message.profile, seat));
				this.changed(false);
				return;
			case "addBot":
				this.requireWaiting();
				this.requireHost(seat);
				this.addBot(message.level);
				return;
			case "removeSeat":
				this.requireWaiting();
				this.requireHost(seat);
				if (message.seat === seat || !this.data.seats[message.seat]) {
					throw new RoomError("seat", "不能移除这个座位");
				}
				this.removeSeat(message.seat);
				return;
			case "leave":
				if (seat >= 0 && this.data.status === "waiting") {
					this.removeSeat(seat);
				} else if (seat >= 0 && this.data.status === "playing") {
					this.leaveGame(seat);
				}
				return;
			case "close":
				this.requireHost(seat);
				this.close();
				return;
			case "setBot": {
				this.requireWaiting();
				this.requireHost(seat);
				const bot = this.data.seats[message.seat];
				if (bot?.kind !== "ai" || !AI_LEVELS.includes(message.level)) {
					throw new RoomError("seat", "不能这样设置这个座位");
				}
				bot.level = message.level;
				this.changed(false);
				return;
			}
			case "shuffle":
				this.requireWaiting();
				this.requireHost(seat);
				this.shuffleSeats();
				return;
			case "settings":
				this.requireWaiting();
				this.requireHost(seat);
				this.updateSettings(message);
				return;
			case "start":
				this.requireWaiting();
				this.requireHost(seat);
				this.start();
				return;
			case "move":
				this.humanMove(seat, message.move);
				return;
			case "resume":
				this.requireSeat(seat);
				this.resume(seat);
				return;
			case "fetchState":
				this.sendTo(connection);
				return;
			default:
				throw new RoomError("bad-message", "无法识别的请求");
		}
	}

	private requireWaiting(): void {
		if (this.data.status !== "waiting") {
			throw new RoomError("started", "对局已经开始");
		}
	}

	private requireSeat(seat: number): void {
		if (seat < 0) {
			throw new RoomError("not-seated", "你不在这个房间的座位上");
		}
	}

	private requireHost(seat: number): void {
		if (seat < 0 || seat !== this.data.host) {
			throw new RoomError("not-host", "只有房主可以这样做");
		}
	}

	checkProfile(key: string, profile: Profile | undefined, ownSeat: number): Pick<SeatData, "nickname" | "avatar"> {
		if (profile?.agreedVersion !== AGREEMENT_VERSION) {
			throw new RoomError("agreement", "请先阅读并同意最新的用户协议");
		}
		const nickname = normalizeNickname(profile.nickname);
		const problem = nicknameProblem(nickname);
		if (problem) {
			throw new RoomError("nickname", problem);
		}
		const others = this.data.seats.filter((_, i) => i !== ownSeat);
		if (others.some((s) => s.nickname === nickname)) {
			throw new RoomError("nickname", "房间里已经有人叫这个名字了");
		}
		const avatar = profile.avatar;
		if (!Number.isInteger(avatar) || avatar < 0 || avatar >= AVATAR_COUNT) {
			throw new RoomError("avatar", "请选择一个头像");
		}
		if (others.some((s) => s.avatar === avatar)) {
			throw new RoomError("avatar", "这个头像已经有人用了，换一个吧");
		}
		this.deps.consent(key, nickname, AGREEMENT_VERSION);
		return { nickname, avatar };
	}

	join(connection: Connection, profile: Profile): void {
		const existing = this.seatOf(connection.key);
		if (existing >= 0) {
			this.connections.add(connection);
			this.sendTo(connection);
			return;
		}
		this.requireWaiting();
		if (this.data.seats.length >= MAX_SEATS) {
			throw new RoomError("full", "房间已满");
		}
		const checked = this.checkProfile(connection.key, profile, -1);
		this.data.seats.push({
			kind: "human",
			key: connection.key,
			...checked,
			offlineSince: null,
			takeover: false,
			missed: 0,
		});
		if (this.data.seats.filter((s) => s.kind === "human").length === 1) {
			this.data.host = this.data.seats.length - 1;
		}
		this.connections.add(connection);
		this.changed(false);
	}

	private addBot(level: AiLevel): void {
		if (!AI_LEVELS.includes(level)) {
			throw new RoomError("level", "未知的 AI 强度");
		}
		if (this.data.seats.length >= MAX_SEATS) {
			throw new RoomError("full", "房间已满");
		}
		const usedNames = new Set(this.data.seats.map((s) => s.nickname));
		const name = BOT_NAMES.find((n) => !usedNames.has(n))!;
		const usedAvatars = new Set(this.data.seats.map((s) => s.avatar));
		const free = Array.from({ length: AVATAR_COUNT }, (_, i) => i).filter((i) => !usedAvatars.has(i));
		const avatar = free[Math.floor(Math.random() * free.length)] ?? 0;
		this.data.seats.push({
			kind: "ai",
			key: null,
			nickname: name,
			avatar,
			level,
			offlineSince: null,
			takeover: false,
			missed: 0,
		});
		this.changed(false);
	}

	private updateSettings(message: { timer?: unknown; coach?: unknown }): void {
		const settings = this.data.settings;
		if (message.timer !== undefined) {
			if (!TIMER_MODES.includes(message.timer as TimerMode)) {
				throw new RoomError("settings", "未知的计时方式");
			}
			settings.timer = message.timer as TimerMode;
		}
		if (message.coach !== undefined) {
			if (typeof message.coach !== "boolean") {
				throw new RoomError("settings", "军师设置无效");
			}
			if (message.coach && !this.coachAllowed) {
				throw new RoomError("coach", "军师只能在 1 名真人 + 3 个 AI 的对局中开启");
			}
			settings.coach = message.coach;
		}
		this.changed(false);
	}

	private shuffleSeats(): void {
		const hostKey = this.data.seats[this.data.host]?.key;
		const seats = this.data.seats;
		for (let i = seats.length - 1; i > 0; i--) {
			const j = randomInt(i + 1);
			[seats[i], seats[j]] = [seats[j]!, seats[i]!];
		}
		this.data.host = Math.max(
			0,
			seats.findIndex((s) => s.kind === "human" && s.key === hostKey)
		);
		this.changed(false);
	}

	private removeSeat(index: number): void {
		const hostKey = this.data.seats[this.data.host]?.key;
		this.data.seats.splice(index, 1);
		const host = this.data.seats.findIndex((s) => s.kind === "human" && s.key === hostKey);
		this.data.host =
			host >= 0
				? host
				: Math.max(
						0,
						this.data.seats.findIndex((s) => s.kind === "human")
					);
		this.changed(false);
	}

	private start(): void {
		const count = this.data.seats.length;
		if (count < MIN_SEATS) {
			throw new RoomError("seats", `至少需要 ${MIN_SEATS} 名玩家（可以加 AI）`);
		}
		const state = setup(count, {}, this.deps.randomId());
		this.data.seats.forEach((seat, i) => {
			state.players[i]!.name = seat.nickname;
			seat.missed = 0;
			seat.takeover = false;
			if (seat.kind === "human" && seat.offlineSince !== null) {
				this.startOfflineClock(i);
			}
		});
		state.messages = [];
		this.data.state = state;
		this.data.moveBy = [];
		delete this.data.ratings;
		this.data.coachActive = this.data.settings.coach && this.coachAllowed;
		this.coach = null;
		this.coachRequested = -1;
		this.data.gameId = this.deps.randomId();
		this.data.startedAt = this.deps.now();
		this.data.status = "playing";
		this.advance();
	}

	private humanMove(seat: number, move: Move): void {
		const state = this.data.state;
		if (this.data.status !== "playing" || !state) {
			throw new RoomError("not-playing", "对局还没开始");
		}
		this.requireSeat(seat);
		if (state.current !== seat) {
			throw new RoomError("not-your-turn", "还没轮到你");
		}
		const player = this.data.seats[seat]!;
		player.takeover = false;
		player.missed = 0;
		this.apply(seat, move, "human");
	}

	private leaveGame(seat: number): void {
		const player = this.data.seats[seat]!;
		player.takeover = true;
		player.missed = 0;
		if (this.data.state?.current === seat) {
			this.advance();
		} else {
			this.changed(false);
		}
	}

	// Every human seat is held by the AI: nobody is left to play or watch.
	get abandoned(): boolean {
		return this.data.seats.every((s) => s.kind === "ai" || s.takeover);
	}

	// Stops the room. A game in progress is still saved (the record says it was not finished).
	close(): void {
		if (this.data.status === "playing" && this.data.state) {
			this.clearTurn();
			this.data.status = "ended";
			// A game closed before anyone moved teaches nothing; keep only games with play in them.
			if (this.data.moveBy.length > 0) {
				this.deps.gameEnded(this);
			}
		}
		this.dispose();
	}

	private resume(seat: number): void {
		const player = this.data.seats[seat]!;
		player.missed = 0;
		if (!player.takeover) {
			return;
		}
		player.takeover = false;
		if (this.data.status === "playing" && this.data.state?.current === seat) {
			this.advance();
		} else {
			this.changed(false);
		}
	}

	private apply(seat: number, move: Move, source: MoveSource): void {
		const state = this.data.state!;
		try {
			applyMove(state, move, seat);
		} catch (error) {
			throw new RoomError("illegal", error instanceof Error ? error.message : "不合法的操作");
		}
		state.messages = [];
		this.data.moveBy.push(source);
		this.advance();
	}

	private advance(): void {
		this.clearTurn();
		const state = this.data.state;
		if (!state) {
			return;
		}
		if (state.ended) {
			this.data.status = "ended";
			for (const handle of this.offlineTimers.values()) {
				this.deps.clearTimer(handle);
			}
			this.offlineTimers.clear();
			this.deps.gameEnded(this);
			this.changed(true);
			return;
		}
		const index = state.current;
		const seat = this.data.seats[index]!;
		const token = this.turnToken;
		if (seat.kind === "ai") {
			this.runAi(index, seat.level ?? "strong", "ai", token, AI_DELAY_MS);
		} else if (seat.takeover) {
			this.runAi(index, STAND_IN_LEVEL, "takeover", token, AI_DELAY_MS);
		} else {
			const timer = this.data.settings.timer;
			if (timer !== "none") {
				this.deadline = this.deps.now() + TURN_MS;
			}
			// "soft" only shows the clock (and a warning once it runs out); nobody moves for the player.
			if (timer === "strict") {
				this.turnTimer = this.deps.setTimer(() => this.timeout(index, token), TURN_MS);
			}
			this.requestCoach(index);
		}
		this.changed(true);
	}

	private requestCoach(seat: number): void {
		const state = this.data.state!;
		if (!this.data.coachActive || this.coachRequested === state.moveCount) {
			return;
		}
		this.coachRequested = state.moveCount;
		this.deps
			.analyze(structuredClone(state), seat)
			.then((analysis) => {
				if (this.data.state?.moveCount !== analysis.moveCount || this.data.status !== "playing") {
					return;
				}
				this.coach = analysis;
				for (const connection of this.connections) {
					if (this.seatOf(connection.key) === analysis.observer) {
						connection.send({ t: "coach", analysis });
					}
				}
			})
			.catch((error: unknown) => console.error(`[room ${this.code}] coach failed`, error));
	}

	private clearTurn(): void {
		this.turnToken++;
		if (this.turnTimer !== null) {
			this.deps.clearTimer(this.turnTimer);
			this.turnTimer = null;
		}
		this.deadline = null;
	}

	private timeout(seat: number, token: number): void {
		if (token !== this.turnToken) {
			return;
		}
		this.turnTimer = null;
		this.deadline = null;
		const player = this.data.seats[seat]!;
		player.missed++;
		if (player.missed >= MAX_MISSED) {
			player.takeover = true;
		}
		this.runAi(seat, STAND_IN_LEVEL, "timeout", token, 0);
		this.changed(false);
	}

	private runAi(seat: number, level: AiLevel, source: MoveSource, token: number, minDelay: number): void {
		const state = this.data.state!;
		const started = this.deps.now();
		this.deps
			.chooseMove(structuredClone(state), seat, level)
			.then((move) => {
				const wait = Math.max(0, minDelay - (this.deps.now() - started));
				const play = () => {
					if (token !== this.turnToken || this.data.status !== "playing") {
						return;
					}
					try {
						this.apply(seat, move, source);
					} catch (error) {
						console.error(`[room ${this.code}] AI move failed`, error);
					}
				};
				if (wait > 0) {
					this.deps.setTimer(play, wait);
				} else {
					play();
				}
			})
			.catch((error: unknown) => console.error(`[room ${this.code}] AI search failed`, error));
	}

	private markOnline(seat: number): void {
		const player = this.data.seats[seat]!;
		const wasAway = player.offlineSince !== null || player.takeover;
		player.offlineSince = null;
		const timer = this.offlineTimers.get(seat);
		if (timer !== undefined) {
			this.deps.clearTimer(timer);
			this.offlineTimers.delete(seat);
		}
		if (!wasAway) {
			return;
		}
		if (player.takeover) {
			this.resume(seat);
		} else {
			this.changed(false);
		}
	}

	private startOfflineClock(seat: number): void {
		if (this.offlineTimers.has(seat)) {
			return;
		}
		const handle = this.deps.setTimer(() => {
			this.offlineTimers.delete(seat);
			const player = this.data.seats[seat];
			if (!player || player.offlineSince === null || this.data.status !== "playing") {
				return;
			}
			player.takeover = true;
			if (this.data.state?.current === seat) {
				this.advance();
			} else {
				this.changed(false);
			}
		}, OFFLINE_MS);
		this.offlineTimers.set(seat, handle);
	}

	dispose(): void {
		this.clearTurn();
		for (const handle of this.offlineTimers.values()) {
			this.deps.clearTimer(handle);
		}
		this.offlineTimers.clear();
	}

	viewFor(seat: number): RoomView {
		const online = new Set([...this.connections].map((c) => c.key));
		return {
			code: this.code,
			status: this.data.status,
			host: this.data.host,
			you: seat,
			deadline: this.deadline,
			timer: this.data.settings.timer,
			coach: this.data.status === "waiting" ? this.data.settings.coach && this.coachAllowed : this.data.coachActive,
			coachAllowed: this.coachAllowed,
			serverNow: this.deps.now(),
			spectators: [...this.connections].filter((c) => this.seatOf(c.key) < 0).length,
			turnSeconds: TURN_MS / 1000,
			rematch: this.data.rematch ?? null,
			closesAt: this.data.status === "waiting" ? this.data.createdAt + WAITING_TTL_MS : null,
			seats: this.data.seats.map((s, i) => ({
				kind: s.kind,
				nickname: s.nickname,
				avatar: s.avatar,
				...(s.level ? { level: s.level } : {}),
				connected: s.kind === "ai" || (s.key !== null && online.has(s.key)),
				takeover: s.takeover,
				...(this.data.ratings?.[i] ? { rating: this.data.ratings[i]! } : {}),
			})),
		};
	}

	// The state as one seat may see it. While the game runs the seed is withheld too: the decks
	// are shuffled from it, so knowing it reveals every face-down card.
	stateFor(seat: number): GameState | null {
		const state = this.data.state;
		if (!state) {
			return null;
		}
		const view = stripSecret(state, seat >= 0 ? seat : undefined);
		if (!state.ended) {
			view.seed = "";
			view.log = state.log.map((entry) => (entry.type === "start" ? { ...entry, seed: "" } : entry));
		}
		return view;
	}

	private sendTo(connection: Connection): void {
		const seat = this.seatOf(connection.key);
		connection.send({ t: "room", room: this.viewFor(seat) });
		const state = this.stateFor(seat);
		if (state) {
			connection.send({ t: "state", state });
		}
		const coach = this.coach;
		if (coach && coach.observer === seat && coach.moveCount === this.data.state?.moveCount) {
			connection.send({ t: "coach", analysis: coach });
		}
	}

	isKicked(key: string): boolean {
		return this.data.kicked?.includes(key) ?? false;
	}

	// Administrator: put a player (or spectator) out of the room for good. In a waiting room the
	// seat is freed; in a running game the AI plays the seat to the end, so the others can finish.
	// Returns the connections that were put out.
	kick(key: string): Connection[] {
		(this.data.kicked ??= []).push(key);
		const out = [...this.connections].filter((c) => c.key === key);
		for (const connection of out) {
			this.connections.delete(connection);
		}
		const seat = this.seatOf(key);
		if (seat >= 0 && this.data.status === "waiting") {
			this.removeSeat(seat);
			return out;
		}
		if (seat >= 0 && this.data.status === "playing") {
			const player = this.data.seats[seat]!;
			player.takeover = true;
			player.missed = 0;
			player.offlineSince ??= this.deps.now();
			const timer = this.offlineTimers.get(seat);
			if (timer !== undefined) {
				this.deps.clearTimer(timer);
				this.offlineTimers.delete(seat);
			}
			if (this.data.state?.current === seat) {
				this.advance();
				return out;
			}
		} else if (seat >= 0) {
			this.data.seats[seat]!.offlineSince ??= this.deps.now();
		}
		this.changed(false);
		return out;
	}

	// For the administrator's page: the room as the server sees it.
	get current(): number | null {
		return this.data.status === "playing" ? (this.data.state?.current ?? null) : null;
	}

	setRematch(code: string): void {
		this.data.rematch = code;
		this.changed(false);
	}

	private changed(withState: boolean): void {
		this.data.updatedAt = this.deps.now();
		this.deps.save(this);
		for (const connection of this.connections) {
			const seat = this.seatOf(connection.key);
			connection.send({ t: "room", room: this.viewFor(seat) });
			if (withState) {
				const state = this.stateFor(seat);
				if (state) {
					connection.send({ t: "state", state });
				}
			}
		}
	}
}
