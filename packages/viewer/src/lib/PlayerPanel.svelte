<script lang="ts">
	import { GEM_COLORS, PRESTIGE_TARGET, type GameState } from "gemtrader-engine";
	import { playerColor } from "gemtrader-engine";
	import type { ViewerStore } from "./store.svelte";
	import GemChip from "./GemChip.svelte";
	import Card from "./Card.svelte";
	import CardBack from "./CardBack.svelte";
	import { GEM_NAME } from "./zh";

	interface Props {
		state: GameState;
		store: ViewerStore;
		index: number;
		onNameClick?: (index: number) => void;
	}

	let { state, store, index, onNameClick }: Props = $props();

	const player = $derived(state.players[index]!);
	const isCurrent = $derived(state.current === index && !state.ended);
	const isMe = $derived(store.playerIndex === index);
	const bonus = $derived(store.bonusesOf(index));
	const bonusList = $derived(GEM_COLORS.map((c) => ({ color: c, n: bonus[c] })).filter((x) => x.n > 0));
	const bonusOf = (color: (typeof GEM_COLORS)[number]) => bonus[color];
	const avatar = $derived(store.avatars[index]);
	const isBot = $derived(store.bots[index] === true);
	const appearance = $derived(
		store.preferences.bgs as
			| { playerColors?: string[]; players?: { pro?: boolean }[]; supporterBadge?: { url: string; label: string } }
			| undefined
	);
	const color = $derived(
		appearance?.playerColors?.[index] && /^#[a-f0-9]{6}$/i.test(appearance.playerColors[index]!)
			? appearance.playerColors[index]!
			: playerColor(index)
	);
	const badge = $derived(appearance?.players?.[index]?.pro ? appearance.supporterBadge : undefined);
	const initial = $derived((player.name.trim()[0] ?? "?").toUpperCase());
</script>

<div
	class="panel"
	data-seat={index}
	class:current={isCurrent}
	class:dropped={player.dropped}
	class:me={isMe}
	style="--pc: {color}"
