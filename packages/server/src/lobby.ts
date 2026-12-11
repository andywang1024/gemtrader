import { randomInt, randomUUID } from "node:crypto";
import { replay, type AiLevel, type GameState, type Move, type PositionAnalysis } from "gemtrader-engine";
import { AGREEMENT_VERSION } from "./agreement.js";
import { AVATAR_COUNT, type ClientMessage, type Profile, type ReviewEntry, type ServerMessage } from "./protocol.js";
import { Room, RoomError, WAITING_TTL_MS, type Connection, type RoomDeps } from "./room.js";
import { hashToken, type Store } from "./store.js";
import { buildTrainingRecord, forStorage } from "./training.js";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 5;
const ENDED_TTL_MS = 60 * 60_000;

export interface Client extends Connection {
	room: Room | null;
	// Set by the server: false when this client's address has created too many rooms lately.
	mayCreateRoom?: () => boolean;
	gone?: boolean;
	reviewing?: boolean;
	// The visitor's address (set by the server), to cap the rooms one address keeps open.
	ip?: string;
}

// Open rooms one address may have created at the same time.
export const ROOMS_PER_IP = 5;

// Open rooms in total (shown in the lobby); beyond this, creating a room is refused until rooms
// close. Every room may need the AI, and the server has only a few AI threads.
export const MAX_ROOMS = Math.max(1, Number(process.env.MAX_ROOMS) || 30);
// Post-game reviews running at once across the server (each searches every move of one player).
const MAX_REVIEWS = 2;
const REVIEW_SIMULATIONS = 800;
const REVIEW_CACHE = 50;
// Reviews that may wait in line; beyond this, ask the player to come back later.
const MAX_REVIEW_QUEUE = 20;

export class Lobby {
	readonly rooms = new Map<string, Room>();
	private readonly deps: RoomDeps;
	private activeReviews = 0;
	// Reviews waiting for a free slot, first in line first.
	private readonly reviewQueue: { client: Client; start: () => void }[] = [];
	// Finished reviews by game and seat, so opening the dialog again costs nothing.
	private readonly reviews = new Map<string, ReviewEntry[]>();
	// Room code -> address that created it (in memory only; rooms restored after a restart have none).
	private readonly creators = new Map<string, string>();
	// Every open connection, for the administrator's page and announcements.
	readonly clients = new Set<Client>();
	// Set by the administrator before a restart: no new rooms or games; running games finish.
	maintenance = false;
	announcement: string | null = null;

	constructor(
		private readonly store: Store,
		private readonly ai: {
			choose(state: GameState, seat: number, level: AiLevel): Promise<Move>;
			analyze(state: GameState, observer: number): Promise<PositionAnalysis>;
			review?(state: GameState, observer: number, simulations: number): Promise<PositionAnalysis>;
		}
	) {
		this.deps = {
			now: () => Date.now(),
			setTimer: (fn, ms) => setTimeout(fn, ms),
			clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
			chooseMove: (state, seat, level) => ai.choose(state, seat, level),
			analyze: (state, observer) => ai.analyze(state, observer),
			randomId: () => randomUUID(),
			save: (room) => store.saveRoom(room.data),
			consent: (key, nickname, version) => store.recordConsent(key, nickname, version),
			gameEnded: (room) => {
				const record = buildTrainingRecord(room.data, (key) => store.pidFor(key));
				room.data.ratings = store.recordResults(record);
				const stored = forStorage(record);
				store.saveGame(stored);
				console.log(
					`[lobby] game ${room.data.gameId} in room ${room.code} stored (${stored.detail}: ${stored.keepReason})`
				);
			},
		};
		const trimmed = store.trimGames(forStorage);
		if (trimmed > 0) {
			console.log(`[lobby] reduced ${trimmed} earlier game(s) to a summary`);
		}
		const backfilled = store.backfillResults();
		if (backfilled > 0) {
			console.log(`[lobby] rated ${backfilled} earlier game(s)`);
		}
		for (const data of store.loadRooms()) {
			this.rooms.set(data.code, Room.restore(data, this.deps));
		}
	}

	connect(send: (message: ServerMessage) => void): Client {
		const client: Client = { key: "", room: null, send };
		this.clients.add(client);
		send({ t: "welcome", agreementVersion: AGREEMENT_VERSION });
		send(this.capacity());
		if (this.announcement) {
			send({ t: "announce", message: this.announcement });
		}
		return client;
	}

