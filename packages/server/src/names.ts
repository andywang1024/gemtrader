export const BOT_NAMES = ["墨客", "青衣", "玄机", "素问"];

// Names that would pass for staff or the house AI. Extend the list as moderation needs grow.
const RESERVED = ["管理员", "官方", "系统", "客服", "机器人", "电脑", ...BOT_NAMES];

export const NICKNAME_MIN = 2;
export const NICKNAME_MAX = 12;

export function normalizeNickname(raw: unknown): string {
	return typeof raw === "string" ? raw.normalize("NFKC").trim().replace(/\s+/g, " ") : "";
}

// Returns an error message, or null when the (already normalized) name is acceptable.
export function nicknameProblem(name: string): string | null {
	const length = [...name].length;
	if (length < NICKNAME_MIN || length > NICKNAME_MAX) {
		return `昵称需要 ${NICKNAME_MIN}–${NICKNAME_MAX} 个字`;
	}
	if (/[\p{C}<>&"']/u.test(name)) {
		return "昵称里有不能使用的字符";
	}
	// "AI" as a word of its own (not inside a Latin name such as Kaito) marks the house bots.
	if (/(^|[^a-z])ai([^a-z]|$)/i.test(name) || RESERVED.some((word) => name.includes(word))) {
		return "昵称不能冒充 AI、官方或系统";
	}
	return null;
}
