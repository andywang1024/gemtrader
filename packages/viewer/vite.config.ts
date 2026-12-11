import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Plugin } from "vite";

// `vite build --mode standalone`: the dev harness (lobby + in-browser bots) as one self-contained
// HTML file with scripts, styles and card art inlined, for sharing a game that needs no server.
// `vite build --mode demo`: the same file without the trained network (bots use the heuristic),
// for showing the game to people who must not get the weights.
const STANDALONE_FILE = "中国有宝石.html";
const DEMO_FILE = "中国有宝石-演示版.html";

function standaloneConfig(demo: boolean) {
	const alias = [
		{
			find: /^\.\/(lib\/)?art$/,
			replacement: fileURLToPath(new URL("src/lib/art-inline.ts", import.meta.url)),
		},
	];
	if (demo) {
		alias.push({
			find: /^\.\/bot\/weights(2p)?\.js$/,
			replacement: fileURLToPath(new URL("src/demo-no-weights.ts", import.meta.url)),
		});
	}
	return {
		plugins: [svelte(), inlineIntoHtml(demo ? DEMO_FILE : STANDALONE_FILE)],
		publicDir: false as const,
		resolve: { alias },
		build: {
			outDir: demo ? "dist-demo" : "dist-standalone",
			emptyOutDir: true,
			modulePreload: false,
			assetsInlineLimit: Number.MAX_SAFE_INTEGER,
			rollupOptions: { output: { inlineDynamicImports: true } },
		},
		define: { __DEV__: "false" },
	};
}

function inlineIntoHtml(fileName: string): Plugin {
	return {
		name: "inline-into-html",
		enforce: "post",
		generateBundle(_, bundle) {
			const html = bundle["index.html"];
			if (html?.type !== "asset") {
				return;
			}
			let source = String(html.source);
			for (const [name, item] of Object.entries(bundle)) {
				if (item.type === "chunk") {
					const code = item.code.replace(/<\/script/gi, "<\\/script");
					source = source.replace(
						new RegExp(`<script type="module" crossorigin src="[^"]*${name}"></script>`),
						() => `<script type="module">${code}</script>`
					);
					delete bundle[name];
				} else if (name.endsWith(".css")) {
					source = source.replace(
						new RegExp(`<link rel="stylesheet" crossorigin href="[^"]*${name}">`),
						() => `<style>${String(item.source)}</style>`
					);
					delete bundle[name];
				}
			}
			delete bundle["index.html"];
			this.emitFile({ type: "asset", fileName, source });
		},
	};
}

// `vite build --mode online`: the online-play client (online.html) as a normal multi-file site in
// dist-online, served by packages/server together with the card art and avatars.
const ONLINE_SERVER = process.env.GEMTRADER_SERVER ?? "http://localhost:8787";

export default defineConfig(({ command, mode }) =>
	mode === "online"
		? {
				plugins: [svelte()],
				build: {
					outDir: "dist-online",
					emptyOutDir: true,
					// Online page only. The offline game (index.html) runs the AI in the browser and so
					// carries the network weights; it must never be served from the online server.
					rollupOptions: {
						input: {
							online: fileURLToPath(new URL("online.html", import.meta.url)),
						},
					},
				},
				define: { __DEV__: "false" },
			}
		: mode === "standalone" || mode === "demo"
			? standaloneConfig(mode === "demo")
			: mode === "pages"
				? // `vite build --mode pages`: the same offline game as the standalone file, as a normal
					// multi-file static site in dist-pages with relative URLs (served from a sub-path on
					// GitHub Pages), so the art, scripts and workers load in parallel and cache.
					{
						plugins: [svelte()],
						base: "./",
						build: { outDir: "dist-pages", emptyOutDir: true },
						define: { __DEV__: "false" },
					}
				: {
						plugins: [svelte()],
						build: {
							outDir: "dist",
							emptyOutDir: true,
							cssCodeSplit: false,
							sourcemap: true,
							lib: {
								entry: "src/viewer.ts",
								name: "gemTrader",
								formats: ["iife"],
								fileName: () => "gemtrader-viewer.iife.js",
							},
							rollupOptions: {
								output: {
									assetFileNames: (asset) =>
										asset.names?.some((n) => n.endsWith(".css")) ? "gemtrader-viewer.css" : "[name]-[hash][extname]",
								},
							},
						},
						server: {
							port: 5173,
							strictPort: false,
							proxy: {
								"/ws": { target: ONLINE_SERVER, ws: true },
								"/api": { target: ONLINE_SERVER },
							},
						},
						define: {
							__DEV__: JSON.stringify(command === "serve"),
						},
					}
);
