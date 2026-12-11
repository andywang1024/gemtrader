import type { GameState } from "gemtrader-engine";
import type { ReviewSource } from "./review";
import type { ReviewMessage, ReviewRequest } from "./review-run";
import ReviewWorker from "./coach.worker?worker&inline";

// Offline pages only: runs the post-game review in a browser worker (this carries the network
// weights, so the online page must never import it; it asks the server instead).

const SIMULATIONS = 800;

export function localReview(state: GameState, observer: number): ReviewSource {
	return (emit) => {
		const worker = new ReviewWorker();
		worker.onmessage = (event: MessageEvent<ReviewMessage>) => {
			const message = event.data;
			if (message.kind === "done") {
				emit({ kind: "done" });
				return;
			}
			const { position: _position, ...item } = message.item;
			emit({ kind: "item", item, done: message.done, total: message.total });
		};
		worker.onerror = () => emit({ kind: "error", message: "分析失败" });
		worker.postMessage({ state: structuredClone(state), observer, simulations: SIMULATIONS } satisfies ReviewRequest);
		return () => worker.terminate();
	};
}
