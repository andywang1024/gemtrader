import {
	GEM_COLORS,
	applyMove,
	availableMoves,
	bonuses,
	canBuy,
	cardById,
	nobleById,
	prestige,
	rankings,
	replay as replayEngine,
	scores,
	tokenTotal,
	type GameState,
	type GemColor,
	type Move,
	type MoveAdvice,
	type PositionAnalysis,
	type Tier,
	TOKEN_COLORS,
	type TokenColor,
} from "gemtrader-engine";
import { GEM_NAME, describeLog, gemList } from "./zh";
import { onStateChange } from "./anim";
import type { ViewerBridge } from "./bgs.svelte";

export interface ReplayState {
	active: boolean;
	current: number;
	end: number;
	state: GameState | null;
}

// A take/reserve that would leave the player above 10 tokens, waiting for them to pick the
// excess to hand back (official rule) before it is sent.
export interface PendingReturn {
	move: Extract<Move, { action: "take" | "take2" | "reserve" }>;
	need: number;
	chosen: TokenColor[];
}

export interface CoachReview {
	player: number;
	move: Move;
	// null when the coach had not finished (or never searched this move).
	mine: MoveAdvice | null;
	best: MoveAdvice | null;
}

const COACH_OPEN_KEY = "gemtrader.coachOpen";

function readCoachOpen(): boolean {
	try {
		return localStorage.getItem(COACH_OPEN_KEY) === "1";
	} catch {
		return false;
	}
}

// Which gems went back over the 10-gem limit is not part of the comparison.
function sameMove(a: Move, b: Move): boolean {
	const { returns: _a, ...baseA } = a as Move & { returns?: unknown };
	const { returns: _b, ...baseB } = b as Move & { returns?: unknown };
	if (baseA.action === "take" && baseB.action === "take") {
		return [...baseA.gems].sort().join() === [...baseB.gems].sort().join();
	}
	return JSON.stringify(baseA) === JSON.stringify(baseB);
}

export class ViewerStore {
	liveState = $state<GameState | null>(null);
	replay = $state<ReplayState>({ active: false, current: 0, end: 0, state: null });
	playerIndex = $state<number | undefined>(undefined);
	avatars = $state<string[]>([]);
	bots = $state<boolean[]>([]);
	preferences = $state<Record<string, unknown>>({});
	gemPick = $state<GemColor[]>([]);
	reserving = $state(false);
	logLines = $state<string[]>([]);
	seenLog = $state(0);
	lastMoveAt = $state<number>(0);
	coach = $state<PositionAnalysis | null>(null);
	coachOpen = $state(readCoachOpen());
	// Keyed by seat, so hot-seat humans each see the review of their own last move.
	coachReviews = $state<Record<number, CoachReview>>({});
	// The card or deck a Coach suggestion refers to, highlighted on the board.
	coachHint = $state<Move | null>(null);
	// A Coach suggestion clicked to play: set up and waiting for the player to confirm it.
	coachPick = $state<Move | null>(null);
	returning = $state<PendingReturn | null>(null);
	// A card clicked to buy, waiting for the player to confirm (a misclick costs a whole turn).
	buyPick = $state<number | null>(null);

	constructor(private bridge: ViewerBridge) {
		bridge.on("state", (state) => this.setState(state));
		bridge.on("player", ({ index }) => {
			this.playerIndex = typeof index === "number" && index >= 0 ? index : undefined;
		});
		bridge.on("avatars", (list) => (this.avatars = list ?? []));
		bridge.on("bots", (list) => (this.bots = list ?? []));
		bridge.on("preferences", (prefs) => (this.preferences = prefs ?? {}));
		bridge.on("state:updated", () => bridge.fetchState());
		bridge.on("gamelog", (payload) => this.onGamelog(payload));
		bridge.on("replay:start", () => this.startReplay());
		bridge.on("replay:to", (to) => this.replayTo(to));
		bridge.on("replay:end", () => this.endReplay());
		bridge.on("coach", (analysis) => (this.coach = analysis));
	}

