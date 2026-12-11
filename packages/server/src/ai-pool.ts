import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { AiLevel, GameState, Move, PositionAnalysis } from "gemtrader-engine";
import type { AiRequest } from "./ai-worker.js";

type NewRequest =
	| { kind: "move"; state: GameState; seat: number; level: AiLevel }
	| { kind: "coach"; state: GameState; observer: number; simulations?: number };

interface Job {
	request: AiRequest;
	resolve(result: unknown): void;
	reject(error: Error): void;
}

// The strong level searches for a fraction of a second; running it on the main thread would
// stall every room's sockets, so searches go to a small pool of worker threads.
export class AiPool {
	private readonly idle: Worker[] = [];
	private readonly busy = new Map<Worker, Job>();
	private readonly queue: Job[] = [];
	// Post-game reviews wait behind every live move and coach request.
	private readonly lowQueue: Job[] = [];
	private nextId = 1;

	constructor(size = Math.max(1, Math.min(4, availableParallelism() - 1))) {
		for (let i = 0; i < size; i++) {
			this.idle.push(this.spawn());
		}
	}

	private spawn(): Worker {
		const worker = new Worker(new URL("./ai-worker.js", import.meta.url));
		worker.on("message", (reply: { id: number; result?: unknown; error?: string }) => {
			const job = this.busy.get(worker);
			this.busy.delete(worker);
			if (job) {
				if (reply.result !== undefined) {
					job.resolve(reply.result);
				} else {
					job.reject(new Error(reply.error ?? "AI failed"));
				}
			}
			this.idle.push(worker);
			this.pump();
		});
		worker.on("error", (error) => {
			const job = this.busy.get(worker);
			this.busy.delete(worker);
			job?.reject(error);
			this.idle.push(this.spawn());
			this.pump();
		});
		worker.unref();
		return worker;
	}

	choose(state: GameState, seat: number, level: AiLevel): Promise<Move> {
		return this.run({ kind: "move", state, seat, level }) as Promise<Move>;
	}

	analyze(state: GameState, observer: number): Promise<PositionAnalysis> {
		return this.run({ kind: "coach", state, observer }) as Promise<PositionAnalysis>;
	}

	review(state: GameState, observer: number, simulations: number): Promise<PositionAnalysis> {
		return this.run({ kind: "coach", state, observer, simulations }, true) as Promise<PositionAnalysis>;
	}

	private run(request: NewRequest, low = false): Promise<unknown> {
		return new Promise((resolve, reject) => {
			(low ? this.lowQueue : this.queue).push({ request: { ...request, id: this.nextId++ }, resolve, reject });
			this.pump();
		});
	}

	private pump(): void {
		while (this.idle.length > 0 && (this.queue.length > 0 || this.lowQueue.length > 0)) {
			const worker = this.idle.pop()!;
			const job = (this.queue.shift() ?? this.lowQueue.shift())!;
			this.busy.set(worker, job);
			worker.postMessage(job.request);
		}
	}

	async close(): Promise<void> {
		await Promise.all([...this.idle, ...this.busy.keys()].map((w) => w.terminate()));
	}
}
