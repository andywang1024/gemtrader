<script lang="ts">
	import { playerColor, type MoveAdvice } from "gemtrader-engine";
	import type { ViewerStore } from "./store.svelte";
	import MoveLabel from "./MoveLabel.svelte";

	interface Props {
		store: ViewerStore;
	}

	let { store }: Props = $props();
	const analysis = $derived(store.coachNow);
	const shown = $derived(analysis ?? store.coach);
	const players = $derived(store.liveState?.players ?? []);
	const even = $derived(players.length > 0 ? 1 / players.length : 0);
	const suggestions = $derived(store.myTurn && analysis ? analysis.moves.slice(0, 3) : []);
	const review = $derived(store.playerIndex !== undefined ? store.coachReviews[store.playerIndex] : undefined);

	const pct = (x: number) => `${Math.round(x * 100)}%`;

	// Thresholds on the drop in expected win share versus the coach's top choice.
	function verdict(mine: MoveAdvice | null, best: MoveAdvice | null): { label: string; tone: string } {
		if (!best) {
			return { label: "军师还在思考", tone: "dim" };
		}
		if (!mine) {
			return { label: "军师未考虑此步", tone: "bad" };
		}
		const loss = best.winRate - mine.winRate;
		if (mine === best || loss <= 0.01) {
			return { label: "妙手", tone: "best" };
		}
		if (loss <= 0.03) {
			return { label: "好棋", tone: "good" };
		}
		if (loss <= 0.07) {
			return { label: "欠佳", tone: "meh" };
		}
		return { label: "失误", tone: "bad" };
	}
</script>

{#if store.coach}
	<div class="coach">
		<button class="header" aria-expanded={store.coachOpen} onclick={() => store.toggleCoach()}>
			<span class="caption">军师</span>
			<span class="toggle">{store.coachOpen ? "收起" : "展开"}</span>
		</button>

		{#if store.coachOpen}
			<div class="body">
				<section>
					<div class="title">
						胜率
						<span class="dim">{analysis ? `均势 = ${pct(even)}` : "更新中…"}</span>
					</div>
					{#if shown}
						{#each players as player, i (i)}
							<div class="row" class:me={i === store.playerIndex}>
								<span class="name">{player.name}</span>
								<span class="bar"
									><span
										class="fill"
										style="width: {Math.min(100, (shown.winRates[i] ?? 0) * 100)}%; --pc: {playerColor(i)}"
									></span></span
								>
								<span class="num">{pct(shown.winRates[i] ?? 0)}</span>
							</div>
						{/each}
					{/if}
				</section>

				{#if store.myTurn}
					<section>
						<div class="title">建议 <span class="dim">点击即可走这步</span></div>
						{#if suggestions.length === 0}
							<div class="dim">思考中…</div>
						{/if}
						{#each suggestions as advice, i (i)}
							<button
								type="button"
								class="suggestion pick"
								class:top={i === 0}
								class:pinned={store.coachPick === advice.move}
								title="悬停可在棋盘上查看，点击设为你的这一步"
								onmouseenter={() => (store.coachHint = advice.move)}
								onmouseleave={() => (store.coachHint = null)}
								onfocus={() => (store.coachHint = advice.move)}
								onblur={() => (store.coachHint = null)}
								onclick={() => store.stageCoachMove(advice.move)}
							>
								<MoveLabel move={advice.move} />
								<span class="num" title="走这步之后你的预期胜率">{pct(advice.winRate)}</span>
								<span class="dim share" title="搜索中花在这一步上的比例">搜索占比 {pct(advice.share)}</span>
							</button>
						{/each}
					</section>
				{/if}

				{#if review}
					{@const v = verdict(review.mine, review.best)}
					<section>
						<div class="title">你的上一步</div>
						<div class="suggestion">
							<MoveLabel move={review.move} />
							{#if review.mine}<span class="num">{pct(review.mine.winRate)}</span>{/if}
							<span class="verdict {v.tone}">{v.label}</span>
						</div>
						{#if review.best && v.tone !== "best" && v.tone !== "dim"}
							<div class="suggestion dim">
								军师更推荐 <MoveLabel move={review.best.move} />
								<span class="num">{pct(review.best.winRate)}</span>
							</div>
						{/if}
					</section>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.coach {
		background: var(--bg-panel);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		font-size: 12px;
		color: var(--text);
	}
	.header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		width: 100%;
		padding: 12px 20px 8px;
		background: none;
		border: none;
		cursor: pointer;
		color: inherit;
	}
	.caption {
		font-family: var(--font-display);
		font-size: 15px;
		letter-spacing: 0.08em;
		color: var(--vermilion);
	}
	.toggle {
		color: var(--text-dim);
		font-size: 11px;
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 0 20px 14px;
	}
	section {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.title {
		display: flex;
		justify-content: space-between;
		font-weight: 600;
		color: var(--text-dim);
	}
	.dim {
		color: var(--text-dim);
		font-weight: 400;
	}
	.row {
		display: grid;
		grid-template-columns: 76px 1fr 34px;
		align-items: center;
		gap: 6px;
	}
	.row.me .name {
		font-weight: 700;
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.bar {
		height: 8px;
		border-radius: 4px;
		background: color-mix(in srgb, var(--line) 60%, transparent);
		overflow: hidden;
	}
	.fill {
		display: block;
		height: 100%;
		background: var(--pc);
		transition: width 0.3s ease;
	}
	.num {
		font-variant-numeric: tabular-nums;
		text-align: right;
		font-weight: 600;
	}
	.suggestion {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.pick {
		width: 100%;
		text-align: left;
		font-size: inherit;
		padding: 3px 6px;
		margin: 0 -6px;
		border: 1px solid transparent;
		border-radius: 6px;
		background: none;
	}
	.pick:hover,
	.pick:focus-visible,
	.pick.pinned {
		border-color: var(--sapphire);
		background: color-mix(in srgb, var(--sapphire) 8%, transparent);
	}
	.suggestion.top :global(.move) {
		color: var(--gold);
		font-weight: 600;
	}
	.share {
		font-size: 11px;
	}
	.verdict {
		font-weight: 700;
	}
	.verdict.best {
		color: var(--emerald);
	}
	.verdict.good {
		color: var(--sapphire);
	}
	.verdict.meh {
		color: var(--gold);
	}
	.verdict.bad {
		color: var(--ruby);
	}
</style>
