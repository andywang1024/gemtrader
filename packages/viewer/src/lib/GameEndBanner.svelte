<script lang="ts">
	import type { ViewerStore } from "./store.svelte";

	interface Props {
		store: ViewerStore;
	}

	let { store }: Props = $props();
	const state = $derived(store.state);
	const ranks = $derived(store.finalRankings);
	const scores = $derived(store.finalScores);
	const winners = $derived(state?.ended ? ranks.map((r, i) => (r === 1 ? i : -1)).filter((i) => i >= 0) : []);
</script>

{#if state?.ended}
	<div class="banner">
		<h2>对局结束</h2>
		<p class="result">
			{#if winners.length > 1}
				并列获胜：{winners.map((i) => state.players[i]!.name).join("、")}
			{:else if winners.length === 1}
				{state.players[winners[0]!]!.name} 获胜
			{/if}
		</p>
		<table>
			<thead>
				<tr><th>名次</th><th>玩家</th><th>声望</th><th>卡牌</th></tr>
			</thead>
			<tbody>
				{#each state.players.map((p, i) => ({ p, i })).sort((a, b) => ranks[a.i]! - ranks[b.i]!) as row (row.i)}
					<tr class:winner={ranks[row.i] === 1}>
						<td>{ranks[row.i]}</td>
						<td>{row.p.name}</td>
						<td>{scores[row.i]}</td>
						<td>{row.p.cards.length}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<style>
	.banner {
		background: var(--banner-bg);
		border: 1px solid var(--gold);
		border-radius: var(--radius);
		padding: 20px 26px;
	}
	h2 {
		margin: 0 0 4px;
		font-family: var(--font-display);
		font-weight: 400;
		letter-spacing: 0.1em;
		color: var(--vermilion);
		font-size: 26px;
	}
	.result {
		margin: 0 0 12px;
		color: var(--text);
		font-size: 16px;
		font-weight: 600;
	}
	table {
		border-collapse: collapse;
		width: 100%;
		max-width: 420px;
	}
	th,
	td {
		text-align: left;
		padding: 4px 12px 4px 0;
		font-size: 13px;
	}
	th {
		color: var(--text-dim);
		font-weight: 600;
	}
	tr.winner td {
		color: var(--gold);
		font-weight: 700;
	}
</style>
