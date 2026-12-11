// Dumps TS-side network outputs for the PyTorch parity test (training/parity/parity_test.py).
// Usage: node parity_dump.mjs <weights.json> <data_dir> <out.json>
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tools = process.env.ENGINE_TOOLS
	? pathToFileURL(`${process.env.ENGINE_TOOLS}/`)
	: new URL("../../packages/engine/dist-tools/", import.meta.url);
const { FEATURE_SIZE, encode, seatOrder } = await import(new URL("src/bot/features.js", tools));
const { loadNet, forward, netEvaluator } = await import(new URL("src/bot/net.js", tools));
const { applyAction, legalActions, simFromState } = await import(new URL("src/bot/sim.js", tools));
const { mulberry32 } = await import(new URL("src/bot/rng.js", tools));
const { setup } = await import(new URL("src/state.js", tools));

const [weightsPath, dataDir, outPath] = process.argv.slice(2);
const net = loadNet(JSON.parse(readFileSync(weightsPath, "utf8")));
const evaluate = netEvaluator(net);
const meta = JSON.parse(readFileSync(join(dataDir, "meta.json"), "utf8"));

// Part 1: real training records, input = byte / 255 exactly as train.py feeds them.
const records = [];
for (const f of readdirSync(dataDir)
	.filter((f) => f.endsWith(".bin"))
	.sort()
	.slice(0, 2)) {
	const buf = readFileSync(join(dataDir, f));
	for (let r = 0; r < 256; r++) {
		const row = buf.subarray(r * meta.recordBytes, r * meta.recordBytes + meta.featureSize);
		const x = new Float32Array(FEATURE_SIZE);
		for (let i = 0; i < FEATURE_SIZE; i++) {
			x[i] = row[i] / 255;
		}
		const { logits, value } = forward(net, x);
		records.push({ bytes: Array.from(row), logits: Array.from(logits), value: Array.from(value) });
	}
}

// Part 2: live game states through the real inference path (encode -> netEvaluator).
const states = [];
const rand = mulberry32(20261028);
for (let g = 0; g < 60; g++) {
	const players = 2 + (g % 3);
	const s = simFromState(setup(players, {}, `parity-${g}`));
	const stop = Math.floor(rand() * 40);
	for (let m = 0; m < stop && !s.ended; m++) {
		const legal = legalActions(s);
		applyAction(s, legal[Math.floor(rand() * legal.length)]);
	}
	if (s.ended) {
		continue;
	}
	if (players >= 3 && g % 4 === 1) {
		s.players[(s.current + 1) % players].dropped = true;
	}
	const x = Array.from(encode(s));
	const { logits, value } = forward(net, Float32Array.from(x));
	const ev = evaluate(s, legalActions(s));
	states.push({
		n: players,
		order: seatOrder(s),
		x,
		logits: Array.from(logits),
		value: Array.from(value),
		seatValues: ev.values,
	});
}
writeFileSync(outPath, JSON.stringify({ weights: weightsPath, records, states }));
console.log(
	`dumped ${records.length} records, ${states.length} live states (${states.filter((s) => s.n > 2 && s.x.length).length} with >2 players)`
);
