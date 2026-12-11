import { replay, type GameState, type Move } from "gemtrader-engine";
import type { ReviewEntry } from "../../server/src/protocol";
import { describeLog } from "./lib/zh";

// The post-game review dialog shared by the offline and online pages: every move the player
// made, rated against the coach's choice, with a jump into the replay at that position.
// Where the analysis runs is up to the caller: the offline page runs the AI in a worker
// (review-local.ts), the online page asks the server, so no network weights reach the browser.

export type ReviewEvent =
	| { kind: "item"; item: ReviewEntry; done: number; total: number }
	| { kind: "done" }
	// The server is busy with other players' reviews; `ahead` are before this one in line.
	| { kind: "waiting"; ahead: number }
	| { kind: "error"; message: string };

// Starts the analysis and reports through `emit`; returns a function that stops it.
export type ReviewSource = (emit: (event: ReviewEvent) => void) => () => void;

interface Verdict {
	label: string;
	tone: "best" | "good" | "meh" | "bad" | "dim";
}

// Same thresholds as the in-game coach (Coach.svelte), on the drop in expected win share.
function verdict(item: ReviewEntry): Verdict {
	if (!item.best) {
		return { label: "未分析", tone: "dim" };
	}
	if (!item.mine) {
		return { label: "军师没考虑这步", tone: "bad" };
	}
	const loss = item.best.winRate - item.mine.winRate;
	if (loss <= 0.01) {
		return { label: "妙手", tone: "best" };
	}
	if (loss <= 0.03) {
		return { label: "好棋", tone: "good" };
	}
	if (loss <= 0.07) {
		return { label: "欠佳", tone: "meh" };
	}
	return { label: "失误", tone: "bad" };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

function say(position: GameState, player: number, move: Move): string {
	const line = describeLog(position, [{ type: "move", player, move }])[0] ?? "";
	const name = position.players[player]?.name ?? "";
	return line.startsWith(name) ? line.slice(name.length).trim() : line;
}

const STYLE = `
	.rv-overlay { position: fixed; inset: 0; z-index: 2100; background: rgba(0, 0, 0, 0.5); display: flex; align-items: center;
		justify-content: center; padding: 16px; }
	.rv-dialog { background: var(--bg-panel); color: var(--text); border: 1px solid var(--line); border-radius: 6px; width: 100%;
		max-width: 620px; max-height: 88vh; display: flex; flex-direction: column; box-sizing: border-box;
		box-shadow: inset 0 0 0 4px var(--bg-panel), inset 0 0 0 5px var(--frame), 0 20px 60px rgba(0, 0, 0, 0.35); }
	.rv-head { display: flex; align-items: center; gap: 10px; padding: 16px 20px 10px; }
	.rv-head h2 { margin: 0; font-size: 18px; flex: 1 1 auto; }
	.rv-progress { font-size: 13px; color: var(--text-dim); }
	.rv-summary { display: flex; gap: 8px; flex-wrap: wrap; padding: 0 20px 10px; }
	.rv-chip { padding: 2px 10px; border-radius: 999px; font-size: 13px; font-weight: 700; border: 1px solid var(--line); }
	.rv-list { list-style: none; margin: 0; padding: 0 12px 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
	.rv-row { display: grid; grid-template-columns: auto 1fr auto auto; gap: 4px 10px; align-items: center; padding: 8px 10px;
		border-radius: 4px; border: 1px solid var(--line); background: var(--bg-elevated); font-size: 14px; }
	.rv-turn { color: var(--text-dim); font-variant-numeric: tabular-nums; font-size: 12px; }
	.rv-mine { font-weight: 700; }
	.rv-best { grid-column: 2 / 5; color: var(--text-dim); font-size: 13px; }
	.rv-tag { font-weight: 800; font-size: 13px; white-space: nowrap; }
	.rv-best-t { color: #2e9e5b; } .rv-good-t { color: #3f7fc4; } .rv-meh-t { color: #b8861f; } .rv-bad-t { color: var(--vermilion); }
	.rv-dim-t { color: var(--text-dim); }
	.rv-jump { padding: 2px 8px; font-size: 12px; }
	.rv-foot { padding: 10px 20px 16px; display: flex; justify-content: flex-end; gap: 8px; }
	.rv-empty { padding: 16px 20px; color: var(--text-dim); }
`;

export function showReview(
	state: GameState,
	observer: number,
	onJump: (movesBefore: number) => void,
	source: ReviewSource
): void {
	if (!document.getElementById("rv-style")) {
		const style = document.createElement("style");
		style.id = "rv-style";
		style.textContent = STYLE;
		document.head.appendChild(style);
	}
	const overlay = document.createElement("div");
	overlay.className = "rv-overlay";
	overlay.innerHTML = `
		<div class="rv-dialog" role="dialog" aria-modal="true" aria-label="AI 复盘">
			<div class="rv-head"><h2></h2><span class="rv-progress" aria-live="polite">正在分析…</span></div>
			<div class="rv-summary"></div>
			<ol class="rv-list"></ol>
			<div class="rv-foot"><button type="button" class="rv-close">关闭</button></div>
		</div>`;
	overlay.querySelector("h2")!.textContent = `AI 复盘 · ${state.players[observer]?.name ?? ""}`;
	const progress = overlay.querySelector<HTMLElement>(".rv-progress")!;
	const summary = overlay.querySelector<HTMLElement>(".rv-summary")!;
	const list = overlay.querySelector<HTMLElement>(".rv-list")!;
	document.body.appendChild(overlay);

	let stop = () => {};
	const counts: Record<Verdict["tone"], number> = { best: 0, good: 0, meh: 0, bad: 0, dim: 0 };
	const close = () => {
		stop();
		overlay.remove();
		document.removeEventListener("keydown", onKey);
	};
	const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
	document.addEventListener("keydown", onKey);
	overlay.querySelector(".rv-close")!.addEventListener("click", close);
	overlay.addEventListener("click", (e) => e.target === overlay && close());

	function renderSummary(): void {
		const labels: [Verdict["tone"], string][] = [
			["best", "妙手"],
			["good", "好棋"],
			["meh", "欠佳"],
			["bad", "失误"],
		];
		summary.replaceChildren(
			...labels.map(([tone, label]) => {
				const chip = document.createElement("span");
				chip.className = `rv-chip rv-${tone}-t`;
				chip.textContent = `${label} ${counts[tone]}`;
				return chip;
			})
		);
	}
	renderSummary();

	stop = source((message) => {
		if (!overlay.isConnected) {
			return;
		}
		if (message.kind === "error") {
			progress.textContent = message.message;
			return;
		}
		if (message.kind === "waiting") {
			progress.textContent = `系统正在处理其他玩家的复盘请求，你前面还有 ${message.ahead} 位，请稍等一会儿…`;
			return;
		}
		if (message.kind === "done") {
			progress.textContent = list.children.length === 0 ? "" : "分析完成";
			if (list.children.length === 0) {
				list.outerHTML = `<p class="rv-empty">这局没有可以复盘的走法。</p>`;
			}
			return;
		}
		const { item, done, total } = message;
		const position = replay(state, { to: item.at });
		progress.textContent = `正在分析 ${done}/${total}`;
		const v = verdict(item);
		counts[v.tone]++;
		renderSummary();
		const row = document.createElement("li");
		row.className = "rv-row";
		const turn = document.createElement("span");
		turn.className = "rv-turn";
		turn.textContent = `第 ${item.at + 1} 手`;
		const mine = document.createElement("span");
		mine.className = "rv-mine";
		mine.textContent =
			say(position, observer, item.move) + (item.mine ? `（胜率 ${pct(item.mine.winRate)}）` : "");
		const tag = document.createElement("span");
		tag.className = `rv-tag rv-${v.tone}-t`;
		tag.textContent = v.label;
		const jump = document.createElement("button");
		jump.type = "button";
		jump.className = "rv-jump";
		jump.textContent = "看棋盘";
		jump.addEventListener("click", () => {
			close();
			onJump(item.at);
		});
		const jumpCell = document.createElement("span");
		jumpCell.append(jump);
		row.append(turn, mine, tag, jumpCell);
		if (item.best && v.tone !== "best") {
			const best = document.createElement("span");
			best.className = "rv-best";
			best.textContent = `军师会选：${say(position, observer, item.best.move)}（胜率 ${pct(item.best.winRate)}）`;
			row.append(best);
		}
		list.append(row);
	});
}
