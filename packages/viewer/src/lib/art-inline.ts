// Standalone single-file build (vite --mode standalone swaps this in for ./art): every image is
// inlined as a data URL so the one HTML file plays offline, from file:// or any static host.
const images = import.meta.glob<string>("../../public/art/**/*.webp", {
	eager: true,
	query: "?inline",
	import: "default",
});

export function cardArt(cardId: number): string {
	return images[`../../public/art/cards/${String(cardId).padStart(3, "0")}.webp`] ?? "";
}

export function nobleArt(nobleId: number): string {
	return images[`../../public/art/nobles/${String(nobleId).padStart(2, "0")}.webp`] ?? "";
}

export function avatarArt(avatar: number): string {
	return images[`../../public/art/avatars/${String(avatar).padStart(2, "0")}.webp`] ?? "";
}