	// Analysis of the position on the board right now (null while the coach is still thinking).
	get coachNow(): PositionAnalysis | null {
		const s = this.liveState;
		const fresh = s && this.coach && this.coach.moveCount === s.moveCount;
		return fresh && this.coach!.observer === this.playerIndex ? this.coach : null;
	}

	hintedCard(cardId: number): boolean {
		if (this.buyPick === cardId) {
			return true;
		}
		const hint = this.coachHint ?? this.coachPick;
		return !!hint && (hint.action === "buy" || hint.action === "reserve") && hint.cardId === cardId;
	}

	hintedDeck(tier: Tier): boolean {
		const hint = this.coachHint ?? this.coachPick;
		return !!hint && hint.action === "reserve" && hint.cardId === undefined && hint.tier === tier;
	}

	toggleCoach(): void {
		this.coachOpen = !this.coachOpen;
		try {
			localStorage.setItem(COACH_OPEN_KEY, this.coachOpen ? "1" : "0");
		} catch {
			// per-viewer convenience only
		}
	}

	private reviewMove(move: Move): void {
		const player = this.playerIndex;
		if (player === undefined) {
			return;
		}
		const analysis = this.myTurn ? this.coachNow : null;
		if (!analysis || analysis.current !== player) {
			this.coachReviews = { ...this.coachReviews, [player]: { player, move, mine: null, best: null } };
			return;
		}
		const review: CoachReview = {
			player,
			move,
			mine: analysis.moves.find((advice) => sameMove(advice.move, move)) ?? null,
			best: analysis.moves[0] ?? null,
		};
		this.coachReviews = { ...this.coachReviews, [player]: review };
	}

	get state(): GameState | null {
		return this.replay.active ? this.replay.state : this.liveState;
	}

	private setState(state: GameState): void {
		if (!this.replay.active) {
			onStateChange(this.liveState, state, this.playerIndex);
		}
		this.liveState = state;
		this.seenLog = state.log.length;
		this.logLines = describeLog(state, state.log);
		if (!this.replay.active) {
			this.coachHint = null;
			this.coachPick = null;
			this.buyPick = null;
			this.returning = null;
			this.gemPick = [];
			this.reserving = false;
			this.lastMoveAt = Date.now();
		}
		emitLogs(this.bridge, this.logLines);
	}

	private onGamelog(payload: { start: number; end?: number; data: unknown }): void {
		const data = payload?.data as { log?: unknown[] } | undefined;
		const entries = Array.isArray(data?.log) ? (data.log as GameState["log"]) : [];
		const base = this.liveState;
		if (!base || entries.length === 0) {
			this.bridge.fetchState();
			return;
		}
		if (payload.start >= this.logLines.length) {
			this.logLines = [...this.logLines, ...describeLog(base, entries)];
			this.seenLog = base.log.length;
			emitLogs(this.bridge, this.logLines);
		} else {
			this.bridge.fetchState();
		}
	}

	private startReplay(): void {
		const live = this.liveState;
		// Online games withhold the seed until they end, and replaying needs it.
		if (!live || !live.seed) {
			return;
		}
		this.replay = { active: true, current: 0, end: live.log.length, state: replayEngine(live, { to: 0 }) };
		this.bridge.replayInfo({ start: 0, current: 0, end: live.log.length });
	}

	private replayTo(to: number): void {
		const live = this.liveState;
		if (!live || !this.replay.active) {
			return;
		}
		const clamped = Math.max(0, Math.min(to, live.log.length));
		this.replay = { ...this.replay, current: clamped, state: replayEngine(live, { to: clamped }) };
		this.bridge.replayInfo({ start: 0, current: clamped, end: this.replay.end });
	}

	replayToEntry(to: number): void {
		this.replayTo(to);
	}

	private endReplay(): void {
		this.replay = { active: false, current: 0, end: 0, state: null };
	}

	get myTurn(): boolean {
		const s = this.liveState;
		return !!s && !s.ended && this.playerIndex !== undefined && s.current === this.playerIndex && !this.replay.active;
	}

	get spectator(): boolean {
		return this.playerIndex === undefined;
	}

