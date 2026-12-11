import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { FEATURE_SIZE, MAX_SEATS, encode, seatOrder } from "../src/bot/features.js";
import { sampleByVisits, search } from "../src/bot/mcts.js";
import { mulberry32 } from "../src/bot/rng.js";
import { N_ACTIONS, applyAction, outcome, simFromState } from "../src/bot/sim.js";
import { setup } from "../src/state.js";
import { resolveEvaluator } from "./bots.js";
import { StatsTracker } from "./gamestats.js";

// Usage: node dist-tools/tools/selfplay.js <evaluator> <games> <outDir> [fullSims] [fastSims] [fullProb] [seedBase] [mix2,mix3,mix4] [leagueProb] [opponents]
// evaluator: heuristic | nn:<weights.json>; opponents: evaluators joined by ";"
// League play: with probability leagueProb one random seat is taken by a random past opponent so
// the network keeps beating older styles; that seat's moves are not recorded.
// Playout-cap randomization: a fraction of moves gets a full search with root noise and is
// recorded as a training sample; the rest get a cheap search and only advance the game.
// Record layout (little-endian): features u8[FEATURE_SIZE] (x * 255), policy u16[N_ACTIONS]
// (visit share * 65535), value f32[MAX_SEATS] (final win share by seat slot from the mover).

const RECORD_BYTES = FEATURE_SIZE + N_ACTIONS * 2 + MAX_SEATS * 4;

interface Job {
	evaluator: string;
	games: number[];
	fullSims: number;
	fastSims: number;
	fullProb: number;
	mix: number[];
	leagueProb: number;
	opponents: string[];
	outFile: string;
}

// mix = [share of 2-player, 3-player, 4-player games]
function playerCountFor(game: number, mix: number[]): number {
	const r = ((game * 0.6180339887) % 1) * (mix[0]! + mix[1]! + mix[2]!);
	return r < mix[0]! ? 2 : r < mix[0]! + mix[1]! ? 3 : 4;
}

async function run(job: Job): Promise<{ samples: number; moves: number }> {
	const evaluate = await resolveEvaluator(job.evaluator);
	const opponents = await Promise.all(job.opponents.map(resolveEvaluator));
	const chunks: Buffer[] = [];
	const gameStats: string[] = [];
	let samples = 0;
	let moves = 0;
	const features = new Float32Array(FEATURE_SIZE);
	for (const game of job.games) {
		const rand = mulberry32(game * 2246822519 + 12345);
		const players = playerCountFor(game, job.mix);
		const tracker = new StatsTracker(players);
		const s = simFromState(setup(players, {}, `selfplay-${game}`));
		const league = opponents.length > 0 && rand() < job.leagueProb;
		const leagueSeat = league ? Math.floor(rand() * players) : -1;
		const opponent = league ? opponents[Math.floor(rand() * opponents.length)]! : evaluate;
		const pending: { record: Buffer; order: number[] }[] = [];
		while (!s.ended) {
			const full = rand() < job.fullProb;
			const result = search(
				s,
				s.current,
				s.current === leagueSeat ? opponent : evaluate,
				full ? { simulations: job.fullSims, rootNoise: 0.3 } : { simulations: job.fastSims },
				rand
			);
			let total = 0;
			let distinct = 0;
			for (let a = 0; a < N_ACTIONS; a++) {
				total += result.visits[a]!;
				distinct += result.visits[a]! > 0 ? 1 : 0;
			}
			if (full && distinct > 1 && s.current !== leagueSeat) {
				const record = Buffer.alloc(RECORD_BYTES);
				encode(s, features);
				for (let i = 0; i < FEATURE_SIZE; i++) {
					record[i] = Math.round(features[i]! * 255);
				}
				for (let a = 0; a < N_ACTIONS; a++) {
					record.writeUInt16LE(Math.round((result.visits[a]! / total) * 65535), FEATURE_SIZE + a * 2);
				}
				pending.push({ record, order: seatOrder(s) });
			}
			const early = s.moveCount < 6 * players;
			const action = early ? sampleByVisits(result.visits, 1, rand) : result.action;
			tracker.record(s, action);
			applyAction(s, action);
			tracker.after(s);
			moves++;
		}
		const shares = outcome(s);
		for (const { record, order } of pending) {
			order.forEach((seat, k) => {
				record.writeFloatLE(shares[seat]!, FEATURE_SIZE + N_ACTIONS * 2 + k * 4);
			});
			chunks.push(record);
		}
		samples += pending.length;
		gameStats.push(JSON.stringify(tracker.finish(s)));
	}
	writeFileSync(job.outFile, Buffer.concat(chunks));
	writeFileSync(job.outFile.replace(/\.bin$/, ".games.jsonl"), `${gameStats.join("\n")}\n`);
	return { samples, moves };
}

if (isMainThread) {
	const [
		evaluator = "heuristic",
		games = "64",
		outDir = "selfplay",
		full = "200",
		fast = "50",
		prob = "0.3",
		seedBase = "0",
		mix = "0.4,0.3,0.3",
		leagueProb = "0",
		opponents = "",
	] = process.argv.slice(2);
	mkdirSync(outDir, { recursive: true });
	const total = Number(games);
	const workers = Math.min(Number(process.env.GEMTRADER_WORKERS) || availableParallelism(), total);
	const started = performance.now();
	const results = await Promise.all(
		Array.from({ length: workers }, (_, w) => {
			const job: Job = {
				evaluator,
				games: Array.from({ length: total }, (_, g) => g + Number(seedBase)).filter((g) => g % workers === w),
				fullSims: Number(full),
				fastSims: Number(fast),
				fullProb: Number(prob),
				mix: mix.split(",").map(Number),
				leagueProb: Number(leagueProb),
				opponents: opponents.split(";").filter(Boolean),
				outFile: join(outDir, `part-${seedBase}-${w}.bin`),
			};
			return new Promise<{ samples: number; moves: number }>((resolve, reject) => {
				const worker = new Worker(new URL(import.meta.url), { workerData: job });
				worker.once("message", resolve);
				worker.once("error", reject);
			});
		})
	);
	writeFileSync(
		join(outDir, "meta.json"),
		JSON.stringify({ featureSize: FEATURE_SIZE, actions: N_ACTIONS, seats: MAX_SEATS, recordBytes: RECORD_BYTES })
	);
	const samples = results.reduce((a, r) => a + r.samples, 0);
	const moves = results.reduce((a, r) => a + r.moves, 0);
	console.log(
		`${total} games, ${moves} moves, ${samples} samples in ${((performance.now() - started) / 1000).toFixed(1)}s`
	);
} else {
	parentPort!.postMessage(await run(workerData as Job));
}
