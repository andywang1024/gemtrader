import { FEATURE_SIZE, MAX_SEATS, encode, seatOrder } from "./features.js";
import type { Evaluator } from "./mcts.js";
import { N_ACTIONS } from "./sim.js";

// MLP: ReLU hidden layers, then a policy head (N_ACTIONS logits) and a value head (MAX_SEATS
// logits, softmaxed over the seats in play into win shares). Format 2 (training/nets.py) adds
// residual blocks h = relu(h + B(relu(A(h)))) after hidden layer `blockAfter`, and a score head
// the browser bot does not use. Weights are stored input-major ([in][out]) so sparse inputs can
// skip whole rows.

export interface WeightsJson {
	format: "gemtrader-mlp-1" | "gemtrader-mlp-2";
	inputSize: number;
	hidden: number[];
	blocks?: number;
	blockAfter?: number;
	dtype?: "f32" | "f16";
	// base64 little-endian float32 (or float16 with dtype "f16"), keyed "l0.w", "l0.b", ..., "policy.w", "policy.b", "value.w", "value.b"
	tensors: Record<string, string>;
}

interface Layer {
	inSize: number;
	outSize: number;
	w: Float32Array;
	b: Float32Array;
}

export interface Net {
	layers: Layer[];
	blocks: { a: Layer; b: Layer }[];
	blockAfter: number;
	blockScratch: Float32Array[];
	policy: Layer;
	value: Layer;
	scratch: Float32Array[];
	input: Float32Array;
}

function halfToFloat(h: number): number {
	const sign = h & 0x8000 ? -1 : 1;
	const exponent = (h >> 10) & 0x1f;
	const fraction = h & 0x3ff;
	if (exponent === 0) {
		return sign * 2 ** -14 * (fraction / 1024);
	}
	if (exponent === 0x1f) {
		return fraction ? NaN : sign * Infinity;
	}
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function decodeFloats(b64: string, dtype: "f32" | "f16"): Float32Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	if (dtype === "f32") {
		return new Float32Array(bytes.buffer);
	}
	const out = new Float32Array(bytes.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = halfToFloat(bytes[i * 2]! | (bytes[i * 2 + 1]! << 8));
	}
	return out;
}

export function loadNet(json: WeightsJson): Net {
	if ((json.format !== "gemtrader-mlp-1" && json.format !== "gemtrader-mlp-2") || json.inputSize !== FEATURE_SIZE) {
		throw new Error(`weights do not match this feature encoding (${json.inputSize} vs ${FEATURE_SIZE})`);
	}
	const layer = (name: string, inSize: number, outSize: number): Layer => {
		const w = decodeFloats(json.tensors[`${name}.w`] ?? "", json.dtype ?? "f32");
		const b = decodeFloats(json.tensors[`${name}.b`] ?? "", json.dtype ?? "f32");
		if (w.length !== inSize * outSize || b.length !== outSize) {
			throw new Error(`bad tensor shape for ${name}`);
		}
		return { inSize, outSize, w, b };
	};
	const sizes = [json.inputSize, ...json.hidden];
	const layers = json.hidden.map((size, i) => layer(`l${i}`, sizes[i]!, size));
	const last = sizes[sizes.length - 1]!;
	const blockAfter = json.blockAfter ?? 1;
	const width = json.hidden[blockAfter] ?? 0;
	const blocks = Array.from({ length: json.blocks ?? 0 }, (_, j) => ({
		a: layer(`r${j}a`, width, width),
		b: layer(`r${j}b`, width, width),
	}));
	return {
		layers,
		blocks,
		blockAfter,
		blockScratch: [new Float32Array(width), new Float32Array(width)],
		policy: layer("policy", last, N_ACTIONS),
		value: layer("value", last, MAX_SEATS),
		scratch: json.hidden.map((size) => new Float32Array(size)),
		input: new Float32Array(FEATURE_SIZE),
	};
}

function dense(layer: Layer, x: Float32Array, y: Float32Array, relu: boolean): void {
	const { inSize, outSize, w } = layer;
	y.set(layer.b);
	for (let i = 0; i < inSize; i++) {
		const xi = x[i]!;
		if (xi === 0) {
			continue;
		}
		const row = i * outSize;
		for (let o = 0; o < outSize; o++) {
			y[o]! += xi * w[row + o]!;
		}
	}
	if (relu) {
		for (let o = 0; o < outSize; o++) {
			if (y[o]! < 0) {
				y[o] = 0;
			}
		}
	}
}

export function forward(net: Net, x: Float32Array): { logits: Float32Array; value: Float32Array } {
	let h = x;
	net.layers.forEach((layer, i) => {
		dense(layer, h, net.scratch[i]!, true);
		h = net.scratch[i]!;
		if (i === net.blockAfter) {
			const [t, u] = net.blockScratch as [Float32Array, Float32Array];
			for (const block of net.blocks) {
				dense(block.a, h, t, true);
				dense(block.b, t, u, false);
				for (let o = 0; o < h.length; o++) {
					const v = h[o]! + u[o]!;
					h[o] = v > 0 ? v : 0;
				}
			}
		}
	});
	const logits = new Float32Array(N_ACTIONS);
	const value = new Float32Array(MAX_SEATS);
	dense(net.policy, h, logits, false);
	dense(net.value, h, value, false);
	return { logits, value };
}

export function netEvaluator(net: Net): Evaluator {
	return (s) => {
		const { logits, value } = forward(net, encode(s, net.input));
		const order = seatOrder(s);
		let max = -Infinity;
		for (let k = 0; k < s.n; k++) {
			if (!s.players[order[k]!]!.dropped) {
				max = Math.max(max, value[k]!);
			}
		}
		const values = Array.from({ length: s.n }, () => 0);
		let sum = 0;
		for (let k = 0; k < s.n; k++) {
			const seat = order[k]!;
			if (!s.players[seat]!.dropped) {
				values[seat] = Math.exp(value[k]! - max);
				sum += values[seat]!;
			}
		}
		for (let i = 0; i < s.n; i++) {
			values[i]! /= sum;
		}
		return { logits, values };
	};
}
