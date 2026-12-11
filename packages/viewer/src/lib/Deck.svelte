<script lang="ts">
	import type { Tier } from "gemtrader-engine";

	interface Props {
		tier: Tier;
		count: number;
		selectable?: boolean;
		hinted?: boolean;
		onclick?: () => void;
	}

	let { tier, count, selectable = false, hinted = false, onclick }: Props = $props();
</script>

<div
	class="deck tier-{tier}"
	data-tier={tier}
	class:selectable
	class:hinted
	class:empty={count === 0}
	role={selectable ? "button" : undefined}
	tabindex={selectable ? 0 : undefined}
	onclick={selectable && count > 0 ? onclick : undefined}
	onkeydown={selectable && onclick && count > 0 ? (e) => e.key === "Enter" && onclick() : undefined}
>
	<span class="roman">{["壹", "贰", "叁"][tier - 1]}</span>
	<span class="count">{count}</span>
</div>

<style>
	.deck {
		width: var(--card-w);
		height: var(--card-h);
		border-radius: 8px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 6px;
		border: 1px solid rgba(0, 0, 0, 0.4);
		box-shadow:
			inset 0 0 0 4px rgba(0, 0, 0, 0.12),
			inset 0 0 0 5px rgba(212, 175, 55, 0.55),
			0 3px 8px rgba(0, 0, 0, 0.45);
		transition:
			transform 0.16s ease,
			box-shadow 0.16s ease;
		user-select: none;
	}
	.deck.tier-1 {
		background: linear-gradient(150deg, #2f5d57, #1f403c);
	}
	.deck.tier-2 {
		background: linear-gradient(150deg, #7a5a2a, #533c1a);
	}
	.deck.tier-3 {
		background: linear-gradient(150deg, #8a2f24, #5e1f18);
	}
	.roman {
		font-family: var(--font-display);
		font-size: 30px;
		color: #f1d58a;
		text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
	}
	.count {
		font-size: 12px;
		color: rgba(255, 255, 255, 0.65);
	}
	.deck.selectable {
		cursor: pointer;
	}
	.deck.selectable:hover {
		transform: translateY(-6px);
		box-shadow: 0 10px 18px rgba(0, 0, 0, 0.55);
		outline: 2px solid var(--gold);
	}
	.deck.hinted {
		outline: 3px solid var(--sapphire);
		outline-offset: 2px;
		transform: translateY(-4px);
		animation: coachHint 1s ease-in-out infinite;
	}
	@keyframes coachHint {
		50% {
			outline-color: color-mix(in srgb, var(--sapphire) 35%, transparent);
		}
	}
	.deck.empty {
		opacity: 0.35;
	}
</style>
