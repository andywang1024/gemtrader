import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlib, gzip } from "node:zlib";
import { WebSocketServer } from "ws";
import { startAdmin } from "./admin.js";
import { AiPool } from "./ai-pool.js";
import { AGREEMENT_TEXT, AGREEMENT_TITLE, AGREEMENT_VERSION } from "./agreement.js";
import { clientIp, LIMITS, TokenBucket, WindowCounter } from "./guard.js";
import { Lobby } from "./lobby.js";
import { Store } from "./store.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
// Loopback only: the public reaches the server through the tunnel, never directly, and other
// machines on the LAN cannot connect. Set HOST=0.0.0.0 only for a deliberate LAN test.
const HOST = process.env.HOST ?? "127.0.0.1";
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(here, "../../../viewer/dist-online"));
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../data"));
// The administrator's page: always on 127.0.0.1 and never the port the tunnel forwards. 0 turns it off.
const ADMIN_PORT = Number(process.env.ADMIN_PORT ?? 8790);

// Only these file types are ever served; anything else in the folder is a 404.
const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".mp3": "audio/mpeg",
	".ogg": "audio/ogg",
	".wav": "audio/wav",
	".wasm": "application/wasm",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".wasm"]);

const SECURITY_HEADERS: Record<string, string> = {
	"x-content-type-options": "nosniff",
	"x-frame-options": "DENY",
	"referrer-policy": "no-referrer",
	"cross-origin-opener-policy": "same-origin",
	"permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
	"content-security-policy": [
		"default-src 'self'",
		"script-src 'self' 'wasm-unsafe-eval'",
		"worker-src 'self' blob:",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"media-src 'self' data: blob:",
		"font-src 'self' data:",
		"connect-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'none'",
	].join("; "),
};

interface Packed {
	etag: string;
	raw: Buffer;
	br?: Buffer;
	gz?: Buffer;
}

// Text files are read and compressed once at startup (the 10 MB game bundle shrinks several
// times over), then served from memory. Until compression finishes, the raw bytes are sent.
const packed = new Map<string, Packed>();
async function packStatic(): Promise<void> {
	const started = Date.now();
	const walk = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
			e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []
		);
	let rawBytes = 0;
	let brBytes = 0;
	for (const file of walk(STATIC_DIR)) {
		if (!COMPRESSIBLE.has(extname(file))) {
			continue;
		}
		const raw = readFileSync(file);
		const stat = statSync(file);
		const entry: Packed = { etag: `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`, raw };
		packed.set(file, entry);
		const [br, gz] = await Promise.all([
			promisify(brotliCompress)(raw, {
				params: { [zlib.BROTLI_PARAM_QUALITY]: 9, [zlib.BROTLI_PARAM_SIZE_HINT]: raw.length },
			}),
			promisify(gzip)(raw, { level: 9 }),
		]);
		entry.br = br;
		entry.gz = gz;
		rawBytes += raw.length;
		brBytes += br.length;
	}
	console.log(
		`[gemtrader-server] compressed static files ${(rawBytes / 1e6).toFixed(1)} MB -> ${(brBytes / 1e6).toFixed(1)} MB (br) in ${Date.now() - started} ms`
	);
}