	capacity(): ServerMessage {
		return { t: "capacity", rooms: this.rooms.size, max: MAX_ROOMS, maintenance: this.maintenance };
	}

	disconnect(client: Client): void {
		client.gone = true;
		this.clients.delete(client);
		client.room?.detach(client);
		client.room = null;
	}

	receive(client: Client, raw: string): void {
		let message: ClientMessage;
		try {
			message = JSON.parse(raw) as ClientMessage;
		} catch {
			return;
		}
		if (typeof message !== "object" || message === null || typeof message.t !== "string") {
			return;
		}
		try {
			this.dispatch(client, message);
		} catch (error) {
			if (error instanceof RoomError) {
				client.send({ t: "error", code: error.code, message: error.message });
			} else {
				console.error("[lobby] request failed", error);
				client.send({ t: "error", code: "internal", message: "服务器出错了，请稍后再试" });
			}
		}
	}

	private dispatch(client: Client, message: ClientMessage): void {
		if (message.t === "hello") {
			if (typeof message.token !== "string" || message.token.length < 16 || message.token.length > 128) {
				throw new RoomError("token", "设备识别码无效，请刷新页面");
			}
			client.key = hashToken(message.token);
			if (typeof message.room === "string" && message.room) {
				this.enter(client, this.find(message.room));
			}
			return;
		}
		if (!client.key) {
			throw new RoomError("hello", "连接尚未就绪");
		}
		if (message.t === "capacity") {
			client.send(this.capacity());
			return;
		}
		if (message.t === "stats") {
			client.send({ t: "stats", stats: this.store.stats(client.key) });
			return;
		}
		if (message.t === "leaderboard") {
			client.send({ t: "leaderboard", rows: this.store.leaderboard(client.key) });
			return;
		}
		if (message.t === "create") {
			const room = this.openRoom(client);
			room.checkProfile(client.key, message.profile, -1);
			this.rooms.set(room.code, room);
			if (client.ip) {
				this.creators.set(room.code, client.ip);
			}
			this.enter(client, room);
			room.join(client, message.profile);
			return;
		}
		if (message.t === "join") {
			const room = this.find(String(message.room ?? ""));
			this.enter(client, room);
			room.join(client, message.profile);
			return;
		}
		const room = client.room;
		if (!room) {
			throw new RoomError("no-room", "你还没有进入房间");
		}
		if (message.t === "rematch") {
			this.rematch(client, room, message.profile);
			return;
		}
		if (message.t === "review") {
			this.review(client, room).catch((error: unknown) =>
				client.send(
					error instanceof RoomError
						? { t: "error", code: error.code, message: error.message }
						: { t: "error", code: "internal", message: "服务器出错了，请稍后再试" }
				)
			);
			return;
		}
		if (message.t === "start" && this.maintenance) {
			throw new RoomError("maintenance", MAINTENANCE_TEXT);
		}
		room.handle(client, message);
		if (message.t === "close") {
			this.closeRoom(room, "房主关闭了房间", client);
			return;
		}
		if (message.t === "leave" && room.data.status === "playing" && room.abandoned) {
			room.close();
			this.closeRoom(room, "所有真人玩家都离开了，房间已关闭");
			return;
		}
		if (message.t === "leave" || message.t === "removeSeat") {
			this.dropIfEmpty(room);
		}
	}

