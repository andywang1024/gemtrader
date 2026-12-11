<script lang="ts">
	import type { ViewerStore } from "./store.svelte";

	interface Props {
		store: ViewerStore;
	}

	let { store }: Props = $props();
	const lines = $derived(store.logLines);
	const recent = $derived(
		lines
			.map((line, index) => ({ line, index }))
			.slice(-8)
			.reverse()
	);
</script>

<div class="side">
	<div class="caption">近期动态</div>
	<div class="feed">
		{#each recent as item (item.index)}
			<div class="entry" class:latest={item.index === lines.length - 1}>{item.line}</div>
		{/each}
		{#if recent.length === 0}
			<div class="entry dim">暂无动态</div>
		{/if}
	</div>
</div>

<style>
	.side {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.caption {
		font-family: var(--font-display);
		font-size: 15px;
		letter-spacing: 0.08em;
		color: var(--text);
		padding: 0 4px;
	}
	.feed {
		background: var(--bg-panel);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		padding: 12px 20px;
		max-height: 150px;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.entry {
		font-size: 12px;
		color: var(--text);
		border-bottom: 1px solid color-mix(in srgb, var(--line) 50%, transparent);
		padding-bottom: 3px;
	}
	.entry:last-child {
		border-bottom: none;
	}
	.entry.latest {
		color: var(--gold);
		font-weight: 600;
	}
	.entry.dim {
		color: var(--text-dim);
	}
</style>
