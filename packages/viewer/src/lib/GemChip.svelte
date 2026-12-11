<script lang="ts">
	import type { TokenColor } from "gemtrader-engine";
	import { GEM_NAME } from "./zh";

	interface Props {
		color: TokenColor;
		count?: number | null;
		size?: "normal" | "small" | "mini";
		clickable?: boolean;
		selected?: boolean;
		dimmed?: boolean;
		onclick?: () => void;
	}

	let {
		color,
		count = null,
		size = "normal",
		clickable = false,
		selected = false,
		dimmed = false,
		onclick,
	}: Props = $props();
</script>

<span
	class="chip gem-{color} {size}"
	class:clickable
	class:selected
	class:empty={dimmed}
	title={GEM_NAME[color]}
	role={clickable ? "button" : undefined}
	tabindex={clickable ? 0 : undefined}
	onclick={clickable ? onclick : undefined}
	onkeydown={clickable && onclick ? (e) => e.key === "Enter" && onclick() : undefined}
>
	{#if count !== null}{count}{/if}
</span>