	private async review(client: Client, room: Room): Promise<void> {
		const state = room.data.state;
		const seat = room.seatOf(client.key);
		if (room.data.status !== "ended" || !state || !room.data.gameId) {
			throw new RoomError("review", "对局结束后才能复盘");
		}
		if (seat < 0) {
			throw new RoomError("review", "只有参加这局的玩家才能复盘");
		}
		const key = `${room.data.gameId}:${seat}`;
		const cached = this.reviews.get(key);
		if (cached) {
			cached.forEach((item, i) => client.send({ t: "review", item, done: i + 1, total: cached.length }));
			client.send({ t: "reviewDone" });
			return;
		}
		if (client.reviewing) {
			throw new RoomError("review", "上一次复盘还没结束，请稍等片刻再打开");
		}
		if (!this.ai.review) {
			throw new RoomError("review", "这台服务器不支持复盘");
		}
		if (this.activeReviews >= MAX_REVIEWS) {
			if (this.reviewQueue.length >= MAX_REVIEW_QUEUE) {
				throw new RoomError("review-busy", "系统正在处理很多复盘请求，请过几分钟再试");
			}
			client.reviewing = true;
			await new Promise<void>((start) => {
				this.reviewQueue.push({ client, start });
				client.send({ t: "reviewQueued", ahead: this.reviewQueue.length });
			});
			if (client.gone) {
				client.reviewing = false;
				this.nextReview();
				return;
			}
		}
		const targets: { at: number; logIndex: number; move: Move }[] = [];
		let applied = 0;
		state.log.forEach((entry, logIndex) => {
			if (entry.type !== "move") {
				return;
			}
			if (entry.player === seat && entry.move.action !== "noble") {
				targets.push({ at: applied, logIndex, move: entry.move });
			}
			applied++;
		});
		client.reviewing = true;
		this.activeReviews++;
		const items: ReviewEntry[] = [];
		try {
			for (const target of targets) {
				if (client.gone) {
					return;
				}
				const analysis = await this.ai.review(replay(state, { to: target.at }), seat, REVIEW_SIMULATIONS);
				const mine = analysis.moves.find((advice) => sameMove(advice.move, target.move)) ?? null;
				const item: ReviewEntry = { ...target, mine, best: analysis.moves[0] ?? null };
				items.push(item);
				client.send({ t: "review", item, done: items.length, total: targets.length });
			}
			client.send({ t: "reviewDone" });
			this.reviews.set(key, items);
			if (this.reviews.size > REVIEW_CACHE) {
				this.reviews.delete(this.reviews.keys().next().value!);
			}
		} catch (error) {
			console.error("[lobby] review failed", error);
			client.send({ t: "error", code: "review-failed", message: "复盘分析失败了，请稍后再试" });
		} finally {
			client.reviewing = false;
			this.activeReviews--;
			this.nextReview();
		}
	}

	// A review slot is free: start the first waiting review that still has its player, and tell
	// the rest how many are now ahead of them.
	private nextReview(): void {
		while (this.activeReviews < MAX_REVIEWS && this.reviewQueue.length > 0) {
			const next = this.reviewQueue.shift()!;
			if (next.client.gone) {
				next.client.reviewing = false;
				continue;
			}
			next.start();
			break;
		}
		this.reviewQueue.forEach((waiting, i) => waiting.client.send({ t: "reviewQueued", ahead: i + 1 }));
	}

	// Checks the room limits, then makes an empty room created by this client.
	private openRoom(client: Client): Room {
		if (this.maintenance) {
			throw new RoomError("maintenance", MAINTENANCE_TEXT);
		}
		if (this.rooms.size >= MAX_ROOMS) {
			throw new RoomError("busy", "服务器房间已满，请稍后再试");
		}
		if (client.ip && [...this.creators.values()].filter((ip) => ip === client.ip).length >= ROOMS_PER_IP) {
			throw new RoomError("rate", `同一网络最多同时开 ${ROOMS_PER_IP} 个房间，请先关闭不用的房间`);
		}
		if (client.mayCreateRoom && !client.mayCreateRoom()) {
			throw new RoomError("rate", "创建房间太频繁了，请过几分钟再试");
		}
		return Room.create(this.newCode(), this.deps);
	}

