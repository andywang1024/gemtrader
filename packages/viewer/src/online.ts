import type { AiLevel, GameState, PositionAnalysis } from "gemtrader-engine";
import { nicknameProblem, normalizeNickname, NICKNAME_MAX } from "../../server/src/names";
import { AI_FAIR_NOTE, FOUR_PLAYER_NOTE, RATED_PLAYERS, unratedReason } from "../../server/src/rules";
import {
	AVATAR_COUNT,
	MAX_SEATS,
	MIN_SEATS,
	type ClientMessage,
	type LeaderRow,
	type PlayerStats,
	type Profile,
	type RoomView,
	type ServerMessage,
	type TimerMode,
} from "../../server/src/protocol";
import { confirmDialog } from "./confirm";
import { showRules } from "./dev-welcome";
import { ANIM_LABEL, animMode, nextAnimMode, setAnimMode } from "./lib/anim";
import { avatarArt } from "./lib/art";
import { enableSound, setSoundOn, soundOn } from "./lib/sound";
import { describeLog } from "./lib/zh";
import { ONLINE_STYLE } from "./online-style";
import { showReview, type ReviewEvent, type ReviewSource } from "./review";
import { launch } from "./viewer";

// Online-play client: connects to packages/server over a WebSocket, runs the name / avatar /
// user-agreement form, the waiting room, and then feeds the server's per-seat states to the
// same viewer the BGS and offline builds use.

const TOKEN_KEY = "gemtrader.online.token";
const PROFILE_KEY = "gemtrader.online.profile";
const AGREED_KEY = "gemtrader.online.agreed";
const LEVELS: { level: AiLevel; label: string }[] = [
	{ level: "weak", label: "弱" },
	{ level: "medium", label: "中" },
	{ level: "hard", label: "强" },
	{ level: "strong", label: "大师" },
];
const TIMERS: { mode: TimerMode; label: string; sub: string }[] = [
	{ mode: "none", label: "不限时", sub: "不计时，慢慢想" },
	{ mode: "strict", label: "强制计时", sub: "每回合 60 秒，超时由大师 AI 代走一步" },
	{ mode: "soft", label: "不强制计时", sub: "显示 60 秒倒计时，超时只提醒，不代走" },
];

interface Agreement {
	version: string;
	title: string;
	text: string;
}

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// the token then lasts only for this page; reconnecting still works until reload
	}
}

function deviceToken(): string {
	const saved = read(TOKEN_KEY);
	if (saved && saved.length >= 16) {
		return saved;
	}
	const token = crypto.randomUUID() + crypto.randomUUID().slice(0, 8);
	write(TOKEN_KEY, token);
	return token;
}

function savedProfile(): { nickname: string; avatar: number | null } {
	try {
		const p = JSON.parse(read(PROFILE_KEY) ?? "") as { nickname?: unknown; avatar?: unknown };
		const avatar = Number.isInteger(p.avatar) && (p.avatar as number) < AVATAR_COUNT ? (p.avatar as number) : null;
		return { nickname: typeof p.nickname === "string" ? p.nickname : "", avatar };
	} catch {
		return { nickname: "", avatar: null };
	}
}

function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Partial<Record<string, string>> = {},
	...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [name, value] of Object.entries(props)) {
		if (value !== undefined) {
			el.setAttribute(name, value);
		}
	}
	for (const child of children) {
		if (child !== null && child !== false) {
			el.append(child);
		}
	}
	return el;
}

function button(label: string, onClick: () => void, className = ""): HTMLButtonElement {
	const b = h("button", { type: "button", class: className }, label);
	b.addEventListener("click", onClick);
	return b;
}

function avatarImg(avatar: number, className = "ol-avatar"): HTMLImageElement {
	return h("img", { class: className, src: avatarArt(avatar), alt: "" });
}

const root = document.querySelector<HTMLElement>("#online")!;
const style = document.createElement("style");
style.textContent = ONLINE_STYLE;
document.head.appendChild(style);
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
document.documentElement.classList.toggle("dark", systemDark.matches);

const token = deviceToken();
let agreement: Agreement | null = null;
let socket: WebSocket | null = null;
let connected = false;
let retry = 0;
let room: RoomView | null = null;
let clockOffset = 0;
let roomCode = (new URLSearchParams(location.search).get("room") ?? "").trim().toUpperCase();
let notice = "";
let editingProfile = false;
let game: { emitter: ReturnType<typeof launch>; bar: HTMLElement } | null = null;
let lastState: GameState | null = null;
let lastCoach: PositionAnalysis | null = null;
let seenLog = -1;
let replaying = false;
// Rooms open on the server and the most it allows (shown in the lobby).
let capacity: { rooms: number; max: number; maintenance: boolean } | null = null;
// The open review dialog, fed by the server's "review" messages.
let reviewListener: ((event: ReviewEvent) => void) | null = null;
const serverReview: ReviewSource = (emit) => {
	reviewListener = emit;
	send({ t: "review" });
	return () => {
		if (reviewListener === emit) {
			reviewListener = null;
		}
	};
};
window.setInterval(() => {
	if (!room && document.visibilityState === "visible") {
		send({ t: "capacity" });
	}
}, 30_000);
const BASE_TITLE = document.title;
enableSound();

