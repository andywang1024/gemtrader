<script lang="ts">
	import { GEM_COLORS, cardById, nobleById, type Move } from "gemtrader-engine";
	import GemChip from "./GemChip.svelte";
	import { TIER_NAME } from "./zh";

	interface Props {
		move: Move;
	}

	let { move }: Props = $props();

	const costOf = (cardId: number) => {
		const cost = cardById(cardId).cost;
		return GEM_COLORS.filter((color) => cost[color] > 0).map((color) => ({ color, n: cost[color] }));
	};
</script>

{#snippet cost(cardId: number)}
	<span class="cost" title="卡牌价格">
		{#each costOf(cardId) as c (c.color)}<GemChip color={c.color} count={c.n} size="mini" />{/each}
	</span>
{/snippet}

<span class="move">
	{#if move.action === "take"}
		拿取 {#each move.gems as color (color)}<GemChip {color} size="mini" />{/each}
	{:else if move.action === "take2"}
		拿取 2 枚 <GemChip color={move.color} size="mini" /><GemChip color={move.color} size="mini" />
	{:else if move.action === "reserve" && move.cardId !== undefined}
		{@const card = cardById(move.cardId)}
		保留{TIER_NAME[card.tier]}
		<GemChip color={card.bonus} size="mini" />{card.points > 0 ? ` ${card.points} 分` : ""}
		{@render cost(move.cardId)}
	{:else if move.action === "reserve"}
		从{move.tier ? TIER_NAME[move.tier] : ""}牌堆盲抽保留
	{:else if move.action === "buy"}
		{@const card = cardById(move.cardId)}
		购买{TIER_NAME[card.tier]}
		<GemChip color={card.bonus} size="mini" />{card.points > 0 ? ` +${card.points}` : ""}
		{@render cost(move.cardId)}
	{:else if move.action === "swap"}
		用 <GemChip color={move.give} size="mini" /> 换 <GemChip color={move.receive} size="mini" />
	{:else if move.action === "noble"}
		{@const req = nobleById(move.nobleId).requirement}
		选择贵族
		{#each GEM_COLORS.filter((c) => (req[c] ?? 0) > 0) as color (color)}<GemChip
				{color}
				count={req[color]}
				size="mini"
			/>{/each}
	{/if}
	{#if "returns" in move && move.returns?.length}
		<span class="returns" title="为保持 10 枚以内而退回的宝石">
			→ 退回 {#each move.returns as color, i (i)}<GemChip {color} size="mini" />{/each}
		</span>
	{/if}
</span>

<style>
	.move {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		flex: 1 1 auto;
	}
	.returns {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		margin-left: 4px;
		color: var(--text-dim);
	}
	.cost {
		display: inline-flex;
		gap: 2px;
		margin-left: 4px;
		padding-left: 6px;
		border-left: 1px solid var(--line);
	}
</style>