	// "Play again": the first player to ask opens a new room with the old AI seats and settings
	// and becomes its host; everyone else who asks joins that room. Humans are never moved
	// without asking: each one presses the button.
	private rematch(client: Client, old: Room, profile: Profile): void {
		if (old.data.status !== "ended") {
			throw new RoomError("rematch", "对局结束后才能再来一局");
		}
		const seat = old.seatOf(client.key);
		if (seat < 0) {
			throw new RoomError("rematch", "只有参加这局的玩家才能发起再来一局");
		}
		const existing = old.data.rematch ? this.rooms.get(old.data.rematch) : undefined;
		if (existing) {
			if (existing.seatOf(client.key) < 0 && existing.data.status !== "waiting") {
				throw new RoomError("rematch", "新的一局已经开始了");
			}
			const free = this.freeAvatar(existing, profile.avatar);
			this.enter(client, existing);
			existing.join(client, { ...profile, avatar: free });
			return;
		}
		const room = this.openRoom(client);
		room.checkProfile(client.key, profile, -1);
		room.data.settings = { ...old.data.settings };
		this.rooms.set(room.code, room);
		if (client.ip) {
			this.creators.set(room.code, client.ip);
		}
		this.enter(client, room);
		room.join(client, profile);
		// The old table's humans keep their avatars: bots avoid them.
		const humanAvatars = new Set(old.data.seats.filter((s) => s.kind === "human").map((s) => s.avatar));
		for (const bot of old.data.seats.filter((s) => s.kind === "ai")) {
			room.handle(client, { t: "addBot", level: bot.level ?? "strong" });
			const added = room.data.seats[room.data.seats.length - 1]!;
			if (humanAvatars.has(added.avatar)) {
				const taken = new Set([...room.data.seats.map((s) => s.avatar), ...humanAvatars]);
				const free = Array.from({ length: AVATAR_COUNT }, (_, i) => i).find((i) => !taken.has(i));
				if (free !== undefined) {
					added.avatar = free;
				}
			}
		}
		old.setRematch(room.code);
	}

	// The wanted avatar, or the first one nobody in the room uses.
	private freeAvatar(room: Room, wanted: number): number {
		const taken = new Set(room.data.seats.map((s) => s.avatar));
		if (!taken.has(wanted)) {
			return wanted;
		}
		return Array.from({ length: AVATAR_COUNT }, (_, i) => i).find((i) => !taken.has(i)) ?? wanted;
	}

	private find(code: string): Room {
		const room = this.rooms.get(code.trim().toUpperCase());
		if (!room) {
			throw new RoomError("room-not-found", "房间不存在或已经关闭");
		}
		return room;
	}

	private enter(client: Client, room: Room): void {
		if (room.isKicked(client.key)) {
			throw new RoomError("kicked", "你已被管理员请出这个房间");
		}
		if (client.room !== room) {
			client.room?.detach(client);
			client.room = room;
		}
		room.attach(client);
	}

	private dropIfEmpty(room: Room): void {
		if (room.data.status === "waiting" && room.empty) {
			for (const client of room.connections) {
				client.send({ t: "error", code: "room-closed", message: "房间里没有真人玩家了，房间已关闭" });
			}
			this.remove(room);
		}
	}

	private closeRoom(room: Room, reason: string, except?: Client): void {
		for (const client of room.connections) {
			if (client !== except) {
				client.send({ t: "error", code: "room-closed", message: reason });
			}
			(client as Client).room = null;
		}
		this.remove(room);
	}

	private remove(room: Room): void {
		room.dispose();
		this.rooms.delete(room.code);
		this.creators.delete(room.code);
		this.store.deleteRoom(room.code);
	}

	// ---- Administrator (reached only from the admin page on this computer, see admin.ts) ----

	adminSnapshot(): AdminSnapshot {
		const ipsOf = (room: Room, key: string) => [
			...new Set(
				[...room.connections].filter((c) => c.key === key).map((c) => (c as Client).ip ?? "?")
			),
		];
		const rooms = [...this.rooms.values()].map((room) => {
			const d = room.data;
			const seatKeys = new Set(d.seats.map((s) => s.key));
			const spectators = new Map<string, string[]>();
			for (const c of room.connections) {
				if (!seatKeys.has(c.key)) {
					spectators.set(c.key, ipsOf(room, c.key));
				}
			}
			return {
				code: d.code,
				status: d.status,
				createdAt: d.createdAt,
				startedAt: d.startedAt,
				updatedAt: d.updatedAt,
				moves: d.moveBy.length,
				current: room.current,
				host: d.host,
				creator: this.creators.get(d.code) ?? null,
				settings: d.settings,
				kicked: d.kicked?.length ?? 0,
				seats: d.seats.map((s) => ({
					kind: s.kind,
					nickname: s.nickname,
					avatar: s.avatar,
					level: s.level ?? null,
					key: s.key,
					ips: s.key ? ipsOf(room, s.key) : [],
					takeover: s.takeover,
					kicked: s.key ? room.isKicked(s.key) : false,
				})),
				spectators: [...spectators].map(([key, ips]) => ({ key, ips })),
			};
		});
		return {
			now: Date.now(),
			connections: this.clients.size,
			inLobby: [...this.clients].filter((c) => !c.room).length,
			maxRooms: MAX_ROOMS,
			maintenance: this.maintenance,
			announcement: this.announcement,
			reviews: { running: this.activeReviews, waiting: this.reviewQueue.length },
			rooms,
		};
	}