	get moves(): string[] {
		const s = this.liveState;
		if (!s || !this.myTurn || this.playerIndex === undefined) {
			return [];
		}
		return availableMoves(s, this.playerIndex);
	}

	get pendingNobleChoice(): number[] {
		const s = this.liveState;
		if (!s || !this.myTurn) {
			return [];
		}
		return s.pendingNobles;
	}

	get finalRankings(): number[] {
		const s = this.liveState;
		return s && s.ended ? rankings(s) : [];
	}

	get finalScores(): number[] {
		const s = this.liveState;
		return s ? scores(s) : [];
	}

	get myTokens(): number {
		return this.playerIndex !== undefined ? this.tokensOf(this.playerIndex) : 0;
	}

	get canAffordSomething(): boolean {
		const s = this.liveState;
		if (!s || !this.myTurn) {
			return false;
		}
		for (const row of s.table) {
			for (const id of row) {
				if (this.affordable(id)) {
					return true;
				}
			}
		}
		const me = this.playerIndex !== undefined ? s.players[this.playerIndex] : undefined;
		for (const id of me?.reserved ?? []) {
			if (this.affordable(id)) {
				return true;
			}
		}
		return false;
	}

	get bankActive(): boolean {
		const s = this.liveState;
		if (!s || !this.myTurn) {
			return false;
		}
		return GEM_COLORS.some((c) => this.gemEnabled(c));
	}

	// The rules require 3 different gems, or one of each color when fewer than 3 remain in the bank.
	get takeSize(): number {
		const s = this.liveState;
		return s ? Math.min(3, GEM_COLORS.filter((c) => s.bank[c] > 0).length) : 3;
	}

	get takeDraft(): Move | null {
		const pick = this.gemPick;
		if (pick.length === 2 && pick[0] !== undefined && pick[0] === pick[1]) {
			return { action: "take2", color: pick[0] };
		}
		if (pick.length > 0 && pick.length === this.takeSize && new Set(pick).size === pick.length) {
			return { action: "take", gems: pick };
		}
		return null;
	}

	gemEnabled(color: GemColor): boolean {
		const s = this.liveState;
		if (!s || !this.myTurn || s.bank[color] <= 0) {
			return false;
		}
		const pick = this.gemPick;
		const size = this.takeSize;
		if (pick.length === 0) {
			return true;
		}
		const first = pick[0] as GemColor;
		if (pick.length === 1) {
			if (color === first) {
				return s.bank[color] >= 4;
			}
			return size >= 2;
		}
		if (pick.length === 2) {
			return size === 3 && first !== pick[1] && color !== first && color !== pick[1];
		}
		return false;
	}

	get takeHint(): string {
		const s = this.liveState;
		if (!s) {
			return "";
		}
		const pick = this.gemPick;
		if (pick.length === 0) {
			const buyTip =
				(this.canAffordSomething ? "；也可以购买发光的卡牌" : "") +
				(this.canReserveAtAll() ? "；或点击黄金保留一张卡" : "");
			const capTip = this.myTokens >= 8 ? "（宝石超过 10 枚需要退回多余的）" : "";
			if (this.takeSize < 3) {
				return `公库只剩 ${this.takeSize} 种宝石：每种拿 1 枚，或同色拿 2 枚（该色需至少剩 4 枚）${buyTip}${capTip}`;
			}
			return `选 3 枚不同颜色的宝石，或同色拿 2 枚（该色需至少剩 4 枚）${buyTip}${capTip}`;
		}
		if (pick.length === 1) {
			if (this.takeDraft) {
				return `拿取 ${GEM_NAME[pick[0]!]}？（再点一次同色可拿 2 枚）`;
			}
			return this.takeSize === 2
				? "再选一枚宝石（同色 = 拿 2 枚，不同色 = 各拿 1 枚）"
				: "再选一枚宝石（同色 = 拿 2 枚，或再选两种不同颜色 = 拿 3 枚）";
		}
		if (pick.length === 2 && pick[0] === pick[1]) {
			return `拿取 2 枚${GEM_NAME[pick[0]!]}？`;
		}
		if (this.takeDraft) {
			return `拿取 ${gemList(pick)}？`;
		}
		return "再选第三种不同颜色的宝石";
	}

