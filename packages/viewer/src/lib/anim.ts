import { tick } from "svelte";
import { cardById, nobleById, TOKEN_COLORS, type GameState, type LogEntry, type TokenColor } from "gemtrader-engine";
import { nobleArt } from "./art";
import * as sound from "./sound";

// The board always shows the latest state at once; this layer only replays what changed, as
// pieces flying over the board, one log entry after another. It never blocks input or touches
// the state, so network updates and animations cannot get in each other's way.

export type AnimMode = "on" | "fast" | "off";
const KEY = "gemtrader.anim";
// A burst this long (a reconnect, a replay jump) is shown as is rather than played back.
const MAX_ENTRIES = 6;
const MAX_BACKLOG = 3;

export function animMode(): AnimMode {
	try {
		const saved = localStorage.getItem(KEY);
		if (saved === "on" || saved === "fast" || saved === "off") {
			return saved;
		}
	} catch {
		// fall through to the default
	}
	return typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "off" : "on";
}

export function setAnimMode(mode: AnimMode): void {
	try {
		localStorage.setItem(KEY, mode);
	} catch {
		// per-browser convenience only
	}
}

export const ANIM_LABEL: Record<AnimMode, string> = { on: "动画：开", fast: "动画：快", off: "动画：关" };

export function nextAnimMode(mode: AnimMode): AnimMode {
	return mode === "on" ? "fast" : mode === "fast" ? "off" : "on";
}

interface Flight {
	ghost: HTMLElement;
	from: DOMRect;
	to: () => Element | null;
	delay: number;
	flip?: boolean;
	shrink?: number;
}

interface Step {
	flights: Flight[];
	sounds: () => void;
	// Runs when the pieces land: pulses, floating "+N", the noble close-up, banners.
	land: (speed: number) => void;
	// Extra time to wait after landing (overlays).
	hold: number;
}

const queue: Step[] = [];
let running = false;
let layer: HTMLElement | null = null;

function ensureLayer(): HTMLElement {
	if (layer?.isConnected) {
		return layer;
	}
	if (!document.getElementById("gt-anim-style")) {
		const style = document.createElement("style");
		style.id = "gt-anim-style";
		style.textContent = STYLE;
		document.head.appendChild(style);
	}
	layer = document.createElement("div");
	layer.className = "gt-anim-layer";
	document.body.appendChild(layer);
	return layer;
}

const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const seat = (i: number) => `.panel[data-seat="${i}"]`;
const bankChip = (color: TokenColor) => q(`.bank .chip.gem-${color}`);
const seatTarget = (i: number, color?: TokenColor) =>
	(color && q(`${seat(i)} .gem-col[data-color="${color}"]`)) || q(`${seat(i)} .head`) || q(seat(i));

function ghostOf(source: Element, rect: DOMRect, extraClass = ""): HTMLElement {
	const ghost = source.cloneNode(true) as HTMLElement;
	ghost.removeAttribute("role");
	ghost.removeAttribute("tabindex");
	ghost.removeAttribute("title");
	ghost.classList.add("gt-ghost");
	if (extraClass) {
		ghost.classList.add(extraClass);
	}
	Object.assign(ghost.style, {
		left: `${rect.left}px`,
		top: `${rect.top}px`,
		width: `${rect.width}px`,
		height: `${rect.height}px`,
	});
	return ghost;
}

function chipGhost(color: TokenColor, from: Element | null): { ghost: HTMLElement; rect: DOMRect } | null {
	const chip = bankChip(color);
	const anchor = from ?? chip;
	if (!chip || !anchor) {
		return null;
	}
	const size = chip.getBoundingClientRect();
	const at = anchor.getBoundingClientRect();
	const rect = new DOMRect(
		at.left + at.width / 2 - size.width / 2,
		at.top + at.height / 2 - size.height / 2,
		size.width,
		size.height
	);
	const ghost = ghostOf(chip, rect, "gt-chip");
	ghost.textContent = "";
	return { ghost, rect };
}

function pulse(el: Element | null, cls = "gt-pulse"): void {
	if (!el) {
		return;
	}
	el.classList.remove(cls);
	void (el as HTMLElement).offsetWidth;
	el.classList.add(cls);
	window.setTimeout(() => el.classList.remove(cls), 900);
}

