import type { GameState } from "gemtrader-engine";
import { analyzePosition } from "gemtrader-engine/coach";
import { runReview, type ReviewRequest } from "./review-run";

// The coach and the post-game review share this worker so the standalone build inlines the
// network weights once for both (each inline worker carries its own copy).

export interface CoachRequest {
	state: GameState;
	observer: number;
}

self.onmessage = (event: MessageEvent<CoachRequest | ReviewRequest>) => {
	const request = event.data;
	if ("simulations" in request) {
		runReview(request, (message) => self.postMessage(message));
		return;
	}
	try {
		self.postMessage(analyzePosition(request.state, request.observer));
	} catch (error) {
		console.error("[coach] analysis failed", error);
	}
};