	affordable(cardId: number): boolean {
		const s = this.liveState;
		if (!s || this.playerIndex === undefined) {
			return false;
		}
		return canBuy(s, this.playerIndex, cardId);
	}

	bonusesOf(index: number) {
		const s = this.state;
		if (!s?.players[index]) {
			return { diamond: 0, sapphire: 0, emerald: 0, ruby: 0, onyx: 0 };
		}
		return bonuses(s.players[index]!);
	}

	prestigeOf(index: number): number {
		const s = this.state;
		return s?.players[index] ? prestige(s.players[index]!) : 0;
	}

	tokensOf(index: number): number {
		const s = this.state;
		return s?.players[index] ? tokenTotal(s.players[index]!) : 0;
	}

	card(id: number) {
		return cardById(id);
	}

	noble(id: number) {
		return nobleById(id);
	}

	// Takes reuse the normal gem picking (the bank shows the picks and "Take" confirms);
	// other moves wait in the action bar for confirmation. Clicking the same one again undoes it.
	stageCoachMove(move: Move): void {
		if (!this.myTurn) {
			return;
		}
		const same = this.coachPick === move;
		this.cancel();
		if (same) {
			return;
		}
		this.coachPick = move;
		if (move.action === "take" && !move.returns) {
			this.gemPick = [...move.gems];
		} else if (move.action === "take2" && !move.returns) {
			this.gemPick = [move.color, move.color];
		}
	}

	get coachPickNeedsConfirm(): boolean {
		const pick = this.coachPick;
		return !!pick && ((pick.action !== "take" && pick.action !== "take2") || !!pick.returns);
	}

	confirmCoachMove(): void {
		if (this.coachPick && this.myTurn) {
			this.submit(this.coachPick);
		}
	}

	pickGem(color: GemColor): void {
		if (!this.myTurn || this.returning) {
			return;
		}
		this.coachPick = null;
		this.buyPick = null;
		if (this.reserving) {
			this.reserving = false;
		}
		const pick = this.gemPick;
		if (this.gemEnabled(color) && pick.length < 3) {
			this.gemPick = [...pick, color];
		}
	}

	unpickGem(): void {
		this.coachPick = null;
		this.gemPick = this.gemPick.slice(0, -1);
	}

	unpickGemAt(index: number): void {
		this.coachPick = null;
		this.gemPick = this.gemPick.filter((_, i) => i !== index);
	}

	toggleReserve(): void {
		if (!this.myTurn || !this.canReserveAtAll()) {
			return;
		}
		this.coachPick = null;
		this.buyPick = null;
		this.reserving = !this.reserving;
		if (this.reserving) {
			this.gemPick = [];
		}
	}

	cancel(): void {
		this.returning = null;
		this.coachPick = null;
		this.buyPick = null;
		this.gemPick = [];
		this.reserving = false;
	}

	confirmTake(): void {
		const draft = this.takeDraft;
		if (draft) {
			this.submit(draft);
		}
	}

	canReserveAtAll(): boolean {
		const s = this.liveState;
		if (!s || this.playerIndex === undefined) {
			return false;
		}
		const player = s.players[this.playerIndex];
		return !!player && player.reserved.length < 3;
	}

	clickCard(cardId: number, zone: "table" | "reserved"): void {
		if (!this.myTurn) {
			return;
		}
		if (this.reserving && zone === "table" && this.canReserveAtAll()) {
			this.submit({ action: "reserve", cardId });
			return;
		}
		if (zone === "reserved" && !this.isOwnReserved(cardId)) {
			return;
		}
		if (this.affordable(cardId)) {
			// First click selects the card; the action bar then asks to confirm. Clicking the
			// selected card again deselects it.
			const same = this.buyPick === cardId;
			this.cancel();
			if (!same) {
				this.buyPick = cardId;
			}
		}
	}

	confirmBuy(): void {
		const cardId = this.buyPick;
		if (cardId !== null && this.myTurn && this.affordable(cardId)) {
			this.buyPick = null;
			this.send({ action: "buy", cardId });
		}
	}

