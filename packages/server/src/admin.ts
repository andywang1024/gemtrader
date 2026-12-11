import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { ADMIN_PAGE, ADMIN_SCRIPT } from "./admin-page.js";
import type { Lobby } from "./lobby.js";
import { RoomError } from "./room.js";

// The administrator's page. Three locks keep it to the owner of this computer:
// 1. It listens on its own port on 127.0.0.1. The tunnel forwards only the game port, so nobody
//    outside this computer has any way to reach it.
// 2. Every API call must carry a secret made fresh at each start and written only to a local
//    file (the ops script opens the page with it). Another web site open in the owner's browser
//    can send requests to 127.0.0.1, but it does not know the secret, and a custom header from a
//    foreign origin needs a CORS approval this server never gives.
// 3. The Host and Origin headers must name this page, which stops DNS-rebinding tricks.
// Every action is appended to admin-actions.log in the data folder.

const MAX_BODY = 4096;
const MAX_ANNOUNCEMENT = 200;

const HEADERS: Record<string, string> = {
	"x-content-type-options": "nosniff",
	"x-frame-options": "DENY",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function startAdmin(lobby: Lobby, options: { port: number; dataDir: string }): void {
	const { port, dataDir } = options;
	const secret = randomBytes(24).toString("hex");
	const secretFile = join(dataDir, "admin-token.txt");
	writeFileSync(secretFile, secret, { mode: 0o600 });
	const logFile = join(dataDir, "admin-actions.log");
	const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	const origins = new Set([...hosts].map((h) => `http://${h}`));

	const record = (line: string) => {
		const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
		console.log(`[admin] ${line}`);
		try {
			appendFileSync(logFile, `${stamp}  ${line}\n`);
		} catch (error) {
			console.error("[admin] could not write the action log", error);
		}
	};

	const send = (res: ServerResponse, status: number, body: unknown) => {
		res.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8" });
		res.end(JSON.stringify(body));
	};

	const authorized = (req: IncomingMessage) => {
		const given = Buffer.from(String(req.headers["x-admin-token"] ?? ""));
		const wanted = Buffer.from(secret);
		return given.length === wanted.length && timingSafeEqual(given, wanted);
	};

	const readBody = (req: IncomingMessage) =>
		new Promise<Record<string, unknown>>((resolve, reject) => {
			let size = 0;
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_BODY) {
					reject(new Error("too large"));
					req.destroy();
					return;
				}
				chunks.push(chunk);
			});
			req.on("end", () => {
				try {
					const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
					resolve(typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
				} catch (error) {
					reject(error);
				}
			});
			req.on("error", reject);
		});

	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		// Anything that came through Cloudflare, or names another host, is not the owner.
		if (req.headers["cf-connecting-ip"] || req.headers["cf-ray"] || !hosts.has(String(req.headers.host ?? ""))) {
			res.writeHead(403, HEADERS).end();
			return;
		}
		const origin = req.headers.origin;
		if (origin !== undefined && !origins.has(origin)) {
			res.writeHead(403, HEADERS).end();
			return;
		}
		const path = new URL(req.url ?? "/", "http://localhost").pathname;
		if (req.method === "GET" && path === "/") {
			res.writeHead(200, { ...HEADERS, "content-type": "text/html; charset=utf-8" }).end(ADMIN_PAGE);
			return;
		}
		if (req.method === "GET" && path === "/admin.js") {
			res.writeHead(200, { ...HEADERS, "content-type": "text/javascript; charset=utf-8" }).end(ADMIN_SCRIPT);
			return;
		}
		if (!path.startsWith("/api/")) {
			res.writeHead(404, HEADERS).end();
			return;
		}
		if (!authorized(req)) {
			send(res, 401, { error: "管理暗号不对或已经过期（服务器重启后会换新的），请重新双击 admin-online.cmd 打开" });
			return;
		}
		if (req.method === "GET" && path === "/api/state") {
			send(res, 200, lobby.adminSnapshot());
			return;
		}
		if (req.method !== "POST" || req.headers["content-type"] !== "application/json") {
			res.writeHead(405, HEADERS).end();
			return;
		}
		const body = await readBody(req);
		const code = typeof body.code === "string" ? body.code : "";
		switch (path) {
			case "/api/kick": {
				const key = typeof body.key === "string" ? body.key : "";
				const name = lobby.adminKick(code, key);
				record(`踢出 房间 ${code} 的 ${name}（设备 ${key.slice(0, 8)}）`);
				break;
			}
			case "/api/close":
				lobby.adminClose(code);
				record(`关闭 房间 ${code}`);
				break;
			case "/api/maintenance": {
				const on = body.on === true;
				lobby.setMaintenance(on);
				record(on ? "打开 维护模式" : "关闭 维护模式");
				break;
			}
			case "/api/announce": {
				const text = typeof body.message === "string" ? body.message.trim().slice(0, MAX_ANNOUNCEMENT) : "";
				lobby.announce(text || null);
				record(text ? `发布 公告：${text}` : "撤下 公告");
				break;
			}
			default:
				res.writeHead(404, HEADERS).end();
				return;
		}
		send(res, 200, lobby.adminSnapshot());
	};

	const server = createServer((req, res) => {
		handle(req, res).catch((error: unknown) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			if (error instanceof RoomError) {
				send(res, 400, { error: error.message });
			} else {
				console.error("[admin] request failed", error);
				send(res, 400, { error: "请求无效" });
			}
		});
	});
	server.headersTimeout = 15_000;
	server.requestTimeout = 30_000;
	server.on("clientError", (_error, socket) => socket.destroy());
	// Always loopback, whatever HOST the game server uses.
	server.listen(port, "127.0.0.1", () => {
		console.log(`[admin] http://127.0.0.1:${port}  (secret in ${secretFile})`);
	});
}
