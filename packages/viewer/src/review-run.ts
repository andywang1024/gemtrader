import { replay, type GameState, type Move } from "gemtrader-engine";
import { analyzePosition, type MoveAdvice } from "gemtrader-engine/coach";

// Post-game review: replays a finished game (its seed is public once it ends) and runs the
// coach's search on every position where the reviewed player moved. The search samples hidden
// cards from that player's point of view, so the verdict never uses what they could not see.
// Runs inside coach.worker.ts: one worker bundle means one copy of the network weights.

export interface ReviewRequest {
	state: GameState;
	observer: number;
	simulations: number;
}

export interface ReviewItem {
	// Moves applied before this one (the replay position), and the log entry index.
	at: number;
	logIndex: number;
	move: Move;
	mine: MoveAdvice | null;
	best: MoveAdvice | null;
	position: GameState;
}

export type ReviewMessage = { kind: "item"; item: ReviewItem; done: number; total: number } | { kind: "done" };

export function runReview(request: ReviewRequest, post: (message: ReviewMessage) => void): void {
	const { state, observer, simulations } = request;
	const targets: { at: number; logIndex: number; move: Move }[] = [];
	let applied = 0;
	state.log.forEach((entry, logIndex) => {
		if (entry.type !== "move") {
			return;
		}
		if (entry.player === observer && entry.move.action !== "noble") {
			targets.push({ at: applied, logIndex, move: entry.move });
		}
		applied++;
	});
	targets.forEach((target, i) => {
		const position = replay(state, { to: target.at });
		const analysis = analyzePosition(position, observer, simulations);
		const mine = analysis.moves.find((advice) => same(advice.move, target.move)) ?? null;
		const item: ReviewItem = { ...target, mine, best: analysis.moves[0] ?? null, position };
		post({ kind: "item", item, done: i + 1, total: targets.length });
	});
	post({ kind: "done" });
}

function same(a: Move, b: Move): boolean {
	const { returns: _a, ...baseA } = a as Move & { returns?: unknown };
	const { returns: _b, ...baseB } = b as Move & { returns?: unknown };
	if (baseA.action === "take" && baseB.action === "take") {
		return [...baseA.gems].sort().join() === [...baseB.gems].sort().join();
	}
	return JSON.stringify(baseA) === JSON.stringify(baseB);
}