function send(message: ClientMessage): void {
	if (socket?.readyState === WebSocket.OPEN) {
		socket.send(JSON.stringify(message));
	}
}

function connect(): void {
	const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
	const ws = new WebSocket(url);
	socket = ws;
	ws.addEventListener("open", () => {
		connected = true;
		retry = 0;
		send({ t: "hello", token, ...(roomCode ? { room: roomCode } : {}) });
		render();
	});
	ws.addEventListener("message", (event) => {
		try {
			receive(JSON.parse(String(event.data)) as ServerMessage);
		} catch (error) {
			console.error("[online] bad message", error);
		}
	});
	ws.addEventListener("close", () => {
		if (socket !== ws) {
			return;
		}
		connected = false;
		render();
		const delay = Math.min(10_000, 1000 * 2 ** retry++);
		window.setTimeout(connect, delay);
	});
}

function receive(message: ServerMessage): void {
	switch (message.t) {
		case "welcome":
			if (!roomCode) {
				render();
			}
			return;
		case "room": {
			// Moved to another room from inside a game (play again): reload into it, so the board,
			// bar and clocks of the old game are rebuilt cleanly.
			if (game && message.room.code !== roomCode) {
				location.href = `${location.pathname}?room=${message.room.code}`;
				return;
			}
			const wasSeated = room !== null && room.you >= 0;
			room = message.room;
			clockOffset = room.serverNow - Date.now();
			if (room.code !== roomCode) {
				roomCode = room.code;
				history.replaceState(null, "", `?room=${roomCode}`);
			}
			if (room.you >= 0) {
				editingProfile = editingProfile && room.status === "waiting";
				if (!wasSeated) {
					notice = "";
				}
			} else if (wasSeated && room.status === "waiting") {
				notice = "你已离开座位";
			}
			render();
			return;
		}
		case "state":
			lastState = message.state;
			pushState();
			return;
		case "coach":
			lastCoach = message.analysis;
			game?.emitter.emit("coach" as never, lastCoach as never);
			return;
		case "stats":
			showStats(message.stats);
			return;
		case "leaderboard":
			showLeaderboard(message.rows);
			return;
		case "capacity":
			capacity = { rooms: message.rooms, max: message.max, maintenance: message.maintenance ?? false };
			if (!room) {
				render();
			}
			return;
		case "announce":
			showAnnouncement(message.message);
			return;
		case "review":
			reviewListener?.({ kind: "item", item: message.item, done: message.done, total: message.total });
			return;
		case "reviewQueued":
			reviewListener?.({ kind: "waiting", ahead: message.ahead });
			return;
		case "reviewDone":
			reviewListener?.({ kind: "done" });
			return;
		case "error":
			if (reviewListener && message.code.startsWith("review")) {
				reviewListener({ kind: "error", message: message.message });
				return;
			}
			if ((message.code === "room-closed" || message.code === "kicked") && game) {
				goHome(message.message);
				return;
			}
			if (message.code === "room-not-found" || message.code === "room-closed" || message.code === "kicked") {
				roomCode = "";
				room = null;
				history.replaceState(null, "", location.pathname);
			}
			if (message.code === "agreement") {
				write(AGREED_KEY, "");
			}
			if (game) {
				toast(message.message);
			}
			notice = message.message;
			render();
			return;
	}
}

function render(): void {
	if (room && room.status !== "waiting" && !editingProfile) {
		root.replaceChildren();
		showGame();
		updateBar();
		return;
	}
	if (!agreement) {
		root.replaceChildren(card(h("p", { class: "ol-dim" }, "正在载入…")));
		return;
	}
	if (!connected) {
		root.replaceChildren(card(h("p", { class: "ol-dim" }, "正在连接服务器…"), noticeLine()));
		return;
	}
	if (room && room.you >= 0 && !editingProfile) {
		root.replaceChildren(waitingRoom(room));
		return;
	}
	root.replaceChildren(profileForm());
}

function card(...children: (Node | string | null | false)[]): HTMLElement {
	return h("div", { class: "ol-screen" }, h("div", { class: "ol-card" }, h("h1", {}, "中国有宝石"), ...children));
}

function noticeLine(): HTMLElement {
	return h("p", { class: "ol-notice", "aria-live": "polite" }, notice);
}