function resolveStatic(pathname: string): string | null {
	let path: string;
	try {
		path = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	if (path.includes("\0") || path.includes("\\")) {
		return null;
	}
	if (path === "/") {
		path = "/online.html";
	}
	const file = normalize(join(STATIC_DIR, path));
	const rel = relative(STATIC_DIR, file);
	if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`) || !file.startsWith(STATIC_DIR + sep)) {
		return null;
	}
	// No dotfiles, and only known file types.
	if (rel.split(sep).some((part) => part.startsWith(".")) || !MIME[extname(file)]) {
		return null;
	}
	try {
		return statSync(file).isFile() ? file : null;
	} catch {
		return null;
	}
}

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
	const file = resolveStatic(pathname);
	if (!file) {
		res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" }).end("not found");
		return;
	}
	const relUrl = "/" + relative(STATIC_DIR, file).split(sep).join("/");
	// Hashed bundles never change; card art and avatars change only with a release.
	const cache = relUrl.startsWith("/assets/")
		? "public, max-age=31536000, immutable"
		: relUrl.startsWith("/art/")
			? "public, max-age=604800"
			: "no-cache";
	const headers: Record<string, string> = {
		...SECURITY_HEADERS,
		"content-type": MIME[extname(file)]!,
		"cache-control": cache,
	};
	const entry = packed.get(file);
	if (entry) {
		headers["etag"] = entry.etag;
		headers["vary"] = "Accept-Encoding";
		if (req.headers["if-none-match"] === entry.etag) {
			res.writeHead(304, headers).end();
			return;
		}
		const accept = String(req.headers["accept-encoding"] ?? "");
		let body = entry.raw;
		if (entry.br && /\bbr\b/.test(accept)) {
			body = entry.br;
			headers["content-encoding"] = "br";
		} else if (entry.gz && /\bgzip\b/.test(accept)) {
			body = entry.gz;
			headers["content-encoding"] = "gzip";
		}
		headers["content-length"] = String(body.length);
		res.writeHead(200, headers);
		res.end(req.method === "HEAD" ? undefined : body);
		return;
	}
	res.writeHead(200, headers);
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	const stream = createReadStream(file);
	stream.on("error", () => res.destroy());
	stream.pipe(res);
}

const store = new Store(DATA_DIR);
const pool = new AiPool();
const lobby = new Lobby(store, pool);
if (ADMIN_PORT > 0 && ADMIN_PORT !== PORT) {
	startAdmin(lobby, { port: ADMIN_PORT, dataDir: DATA_DIR });
}

const server = createServer((req, res) => {
	try {
		const url = new URL(req.url ?? "/", "http://localhost");
		if (req.method !== "GET" && req.method !== "HEAD") {
			res.writeHead(405, SECURITY_HEADERS).end();
			return;
		}
		if (url.pathname === "/api/agreement") {
			res.writeHead(200, { ...SECURITY_HEADERS, "content-type": MIME[".json"]!, "cache-control": "no-cache" });
			res.end(JSON.stringify({ version: AGREEMENT_VERSION, title: AGREEMENT_TITLE, text: AGREEMENT_TEXT }));
			return;
		}
		serveStatic(req, res, url.pathname);
	} catch (error) {
		console.error("[http] request failed", error);
		if (!res.headersSent) {
			res.writeHead(400, SECURITY_HEADERS);
		}
		res.end();
	}
});
// Drop slow or stuck clients instead of holding sockets open for them.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 10_000;
server.maxHeadersCount = 60;
server.on("clientError", (_error, socket) => socket.destroy());

const perIp = new Map<string, number>();
let open = 0;
const roomCreations = new WindowCounter(LIMITS.roomsPerIpWindow, LIMITS.roomWindowMs);

const wss = new WebSocketServer({
	server,
	path: "/ws",
	maxPayload: 16 * 1024,
	perMessageDeflate: false,
	verifyClient: ({ req }: { req: IncomingMessage }) => {
		const ip = clientIp(req);
		return open < LIMITS.connectionsTotal && (perIp.get(ip) ?? 0) < LIMITS.connectionsPerIp;
	},
});
wss.on("error", (error) => console.error("[ws] server error", error));
wss.on("connection", (socket, req) => {
	const ip = clientIp(req);
	open++;
	perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
	const bucket = new TokenBucket(LIMITS.messageBurst, LIMITS.messagesPerSecond);
	const client = lobby.connect((message) => {
		if (socket.readyState === socket.OPEN) {
			socket.send(JSON.stringify(message));
		}
	});
	client.ip = ip;
	client.mayCreateRoom = () => roomCreations.allow(ip);
	let alive = true;
	socket.on("pong", () => (alive = true));
	const ping = setInterval(() => {
		if (!alive) {
			socket.terminate();
			return;
		}
		alive = false;
		socket.ping();
	}, 20_000);
	socket.on("error", () => socket.terminate());
	socket.on("message", (data, isBinary) => {
		if (!bucket.take()) {
			socket.close(1008, "too many messages");
			return;
		}
		if (isBinary) {
			return;
		}
		try {
			lobby.receive(client, data.toString());
		} catch (error) {
			console.error("[ws] message failed", error);
		}
	});
	socket.on("close", () => {
		clearInterval(ping);
		open--;
		const left = (perIp.get(ip) ?? 1) - 1;
		if (left > 0) {
			perIp.set(ip, left);
		} else {
			perIp.delete(ip);
		}
		lobby.disconnect(client);
	});
});

const sweep = setInterval(() => {
	lobby.sweep();
	roomCreations.prune();
}, 60_000);

server.listen(PORT, HOST, () => {
	console.log(`[gemtrader-server] http://${HOST}:${PORT}  static=${STATIC_DIR}  data=${DATA_DIR}`);
	packStatic().catch((error) => console.error("[gemtrader-server] compression failed, serving raw files", error));
});

function shutdown(): void {
	clearInterval(sweep);
	lobby.dispose();
	wss.close();
	server.close();
	void pool.close().finally(() => {
		store.close();
		process.exit(0);
	});
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