function floatText(el: Element | null, text: string, cls = ""): void {
	if (!el) {
		return;
	}
	const rect = el.getBoundingClientRect();
	const label = document.createElement("div");
	label.className = `gt-float ${cls}`;
	label.textContent = text;
	label.style.left = `${rect.left + rect.width / 2}px`;
	label.style.top = `${rect.top}px`;
	ensureLayer().appendChild(label);
	window.setTimeout(() => label.remove(), 1400);
}

function showOverlay(html: HTMLElement, ms: number): void {
	const root = document.createElement("div");
	root.className = "gt-overlay";
	root.appendChild(html);
	root.style.setProperty("--gt-hold", `${ms}ms`);
	ensureLayer().appendChild(root);
	window.setTimeout(() => root.remove(), ms);
}

function tokenDelta(prev: GameState, next: GameState, player: number): Record<TokenColor, number> {
	const before = prev.players[player]!.tokens;
	const after = next.players[player]!.tokens;
	return Object.fromEntries(TOKEN_COLORS.map((c) => [c, after[c] - before[c]])) as Record<TokenColor, number>;
}

// Builds one step per log entry while the old board is still on screen (that is where the
// pieces start); the steps play once the new board has rendered.
function planEntry(entry: LogEntry, prev: GameState, next: GameState, exact: boolean): Step | null {
	const flights: Flight[] = [];
	const lands: ((speed: number) => void)[] = [];
	let sounds = () => {};
	let hold = 0;

	const chipFlights = (player: number, colors: { color: TokenColor; n: number }[], inbound: boolean) => {
		let d = 0;
		for (const { color, n } of colors) {
			for (let k = 0; k < n; k++) {
				const made = chipGhost(color, inbound ? null : seatTarget(player, color));
				if (made) {
					flights.push({
						ghost: made.ghost,
						from: made.rect,
						to: () => (inbound ? seatTarget(player, color) : bankChip(color)),
						delay: d,
					});
					d += 70;
				}
			}
		}
		return d;
	};

	if (entry.type === "move") {
		const p = entry.player;
		const move = entry.move;
		const delta = exact ? tokenDelta(prev, next, p) : null;
		const gained = delta
			? TOKEN_COLORS.map((c) => ({ color: c, n: Math.max(0, delta[c]) }))
			: move.action === "take"
				? move.gems.map((c) => ({ color: c as TokenColor, n: 1 }))
				: move.action === "take2"
					? [{ color: move.color as TokenColor, n: 2 }]
					: [];
		const spent = delta ? TOKEN_COLORS.map((c) => ({ color: c, n: Math.max(0, -delta[c]) })) : [];
		const gainedCount = gained.reduce((s, g) => s + g.n, 0);

		if (move.action === "take" || move.action === "take2" || move.action === "swap") {
			chipFlights(p, spent, false);
			chipFlights(p, gained, true);
			sounds = () => sound.chips(Math.max(1, gainedCount));
		} else if (move.action === "buy") {
			const fromTable = q(`.main [data-card-id="${move.cardId}"]`);
			const fromHand = q(`${seat(p)} [data-card-id="${move.cardId}"]`);
			const source = fromTable ?? fromHand;
			if (source) {
				const rect = source.getBoundingClientRect();
				flights.push({ ghost: ghostOf(source, rect), from: rect, to: () => seatTarget(p), delay: 0, shrink: 0.35 });
			}
			chipFlights(p, spent, false);
			const card = cardById(move.cardId);
			lands.push(() => {
				pulse(q(seat(p)), "gt-flash");
				pulse(q(`${seat(p)} .gem-col[data-color="${card.bonus}"]`));
				if (card.points > 0) {
					floatText(q(`${seat(p)} .prestige`), `+${card.points}`, "gt-gold");
					pulse(q(`${seat(p)} .prestige`));
				}
			});
			sounds = () => {
				sound.card();
				sound.chips(
					Math.min(
						4,
						spent.reduce((s, x) => s + x.n, 0)
					),
					0.15
				);
				if (card.points > 0) {
					sound.points(0.45);
				}
			};
			if (fromTable) {
				dealAfter(prev, next, lands);
			}
		} else if (move.action === "reserve") {
			const source =
				move.cardId !== undefined ? q(`.main [data-card-id="${move.cardId}"]`) : q(`.deck[data-tier="${move.tier}"]`);
			if (source) {
				const rect = source.getBoundingClientRect();
				flights.push({
					ghost: ghostOf(source, rect),
					from: rect,
					to: () => seatTarget(p),
					delay: 0,
					flip: move.cardId !== undefined,
					shrink: 0.35,
				});
			}
			chipFlights(p, gained, true);
			lands.push(() => pulse(q(seat(p)), "gt-flash"));
			sounds = () => {
				sound.card();
				if (gainedCount > 0) {
					sound.chips(1, 0.2);
				}
			};
			if (move.cardId !== undefined) {
				dealAfter(prev, next, lands);
			}
		} else {
			return null;
		}
	} else if (entry.type === "noble") {
		const p = entry.player;
		const tile = q(`.nobles-row [data-noble-id="${entry.noble}"]`);
		if (tile) {
			const rect = tile.getBoundingClientRect();
			flights.push({ ghost: ghostOf(tile, rect), from: rect, to: () => seatTarget(p), delay: 0, shrink: 0.3 });
		}
		const noble = nobleById(entry.noble);
		const name = next.players[p]?.name ?? "";
		lands.push((speed) => {
			const box = document.createElement("div");
			box.className = "gt-noble";
			const img = document.createElement("img");
			img.src = nobleArt(entry.noble);
			img.alt = "";
			const caption = document.createElement("div");
			caption.className = "gt-noble-caption";
			caption.textContent = `贵族来访 ${name}`;
			const plus = document.createElement("div");
			plus.className = "gt-noble-points";
			plus.textContent = `+${noble.points}`;
			box.append(img, plus, caption);
			showOverlay(box, 1700 * speed);
			floatText(q(`${seat(p)} .prestige`), `+${noble.points}`, "gt-gold");
			pulse(q(`${seat(p)} .prestige`));
		});
		hold = 1500;
		sounds = () => {
			sound.noble();
			sound.vibrate(80);
		};
	} else if (entry.type === "trigger") {
		const name = next.players[entry.player]?.name ?? "";
		lands.push((speed) => {
			const box = document.createElement("div");
			box.className = "gt-banner";
			box.innerHTML = `<div class="gt-banner-title">最后一轮</div><div class="gt-banner-sub"></div>`;
			box.querySelector(".gt-banner-sub")!.textContent = `${name} 达到 15 分，打完这一轮游戏结束`;
			showOverlay(box, 2000 * speed);
		});
		hold = 1600;
		sounds = () => sound.finalRound();
	} else if (entry.type === "end") {
		lands.push(() => confetti());
		sounds = () => sound.win();
	} else {
		return null;
	}

	return {
		flights,
		sounds,
		hold,
		land: (speed) => {
			for (const fn of lands) {
				fn(speed);
			}
		},
	};
}

