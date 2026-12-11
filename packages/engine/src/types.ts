export const GEM_COLORS = ["diamond", "sapphire", "emerald", "ruby", "onyx"] as const;
export type GemColor = (typeof GEM_COLORS)[number];
export const GOLD = "gold" as const;
export type TokenColor = GemColor | typeof GOLD;
export const TOKEN_COLORS: readonly TokenColor[] = [...GEM_COLORS, GOLD];

export type GemCount = Partial<Record<GemColor, number>>;
export type TokenCount = Partial<Record<TokenColor, number>>;

export type Tier = 1 | 2 | 3;

export interface Card {
	id: number;
	tier: Tier;
	bonus: GemColor;
	points: number;
	cost: Record<GemColor, number>;
}

export interface Noble {
	id: number;
	name: string;
	points: number;
	requirement: Record<GemColor, number>;
}

export interface PlayerState {
	name: string;
	tokens: Record<TokenColor, number>;
	cards: number[];
	reserved: number[];
	// provenance[i] = where reserved[i] came from: "table" (public) or "deck" (secret).
	reservedFrom: ("table" | "deck")[];
	nobles: number[];
	dropped: boolean;
}

export type LogEntry =
	| { type: "start"; players: number; seed: string; options: Record<string, unknown> }
	| { type: "move"; player: number; move: Move }
	| { type: "noble"; player: number; noble: number }
	| { type: "trigger"; player: number }
	| { type: "end"; scores: number[] }
	| { type: "drop"; player: number }
	| { type: "pass"; player: number };

export interface GameState {
	seed: string;
	options: Record<string, unknown>;
	players: PlayerState[];
	bank: Record<TokenColor, number>;
	decks: [number[], number[], number[]];
	table: [number[], number[], number[]];
	nobles: number[];
	current: number;
	pendingNobles: number[];
	lastRound: boolean;
	lastPlayer: number;
	ended: boolean;
	winner: number | null;
	tied: number[] | null;
	moveCount: number;
	log: LogEntry[];
	messages: string[];
}

export type Move =
	// `returns`: tokens handed back when the action would leave the player above 10 (exactly the excess).
	| { action: "take"; gems: GemColor[]; returns?: TokenColor[] }
	| { action: "take2"; color: GemColor; returns?: TokenColor[] }
	| { action: "reserve"; cardId?: number; tier?: Tier; returns?: TokenColor[] }
	| { action: "buy"; cardId: number }
	| { action: "noble"; nobleId: number }
	| { action: "swap"; give: GemColor; receive: GemColor };
