import type { IncomingMessage } from "node:http";

// Abuse limits for a server reachable from the internet (through a tunnel or a reverse proxy).
export const LIMITS = {
	// Open WebSocket connections from one address, and in total.
	connectionsPerIp: 12,
	connectionsTotal: 300,
	// Messages per connection: a burst of this many, refilled at this rate per second.
	messageBurst: 40,
	messagesPerSecond: 8,
	// Rooms one address may create per window, against create/close churn. Open rooms per address
	// (ROOMS_PER_IP) and in total (MAX_ROOMS) are capped in lobby.ts.
	roomsPerIpWindow: 10,
	roomWindowMs: 10 * 60_000,
};

// The server listens on 127.0.0.1 only, so every request comes from this machine or from the
// tunnel. Cloudflare sets CF-Connecting-IP to the visitor's address; a visitor cannot forge it
// because Cloudflare overwrites it. Without the header (local browser), use the socket address.
export function clientIp(req: IncomingMessage): string {
	const header = req.headers["cf-connecting-ip"];
	const value = Array.isArray(header) ? header[0] : header;
	if (value && /^[0-9a-fA-F:.]{2,45}$/.test(value)) {
		return value;
	}
	return req.socket.remoteAddress ?? "unknown";
}

export class TokenBucket {
	private tokens: number;
	private last = Date.now();

	constructor(
		private readonly burst: number,
		private readonly perSecond: number
	) {
		this.tokens = burst;
	}

	take(): boolean {
		const now = Date.now();
		this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSecond);
		this.last = now;
		if (this.tokens < 1) {
			return false;
		}
		this.tokens -= 1;
		return true;
	}
}

// Counts events per key inside a sliding window.
export class WindowCounter {
	private readonly hits = new Map<string, number[]>();

	constructor(
		private readonly max: number,
		private readonly windowMs: number
	) {}

	allow(key: string, now = Date.now()): boolean {
		const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
		if (recent.length >= this.max) {
			this.hits.set(key, recent);
			return false;
		}
		recent.push(now);
		this.hits.set(key, recent);
		return true;
	}

	prune(now = Date.now()): void {
		for (const [key, times] of this.hits) {
			if (times.every((t) => now - t >= this.windowMs)) {
				this.hits.delete(key);
			}
		}
	}
}