// Cards that replace a taken one turn over in their slot once the taken card has flown off.
function dealAfter(prev: GameState, next: GameState, lands: ((speed: number) => void)[]): void {
	const before = new Set(prev.table.flat());
	const dealt = next.table.flat().filter((id) => id >= 0 && !before.has(id));
	lands.push(() => {
		for (const id of dealt) {
			pulse(q(`.main [data-card-id="${id}"]`), "gt-deal");
		}
	});
}

function confetti(): void {
	const root = ensureLayer();
	const colors = ["#d4a537", "#b23a2a", "#2e9e5b", "#2f6fd6", "#f3e3b5"];
	for (let i = 0; i < 70; i++) {
		const bit = document.createElement("div");
		bit.className = "gt-confetti";
		bit.style.left = `${10 + Math.random() * 80}vw`;
		bit.style.background = colors[i % colors.length]!;
		bit.style.animationDelay = `${Math.random() * 400}ms`;
		bit.style.setProperty("--gt-drift", `${(Math.random() - 0.5) * 30}vw`);
		bit.style.setProperty("--gt-spin", `${(Math.random() - 0.5) * 1440}deg`);
		root.appendChild(bit);
		window.setTimeout(() => bit.remove(), 3200);
	}
}

function center(rect: DOMRect): { x: number; y: number } {
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

async function playStep(step: Step, speed: number): Promise<void> {
	step.sounds();
	const root = ensureLayer();
	const duration = 620 * speed;
	const runs = step.flights.map((f) => {
		const target = f.to();
		if (!target) {
			return Promise.resolve();
		}
		root.appendChild(f.ghost);
		const from = center(f.from);
		const to = center(target.getBoundingClientRect());
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const end = f.shrink ?? 0.8;
		const frames: Keyframe[] = f.flip
			? [
					{ transform: "translate(0,0) scale(1) rotateY(0deg)" },
					{ transform: `translate(${dx * 0.5}px,${dy * 0.5}px) scale(${(1 + end) / 2}) rotateY(90deg)`, offset: 0.5 },
					{ transform: `translate(${dx}px,${dy}px) scale(${end}) rotateY(180deg)`, opacity: 0.2 },
				]
			: [
					{ transform: "translate(0,0) scale(1)" },
					{ transform: `translate(${dx}px,${dy}px) scale(${end})`, opacity: 0.25 },
				];
		if (f.flip) {
			window.setTimeout(() => f.ghost.classList.add("gt-back"), f.delay * speed + duration / 2);
		}
		const animation = f.ghost.animate(frames, {
			duration,
			delay: f.delay * speed,
			easing: "cubic-bezier(0.45, 0, 0.25, 1)",
			fill: "forwards",
		});
		// Background tabs pause animations; never let one hold up the queue.
		const limit = new Promise((r) => window.setTimeout(r, f.delay * speed + duration + 250));
		return Promise.race([animation.finished.catch(() => undefined), limit]).then(() => f.ghost.remove());
	});
	await Promise.all(runs);
	step.land(speed);
	await new Promise((r) => window.setTimeout(r, step.hold * speed + 120 * speed));
}

async function drain(): Promise<void> {
	if (running) {
		return;
	}
	running = true;
	try {
		while (queue.length > 0) {
			const step = queue.shift()!;
			if (document.hidden) {
				queue.length = 0;
				break;
			}
			// Catch up when moves arrive faster than they play (bots, a burst after a stall).
			const speed = animMode() === "fast" || queue.length >= 2 ? 0.5 : 1;
			await playStep(step, speed);
		}
	} finally {
		running = false;
	}
}

// Called by the store just before it swaps in a new state.
export function onStateChange(prev: GameState | null, next: GameState, me: number | undefined): void {
	if (typeof document === "undefined" || !prev) {
		return;
	}
	const wasMine = me !== undefined && !prev.ended && prev.current === me;
	const isMine = me !== undefined && !next.ended && next.current === me;
	if (isMine && !wasMine && next.moveCount > 0) {
		sound.turn();
		sound.vibrate(120);
	}
	const fresh = next.log.length - prev.log.length;
	if (fresh <= 0 || fresh > MAX_ENTRIES || document.hidden) {
		return;
	}
	const entries = next.log.slice(prev.log.length);
	const exact = entries.filter((e) => e.type === "move").length === 1;
	const steps = entries.map((e) => planEntry(e, prev, next, exact)).filter((s): s is Step => s !== null);
	if (animMode() === "off") {
		for (const step of steps) {
			step.sounds();
		}
		for (const step of steps) {
			for (const f of step.flights) {
				f.ghost.remove();
			}
		}
		return;
	}
	void tick().then(() => {
		queue.push(...steps);
		// Never fall far behind the board: drop the oldest pending moves (overlays are kept).
		while (queue.filter((st) => st.hold === 0).length > MAX_BACKLOG) {
			const i = queue.findIndex((st) => st.hold === 0);
			for (const f of queue[i]!.flights) {
				f.ghost.remove();
			}
			queue.splice(i, 1);
		}
		void drain();
	});
}

const STYLE = `
	.gt-anim-layer { position: fixed; inset: 0; pointer-events: none; z-index: 1200; overflow: hidden; perspective: 900px; }
	.gt-ghost { position: fixed; margin: 0; box-sizing: border-box; z-index: 1; will-change: transform; transform-origin: center;
		backface-visibility: visible; box-shadow: 0 10px 24px rgba(0, 0, 0, 0.35); }
	.gt-ghost.gt-chip { border-radius: 50%; box-shadow: 0 4px 10px rgba(0, 0, 0, 0.35); }
	.gt-ghost.gt-back > * { visibility: hidden; }
	.gt-ghost.gt-back { background: linear-gradient(135deg, #6b2a22, #3a1612) !important; border-color: #d4a537 !important; }
	.gt-float { position: fixed; transform: translate(-50%, 0); font-weight: 800; font-size: 22px; color: var(--gold, #a07a24);
		text-shadow: 0 2px 6px rgba(0, 0, 0, 0.35), 0 0 2px #fff; animation: gt-rise 1.3s ease-out forwards; white-space: nowrap; }
	.gt-float.gt-gold { color: #e0b23c; }
	@keyframes gt-rise { from { opacity: 0; transform: translate(-50%, 6px) scale(0.8); } 20% { opacity: 1; transform: translate(-50%, -6px) scale(1.15); }
		to { opacity: 0; transform: translate(-50%, -44px) scale(1); } }
	.gt-pulse { animation: gt-pulse 0.6s ease-out; }
	@keyframes gt-pulse { 40% { transform: scale(1.25); } }
	.gt-flash { animation: gt-flash 0.9s ease-out; }
	@keyframes gt-flash { 30% { box-shadow: 0 0 0 3px #e0b23c, 0 0 28px rgba(224, 178, 60, 0.8); } }
	.gt-deal { animation: gt-deal 0.55s ease-out; }
	@keyframes gt-deal { from { transform: perspective(600px) rotateY(90deg); opacity: 0.3; } to { transform: none; opacity: 1; } }
	.gt-overlay { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
		background: radial-gradient(circle, rgba(20, 12, 6, 0.6), rgba(20, 12, 6, 0.78)); animation: gt-overlay var(--gt-hold) ease-in-out forwards; }
	@keyframes gt-overlay { from { opacity: 0; } 12% { opacity: 1; } 82% { opacity: 1; } to { opacity: 0; } }
	.gt-noble { position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px;
		animation: gt-zoom var(--gt-hold) ease-out forwards; }
	.gt-noble img { width: min(56vw, 300px); aspect-ratio: 1; border-radius: 10px; object-fit: cover;
		border: 3px solid #d4a537; box-shadow: 0 0 0 6px rgba(212, 165, 55, 0.35), 0 20px 60px rgba(0, 0, 0, 0.6); }
	.gt-noble-points { position: absolute; top: -18px; right: -18px; width: 64px; height: 64px; border-radius: 50%;
		background: radial-gradient(circle at 35% 30%, #f6d77a, #b8861f); color: #3a2608; font-size: 28px; font-weight: 900;
		display: flex; align-items: center; justify-content: center; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45); }
	.gt-noble-caption, .gt-banner-sub { color: #fff6dc; font-size: 20px; font-weight: 700; text-shadow: 0 2px 8px rgba(0, 0, 0, 0.7); }
	@keyframes gt-zoom { from { transform: scale(0.6); } 15% { transform: scale(1.04); } 25% { transform: scale(1); } }
	.gt-banner { text-align: center; animation: gt-zoom var(--gt-hold) ease-out forwards; }
	.gt-banner-title { font-family: var(--font-display, serif); font-size: clamp(44px, 12vw, 84px); letter-spacing: 0.3em; color: #f3d27a;
		text-shadow: 0 4px 20px rgba(0, 0, 0, 0.8), 0 0 30px rgba(178, 58, 42, 0.7); }
	.gt-confetti { position: fixed; top: -12px; width: 9px; height: 14px; border-radius: 2px; opacity: 0.95;
		animation: gt-fall 2.6s cubic-bezier(0.3, 0.6, 0.6, 1) forwards; }
	@keyframes gt-fall { to { transform: translate(var(--gt-drift), 105vh) rotate(var(--gt-spin)); opacity: 0.6; } }
`;
