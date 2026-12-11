import type { AiLevel } from "gemtrader-engine";
import { AI_FAIR_NOTE, FOUR_PLAYER_NOTE_OFFLINE } from "../../server/src/rules";
import { coachEnabled, setCoachEnabled, showRules } from "./dev-welcome";

// Dev-harness start screen: pick how many humans (hot-seat, taking turns on this device), how
// many bots and how strong they play, then reload into the game with ?players=N&humans=H&ai=L
// (other query params such as coach or theme are kept).
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const LAST_KEY = "gemtrader.lobby";
const BOT_NAMES = ["墨客", "青衣", "玄机", "素问"];
const LEVELS: { level: AiLevel; label: string; sub: string }[] = [
	{ level: "weak", label: "弱", sub: "凭感觉出手，常走软着，适合新手" },
	{ level: "medium", label: "中", sub: "大方向对，偶尔失误，有一定挑战" },
	{ level: "hard", label: "强", sub: "很少失误，需要认真对付" },
	{ level: "strong", label: "大师", sub: "训练出的最强 AI，全力搜索" },
];

interface LobbyChoice {
	humans: number;
	bots: number;
	level: AiLevel;
}

function readLast(): LobbyChoice {
	try {
		const last = JSON.parse(localStorage.getItem(LAST_KEY) ?? "") as Partial<LobbyChoice>;
		if (Number.isInteger(last.humans) && Number.isInteger(last.bots)) {
			const level = LEVELS.some((l) => l.level === last.level) ? last.level! : "strong";
			return { humans: last.humans!, bots: last.bots!, level };
		}
	} catch {
		// nothing saved yet
	}
	return { humans: 1, bots: 3, level: "strong" };
}

// The coach is a training aid for one person against the bots, never a hint machine in a game
// between people.
export function coachAllowed({ humans, bots }: { humans: number; bots: number }): boolean {
	return humans === 1 && bots === 3;
}

