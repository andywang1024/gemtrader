import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { mulberry32 } from "../src/bot/rng.js";
import { A_NOBLE, applyAction, outcome, simFromState } from "../src/bot/sim.js";
import { setup } from "../src/state.js";
import { resolvePolicy } from "./bots.js";
import { opponentNames } from "./rules.js";
import type { Policy } from "../src/bot/players.js";

// Usage: node dist-tools/tools/ablate.js <strong|casual> <gamesPerRule> <out.jsonl> <champion.json> <rule...>
// The ablated champion takes one seat (rotating with the game index); the other three come from
// the opponent pool. Every rule replays the same game seeds, so rules can be compared pairwise.
// No exploration noise anywhere: every bot plays the most visited move.

interface Job {
	pool: string;
	champion: string;
	jobs: { rule: string; game: number }[];
}

export interface AblationResult {
	pool: string;
	rule: string;
	game: number;
	seat: number;
	share: number;
	points: number;
	cards: number;
	turns: number;
	winnerPoints: number;
}

async function play(job: Job): Promise<AblationResult[]> {
	const cache = new Map<string, Promise<Policy>>();
	const policy = (name: string): Promise<Policy> => {
		if (!cache.has(name)) {
			cache.set(name, resolvePolicy(name));
		}
		return cache.get(name)!;
	};
	const results: AblationResult[] = [];
	for (const { rule, game } of job.jobs) {
		const seat = game % 4;
		const opponents = opponentNames(job.pool, job.champion, game);
		const names = [0, 1, 2, 3].map((i) =>
			i === seat ? `mcts-nn-ablate:200:${rule}:${job.champion}` : opponents[(i - seat + 3) % 4]!
		);
		const policies = await Promise.all(names.map(policy));
		const s = simFromState(setup(4, {}, `ablate-${game}`));
		const rand = mulberry32(game * 2654435761);
		let turns = 0;
		while (!s.ended) {
			const mover = s.current;
			const action = policies[mover]!(s, rand);
			if (mover === seat && action < A_NOBLE) {
				turns++;
			}
			applyAction(s, action);
		}
		const me = s.players[seat]!;
		results.push({
			pool: job.pool,
			rule,
			game,
			seat,
			share: outcome(s)[seat]!,
			points: me.points,
			cards: me.cards,
			turns,
			winnerPoints: Math.max(...s.players.map((p) => p.points)),
		});
	}
	return results;
}

if (isMainThread) {
	const [pool = "strong", games = "40", out = "ablate.jsonl", champion = "", ...rules] = process.argv.slice(2);
	const jobs = rules.flatMap((rule) => Array.from({ length: Number(games) }, (_, game) => ({ rule, game })));
	const workers = Math.min(availableParallelism(), jobs.length);
	const started = performance.now();
	const all = (
		await Promise.all(
			Array.from(
				{ length: workers },
				(_, w) =>
					new Promise<AblationResult[]>((resolve, reject) => {
						const worker = new Worker(new URL(import.meta.url), {
							workerData: { pool, champion, jobs: jobs.filter((_, i) => i % workers === w) } satisfies Job,
						});
						worker.once("message", resolve);
						worker.once("error", reject);
					})
			)
		)
	).flat();
	writeFileSync(out, all.map((r) => JSON.stringify(r)).join("\n") + "\n");
	console.log(
		`${pool}: ${rules.length} rules x ${games} games in ${((performance.now() - started) / 1000).toFixed(1)}s`
	);
	for (const rule of rules) {
		const rows = all.filter((r) => r.rule === rule);
		const rate = rows.reduce((a, r) => a + r.share, 0) / rows.length;
		const se = Math.sqrt((rate * (1 - rate)) / rows.length);
		console.log(`  ${rule.padEnd(18)} ${(rate * 100).toFixed(1)}% +- ${(se * 196).toFixed(1)}`);
	}
} else {
	parentPort!.postMessage(await play(workerData as Job));
}
