<script lang="ts">
	import { GEM_COLORS } from "gemtrader-engine";
	import type { ViewerStore } from "./store.svelte";
	import GemChip from "./GemChip.svelte";
	import MoveLabel from "./MoveLabel.svelte";

	interface Props {
		store: ViewerStore;
	}

	let { store }: Props = $props();
	const pending = $derived(store.pendingNobleChoice);
	const draft = $derived(store.takeDraft);
</script>

{#if store.myTurn}
	<div class="actionbar">
		{#if store.returning}
			{@const pending = store.returning}
			<div class="returning">
				<div class="flow">
					<MoveLabel move={pending.move} />
					<span class="hint warn"
						>宝石超过 10 枚，请选择 {pending.need} 枚退回（{pending.chosen.length}/{pending.need}）</span
					>
				</div>
				<div class="flow">
					<span class="hint">你的宝石：</span>
					<div class="picked">
						{#each store.returnPool as entry (entry.color)}
							<GemChip
								color={entry.color}
								count={entry.n}
								size="small"
								clickable={pending.chosen.length < pending.need}
								dimmed={pending.chosen.length >= pending.need}
								onclick={() => store.chooseReturn(entry.color)}
							/>
						{/each}
					</div>
				</div>
				<div class="flow">
					<span class="hint">退回：</span>
					<div class="picked">
						{#each pending.chosen as color, i (i)}
							<GemChip {color} size="small" clickable onclick={() => store.unchooseReturn(i)} />
						{/each}
						{#if pending.chosen.length === 0}<span class="hint">点击上方你的宝石</span>{/if}
					</div>
					<button
						class="confirm"
						disabled={pending.chosen.length !== pending.need}
						onclick={() => store.confirmReturn()}>确认</button
					>
					<button class="cancel" onclick={() => store.cancel()}>取消</button>
				</div>
			</div>
		{:else if store.buyPick !== null}
			<div class="flow">
				<span class="hint">购买：</span>
				<MoveLabel move={{ action: "buy", cardId: store.buyPick }} />
				<button class="confirm" onclick={() => store.confirmBuy()}>确认购买</button>
				<button class="cancel" onclick={() => store.cancel()}>取消</button>
			</div>
		{:else if store.coachPick && store.coachPickNeedsConfirm}
			<div class="flow">
				<span class="hint coach-hint">军师建议：</span>
				<MoveLabel move={store.coachPick} />
				<button class="confirm" onclick={() => store.confirmCoachMove()}>就这么走</button>
				<button class="cancel" onclick={() => store.cancel()}>取消</button>
			</div>
		{:else if pending.length > 0}
			<div class="noble-choice">
				<span class="prompt">有贵族前来拜访，请选择一位：</span>
				<div class="nobles">
					{#each pending as nobleId (nobleId)}
						{@const req = store.noble(nobleId).requirement}
						<button class="noble-btn" onclick={() => store.chooseNoble(nobleId)}>
							贵族
							{#each GEM_COLORS.filter((c) => (req[c] ?? 0) > 0) as color (color)}
								<GemChip {color} count={req[color]} size="mini" />
							{/each}
						</button>
					{/each}
				</div>
			</div>
		{:else if store.reserving}
			<div class="flow">
				{#if store.canReserveAtAll()}
					<span class="hint gold-hint">保留：点击一张卡或一个牌堆来保留（公库有黄金时 +1 枚）。</span>
				{:else}
					<span class="hint warn">无法保留：你已经保留了 3 张卡，请先购买一张。</span>
				{/if}
				<button class="cancel" onclick={() => store.cancel()}>取消</button>
			</div>
		{:else}
			<div class="flow">
				<span class="hint">{store.takeHint}</span>
				{#if store.gemPick.length > 0}
					<div class="picked">
						{#each store.gemPick as color, i (i)}
							<GemChip {color} size="small" clickable onclick={() => store.unpickGemAt(i)} />
						{/each}
					</div>
					<button class="confirm" disabled={!draft} onclick={() => store.confirmTake()}>
						{draft ? (draft.action === "take" ? `拿取 ${draft.gems.length} 枚` : "拿取 2 枚") : "拿取…"}
					</button>
					<button class="cancel" onclick={() => store.cancel()}>清空</button>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.actionbar {
		background: var(--bg-panel);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		padding: 14px 20px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.flow {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
	}
	.hint {
		color: var(--text-dim);
	}
	.returning {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.coach-hint {
		color: var(--sapphire);
		font-weight: 600;
	}
	.gold-hint {
		color: var(--gold);
	}
	.warn {
		color: var(--ruby);
	}
	.picked {
		display: flex;
		gap: 5px;
	}
	.confirm {
		border-color: var(--gold);
	}
	.cancel {
		color: var(--text-dim);
	}
	.noble-choice .prompt {
		color: var(--gold);
		font-weight: 600;
	}
	.nobles {
		display: flex;
		gap: 8px;
		margin-top: 6px;
		flex-wrap: wrap;
	}
	.noble-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		border-color: var(--gold);
		background: var(--noble-bg);
		color: var(--noble-text);
	}
</style>