>
	<div class="head">
		<button class="identity" onclick={() => onNameClick?.(index)} title={player.name}>
			<span class="order" title="行动顺序：第 {index + 1} 位">{index + 1}</span>
			<span class="portrait">
				{#if avatar}
					<img class="avatar" src={avatar} alt="" referrerpolicy="no-referrer" />
				{:else}
					<span class="avatar fallback" style="--pc: {color}">{initial}</span>
				{/if}
				{#if isBot}<span class="ai-badge" title="AI 玩家">AI</span>{/if}
				{#if badge}<img class="supporter-badge" src={badge.url} alt={badge.label} title={badge.label} />{/if}
			</span>
			<span class="name">{player.name}</span>
			{#if index === state.lastPlayer && !state.ended}
				<span
					class="closer"
					title="最后行动的玩家：此人行动后一轮结束（有人达到 {PRESTIGE_TARGET} 声望时，游戏也在此结束）">⊣</span
				>
			{/if}
		</button>
		<span class="prestige" title="声望：率先达到 {PRESTIGE_TARGET} 分即进入最后一轮">
			{store.prestigeOf(index)}<span class="target">/{PRESTIGE_TARGET}</span>
		</span>
	</div>

	<div class="row gems">
		{#each GEM_COLORS as color (color)}
			{@const tokens = player.tokens[color]}
			{@const bonus = bonusOf(color)}
			{#if tokens > 0 || bonus > 0}
				<span
					class="gem-col"
					data-color={color}
					title="{GEM_NAME[color]}：{tokens} 枚{bonus > 0 ? `，另有 ${bonus} 张卡牌加成` : ''}"
				>
					<GemChip {color} count={tokens} size="small" dimmed={tokens === 0} />
					{#if bonus > 0}
						<span class="bonus-badge gem-{color}">{bonus}</span>
					{/if}
				</span>
			{/if}
		{/each}
		{#if player.tokens.gold > 0}
			<span class="gem-col" data-color="gold" title="黄金：{player.tokens.gold} 枚">
				<GemChip color="gold" count={player.tokens.gold} size="small" />
			</span>
		{/if}
		{#if store.tokensOf(index) === 0 && bonusList.length === 0}
			<span class="none">暂无宝石</span>
		{/if}
		{#if player.nobles.length > 0}
			<span class="nobles" title="贵族">♛ {player.nobles.length}</span>
		{/if}
	</div>

	{#if player.reserved.length > 0}
		<div class="row my-reserved">
			{#each player.reserved as cardId, i (cardId + ":" + i)}
				{#if cardId >= 0}
					<!-- visible: own cards, or opponents' table-reserved cards (public info) -->
					<Card
						{cardId}
						mini
						hinted={isMe && store.hintedCard(cardId)}
						affordable={isMe && store.myTurn && store.affordable(cardId)}
						selectable={isMe && store.myTurn && store.affordable(cardId)}
						onclick={isMe ? () => store.clickCard(cardId, "reserved") : undefined}
					/>
				{:else}
					<!-- -tier: a secret reserved card; only the deck it came from is public -->
					<CardBack tier={cardId === -1 || cardId === -2 || cardId === -3 ? (-cardId as 1 | 2 | 3) : undefined} />
				{/if}
			{/each}
		</div>
	{/if}
</div>

<style>
	.panel {
		background: var(--bg-panel);
		border: 1px solid var(--line);
		border-left: 4px solid var(--pc);
		border-radius: var(--radius);
		padding: 12px 18px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 220px;
		transition:
			box-shadow 0.2s ease,
			border-color 0.2s ease;
	}
	.panel.current {
		border-color: var(--pc);
		box-shadow:
			0 0 0 1px var(--pc),
			0 0 14px color-mix(in srgb, var(--pc) 40%, transparent);
	}
	.panel.me {
		background: var(--bg-elevated);
	}
	.panel.dropped {
		opacity: 0.45;
		filter: grayscale(0.8);
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
	}
	.identity {
		display: flex;
		align-items: center;
		gap: 8px;
		background: none;
		border: none;
		padding: 0;
		min-width: 0;
	}
	.identity:hover {
		border: none;
	}
	.identity:hover .name {
		color: var(--gold);
	}
	.portrait {
		position: relative;
		display: inline-flex;
		flex-shrink: 0;
	}
	.supporter-badge {
		position: absolute;
		top: -3px;
		left: -3px;
		width: 14px;
		height: 14px;
	}
	.ai-badge {
		position: absolute;
		right: -5px;
		bottom: -3px;
		padding: 0 3px;
		border-radius: 4px;
		background: var(--jade);
		color: #fff;
		font-size: 9px;
		font-weight: 800;
		line-height: 13px;
		letter-spacing: 0.02em;
		pointer-events: none;
	}
	.avatar {
		width: 30px;
		height: 30px;
		border-radius: 50%;
		object-fit: cover;
		border: 2px solid var(--pc);
		flex-shrink: 0;
	}
	.avatar.fallback {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: color-mix(in srgb, var(--pc) 30%, var(--bg-elevated));
		color: var(--text);
		font-weight: 800;
		font-size: 14px;
	}
	.name {
		font-weight: 700;
		color: var(--text);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.prestige {
		font-weight: 800;
		color: var(--gold);
		font-size: 16px;
	}
	.prestige .target {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-dim);
	}
	.order {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: color-mix(in srgb, var(--pc) 25%, var(--bg-elevated));
		border: 1px solid var(--pc);
		color: var(--text);
		font-size: 10px;
		font-weight: 800;
		flex-shrink: 0;
	}
	.closer {
		color: var(--text-dim);
		font-size: 13px;
		font-weight: 700;
		margin-left: 2px;
	}
	.row {
		display: flex;
		gap: 5px;
		align-items: center;
		flex-wrap: wrap;
		min-height: 20px;
	}
	/* Each gem color is one column: the round token chip plus, when the player
	   owns cards of that color, a small square bonus badge (matching the card
	   bonus pip) showing how many permanent gems those cards provide. */
	.gem-col {
		position: relative;
		display: inline-flex;
		align-items: center;
	}
	.bonus-badge {
		position: absolute;
		bottom: -4px;
		right: -5px;
		min-width: 14px;
		height: 14px;
		padding: 0 2px;
		border-radius: 3px;
		background: var(--gem);
		border: 1px solid color-mix(in srgb, var(--gem) 55%, #000);
		color: #fff;
		font-size: 9px;
		font-weight: 800;
		line-height: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		text-shadow: 0 1px 1px rgba(0, 0, 0, 0.5);
		pointer-events: none;
	}
	/* light gems need dark badge text */
	.bonus-badge.gem-diamond {
		color: #2a2a2a;
		text-shadow: none;
	}
	.none {
		color: var(--text-dim);
		font-size: 11px;
	}
	.nobles {
		font-size: 11px;
		color: var(--text-dim);
		margin-left: auto;
	}
	.my-reserved {
		margin-top: 4px;
	}

	@media (max-width: 720px) {
		.panel {
			min-width: 0;
			padding: 10px 14px;
			gap: 4px;
		}
		.avatar {
			width: 24px;
			height: 24px;
		}
		.head {
			gap: 6px;
		}
		.name {
			font-size: 13px;
		}
		.prestige {
			font-size: 14px;
		}
	}
</style>