	clickDeck(tier: Tier): void {
		if (!this.myTurn || !this.reserving || !this.canReserveAtAll()) {
			return;
		}
		this.submit({ action: "reserve", tier });
	}

	chooseNoble(nobleId: number): void {
		this.send({ action: "noble", nobleId });
	}

	updatePreference(name: string, value: string | boolean | null): void {
		this.preferences = { ...this.preferences, [name]: value };
		this.bridge.updatePreference(name, value);
	}

	private isOwnReserved(cardId: number): boolean {
		const s = this.liveState;
		return !!s && this.playerIndex !== undefined && (s.players[this.playerIndex]?.reserved.includes(cardId) ?? false);
	}

	private gainedBy(move: PendingReturn["move"]): TokenColor[] {
		if (move.action === "take") {
			return move.gems;
		}
		if (move.action === "take2") {
			return [move.color, move.color];
		}
		return (this.liveState?.bank.gold ?? 0) > 0 ? ["gold"] : [];
	}

	// Sends the move, or first asks which tokens to return when it would go above 10.
	private submit(move: Move): void {
		if (move.action !== "take" && move.action !== "take2" && move.action !== "reserve") {
			this.send(move);
			return;
		}
		const need = this.myTokens + this.gainedBy(move).length - 10;
		if (need <= 0 || move.returns?.length === need) {
			this.send(move);
			return;
		}
		this.cancel();
		this.returning = { move, need, chosen: [] };
	}

	// What the player would hold after the pending action, minus the tokens already chosen.
	get returnPool(): { color: TokenColor; n: number }[] {
		const pending = this.returning;
		const me = this.playerIndex !== undefined ? this.liveState?.players[this.playerIndex] : undefined;
		if (!pending || !me) {
			return [];
		}
		const gained = this.gainedBy(pending.move);
		return TOKEN_COLORS.map((color) => ({
			color,
			n: me.tokens[color] + gained.filter((c) => c === color).length - pending.chosen.filter((c) => c === color).length,
		})).filter((entry) => entry.n > 0);
	}

	chooseReturn(color: TokenColor): void {
		const pending = this.returning;
		if (pending && pending.chosen.length < pending.need && this.returnPool.some((e) => e.color === color)) {
			this.returning = { ...pending, chosen: [...pending.chosen, color] };
		}
	}

	unchooseReturn(index: number): void {
		const pending = this.returning;
		if (pending) {
			this.returning = { ...pending, chosen: pending.chosen.filter((_, i) => i !== index) };
		}
	}

	confirmReturn(): void {
		const pending = this.returning;
		if (pending && pending.chosen.length === pending.need && this.myTurn) {
			this.send({ ...pending.move, returns: [...pending.chosen] });
		}
	}

	private send(move: Move): void {
		this.reviewMove(move);
		this.bridge.sendMove(move);
		this.cancel();
		this.applyOptimistic(move);
	}

	// Apply my own move to the local (stripped) state right away so the UI feels
	// instant; the authoritative state from the server reconciles on arrival.
	// Only attempted on my turn with a move that's legal against my view — any
	// failure just skips the optimistic step (the server state will correct it).
	private applyOptimistic(move: Move): void {
		const s = this.liveState;
		if (!s || this.playerIndex === undefined || s.current !== this.playerIndex || this.replay.active) {
			return;
		}
		// Reserving blind from a deck can't be applied on the stripped view (decks
		// are -1 placeholders) — skip the optimistic step and wait for the server.
		// (Table buys/reserves draw a -1 replacement onto the table; the board
		// renders those as face-down placeholders, so they're safe to apply.)
		if (move.action === "reserve" && move.cardId === undefined) {
			return;
		}
		try {
			const clone = JSON.parse(JSON.stringify(s)) as GameState;
			applyMove(clone, move, this.playerIndex);
			this.setState(clone);
		} catch {
			// not applicable against the stripped view — wait for the server state
		}
	}
}

function emitLogs(bridge: ViewerBridge, lines: string[]): void {
	bridge.replaceLog(lines);
}

export function createStore(bridge: ViewerBridge): ViewerStore {
	return new ViewerStore(bridge);
}
