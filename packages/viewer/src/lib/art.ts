// Card art ships beside the bundle (dist/art, copied from public/art), so in the BGS build the
// base is resolved against this script's own URL; currentScript is only set while the IIFE runs.
const script = typeof document === "undefined" ? null : (document.currentScript as HTMLScriptElement | null);
const base = __DEV__ || !script?.src ? `${import.meta.env.BASE_URL}art/` : new URL("art/", script.src).href;

export function cardArt(cardId: number): string {
	return `${base}cards/${String(cardId).padStart(3, "0")}.webp`;
}

export function nobleArt(nobleId: number): string {
	return `${base}nobles/${String(nobleId).padStart(2, "0")}.webp`;
}

export function avatarArt(avatar: number): string {
	return `${base}avatars/${String(avatar).padStart(2, "0")}.webp`;
}