export function showLobby(target: HTMLElement, dark: boolean): void {
	document.documentElement.classList.toggle("dark", dark);

	const style = document.createElement("style");
	style.textContent = `
		.lobby { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
		.lobby-card { background: var(--bg-panel); border: 1px solid var(--line); border-radius: 6px; padding: 28px 32px;
			max-width: 460px; width: 100%; text-align: center; box-shadow: inset 0 0 0 4px var(--bg-panel), inset 0 0 0 5px var(--frame), 0 10px 40px rgba(0, 0, 0, 0.12);
			display: flex; flex-direction: column; gap: 18px; }
		.lobby h1 { margin: 0; font-family: var(--font-display); font-weight: 400; font-size: 38px; letter-spacing: 0.2em; color: var(--vermilion); }
		.lobby-intro { margin: -12px 0 0; color: var(--text-dim); }
		.lobby-rows { display: flex; flex-direction: column; gap: 10px; }
		.lobby-row { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-radius: 4px;
			border: 1px solid var(--line); background: var(--bg-elevated); text-align: left; }
		.lobby-row-text { flex: 1 1 auto; display: flex; flex-direction: column; }
		.lobby-row-label { font-weight: 700; }
		.lobby-row-sub { font-size: 12px; color: var(--text-dim); }
		.lobby-step { width: 34px; height: 34px; padding: 0; font-size: 20px; line-height: 1; border-radius: 50%; }
		.lobby-step:disabled { opacity: 0.35; cursor: default; }
		.lobby-value { width: 28px; text-align: center; font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }
		.lobby-seats { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; min-height: 28px; }
		.lobby-seat { padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600;
			border: 1px solid var(--line); background: var(--bg-elevated); }
		.lobby-seat.human { border-color: var(--gold); color: var(--gold); }
		.lobby-status { font-size: 13px; color: var(--text-dim); min-height: 1.4em; }
		.lobby-status.warn { color: var(--vermilion); }
		.lobby-fair { margin: -8px 0 0; font-size: 12px; line-height: 1.5; color: var(--text-dim); text-align: left; }
		.lobby-level { flex-direction: column; align-items: stretch; gap: 8px; }
		.lobby-level:has(.lobby-levels button:disabled) { opacity: 0.5; }
		.lobby-levels { display: flex; gap: 6px; }
		.lobby-levels button { flex: 1 1 0; padding: 6px 0; font-size: 16px; font-weight: 700; }
		.lobby-levels button[aria-pressed="true"] { border-color: var(--gold); color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); }
		.lobby-start { padding: 10px 16px; font-size: 18px; border-color: var(--gold);
			box-shadow: 0 0 0 2px var(--gold-soft); }
		.lobby-start:disabled { opacity: 0.4; box-shadow: none; cursor: default; }
		.lobby-rules { align-self: center; background: none; border: none; padding: 0; color: var(--gold); text-decoration: underline; cursor: pointer; font-size: 14px; }
	`;
	document.head.appendChild(style);

	const lobby = document.createElement("div");
	lobby.className = "lobby";
	lobby.innerHTML = `
		<div class="lobby-card">
			<h1>中国有宝石</h1>
			<p class="lobby-intro">选择入座的玩家（${MIN_PLAYERS}–${MAX_PLAYERS} 人）。</p>
			<div class="lobby-rows"></div>
			<div class="lobby-seats" aria-label="行动顺序"></div>
			<div class="lobby-status" aria-live="polite"></div>
			<p class="lobby-fair">${AI_FAIR_NOTE}</p>
			<button type="button" class="lobby-start">开始游戏</button>
			<button type="button" class="lobby-rules">规则讲解</button>
			${import.meta.env.MODE === "standalone" ? "" : '<a class="lobby-rules" href="online.html">联机对战：和朋友一起玩</a>'}
		</div>
	`;
	const rows = lobby.querySelector<HTMLElement>(".lobby-rows")!;
	const seats = lobby.querySelector<HTMLElement>(".lobby-seats")!;
	const status = lobby.querySelector<HTMLElement>(".lobby-status")!;
	const start = lobby.querySelector<HTMLButtonElement>(".lobby-start")!;

	const counts = readLast();

	function stepper(key: "humans" | "bots", label: string, sub: string): () => void {
		const row = document.createElement("div");
		row.className = "lobby-row";
		row.innerHTML = `
			<span class="lobby-row-text"><span class="lobby-row-label">${label}</span><span class="lobby-row-sub">${sub}</span></span>
			<button type="button" class="lobby-step" aria-label="减少${label}">−</button>
			<span class="lobby-value"></span>
			<button type="button" class="lobby-step" aria-label="增加${label}">+</button>
		`;
		const [minus, plus] = row.querySelectorAll<HTMLButtonElement>(".lobby-step");
		const value = row.querySelector<HTMLElement>(".lobby-value")!;
		minus!.addEventListener("click", () => {
			counts[key] = Math.max(0, counts[key] - 1);
			render();
		});
		plus!.addEventListener("click", () => {
			counts[key] = Math.min(MAX_PLAYERS, counts[key] + 1);
			render();
		});
		rows.appendChild(row);
		return () => {
			value.textContent = String(counts[key]);
			minus!.disabled = counts[key] === 0;
			plus!.disabled = counts.humans + counts.bots >= MAX_PLAYERS;
		};
	}

	function levelPicker(): () => void {
		const row = document.createElement("div");
		row.className = "lobby-row lobby-level";
		row.innerHTML = `
			<span class="lobby-row-text"><span class="lobby-row-label">AI 强度</span><span class="lobby-row-sub"></span></span>
			<div class="lobby-levels" role="group" aria-label="AI 强度"></div>
		`;
		const sub = row.querySelector<HTMLElement>(".lobby-row-sub")!;
		const group = row.querySelector<HTMLElement>(".lobby-levels")!;
		const buttons = LEVELS.map(({ level, label }) => {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = label;
			button.addEventListener("click", () => {
				counts.level = level;
				render();
			});
			group.appendChild(button);
			return button;
		});
		rows.appendChild(row);
		return () => {
			LEVELS.forEach(({ level }, i) => {
				buttons[i]!.setAttribute("aria-pressed", String(counts.level === level));
				buttons[i]!.disabled = counts.bots === 0;
			});
			sub.textContent = counts.bots === 0 ? "没有 AI 玩家" : LEVELS.find((l) => l.level === counts.level)!.sub;
		};
	}

	let coach = coachEnabled();

	function coachPicker(): () => void {
		const row = document.createElement("div");
		row.className = "lobby-row lobby-level lobby-coach";
		row.innerHTML = `
			<span class="lobby-row-text"><span class="lobby-row-label">教练模式（军师）</span><span class="lobby-row-sub"></span></span>
			<div class="lobby-levels" role="group" aria-label="教练模式"></div>
		`;
		const sub = row.querySelector<HTMLElement>(".lobby-row-sub")!;
		const group = row.querySelector<HTMLElement>(".lobby-levels")!;
		const buttons = [true, false].map((on) => {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = on ? "开启" : "关闭";
			button.addEventListener("click", () => {
				coach = on;
				render();
			});
			group.appendChild(button);
			return button;
		});
		rows.appendChild(row);
		return () => {
			const allowed = coachAllowed(counts);
			buttons[0]!.setAttribute("aria-pressed", String(coach && allowed));
			buttons[1]!.setAttribute("aria-pressed", String(!coach || !allowed));
			buttons.forEach((b) => (b.disabled = !allowed));
			sub.textContent = !allowed
				? "只有 1 名真人 + 3 个 AI 时才能开启"
				: coach
					? "显示胜率、推荐走法，并点评你的每一步"
					: "不给提示，自己思考";
		};
	}

	const renderers = [
		stepper("humans", "真人玩家", "在这台设备上轮流操作"),
		stepper("bots", "AI 玩家", "所有 AI 使用同一强度"),
		levelPicker(),
		coachPicker(),
	];

	function render(): void {
		for (const update of renderers) {
			update();
		}
		const total = counts.humans + counts.bots;
		const names = [
			...Array.from({ length: counts.humans }, (_, i) => (counts.humans === 1 ? "你" : `玩家 ${i + 1}`)),
			...BOT_NAMES.slice(0, counts.bots),
		];
		seats.innerHTML = names
			.map((name, i) => `<span class="lobby-seat${i < counts.humans ? " human" : ""}">${i + 1}. ${name}</span>`)
			.join("");
		const valid = total >= MIN_PLAYERS && total <= MAX_PLAYERS;
		start.disabled = !valid;
		status.classList.toggle("warn", !valid);
		status.textContent = !valid
			? `还差 ${MIN_PLAYERS - total} 人：一局至少需要 ${MIN_PLAYERS} 名玩家。`
			: counts.humans === 0
				? `${total} 名 AI 对弈，你来观战。`
				: total < MAX_PLAYERS
					? `共 ${total} 名玩家，1 号位先手。${FOUR_PLAYER_NOTE_OFFLINE}`
					: `共 ${total} 名玩家，1 号位先手。`;
	}

	start.addEventListener("click", () => {
		try {
			localStorage.setItem(LAST_KEY, JSON.stringify(counts));
		} catch {
			// remembering the choice is only a convenience
		}
		setCoachEnabled(coach);
		const next = new URLSearchParams(window.location.search);
		next.delete("coach");
		next.set("players", String(counts.humans + counts.bots));
		next.set("humans", String(counts.humans));
		next.set("ai", counts.level);
		next.delete("seed");
		window.location.search = next.toString();
	});

	lobby.querySelector(".lobby-rules")!.addEventListener("click", () => showRules());

	render();
	target.appendChild(lobby);
}
