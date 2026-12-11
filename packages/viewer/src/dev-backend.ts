import {
	setup,
	applyMove,
	chooseMove,
	type AiLevel,
	type GameState,
	type Move,
	type PositionAnalysis,
} from "gemtrader-engine";
import { stripSecret } from "gemtrader-engine/wrapper.js";
import type { CoachRequest } from "./coach.worker";
import CoachWorker from "./coach.worker?worker&inline";
import { avatarArt } from "./lib/art";

export interface DevOptions {
	players?: number;
	// Hot-seat humans take the first seats, bots the rest; 0 means watching a bot-only game.
	humans?: number;
	aiLevel?: AiLevel;
	seed?: string;
	delayMs?: number;
	hideReserved?: boolean;
	/* When true, the human seats are also played by the bot — the whole
	   game plays itself out (handy for reaching the end screen in dev). */
	auto?: boolean;
	// Runs the bots' search for the human to move in a worker and emits "coach" analyses.
	coach?: boolean;
}

const BOT_NAMES = ["墨客", "青衣", "玄机", "素问"];
const AVATAR_COUNT = 10;

export function startDevBackend(
	emitter: {
		emit: (event: string, payload?: unknown) => void;
		on: (event: string, fn: (payload: never) => void) => void;
	},
	options: DevOptions = {}
): void {
	const playerCount = options.players ?? 2;
	const humanCount = Math.min(playerCount, Math.max(0, options.humans ?? 1));
	const seed = options.seed ?? `dev-${Math.floor(Math.random() * 1e6)}`;
	const delay = options.delayMs ?? 700;
	const aiLevel = options.aiLevel ?? "strong";

	let state: GameState = setup(playerCount, options.hideReserved ? { hideReserved: true } : {}, seed);
	const avatars: string[] = [];
	const avatarOrder = shuffledAvatars();
	for (let i = 0; i < playerCount; i++) {
		if (i < humanCount) {
			state.players[i]!.name = humanCount === 1 ? "你" : `玩家 ${i + 1}`;
			avatars.push(avatarArt(avatarOrder[i]!));
		} else {
			const bot = i - humanCount;
			state.players[i]!.name = BOT_NAMES[bot]!;
			avatars.push(avatarArt(avatarOrder[i]!));
		}
	}
	state.messages = [];

	const isHuman = (seat: number) => seat < humanCount && !options.auto;
	// The seat whose view is shown: the human to move, or the last human who moved.
	let viewer: number | undefined = humanCount > 0 ? 0 : undefined;
	let ended = false;
	let botTimer: number | undefined;
	const coach = options.coach === false || humanCount === 0 ? null : startCoach(emitter);

	function publish(): void {
		if (isHuman(state.current) && !state.ended) {
			viewer = state.current;
		}
		emitter.emit("player", { index: viewer ?? -1 });
		// A copy, as a network would deliver it: the engine mutates the live state in place, and the
		// viewer's move animations compare each state with the one before.
		emitter.emit("state", structuredClone(stripSecret(state, viewer)));
		// The full state is fine here: the search reshuffles everything the viewer cannot see.
		if (viewer !== undefined) {
			coach?.(state, viewer);
		}
		emitter.emit("avatars", avatars);
		emitter.emit(
			"bots",
			avatars.map((_, i) => i >= humanCount)
		);
		if (state.ended && !ended) {
			ended = true;
			return;
		}
		scheduleBots();
	}

	function scheduleBots(): void {
		if (state.ended || botTimer !== undefined) {
			return;
		}
		const current = state.current;
		if (isHuman(current)) {
			return;
		}
		botTimer = window.setTimeout(() => {
			botTimer = undefined;
			if (state.ended || state.current !== current) {
				return;
			}
			try {
				state = applyMove(state, chooseMove(state, current, aiLevel), current);
			} catch (error) {
				console.error("[dev-backend] bot move failed", error);
				return;
			}
			publish();
		}, delay);
	}

	// Moves come from the seat on screen. The reply is async like a real server: publishing
	// synchronously would switch the hot-seat view while the viewer is still handling its own
	// send, and its optimistic update would then replay the move as the next human.
	emitter.on("move", ((move: Move) => {
		if (state.ended || viewer === undefined || viewer !== state.current || !isHuman(viewer)) {
			return;
		}
		try {
			state = applyMove(state, move, viewer);
		} catch (error) {
			console.error("[dev-backend] illegal move", error);
			return;
		}
		window.setTimeout(publish, 0);
	}) as never);

	emitter.on("fetchState", (() => publish()) as never);

	window.setTimeout(publish, 50);
}

// Presentation only (never touches the engine), so Math.random is fine here.
function shuffledAvatars(): number[] {
	const order = Array.from({ length: AVATAR_COUNT }, (_, i) => i);
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[order[i], order[j]] = [order[j]!, order[i]!];
	}
	return order;
}

function startCoach(emitter: { emit: (event: string, payload?: unknown) => void }) {
	const worker = new CoachWorker();
	let busy = false;
	let queued: CoachRequest | null = null;
	let lastRequested = "";

	function run(request: CoachRequest): void {
		busy = true;
		worker.postMessage(request);
	}

	worker.onerror = (event) => {
		busy = false;
		console.error("[coach] worker error", event.message || event);
	};

	worker.onmessage = (event: MessageEvent<PositionAnalysis>) => {
		busy = false;
		emitter.emit("coach", event.data);
		if (queued) {
			const next = queued;
			queued = null;
			run(next);
		}
	};

	return (state: GameState, observer: number): void => {
		if (state.ended) {
			queued = null;
			return;
		}
		const key = `${state.moveCount}:${observer}`;
		if (key === lastRequested) {
			return;
		}
		lastRequested = key;
		const request = { state: structuredClone(state), observer };
		if (busy) {
			queued = request;
		} else {
			run(request);
		}
	};
}