function profileForm(): HTMLElement {
	const editing = editingProfile && room !== null && room.you >= 0;
	const joining = !editing && room !== null;
	const others = room ? room.seats.filter((_, i) => i !== room!.you) : [];
	const takenAvatars = new Set(others.map((s) => s.avatar));
	const full = joining && (room!.status !== "waiting" || room!.seats.length >= MAX_SEATS);
	// Only creating a room needs a free slot; joining and editing never do.
	const serverFull =
		!joining && !editing && capacity !== null && (capacity.maintenance || capacity.rooms >= capacity.max);
	const saved = editing
		? { nickname: room!.seats[room!.you]!.nickname, avatar: room!.seats[room!.you]!.avatar }
		: savedProfile();
	let avatar = saved.avatar !== null && !takenAvatars.has(saved.avatar) ? saved.avatar : null;
	if (avatar === null) {
		const free = Array.from({ length: AVATAR_COUNT }, (_, i) => i).filter((i) => !takenAvatars.has(i));
		avatar = free[Math.floor(Math.random() * free.length)] ?? 0;
	}
	const alreadyAgreed = agreement !== null && read(AGREED_KEY) === agreement.version;

	const title = editing ? "修改昵称和头像" : joining ? `加入房间 ${room!.code}` : "创建联机房间";
	const name = h("input", {
		class: "ol-input",
		type: "text",
		maxlength: String(NICKNAME_MAX * 2),
		placeholder: "2–12 个字",
		autocomplete: "nickname",
		"aria-label": "昵称",
	});
	name.value = saved.nickname;
	const nameHint = h("span", { class: "ol-hint" });

	const grid = h("div", { class: "ol-avatars", role: "radiogroup", "aria-label": "头像" });
	const avatarButtons = Array.from({ length: AVATAR_COUNT }, (_, i) => {
		const b = h(
			"button",
			{ type: "button", class: "ol-avatar-pick", role: "radio", "aria-label": `头像 ${i + 1}` },
			avatarImg(i)
		);
		b.disabled = takenAvatars.has(i);
		if (b.disabled) {
			b.title = "已被房间里的其他人使用";
		}
		b.addEventListener("click", () => {
			avatar = i;
			update();
		});
		grid.append(b);
		return b;
	});

	const check = h("input", { type: "checkbox", id: "ol-agree" });
	check.checked = alreadyAgreed;
	const agreeLink = button(agreement ? agreement.title : "《用户协议》", () => showAgreement(), "ol-link");
	const agreeRow = h("div", { class: "ol-agree" }, check, h("label", { for: "ol-agree" }, "我已阅读并同意"), agreeLink);
	const agreeNote = h(
		"p",
		{ class: "ol-small" },
		"联机对局会被保存，用于训练和改进游戏 AI（训练数据不含昵称）。同意协议才能进入联机房间。"
	);

	const submit = button(
		editing ? "保存" : joining ? "进入房间" : "创建房间",
		() => {
			const profile: Profile = {
				nickname: normalizeNickname(name.value),
				avatar: avatar!,
				agreedVersion: agreement!.version,
			};
			write(PROFILE_KEY, JSON.stringify({ nickname: profile.nickname, avatar: profile.avatar }));
			write(AGREED_KEY, agreement!.version);
			notice = "";
			if (editing) {
				editingProfile = false;
				send({ t: "profile", profile });
			} else if (joining) {
				send({ t: "join", room: room!.code, profile });
			} else {
				send({ t: "create", profile });
			}
		},
		"ol-primary"
	);

	function update(): void {
		const problem = nicknameProblem(normalizeNickname(name.value));
		const dup = others.some((s) => s.nickname === normalizeNickname(name.value));
		nameHint.textContent = name.value.trim() === "" ? "" : (problem ?? (dup ? "房间里已经有人叫这个名字了" : ""));
		avatarButtons.forEach((b, i) => b.setAttribute("aria-checked", String(i === avatar)));
		submit.disabled = full || serverFull || problem !== null || dup || !check.checked || avatar === null;
	}
	name.addEventListener("input", update);
	check.addEventListener("change", update);
	update();

	const capacityLine =
		!joining && !editing && capacity
			? h(
					"p",
					{ class: serverFull ? "ol-notice" : "ol-small" },
					capacity.maintenance
						? "服务器即将维护，暂时不能新建房间，请稍后再来"
						: serverFull
						? `服务器房间已满（${capacity.rooms}/${capacity.max}），暂时不能新建房间，可以输入房间号加入朋友的房间`
						: `服务器可同时开 ${capacity.max} 个房间，现在已开 ${capacity.rooms} 个`
				)
			: null;

	const joinOther = h("form", { class: "ol-join-code" });
	if (!joining && !editing) {
		const codeInput = h("input", { class: "ol-input", placeholder: "房间号", maxlength: "8", "aria-label": "房间号" });
		joinOther.append(codeInput, h("button", { type: "submit" }, "加入"));
		joinOther.addEventListener("submit", (e) => {
			e.preventDefault();
			const code = codeInput.value.trim().toUpperCase();
			if (code) {
				roomCode = code;
				history.replaceState(null, "", `?room=${code}`);
				send({ t: "hello", token, room: code });
			}
		});
	}

	return card(
		h("p", { class: "ol-sub" }, title),
		full
			? h("p", { class: "ol-notice" }, room!.status === "waiting" ? "房间已满。" : "这个房间的对局已经开始了。")
			: null,
		h("label", { class: "ol-field" }, h("span", { class: "ol-label" }, "昵称"), name, nameHint),
		h("div", { class: "ol-field" }, h("span", { class: "ol-label" }, "头像"), grid),
		editing ? null : agreeRow,
		editing ? null : agreeNote,
		noticeLine(),
		capacityLine,
		submit,
		editing ? button("取消", () => ((editingProfile = false), render()), "ol-link") : null,
		!joining && !editing ? h("div", { class: "ol-or" }, "或者输入房间号加入朋友的房间") : null,
		!joining && !editing ? joinOther : null,
		joining ? button("不加入，自己开一个房间", () => leaveToHome(), "ol-link") : null,
		!joining && !editing
			? h(
					"div",
					{ class: "ol-row" },
					button("我的战绩", () => send({ t: "stats" }), "ol-link"),
					button("排行榜", () => send({ t: "leaderboard" }), "ol-link")
				)
			: null,
	);
}

