<script lang="ts">
	interface Props {
		faceDown?: boolean;
		tier?: 1 | 2 | 3;
	}

	let { faceDown = true, tier }: Props = $props();
</script>

<div
	class="cardback tier-{tier ?? 0}"
	class:faceDown
	title={tier ? `${["一", "二", "三"][tier - 1]}级牌堆盲抽保留的卡` : "盲抽保留的卡"}
>
	{#if tier}
		<span class="roman">{["壹", "贰", "叁"][tier - 1]}</span>
	{:else}
		<span class="glyph">◆</span>
	{/if}
</div>

<style>
	.cardback {
		width: 56px;
		height: 84px;
		border-radius: 6px;
		background: linear-gradient(150deg, #343a49, #23272f 65%, #1b1e25);
		border: 1px solid rgba(0, 0, 0, 0.4);
		box-shadow:
			inset 0 0 0 3px rgba(0, 0, 0, 0.12),
			inset 0 0 0 4px rgba(212, 175, 55, 0.55),
			0 2px 5px rgba(0, 0, 0, 0.4);
		display: flex;
		align-items: center;
		justify-content: center;
		user-select: none;
	}
	.cardback.tier-1 {
		background: linear-gradient(150deg, #2f5d57, #1f403c);
	}
	.cardback.tier-2 {
		background: linear-gradient(150deg, #7a5a2a, #533c1a);
	}
	.cardback.tier-3 {
		background: linear-gradient(150deg, #8a2f24, #5e1f18);
	}
	.roman {
		font-family: var(--font-display);
		font-size: 20px;
		color: #f1d58a;
	}
	.glyph {
		font-size: 18px;
		color: rgba(212, 175, 55, 0.5);
	}
</style>
