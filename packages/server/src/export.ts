import { createWriteStream } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.js";

// Writes every finished online game as one JSON line: pnpm --filter gemtrader-server export [out.jsonl] [sinceEpochMs]
const here = fileURLToPath(new URL(".", import.meta.url));
const store = new Store(resolve(process.env.DATA_DIR ?? join(here, "../../data")));
const out = resolve(process.argv[2] ?? "online-games.jsonl");
const since = Number(process.argv[3] ?? 0);
const stream = createWriteStream(out);
let count = 0;
// Only full records carry the moves; summaries are left out of the training export.
for (const record of store.games(since)) {
	if (record.detail === "summary") {
		continue;
	}
	stream.write(JSON.stringify(record) + "\n");
	count++;
}
stream.end(() => {
	store.close();
	console.log(`exported ${count} games to ${out}`);
});