const NOTICE_KEY = "gemtrader.online.notice";

// The game view cannot be unmounted cleanly, so going home is a fresh page load; the reason
// survives it in sessionStorage.
function goHome(reason = ""): void {
	try {
		sessionStorage.setItem(NOTICE_KEY, reason);
	} catch {
		// the notice is only a courtesy
	}
	location.href = location.pathname;
}

// Lets a just-sent message leave the socket before the page navigates away.
function flushThen(fn: () => void): void {
	const started = Date.now();
	const wait = () => {
		if ((socket?.bufferedAmount ?? 0) === 0 || Date.now() - started > 1000) {
			window.setTimeout(fn, 50);
		} else {
			window.setTimeout(wait, 20);
		}
	};
	wait();
}

async function leaveGame(): Promise<void> {
	if (!room) {
		goHome();
		return;
	}
	const isHost = room.you === room.host;
	const playing = room.status === "playing" && room.you >= 0;
	if (playing && isHost) {
		const ok = await confirmDialog("关闭房间？对局会立即结束，所有玩家都会回到主页。", {
			ok: "关闭房间",
			danger: true,
		});
		if (!ok) {
			return;
		}
		send({ t: "close" });
		flushThen(() => goHome("你关闭了房间"));
		return;
	}
	if (playing) {
		const ok = await confirmDialog("离开对局？你的座位会交给 AI 托管，对局继续进行。", { ok: "离开", danger: true });
		if (!ok) {
			return;
		}
		send({ t: "leave" });
		flushThen(() => goHome());
		return;
	}
	goHome();
}

function leaveToHome(): void {
	if (room && room.you >= 0 && room.status === "waiting") {
		send({ t: "leave" });
	}
	location.href = location.pathname;
}

function dialog(title: string, ...body: (Node | string)[]): void {
	const overlay = h("div", { class: "ol-overlay" });
	const close = () => overlay.remove();
	overlay.append(
		h(
			"div",
			{ class: "ol-dialog", role: "dialog", "aria-modal": "true", "aria-label": title },
			h("h2", {}, title),
			h("div", { class: "ol-dialog-body" }, ...body),
			button("关闭", close, "ol-primary")
		)
	);
	overlay.addEventListener("click", (e) => {
		if (e.target === overlay) {
			close();
		}
	});
	document.body.append(overlay);
}

function showStats(stats: PlayerStats): void {
	const rate = stats.games > 0 ? `${Math.round((stats.wins / stats.games) * 100)}%` : "—";
	const tiles = h(
		"div",
		{ class: "ol-tiles" },
		...[
			["排位分", String(stats.rating)],
			["对局", String(stats.games)],
			["第一名", String(stats.wins)],
			["胜率", rate],
		].map(([label, value]) => h("div", { class: "ol-tile" }, h("b", {}, value!), h("span", {}, label!)))
	);
	const rows =
		stats.recent.length === 0
			? h("p", { class: "ol-dim" }, "还没有下完的联机对局。")
			: h(
					"table",
					{ class: "ol-table" },
					h(
						"thead",
						{},
						h(
							"tr",
							{},
							h("th", {}, "日期"),
							h("th", {}, "人数"),
							h("th", {}, "名次"),
							h("th", {}, "分数"),
							h("th", {}, "排位")
						)
					),
					h(
						"tbody",
						{},
						...stats.recent.map((g) =>
							h(
								"tr",
								{},
								h("td", {}, new Date(g.endedAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })),
								h("td", {}, `${g.players} 人`),
								h("td", {}, `第 ${g.rank}`),
								h("td", {}, String(g.score)),
								h(
									"td",
									{ class: g.delta === null ? "ol-dim" : g.delta >= 0 ? "ol-up" : "ol-down" },
									g.delta === null ? "不计" : `${g.delta >= 0 ? "+" : ""}${g.delta}`
								)
							)
						)
					)
				);
	dialog(
		"我的战绩",
		tiles,
		h(
			"p",
			{ class: "ol-small" },
			`开局 1200 分。${FOUR_PLAYER_NOTE}桌上有 AI 时，AI 必须全是大师档（固定 2000 分，作为参照）才计分；开了军师、中途关闭或大半由 AI 托管的对局不计。`
		),
		rows
	);
}

