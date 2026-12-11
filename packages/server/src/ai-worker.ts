import { parentPort } from "node:worker_threads";
import { analyzePosition, chooseMove, type AiLevel, type GameState } from "gemtrader-engine";

export type AiRequest =
	| { id: number; kind: "move"; state: GameState; seat: number; level: AiLevel }
	| { id: number; kind: "coach"; state: GameState; observer: number; simulations?: number };

parentPort?.on("message", (request: AiRequest) => {
	try {
		const result =
			request.kind === "move"
				? chooseMove(request.state, request.seat, request.level)
				: analyzePosition(request.state, request.observer, request.simulations);
		parentPort!.postMessage({ id: request.id, result });
	} catch (error) {
		parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
	}
});
