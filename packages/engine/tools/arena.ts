import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { setup } from "../src/state.js";
import { mulberry32 } from "../src/bot/rng.js";
import { applyAction, outcome, simFromState } from "../src/bot/sim.js";
import { resolvePolicy } from "./bots.js";

// Usage: node dist-tools/tools/arena.js <players> <games> <botA> <botB> [botC botD]
// Bots are assigned to seats round-robin and rotated every game so seat order is fair.
// Bot names: random | greedy | mcts-h:<sims> | mcts-nn:<sims>:<weights.json>

interface Job {
	players: number;
	bots: string[];
	games: number[];
}

interface GameResult {
	shares: number[];
	moves: number;
	ms: number;
}

async function playGames(job: Job): Promise<GameResult[]> {
	const policies = await Promise.all(job.bots.map(resolvePolicy));
	const results: GameResult[] = [];
	for (const game of job.games) {
		const start = performance.now();
		const s = simFromState(setup(job.players, {}, `arena-${game}`));
		const rand = mulberry32(game * 2654435761);
		const seatBot = Array.from({ length: job.players }, (_, seat) => (seat + game) % job.bots.length);
		while (!s.ended) {
			applyAction(s, policies[seatBot[s.current]!]!(s, rand));
		}
		const shares = Array.from({ length: job.bots.length }, () => 0);
		outcome(s).forEach((share, seat) => {
			shares[seatBot[seat]!]! += share;
		});
		results.push({ shares, moves: s.moveCount, ms: performance.now() - start });
	}
	return results;
}

if (isMainThread) {
	const [players = "2", games = "100", ...bots] = process.argv.slice(2);
	if (bots.length < 2) {
		throw new Error("need at least two bots");
	}
	const total = Number(games);
	const workers = Math.min(Number(process.env.GEMTRADER_WORKERS) || availableParallelism(), total);
	const chunks: number[][] = Array.from({ length: workers }, () => []);
	for (let g = 0; g < total; g++) {
		chunks[g % workers]!.push(g);
	}
	const started = performance.now();
	const all = (
		await Promise.all(
			chunks.map(
				(chunk) =>
					new Promise<GameResult[]>((resolve, reject) => {
						const worker = new Worker(new URL(import.meta.url), {
							workerData: { players: Number(players), bots, games: chunk } satisfies Job,
						});
						worker.once("message", resolve);
						worker.once("error", reject);
					})
			)
		)
	).flat();
	const shares = bots.map((_, i) => all.reduce((sum, r) => sum + r.shares[i]!, 0));
	const seatsPerBot = (Number(players) * total) / bots.length;
	console.log(`${total} games, ${players} players, ${((performance.now() - started) / 1000).toFixed(1)}s`);
	console.log(
		`avg moves ${(all.reduce((a, r) => a + r.moves, 0) / total).toFixed(1)}, avg game ${(all.reduce((a, r) => a + r.ms, 0) / total).toFixed(0)}ms`
	);
	bots.forEach((bot, i) => {
		const rate = shares[i]! / seatsPerBot;
		const se = Math.sqrt((rate * (1 - rate)) / seatsPerBot);
		console.log(`${bot.padEnd(40)} win share per seat ${(rate * 100).toFixed(1)}% +- ${(se * 196).toFixed(1)}`);
	});
} else {
	parentPort!.postMessage(await playGames(workerData as Job));
}