function showLeaderboard(rows: LeaderRow[]): void {
	dialog(
		"排行榜",
		rows.length === 0
			? h("p", { class: "ol-dim" }, "还没有人上榜，下完一局计分的对局就能上榜。")
			: h(
					"table",
					{ class: "ol-table" },
					h(
						"thead",
						{},
						h("tr", {}, h("th", {}, "#"), h("th", {}, "玩家"), h("th", {}, "排位分"), h("th", {}, "对局"))
					),
					h(
						"tbody",
						{},
						...rows.map((r, i) =>
							h(
								"tr",
								{ class: r.you ? "ol-me" : "" },
								h("td", {}, String(i + 1)),
								h("td", {}, r.you ? `${r.nickname}（你）` : r.nickname),
								h("td", {}, String(r.rating)),
								h("td", {}, String(r.games))
							)
						)
					)
				)
	);
}

function showAgreement(): void {
	if (!agreement) {
		return;
	}
	const overlay = h("div", { class: "ol-overlay" });
	const close = () => overlay.remove();
	overlay.append(
		h(
			"div",
			{ class: "ol-dialog", role: "dialog", "aria-modal": "true", "aria-label": agreement.title },
			h("h2", {}, agreement.title),
			h("div", { class: "ol-agreement-text" }, agreement.text),
			button("我知道了", close, "ol-primary")
		)
	);
	overlay.addEventListener("click", (e) => {
		if (e.target === overlay) {
			close();
		}
	});
	document.body.append(overlay);
}

function waitingRoom(view: RoomView): HTMLElement {
	const isHost = view.you === view.host;
	const link = `${location.origin}${location.pathname}?room=${view.code}`;
	const share = button("复制邀请链接", () => {
		void navigator.clipboard?.writeText(link).then(
			() => (share.textContent = "已复制"),
			() => void confirmDialog("复制这个链接发给朋友：", { ok: "好的", cancel: null, extra: link })
		);
	});

	const seats = h("ol", { class: "ol-seats" });
	view.seats.forEach((seat, i) => {
		const tags: string[] = [];
		if (i === view.host) {
			tags.push("房主");
		}
		if (i === view.you) {
			tags.push("你");
		}
		if (seat.kind === "ai") {
			tags.push("AI");
		} else if (!seat.connected) {
			tags.push("离线");
		}
		const level =
			seat.kind === "ai"
				? h(
						"span",
						{ class: "ol-levels", role: "group", "aria-label": "AI 强度" },
						...LEVELS.map(({ level, label }) => {
							const b = button(label, () => send({ t: "setBot", seat: i, level }), "ol-level");
							b.setAttribute("aria-pressed", String(seat.level === level));
							b.disabled = !isHost;
							return b;
						})
					)
				: null;
		seats.append(
			h(
				"li",
				{ class: `ol-seat${seat.connected ? "" : " offline"}` },
				h("span", { class: "ol-order" }, String(i + 1)),
				avatarImg(seat.avatar),
				h("span", { class: "ol-seat-name" }, seat.nickname),
				h("span", { class: "ol-tags" }, tags.join(" · ")),
				level,
				isHost && i !== view.you ? button("移出", () => send({ t: "removeSeat", seat: i }), "ol-small-btn") : null
			)
		);
	});
	for (let i = view.seats.length; i < MAX_SEATS; i++) {
		seats.append(h("li", { class: "ol-seat empty" }, h("span", { class: "ol-order" }, String(i + 1)), "空位"));
	}

	const addBots =
		isHost && view.seats.length < MAX_SEATS
			? h(
					"div",
					{ class: "ol-add-bot" },
					h("span", {}, "加一个 AI："),
					...LEVELS.map(({ level, label }) => button(label, () => send({ t: "addBot", level })))
				)
			: null;

	const canStart = view.seats.length >= MIN_SEATS;
	const settings = settingsPanel(view, isHost);
	const unrated = unratedReason({
		players: view.seats.length,
		coach: view.coach,
		bots: view.seats.filter((s) => s.kind === "ai").map((s) => s.level ?? null),
	});
	const ladder = h(
		"p",
		{ class: unrated ? "ol-dim" : "ol-ladder" },
		unrated ? `本局不计入天梯：${unrated}` : "本局计入天梯"
	);
	const fairNote =
		addBots || view.seats.some((s) => s.kind === "ai") ? h("p", { class: "ol-small" }, AI_FAIR_NOTE) : null;
	const fewerNote =
		view.seats.length > 0 && view.seats.length < RATED_PLAYERS ? h("p", { class: "ol-small" }, FOUR_PLAYER_NOTE) : null;
	const start = isHost ? button("开始游戏", () => send({ t: "start" }), "ol-primary") : null;
	if (start) {
		start.disabled = !canStart;
	}

	return card(
		h("p", { class: "ol-sub" }, "房间号"),
		h("div", { class: "ol-code" }, view.code),
		h(
			"div",
			{ class: "ol-row" },
			share,
			isHost && view.seats.length > 1 ? button("随机座位", () => send({ t: "shuffle" })) : null,
			button("规则", () => showRules())
		),
		seats,
		addBots,
		fairNote,
		settings,
		ladder,
		fewerNote,
		h(
			"p",
			{ class: "ol-dim" },
			isHost
				? canStart
					? `${view.seats.length} 人已就座，可以开始。1 号位先手。`
					: `至少需要 ${MIN_SEATS} 人才能开始，把链接发给朋友或加一个 AI。`
				: "等待房主开始游戏…"
		),
		closingLine(view),
		noticeLine(),
		start,
		h(
			"div",
			{ class: "ol-row" },
			button("修改昵称/头像", () => ((editingProfile = true), render()), "ol-link"),
			button("离开房间", () => leaveToHome(), "ol-link")
		)
	);
}

