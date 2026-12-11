// Styles for the online lobby screens and the in-game status bar; colours come from lib/theme.css.
export const ONLINE_STYLE = `
	.ol-screen { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
	.ol-card { background: var(--bg-panel); border: 1px solid var(--line); border-radius: 6px; padding: 24px 28px;
		max-width: 480px; width: 100%; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; text-align: center;
		box-shadow: inset 0 0 0 4px var(--bg-panel), inset 0 0 0 5px var(--frame), 0 10px 40px rgba(0, 0, 0, 0.12); }
	.ol-card h1 { margin: 0; font-family: var(--font-display); font-weight: 400; font-size: 34px; letter-spacing: 0.2em; color: var(--vermilion); }
	.ol-sub { margin: -6px 0 0; font-weight: 700; }
	.ol-dim { margin: 0; color: var(--text-dim); font-size: 13px; }
	.ol-small { margin: -6px 0 0; color: var(--text-dim); font-size: 12px; line-height: 1.5; text-align: left; }
	.ol-notice { margin: 0; min-height: 1.2em; color: var(--vermilion); font-size: 13px; }
	.ol-field { display: flex; flex-direction: column; gap: 6px; text-align: left; }
	.ol-label { font-weight: 700; font-size: 14px; }
	.ol-hint { color: var(--vermilion); font-size: 12px; min-height: 1em; }
	.ol-input { font: inherit; font-size: 16px; padding: 8px 10px; border-radius: 4px; border: 1px solid var(--line);
		background: var(--bg-elevated); color: var(--text); }
	.ol-input:focus { outline: 2px solid var(--gold); outline-offset: 1px; }
	.ol-avatars { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
	.ol-avatar-pick { padding: 0; border: 2px solid transparent; border-radius: 50%; background: none; aspect-ratio: 1; cursor: pointer; }
	.ol-avatar-pick img { width: 100%; height: 100%; border-radius: 50%; display: block; object-fit: cover; }
	.ol-avatar-pick { position: relative; transition: transform 0.12s; }
	.ol-avatar-pick[aria-checked="true"] { border-color: var(--gold); box-shadow: 0 0 0 3px var(--gold-soft); transform: scale(1.08); }
	.ol-avatar-pick[aria-checked="true"]::after { content: "✓"; position: absolute; right: -2px; bottom: -2px; width: 20px; height: 20px;
		border-radius: 50%; background: var(--gold); color: #fff; font-size: 13px; font-weight: 800; line-height: 20px; text-align: center; }
	.ol-avatar-pick:disabled { opacity: 0.25; filter: grayscale(1); cursor: not-allowed; }
	.ol-agree { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 14px; text-align: left; }
	.ol-agree input { width: 18px; height: 18px; margin: 0; }
	.ol-link { background: none; border: none; padding: 0; color: var(--gold); text-decoration: underline; cursor: pointer; font: inherit; font-size: 14px; }
	.ol-primary { padding: 10px 16px; font-size: 18px; border-color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); }
	.ol-primary:disabled { opacity: 0.4; box-shadow: none; cursor: default; }
	.ol-or { color: var(--text-dim); font-size: 13px; border-top: 1px solid var(--line); padding-top: 12px; }
	.ol-join-code { display: flex; gap: 8px; }
	.ol-join-code button { flex: none; white-space: nowrap; padding: 0 16px; }
	.ol-solo { align-self: center; font-size: 13px; }
	.ol-levels { display: flex; gap: 2px; }
	.ol-level { padding: 1px 7px; font-size: 12px; }
	.ol-level[aria-pressed="true"] { border-color: var(--gold); color: var(--gold); font-weight: 700; }
	.ol-level:disabled { cursor: default; }
	.ol-level:disabled:not([aria-pressed="true"]) { display: none; }
	.ol-announce { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); z-index: 1400; max-width: min(640px, calc(100vw - 24px));
		display: flex; gap: 10px; align-items: center; padding: 8px 10px 8px 14px; border-radius: 10px;
		background: #fff7e0; color: #5a4300; border: 1px solid #d9a520; box-shadow: 0 4px 16px rgba(0,0,0,.18); font-size: 14px; line-height: 1.4; }
	.ol-announce b { flex: none; color: #a87400; }
	.ol-announce span { flex: 1; overflow-wrap: anywhere; }
	.ol-announce-close { flex: none; border: 0; background: transparent; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 6px; }
	.ol-toasts { position: fixed; top: 52px; right: 12px; z-index: 1300; display: flex; flex-direction: column; gap: 6px;
		align-items: flex-end; pointer-events: none; max-width: min(360px, calc(100vw - 24px)); }
	.ol-toast { background: var(--bg-panel); border: 1px solid var(--frame); border-left: 4px solid var(--gold); border-radius: 4px;
		padding: 6px 10px; font-size: 13px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15); animation: ol-toast-in 0.2s ease-out; }
	@keyframes ol-toast-in { from { opacity: 0; transform: translateY(-6px); } }
	body.ol-offline #app { pointer-events: none; filter: grayscale(0.7); opacity: 0.6; }
	.ol-join-code .ol-input { flex: 1 1 auto; min-width: 0; text-transform: uppercase; letter-spacing: 0.2em; }
	.ol-code { font-size: 40px; font-weight: 700; letter-spacing: 0.3em; color: var(--gold); margin-top: -8px; }
	.ol-row { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
	.ol-seats { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
	.ol-seat { display: flex; align-items: center; gap: 10px; padding: 6px 10px; border-radius: 4px; border: 1px solid var(--line);
		background: var(--bg-elevated); text-align: left; min-height: 44px; }
	.ol-seat.empty { color: var(--text-dim); border-style: dashed; }
	.ol-seat.offline .ol-avatar { filter: grayscale(1); opacity: 0.6; }
	.ol-order { width: 18px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
	.ol-avatar { width: 36px; height: 36px; border-radius: 50%; object-fit: cover; flex: none; }
	.ol-seat-name { font-weight: 700; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.ol-tags { font-size: 12px; color: var(--text-dim); }
	.ol-small-btn { padding: 3px 10px; font-size: 13px; }
	.ol-rematch { background: var(--gold); border-color: var(--gold); color: #2a1d05; font-weight: 700; }
	.ol-add-bot { display: flex; align-items: center; gap: 6px; justify-content: center; font-size: 14px; }
	.ol-add-bot button { min-width: 44px; }
	.ol-settings { display: flex; flex-direction: column; gap: 8px; }
	.ol-setting { display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; border-radius: 4px; border: 1px solid var(--line);
		background: var(--bg-elevated); text-align: left; }
	.ol-setting.locked .ol-choices { opacity: 0.6; }
	.ol-setting-text { display: flex; flex-direction: column; gap: 2px; }
	.ol-choices { display: flex; gap: 6px; }
	.ol-choices button { flex: 1 1 0; padding: 5px 0; font-size: 14px; }
	.ol-choices button[aria-pressed="true"] { border-color: var(--gold); color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); font-weight: 700; }
	.ol-choices button:disabled { cursor: default; }
	.ol-timeout { display: none; position: fixed; top: 56px; left: 50%; transform: translateX(-50%); z-index: 1500; padding: 10px 22px;
		border-radius: 6px; background: var(--vermilion); color: #fff; font-size: 18px; font-weight: 700; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
		pointer-events: none; }
	body.ol-overdue .ol-timeout { display: block; animation: ol-pulse 1s ease-in-out infinite; }
	body.ol-overdue::after { content: ""; position: fixed; inset: 0; z-index: 1400; pointer-events: none;
		box-shadow: inset 0 0 0 4px var(--vermilion), inset 0 0 60px rgba(178, 58, 42, 0.45); animation: ol-pulse 1s ease-in-out infinite; }
	@keyframes ol-pulse { 50% { opacity: 0.55; } }
	@media (prefers-reduced-motion: reduce) { body.ol-overdue .ol-timeout, body.ol-overdue::after { animation: none; } }
	.ol-dialog-body { overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
	.ol-tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
	.ol-tile { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 10px 4px; border-radius: 4px;
		border: 1px solid var(--line); background: var(--bg-elevated); }
	.ol-tile b { font-size: 22px; color: var(--gold); font-variant-numeric: tabular-nums; }
	.ol-tile span { font-size: 12px; color: var(--text-dim); }
	.ol-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
	.ol-table th { text-align: left; font-size: 12px; color: var(--text-dim); font-weight: 600; padding: 4px 6px; border-bottom: 1px solid var(--line); }
	.ol-table td { padding: 6px; border-bottom: 1px solid var(--line); }
	.ol-table tr.ol-me td { color: var(--gold); font-weight: 700; }
	.ol-ladder { margin: 0; color: var(--gold); font-size: 13px; font-weight: 700; }
	.ol-up, .ol-rating.up { color: #2e9e5b; font-weight: 700; }
	.ol-down, .ol-rating.down { color: var(--vermilion); font-weight: 700; }
	.ol-overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); display: flex; align-items: center; justify-content: center;
		padding: 16px; z-index: 2000; }
	.ol-dialog { background: var(--bg-panel); border: 1px solid var(--line); border-radius: 6px; padding: 20px 24px; max-width: 560px;
		width: 100%; max-height: 85vh; display: flex; flex-direction: column; gap: 12px; box-sizing: border-box; }
	.ol-dialog h2 { margin: 0; font-size: 18px; }
	.ol-agreement-text { white-space: pre-wrap; overflow-y: auto; font-size: 14px; line-height: 1.7; text-align: left; }
	.ol-bar { position: sticky; top: 0; z-index: 900; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 16px;
		background: var(--bg-panel); border-bottom: 1px solid var(--line); font-size: 14px; }
	.ol-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--vermilion); flex: none; }
	.ol-dot.on { background: #3fa66b; }
	.ol-room { color: var(--text-dim); }
	.ol-turn { font-weight: 700; }
	.ol-turn.mine { color: var(--gold); }
	body.ol-myturn .ol-bar { background: linear-gradient(90deg, #b8861f, #e3b54a, #b8861f); color: #2a1d05; }
	body.ol-myturn .ol-bar .ol-turn.mine { color: #2a1d05; font-size: 1.15em; letter-spacing: 1px; }
	body.ol-myturn .ol-bar .ol-dim { color: #4a3510; }
	body.ol-myturn::after { content: ""; position: fixed; inset: 0; pointer-events: none; z-index: 950;
		box-shadow: inset 0 0 0 4px #e3b54a, inset 0 0 28px 6px rgba(227, 181, 74, 0.55);
		animation: ol-turn-glow 1.6s ease-in-out infinite; }
	@keyframes ol-turn-glow { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
	.ol-turn-flash { position: fixed; left: 50%; top: 42%; z-index: 2000; pointer-events: none; transform: translate(-50%, -50%);
		padding: 18px 44px; border-radius: 10px; font-size: 40px; font-weight: 800; letter-spacing: 6px; color: #2a1d05;
		background: linear-gradient(180deg, #f1cf6e, #d4a336); border: 2px solid #fff3c4;
		box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35); animation: ol-turn-flash 1.7s ease-out forwards; }
	@keyframes ol-turn-flash {
		0% { opacity: 0; transform: translate(-50%, -50%) scale(0.7); }
		15% { opacity: 1; transform: translate(-50%, -50%) scale(1.06); }
		25% { transform: translate(-50%, -50%) scale(1); }
		75% { opacity: 1; }
		100% { opacity: 0; transform: translate(-50%, -50%) scale(1); } }
	@media (prefers-reduced-motion: reduce) {
		body.ol-myturn::after { animation: none; opacity: 0.9; }
		.ol-turn-flash { animation-duration: 1.7s; animation-timing-function: steps(1, end); } }
	@media (max-width: 640px) { .ol-turn-flash { font-size: 28px; padding: 12px 28px; letter-spacing: 4px; } }
	.ol-clock { font-variant-numeric: tabular-nums; min-width: 3ch; }
	.ol-clock.urgent { color: var(--vermilion); font-weight: 700; }
	.ol-warn { color: var(--vermilion); font-weight: 700; }
	.ol-spacer { flex: 1 1 auto; }
	@media (max-width: 480px) {
		.ol-card { padding: 18px 16px; }
		.ol-code { font-size: 32px; }
		.ol-bar { padding: 6px 10px; font-size: 13px; gap: 6px; }
		.ol-bar .ol-room, .ol-bar .ol-timer-label { display: none; }
		.ol-bar .ol-small-btn { padding: 2px 7px; font-size: 12px; }
		.ol-seat { flex-wrap: wrap; }
		.ol-tiles { grid-template-columns: repeat(2, 1fr); }
	}
`;
