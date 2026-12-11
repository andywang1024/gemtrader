// An in-page replacement for window.confirm: embedded and in-app browsers (WeChat, app
// webviews) often block native dialogs, and a blocked confirm silently returns false.

const STYLE = `
	.cf-overlay { position: fixed; inset: 0; z-index: 2200; background: rgba(0, 0, 0, 0.5); display: flex; align-items: center;
		justify-content: center; padding: 16px; }
	.cf-dialog { background: var(--bg-panel, #f8f1e1); color: var(--text, #2b241c); border: 1px solid var(--line, #d6c6a2);
		border-radius: 6px; padding: 20px 22px; width: 100%; max-width: 380px; box-sizing: border-box; display: flex;
		flex-direction: column; gap: 16px; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35); }
	.cf-message { margin: 0; font-size: 16px; line-height: 1.6; }
	.cf-extra { width: 100%; box-sizing: border-box; font: inherit; font-size: 14px; padding: 6px 8px; }
	.cf-actions { display: flex; gap: 10px; justify-content: flex-end; }
	.cf-actions button { min-width: 84px; padding: 7px 14px; font-size: 15px; }
	.cf-ok { border-color: var(--gold, #a07a24) !important; box-shadow: 0 0 0 2px var(--gold-soft, rgba(160, 122, 36, 0.4)); font-weight: 700; }
	.cf-ok.danger { border-color: var(--vermilion, #b23a2a) !important; color: var(--vermilion, #b23a2a);
		box-shadow: 0 0 0 2px rgba(178, 58, 42, 0.25); }
`;

interface Options {
	ok?: string;
	cancel?: string | null;
	danger?: boolean;
	// Read-only text shown selected under the message (e.g. a link to copy by hand).
	extra?: string;
}

export function confirmDialog(message: string, options: Options = {}): Promise<boolean> {
	if (!document.getElementById("cf-style")) {
		const style = document.createElement("style");
		style.id = "cf-style";
		style.textContent = STYLE;
		document.head.appendChild(style);
	}
	return new Promise((resolve) => {
		const overlay = document.createElement("div");
		overlay.className = "cf-overlay";
		const box = document.createElement("div");
		box.className = "cf-dialog";
		box.setAttribute("role", "alertdialog");
		box.setAttribute("aria-modal", "true");
		const text = document.createElement("p");
		text.className = "cf-message";
		text.textContent = message;
		box.append(text);
		if (options.extra !== undefined) {
			const field = document.createElement("input");
			field.className = "cf-extra";
			field.readOnly = true;
			field.value = options.extra;
			box.append(field);
			window.setTimeout(() => field.select(), 0);
		}
		const actions = document.createElement("div");
		actions.className = "cf-actions";
		const finish = (result: boolean) => {
			document.removeEventListener("keydown", onKey, true);
			overlay.remove();
			resolve(result);
		};
		if (options.cancel !== null) {
			const cancel = document.createElement("button");
			cancel.type = "button";
			cancel.textContent = options.cancel ?? "取消";
			cancel.addEventListener("click", () => finish(false));
			actions.append(cancel);
		}
		const ok = document.createElement("button");
		ok.type = "button";
		ok.className = `cf-ok${options.danger ? " danger" : ""}`;
		ok.textContent = options.ok ?? "确定";
		ok.addEventListener("click", () => finish(true));
		actions.append(ok);
		box.append(actions);
		overlay.append(box);
		overlay.addEventListener("click", (e) => {
			if (e.target === overlay) {
				finish(false);
			}
		});
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				finish(false);
			}
		};
		document.addEventListener("keydown", onKey, true);
		document.body.append(overlay);
		ok.focus();
	});
}
