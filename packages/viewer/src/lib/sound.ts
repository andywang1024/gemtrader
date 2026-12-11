// Every effect is synthesized with Web Audio, so the game ships no sound files. Sound is off
// unless the page opts in (the offline and online pages do; inside the BGS iframe the platform
// owns sound), and the player can switch it off; the choice is remembered per browser.
const KEY = "gemtrader.sound";

let available = false;
let context: AudioContext | null = null;

function read(): string | null {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
}

export function enableSound(): void {
	if (available || typeof window === "undefined") {
		return;
	}
	available = true;
	// Browsers only start audio after a user gesture.
	const unlock = () => {
		try {
			context ??= new AudioContext();
			void context.resume();
		} catch {
			context = null;
		}
	};
	document.addEventListener("pointerdown", unlock, { once: true });
	document.addEventListener("keydown", unlock, { once: true });
}

export function soundOn(): boolean {
	return available && read() !== "0";
}

export function setSoundOn(on: boolean): void {
	try {
		localStorage.setItem(KEY, on ? "1" : "0");
	} catch {
		// per-browser convenience only
	}
}

function ready(): AudioContext | null {
	return soundOn() && context && context.state === "running" ? context : null;
}

function tone(freq: number, start: number, length: number, volume: number, type: OscillatorType = "sine"): void {
	const ctx = ready();
	if (!ctx) {
		return;
	}
	const t = ctx.currentTime + start;
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = type;
	osc.frequency.value = freq;
	gain.gain.setValueAtTime(0.0001, t);
	gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
	gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
	osc.connect(gain).connect(ctx.destination);
	osc.start(t);
	osc.stop(t + length + 0.05);
}

function noise(start: number, length: number, volume: number, from: number, to: number): void {
	const ctx = ready();
	if (!ctx) {
		return;
	}
	const t = ctx.currentTime + start;
	const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate);
	const data = buffer.getChannelData(0);
	for (let i = 0; i < data.length; i++) {
		data[i] = Math.random() * 2 - 1;
	}
	const source = ctx.createBufferSource();
	source.buffer = buffer;
	const filter = ctx.createBiquadFilter();
	filter.type = "bandpass";
	filter.Q.value = 1.2;
	filter.frequency.setValueAtTime(from, t);
	filter.frequency.exponentialRampToValueAtTime(to, t + length);
	const gain = ctx.createGain();
	gain.gain.setValueAtTime(0.0001, t);
	gain.gain.exponentialRampToValueAtTime(volume, t + length * 0.3);
	gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
	source.connect(filter).connect(gain).connect(ctx.destination);
	source.start(t);
}

// Gem chips clicking together, one click per chip.
export function chips(count: number, delay = 0): void {
	for (let i = 0; i < count; i++) {
		const pitch = 2200 + Math.random() * 600;
		tone(pitch, delay + i * 0.07, 0.07, 0.12, "triangle");
		tone(pitch * 1.5, delay + i * 0.07 + 0.01, 0.05, 0.05, "sine");
	}
}

export function card(delay = 0): void {
	noise(delay, 0.22, 0.25, 600, 3200);
}

export function points(delay = 0): void {
	[784, 988, 1175].forEach((f, i) => tone(f, delay + i * 0.08, 0.3, 0.1));
}

export function noble(): void {
	[523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.12, 0.6, 0.12, "triangle"));
	tone(1568, 0.5, 0.9, 0.06);
}

export function finalRound(): void {
	tone(110, 0, 2.2, 0.25);
	tone(220, 0, 1.6, 0.1);
	tone(330, 0.02, 1.1, 0.05);
}

export function win(): void {
	[523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i * 0.13, i === 5 ? 1.2 : 0.35, 0.12, "triangle"));
}

export function turn(): void {
	tone(660, 0, 0.3, 0.16);
	tone(880, 0.12, 0.4, 0.16);
}

export function vibrate(ms: number): void {
	// Browsers refuse (and log an error) before the first tap on the page.
	const activated = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
	if (soundOn() && activated?.hasBeenActive !== false) {
		navigator.vibrate?.(ms);
	}
}