// Rooms that never start a game are closed by the server; say how long this one has left.
function closingLine(view: RoomView): HTMLElement | null {
	if (view.closesAt === null) {
		return null;
	}
	const closesAt = view.closesAt;
	const line = h("p", { class: "ol-small" });
	const update = () => {
		const minutes = Math.ceil((closesAt - (Date.now() + clockOffset)) / 60_000);
		line.classList.toggle("ol-notice", minutes <= 3);
		line.textContent =
			minutes > 1
				? `房间开了太久不开始会自动关闭：还有约 ${minutes} 分钟`
				: "房间马上就要自动关闭了，请尽快开始游戏";
	};
	update();
	const timer = window.setInterval(() => (line.isConnected ? update() : window.clearInterval(timer)), 10_000);
	return line;
}

function choiceRow(
	label: string,
	sub: string,
	options: { label: string; pressed: boolean; onClick: () => void }[],
	enabled: boolean
): HTMLElement {
	const group = h("div", { class: "ol-choices", role: "group", "aria-label": label });
	for (const option of options) {
		const b = button(option.label, option.onClick);
		b.setAttribute("aria-pressed", String(option.pressed));
		b.disabled = !enabled;
		group.append(b);
	}
	return h(
		"div",
		{ class: `ol-setting${enabled ? "" : " locked"}` },
		h("span", { class: "ol-setting-text" }, h("b", {}, label), h("span", { class: "ol-tags" }, sub)),
		group
	);
}

function settingsPanel(view: RoomView, isHost: boolean): HTMLElement {
	const timer = TIMERS.find((t) => t.mode === view.timer) ?? TIMERS[1]!;
	const coachSub = view.coachAllowed
		? view.coach
			? "开局后显示胜率、推荐走法，并点评你的每一步"
			: "关闭：不给提示，自己思考"
		: "只有 1 名真人 + 3 个 AI 时才能开启";
	return h(
		"div",
		{ class: "ol-settings" },
		choiceRow(
			"回合计时",
			timer.sub,
			TIMERS.map((t) => ({
				label: t.label,
				pressed: t.mode === view.timer,
				onClick: () => send({ t: "settings", timer: t.mode }),
			})),
			isHost
		),
		choiceRow(
			"军师",
			coachSub,
			[
				{ label: "开启", pressed: view.coach, onClick: () => send({ t: "settings", coach: true }) },
				{ label: "关闭", pressed: !view.coach, onClick: () => send({ t: "settings", coach: false }) },
			],
			isHost && view.coachAllowed
		)
	);
}