	adminKick(code: string, key: string): string {
		const room = this.rooms.get(code);
		if (!room) {
			throw new RoomError("room-not-found", "房间不存在或已经关闭");
		}
		if (!key || (room.seatOf(key) < 0 && ![...room.connections].some((c) => c.key === key))) {
			throw new RoomError("seat", "这个人已经不在房间里了");
		}
		const name = room.data.seats[room.seatOf(key)]?.nickname ?? "旁观者";
		for (const client of room.kick(key) as Client[]) {
			client.room = null;
			client.send({ t: "error", code: "kicked", message: "你已被管理员请出房间" });
		}
		if (room.data.status === "playing" && room.abandoned) {
			room.close();
			this.closeRoom(room, "所有真人玩家都离开了，房间已关闭");
		} else {
			this.dropIfEmpty(room);
		}
		return name;
	}

	adminClose(code: string): void {
		const room = this.rooms.get(code);
		if (!room) {
			throw new RoomError("room-not-found", "房间不存在或已经关闭");
		}
		room.close();
		this.closeRoom(room, "管理员关闭了这个房间");
	}

	setMaintenance(on: boolean): void {
		this.maintenance = on;
		this.broadcast(this.capacity());
	}

	announce(message: string | null): void {
		this.announcement = message;
		this.broadcast({ t: "announce", message });
	}

	private broadcast(message: ServerMessage): void {
		for (const client of this.clients) {
			client.send(message);
		}
	}

	private newCode(): string {
		for (;;) {
			const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
			if (!this.rooms.has(code)) {
				return code;
			}
		}
	}

	// Ended games are already exported for training and leave after an hour without visitors;
	// rooms that never started a game close 15 minutes after they were opened.
	sweep(now = Date.now()): void {
		for (const room of [...this.rooms.values()]) {
			if (room.data.status === "waiting" && now - room.data.createdAt > WAITING_TTL_MS) {
				console.log(`[lobby] closed room ${room.code}: no game started within ${WAITING_TTL_MS / 60_000} minutes`);
				this.closeRoom(room, `房间开了 ${WAITING_TTL_MS / 60_000} 分钟还没开始对局，已自动关闭，可以重新开一个`);
				continue;
			}
			if (room.data.status === "ended" && room.connections.size === 0 && now - room.data.updatedAt > ENDED_TTL_MS) {
				this.remove(room);
			}
		}
	}

	dispose(): void {
		for (const room of this.rooms.values()) {
			room.dispose();
		}
	}
}

const MAINTENANCE_TEXT = "服务器即将维护，暂时不能开新房间或开始新对局，请稍后再来";

export interface AdminSnapshot {
	now: number;
	connections: number;
	inLobby: number;
	maxRooms: number;
	maintenance: boolean;
	announcement: string | null;
	reviews: { running: number; waiting: number };
	rooms: {
		code: string;
		status: string;
		createdAt: number;
		startedAt: number | null;
		updatedAt: number;
		moves: number;
		current: number | null;
		host: number;
		creator: string | null;
		settings: { timer: string; coach: boolean };
		kicked: number;
		seats: {
			kind: "human" | "ai";
			nickname: string;
			avatar: number;
			level: string | null;
			key: string | null;
			ips: string[];
			takeover: boolean;
			kicked: boolean;
		}[];
		spectators: { key: string; ips: string[] }[];
	}[];
}

function sameMove(a: Move, b: Move): boolean {
	const { returns: _a, ...baseA } = a as Move & { returns?: unknown };
	const { returns: _b, ...baseB } = b as Move & { returns?: unknown };
	if (baseA.action === "take" && baseB.action === "take") {
		return [...baseA.gems].sort().join() === [...baseB.gems].sort().join();
	}
	return JSON.stringify(baseA) === JSON.stringify(baseB);
}
