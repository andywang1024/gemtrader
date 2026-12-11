import type { AiLevel } from "gemtrader-engine";
import { startDevBackend } from "./dev-backend";
import { confirmDialog } from "./confirm";
import { coachAllowed, showLobby } from "./dev-lobby";
import { coachEnabled, isFirstVisit, showRules, showWelcome } from "./dev-welcome";
import { ANIM_LABEL, animMode, nextAnimMode, setAnimMode } from "./lib/anim";
import { enableSound, setSoundOn, soundOn } from "./lib/sound";
import { showReview } from "./review";
import { localReview } from "./review-local";
import { launch } from "./viewer";

const params = new URLSearchParams(window.location.search);
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
let dark = params.get("theme") ? params.get("theme") === "dark" : systemDark.matches;

if (params.has("players")) {
	startGame();
} else {
	const lobby = () => showLobby(document.querySelector<HTMLElement>("#app")!, dark);
	if (isFirstVisit()) {
		document.documentElement.classList.toggle("dark", dark);
		showWelcome(lobby);
	} else {
		lobby();
	}
}

function startGame(): void {
	const players = Math.min(4, Math.max(2, Number(params.get("players") ?? 2)));
	const humans = Math.min(players, Math.max(0, Number(params.get("humans") ?? 1)));
	const seed = params.get("seed") ?? undefined;
	const aiParam = params.get("ai");
	const aiLevel: AiLevel = aiParam === "weak" || aiParam === "medium" || aiParam === "hard" ? aiParam : "strong";
	const hideReserved = params.get("hideReserved") === "1" || params.get("hideReserved") === "true";
	const auto = params.get("auto") === "1" || params.get("auto") === "true";
	const delayMs = params.get("delay") ? Number(params.get("delay")) : undefined;
	const coachParam = params.get("coach");
	const coach =
		coachAllowed({ humans, bots: players - humans }) &&
		(coachParam === null ? coachEnabled() : coachParam !== "0" && coachParam !== "false");

	enableSound();
	const emitter = launch("#app");
	startDevBackend(emitter as never, { players, humans, aiLevel, seed, hideReserved, auto, delayMs, coach });

	// Dev-harness theme control: default to the system theme, and add a small
	// toggle button that re-emits "theme" on the emitter exactly like the BGS shim
	// does, so the viewer's light/dark switch is exercised end to end.
	function applyTheme(): void {
		emitter.emit("theme" as never, { dark } as never);
		toggle.textContent = dark ? "浅色模式" : "深色模式";
	}

	const controls = document.createElement("div");
	controls.style.cssText =
		"position:fixed;bottom:calc(12px + env(safe-area-inset-bottom, 0px));right:12px;z-index:1000;display:flex;" +
		"flex-wrap:wrap;justify-content:flex-end;gap:8px;max-width:calc(100vw - 24px)";
	document.body.appendChild(controls);
	// The bar floats over the page, so keep that much room free at the bottom; otherwise on
	// a phone it covers the last panel (近期动态). It can wrap to two rows on narrow screens.
	new ResizeObserver(() => {
		document.body.style.paddingBottom = `calc(${controls.offsetHeight + 24}px + env(safe-area-inset-bottom, 0px))`;
	}).observe(controls);

	function controlButton(label: string, onClick: () => void): HTMLButtonElement {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = label;
		button.style.cssText =
			"padding:6px 12px;border-radius:8px;border:1px solid #888;background:#fff;color:#222;font:13px system-ui;cursor:pointer;opacity:0.85";
		button.addEventListener("click", onClick);
		controls.appendChild(button);
		return button;
	}

	// Back to the start screen (no players/seed), keeping the other query params.
	controlButton("新对局", async () => {
		const ended = document.querySelector(".banner") !== null;
		if (!ended && !(await confirmDialog("放弃当前对局，开始新的一局？", { ok: "开始新的一局", danger: true }))) {
			return;
		}
		const next = new URLSearchParams(window.location.search);
		next.delete("seed");
		next.delete("players");
		next.delete("humans");
		window.location.search = next.toString();
	});

	controlButton("规则", () => showRules());

	const animButton = controlButton(ANIM_LABEL[animMode()], () => {
		setAnimMode(nextAnimMode(animMode()));
		animButton.textContent = ANIM_LABEL[animMode()];
	});
	const soundButton = controlButton(soundOn() ? "声音：开" : "声音：关", () => {
		setSoundOn(!soundOn());
		soundButton.textContent = soundOn() ? "声音：开" : "声音：关";
	});

	// Post-game review of the (first) human seat, offered once the game is over.
	let finished: import("gemtrader-engine").GameState | null = null;
	const reviewButton = controlButton("AI 复盘", () => {
		if (finished) {
			showReview(finished, 0, (at) => {
				emitter.emit("replay:start" as never);
				emitter.emit("replay:to" as never, at as never);
				exitReplay.hidden = false;
			}, localReview(finished, 0));
		}
	});
	reviewButton.hidden = true;
	const exitReplay = controlButton("退出复盘", () => {
		emitter.emit("replay:end" as never);
		exitReplay.hidden = true;
	});
	exitReplay.hidden = true;
	if (humans > 0) {
		emitter.on(
			"state" as never,
			((state: import("gemtrader-engine").GameState) => {
				if (state.ended && state.seed) {
					finished = state;
					reviewButton.hidden = false;
				}
			}) as never
		);
	}

	const toggle = controlButton("", () => {
		dark = !dark;
		applyTheme();
	});

	applyTheme();
	systemDark.addEventListener("change", (e) => {
		dark = e.matches;
		applyTheme();
	});

	(window as unknown as { gemTraderDev?: unknown }).gemTraderDev = {
		emitter,
		replayStart: () => emitter.emit("replay:start" as never),
		replayTo: (to: number) => emitter.emit("replay:to" as never, to as never),
		replayEnd: () => emitter.emit("replay:end" as never),
		setTheme: (d: boolean) => {
			dark = d;
			applyTheme();
		},
	};

	console.log(`[gemtrader dev] ${humans} human(s) + ${players - humans} ${aiLevel} bot(s), seed=${seed ?? "random"}`);
}