function showGame(): void {
	if (game) {
		return;
	}
	const bar = h("div", { class: "ol-bar" });
	document.body.insertBefore(bar, document.querySelector("#app"));
	document.body.append(
		h("div", { class: "ol-timeout", "aria-live": "assertive" }, "时间到了，请尽快行动"),
		h("div", { class: "ol-toasts", "aria-live": "polite" })
	);
	const emitter = launch("#app");
	emitter.on("move", ((move: unknown) => send({ t: "move", move } as ClientMessage)) as never);
	emitter.on("fetchState", (() => send({ t: "fetchState" })) as never);
	game = { emitter, bar };
	window.scrollTo(0, 0);
	systemDark.addEventListener("change", (e) => emitter.emit("theme" as never, { dark: e.matches } as never));
	window.setInterval(updateClock, 250);
	pushState();
}

function pushState(): void {
	if (!game || !room || !lastState) {
		return;
	}
	game.emitter.emit("player" as never, { index: room.you >= 0 ? room.you : undefined } as never);
	game.emitter.emit("state" as never, lastState as never);
	game.emitter.emit("avatars" as never, room.seats.map((s) => avatarArt(s.avatar)) as never);
	game.emitter.emit("bots" as never, room.seats.map((s) => s.kind === "ai") as never);
	announce(lastState);
	if (lastCoach && lastCoach.moveCount === lastState.moveCount) {
		game.emitter.emit("coach" as never, lastCoach as never);
	}
	updateBar();
}

// What the others just did, as short toasts, and a chime / buzz / title when the turn comes back.
function announce(state: GameState): void {
	const view = room!;
	const fresh = seenLog >= 0 && state.log.length > seenLog ? state.log.slice(seenLog) : [];
	seenLog = state.log.length;
	const lines = describeLog(
		state,
		fresh.filter((e) => (e.type === "move" || e.type === "noble") && e.player !== view.you)
	);
	for (const line of lines.slice(-3)) {
		toast(line);
	}
	const mine = view.status === "playing" && state.current === view.you && !view.seats[view.you]?.takeover;
	document.title = mine ? `【轮到你了】${BASE_TITLE}` : BASE_TITLE;
	// While it is your turn the screen wears a pulsing gold frame; when the turn arrives, a large
	// "轮到你了" flashes in the middle (the chime and buzz come from the board animations).
	document.body.classList.toggle("ol-myturn", mine && !replaying);
	if (mine && !wasMyTurn && !replaying) {
		flashTurn();
	}
	wasMyTurn = mine;
}

let wasMyTurn = false;
function flashTurn(): void {
	document.querySelector(".ol-turn-flash")?.remove();
	const flash = h("div", { class: "ol-turn-flash", "aria-hidden": "true" }, "轮到你了");
	document.body.append(flash);
	window.setTimeout(() => flash.remove(), 1700);
}

// The administrator's notice: a banner at the top of every screen until withdrawn or closed.
let dismissedAnnouncement: string | null = null;
function showAnnouncement(text: string | null): void {
	document.querySelector(".ol-announce")?.remove();
	if (!text || text === dismissedAnnouncement) {
		return;
	}
	const close = h("button", { class: "ol-announce-close", "aria-label": "关闭公告" }, "×");
	const banner = h("div", { class: "ol-announce", role: "status" }, h("b", {}, "公告"), h("span", {}, text), close);
	close.addEventListener("click", () => {
		dismissedAnnouncement = text;
		banner.remove();
	});
	document.body.append(banner);
}

function toast(text: string): void {
	const box = document.querySelector(".ol-toasts");
	if (!box || replaying) {
		return;
	}
	const item = h("div", { class: "ol-toast" }, text);
	box.append(item);
	while (box.children.length > 3) {
		box.firstElementChild!.remove();
	}
	window.setTimeout(() => item.remove(), 4000);
}

function setReplay(on: boolean): void {
	replaying = on;
	document.body.classList.toggle("ol-myturn", !on && wasMyTurn);
	game?.emitter.emit((on ? "replay:start" : "replay:end") as never);
	updateBar();
}

function secondsLeft(): number | null {
	if (!room?.deadline) {
		return null;
	}
	return Math.max(0, Math.ceil((room.deadline - (Date.now() + clockOffset)) / 1000));
}

function updateClock(): void {
	const clock = game?.bar.querySelector<HTMLElement>(".ol-clock");
	const left = secondsLeft();
	// Only the "soft" clock ever reaches zero on screen: under "strict" the AI moves at zero.
	const overdue = room?.timer === "soft" && left === 0;
	if (clock) {
		clock.textContent = left === null ? "" : overdue ? "已超时" : `${left}s`;
		clock.classList.toggle("urgent", left !== null && left <= 10);
	}
	const mine = room !== null && lastState !== null && lastState.current === room.you && room.status === "playing";
	document.body.classList.toggle("ol-overdue", overdue && mine);
}

