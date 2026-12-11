// The administrator's page, served only on the admin port (see admin.ts). Player nicknames
// are shown with textContent, never as HTML, so a crafted name cannot run code here.

export const ADMIN_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GemTrader 管理后台</title>
<style>
	:root { --bg:#f6f4ef; --card:#fff; --ink:#222; --dim:#777; --line:#e3ded3; --gold:#b8860b; --red:#c0392b; --green:#2e7d32; }
	@media (prefers-color-scheme: dark) { :root { --bg:#17181b; --card:#222428; --ink:#eee; --dim:#999; --line:#383a40; --gold:#e0b04a; --red:#ef6f61; --green:#6cc070; } }
	* { box-sizing: border-box; }
	body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 system-ui, "Microsoft YaHei", sans-serif; }
	main { max-width:1100px; margin:0 auto; padding:16px; }
	h1 { font-size:20px; margin:0 0 12px; }
	.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; margin-bottom:12px; }
	.stats { display:flex; flex-wrap:wrap; gap:8px 24px; }
	.stats b { font-size:18px; }
	.dim { color:var(--dim); }
	.row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
	button { font:inherit; padding:4px 12px; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--ink); cursor:pointer; }
	button:hover { border-color:var(--gold); }
	button.danger { color:var(--red); border-color:var(--red); }
	button.on { background:var(--gold); color:#fff; border-color:var(--gold); }
	textarea { width:100%; font:inherit; padding:6px; border-radius:6px; border:1px solid var(--line); background:var(--bg); color:var(--ink); resize:vertical; }
	.room-head { display:flex; flex-wrap:wrap; gap:6px 14px; align-items:baseline; margin-bottom:6px; }
	.code { font-size:18px; font-weight:700; letter-spacing:1px; }
	.tag { padding:1px 8px; border-radius:10px; font-size:12px; border:1px solid var(--line); }
	.tag.playing { color:var(--green); border-color:var(--green); }
	.tag.waiting { color:var(--gold); border-color:var(--gold); }
	table { width:100%; border-collapse:collapse; }
	td { padding:4px 6px; border-top:1px solid var(--line); vertical-align:middle; }
	td:last-child { text-align:right; }
	.turn { color:var(--gold); font-weight:700; }
	.err { color:var(--red); }
	.warn { background:rgba(184,134,11,.12); border-color:var(--gold); }
	.spacer { flex:1; }
</style>
</head>
<body>
<main>
	<h1>GemTrader 管理后台 <span class="dim" id="updated"></span></h1>
	<div id="error" class="card err" hidden></div>
	<div class="card stats" id="stats"></div>
	<div class="card" id="maintenance"></div>
	<div class="card">
		<div class="row" style="margin-bottom:6px"><b>全服公告</b><span class="dim" id="current-ann"></span></div>
		<textarea id="ann" rows="2" maxlength="200" placeholder="例如：服务器 5 分钟后维护，请尽快结束对局"></textarea>
		<div class="row" style="margin-top:6px"><button id="ann-send">发布给所有在线玩家</button><button id="ann-clear">撤下公告</button></div>
	</div>
	<div id="rooms"></div>
</main>
<script src="/admin.js"></script>
</body>
</html>`;

export const ADMIN_SCRIPT = `"use strict";
(() => {
	const KEY = "gemtrader-admin";
	if (location.hash.length > 1) {
		sessionStorage.setItem(KEY, location.hash.slice(1));
		history.replaceState(null, "", location.pathname);
	}
	const secret = sessionStorage.getItem(KEY) || "";
	const $ = (id) => document.getElementById(id);
	const LEVELS = { weak: "弱", medium: "中", hard: "强", strong: "大师" };
	const STATUS = { waiting: "等人中", playing: "对局中", ended: "已结束" };
	let busy = false;

	function el(tag, props, ...children) {
		const node = document.createElement(tag);
		for (const [k, v] of Object.entries(props || {})) {
			if (k === "onclick") node.addEventListener("click", v);
			else if (k === "class") node.className = v;
			else node.setAttribute(k, v);
		}
		for (const c of children) if (c !== null && c !== undefined) node.append(c instanceof Node ? c : String(c));
		return node;
	}
	function ago(ms) {
		const m = Math.round(ms / 60000);
		return m < 1 ? "刚刚" : m < 60 ? m + " 分钟前" : Math.floor(m / 60) + " 小时 " + (m % 60) + " 分前";
	}
	function showError(text) {
		$("error").hidden = !text;
		$("error").textContent = text || "";
	}
	async function call(path, body) {
		const init = { headers: { "x-admin-token": secret } };
		if (body) {
			init.method = "POST";
			init.headers["content-type"] = "application/json";
			init.body = JSON.stringify(body);
		}
		const res = await fetch(path, init);
		const data = await res.json().catch(() => ({ error: "服务器没有回应" }));
		if (!res.ok) throw new Error(data.error || "请求失败");
		return data;
	}
	async function act(path, body, question) {
		if (question && !confirm(question)) return;
		try {
			render(await call(path, body));
			showError("");
		} catch (e) {
			showError(e.message);
		}
	}

	function render(s) {
		$("updated").textContent = "· 更新于 " + new Date(s.now).toLocaleTimeString("zh-CN", { hour12: false });
		const playing = s.rooms.filter((r) => r.status === "playing").length;
		const humans = s.rooms.reduce((n, r) => n + r.seats.filter((x) => x.kind === "human" && !x.kicked).length, 0);
		$("stats").replaceChildren(
			el("span", {}, "在线连接 ", el("b", {}, s.connections)),
			el("span", {}, "大厅里 ", el("b", {}, s.inLobby)),
			el("span", {}, "房间 ", el("b", {}, s.rooms.length + " / " + s.maxRooms)),
			el("span", {}, "对局中 ", el("b", {}, playing)),
			el("span", {}, "房间里的真人 ", el("b", {}, humans)),
			el("span", {}, "复盘 ", el("b", {}, s.reviews.running + " 进行 / " + s.reviews.waiting + " 排队"))
		);
		const m = $("maintenance");
		m.className = "card" + (s.maintenance ? " warn" : "");
		m.replaceChildren(
			el("div", { class: "row" },
				el("b", {}, "维护模式：" + (s.maintenance ? "已打开" : "关闭")),
				el("span", { class: "dim" }, s.maintenance
					? (playing ? "不能开新房间、不能开始新对局；还有 " + playing + " 局在进行，打完就可以放心重启" : "现在没有进行中的对局，可以放心重启")
					: "打开后不能开新房间、不能开始新对局，正在打的对局可以打完"),
				el("span", { class: "spacer" }),
				el("button", { class: s.maintenance ? "on" : "", onclick: () => act("/api/maintenance", { on: !s.maintenance }) },
					s.maintenance ? "关闭维护模式" : "打开维护模式")
			)
		);
		$("current-ann").textContent = s.announcement ? "当前：" + s.announcement : "当前没有公告";

		const box = $("rooms");
		if (!s.rooms.length) {
			box.replaceChildren(el("div", { class: "card dim" }, "现在没有开着的房间"));
			return;
		}
		const order = { playing: 0, waiting: 1, ended: 2 };
		const rooms = [...s.rooms].sort((a, b) => order[a.status] - order[b.status] || b.updatedAt - a.updatedAt);
		box.replaceChildren(...rooms.map((r) => {
			const rows = r.seats.map((seat, i) => {
				const who = seat.kind === "ai"
					? "AI · " + (LEVELS[seat.level] || seat.level)
					: seat.kicked ? "已被踢出（AI 接管）"
					: seat.takeover ? "真人 · AI 托管中"
					: seat.ips.length ? "真人 · 在线" : "真人 · 掉线";
				const kick = seat.kind === "human" && seat.key && !seat.kicked
					? el("button", { class: "danger", onclick: () => act("/api/kick", { code: r.code, key: seat.key },
						"把「" + seat.nickname + "」踢出房间 " + r.code + "？" + (r.status === "playing" ? "\\n他的座位会交给 AI 接着打完。" : "") + "\\n他之后不能再进这个房间。") }, "踢出")
					: null;
				return el("tr", {},
					el("td", { class: r.current === i ? "turn" : "" }, (r.current === i ? "▶ " : "") + seat.nickname + (i === r.host && seat.kind === "human" ? "（房主）" : "")),
					el("td", { class: "dim" }, who),
					el("td", { class: "dim" }, seat.ips.join(", ")),
					el("td", { class: "dim" }, seat.key ? "设备 " + seat.key.slice(0, 8) : ""),
					el("td", {}, kick)
				);
			});
			const watchers = r.spectators.map((w) => el("tr", {},
				el("td", {}, "旁观者"),
				el("td", { class: "dim" }, "没有座位"),
				el("td", { class: "dim" }, w.ips.join(", ")),
				el("td", { class: "dim" }, "设备 " + w.key.slice(0, 8)),
				el("td", {}, el("button", { class: "danger", onclick: () => act("/api/kick", { code: r.code, key: w.key }, "把这个旁观者请出房间 " + r.code + "？") }, "踢出"))
			));
			const timer = { none: "不计时", strict: "严格计时", soft: "宽松计时" }[r.settings.timer] || r.settings.timer;
			return el("div", { class: "card" },
				el("div", { class: "room-head" },
					el("span", { class: "code" }, r.code),
					el("span", { class: "tag " + r.status }, STATUS[r.status] || r.status),
					r.status !== "waiting" ? el("span", { class: "dim" }, "第 " + r.moves + " 步") : null,
					el("span", { class: "dim" }, timer + (r.settings.coach ? " · 军师" : "")),
					el("span", { class: "dim" }, "开房 " + ago(s.now - r.createdAt) + (r.creator ? " · 来自 " + r.creator : "")),
					el("span", { class: "dim" }, "最后动静 " + ago(s.now - r.updatedAt)),
					el("span", { class: "spacer" }),
					el("button", { class: "danger", onclick: () => act("/api/close", { code: r.code },
						"关闭房间 " + r.code + "？房间里的人都会回到大厅。" + (r.status === "playing" ? "\\n正在进行的对局会中止（已下的部分会保存）。" : "")) }, "关闭房间")
				),
				el("table", {}, ...rows, ...watchers)
			);
		}));
	}

	$("ann-send").addEventListener("click", () => {
		const text = $("ann").value.trim();
		if (!text) return showError("公告内容是空的");
		act("/api/announce", { message: text }, "发布这条公告给所有在线玩家？\\n\\n" + text).then(() => ($("ann").value = ""));
	});
	$("ann-clear").addEventListener("click", () => act("/api/announce", { message: "" }));

	async function refresh() {
		if (busy || document.hidden) return;
		busy = true;
		try {
			render(await call("/api/state"));
			showError("");
		} catch (e) {
			showError(e.message === "Failed to fetch" ? "连不上游戏服务器，可能已经停止了" : e.message);
		} finally {
			busy = false;
		}
	}
	if (!secret) {
		showError("缺少管理暗号，请双击 ops 文件夹里的 admin-online.cmd 打开这个页面");
	} else {
		refresh();
		setInterval(refresh, 3000);
		document.addEventListener("visibilitychange", refresh);
	}
})();
`;