function updateBar(): void {
	if (!game || !room) {
		return;
	}
	const view = room;
	const state = lastState;
	const parts: (Node | string | null)[] = [
		h("span", { class: `ol-dot${connected ? " on" : ""}`, title: connected ? "已连接" : "连接断开，正在重连…" }),
		h("span", { class: "ol-room" }, `房间 ${view.code}`),
	];
	if (!connected) {
		parts.push(h("span", { class: "ol-warn" }, "连接断开，正在重连…"));
	} else if (view.status === "ended") {
		parts.push(h("span", {}, "对局结束"));
		const mine = view.seats[view.you];
		if (mine?.rating) {
			const d = mine.rating.delta;
			parts.push(
				h(
					"span",
					{ class: `ol-rating${d >= 0 ? " up" : " down"}` },
					`排位分 ${mine.rating.value}（${d >= 0 ? "+" : ""}${d}）`
				)
			);
		} else if (mine?.kind === "human") {
			parts.push(h("span", { class: "ol-dim" }, "本局不计排位"));
		}
		const me = view.seats[view.you];
		if (me?.kind === "human") {
			parts.push(
				button(
					view.rematch ? "加入再来一局" : "原班人马再来一局",
					() =>
						send({
							t: "rematch",
							profile: {
								nickname: me.nickname,
								avatar: me.avatar,
								agreedVersion: read(AGREED_KEY) ?? agreement?.version ?? "",
							},
						}),
					"ol-small-btn ol-rematch"
				)
			);
			if (view.rematch) {
				parts.push(h("span", { class: "ol-dim" }, "有玩家已开好新房间"));
			}
		}
		if (state?.seed) {
			parts.push(button(replaying ? "退出复盘" : "查看复盘", () => setReplay(!replaying), "ol-small-btn"));
			if (view.you >= 0) {
				parts.push(
					button(
						"AI 复盘",
						() =>
							showReview(
								state,
								view.you,
								(at) => {
									if (!replaying) {
										setReplay(true);
									}
									game?.emitter.emit("replay:to" as never, at as never);
								},
								serverReview
							),
						"ol-small-btn"
					)
				);
			}
		}
	} else if (state) {
		const current = view.seats[state.current];
		const mine = state.current === view.you;
		parts.push(
			h("span", { class: `ol-turn${mine ? " mine" : ""}` }, mine ? "轮到你了" : `等待 ${current?.nickname ?? ""} 行动`),
			h("span", { class: "ol-clock" }),
			h(
				"span",
				{ class: "ol-tags ol-timer-label", title: TIMERS.find((t) => t.mode === view.timer)?.sub ?? "" },
				TIMERS.find((t) => t.mode === view.timer)?.label ?? ""
			)
		);
	}
	if (view.you < 0) {
		parts.push(h("span", { class: "ol-dim" }, "观战中"));
	}
	if (view.spectators > 0) {
		parts.push(h("span", { class: "ol-dim" }, `${view.spectators} 人观战`));
	}
	const me = view.seats[view.you];
	if (me?.takeover && view.status === "playing") {
		parts.push(
			h("span", { class: "ol-warn" }, "AI 正在替你托管"),
			button("我回来了", () => send({ t: "resume" }), "ol-small-btn")
		);
	}
	const away = view.seats.filter((s, i) => s.kind === "human" && i !== view.you && (!s.connected || s.takeover));
	if (away.length > 0 && view.status === "playing") {
		parts.push(
			h(
				"span",
				{ class: "ol-dim" },
				away.map((s) => `${s.nickname}${s.connected ? "" : " 离线"}${s.takeover ? "（AI 托管）" : ""}`).join("、")
			)
		);
	}
	parts.push(
		h("span", { class: "ol-spacer" }),
		button(
			ANIM_LABEL[animMode()],
			() => {
				setAnimMode(nextAnimMode(animMode()));
				updateBar();
			},
			"ol-small-btn"
		),
		button(
			soundOn() ? "声音：开" : "声音：关",
			() => {
				setSoundOn(!soundOn());
				updateBar();
			},
			"ol-small-btn"
		),
		button("规则", () => showRules(), "ol-small-btn"),
		button(
			view.status !== "playing" || view.you < 0 ? "返回主页" : view.you === view.host ? "关闭房间" : "离开房间",
			() => void leaveGame(),
			"ol-small-btn"
		)
	);
	game.bar.replaceChildren(...parts.filter((p): p is Node | string => p !== null));
	// Moves made while disconnected would be lost, so the board is locked until the link is back.
	document.body.classList.toggle("ol-offline", !connected);
	updateClock();
}

try {
	notice = sessionStorage.getItem(NOTICE_KEY) ?? "";
	sessionStorage.removeItem(NOTICE_KEY);
} catch {
	notice = "";
}
render();
fetch("/api/agreement")
	.then((r) => r.json() as Promise<Agreement>)
	.then((a) => {
		agreement = a;
		render();
	})
	.catch(() => {
		notice = "无法载入用户协议，请刷新页面";
		render();
	});
connect();
