// First-run welcome screen (choose a rules walkthrough and the Coach) and the rules walkthrough
// itself, which the lobby and the in-game controls can also reopen at any time.
import { AI_FAIR_NOTE } from "../../server/src/rules";

const WELCOMED_KEY = "gemtrader.welcomed";
const COACH_KEY = "gemtrader.coach";
const COACH_OPEN_KEY = "gemtrader.coachOpen";

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// per-viewer convenience only
	}
}

export function isFirstVisit(): boolean {
	return read(WELCOMED_KEY) !== "1";
}

// Whether the Coach runs in games started from the lobby (on unless turned off).
export function coachEnabled(): boolean {
	return read(COACH_KEY) !== "0";
}

export function setCoachEnabled(on: boolean): void {
	write(COACH_KEY, on ? "1" : "0");
	if (on) {
		// Turning the Coach on means showing it, not leaving its panel collapsed.
		write(COACH_OPEN_KEY, "1");
	}
}

const gem = (c: string, n?: number | string) => `<span class="wg-gem wg-${c}">${n ?? ""}</span>`;
const gems = (...cs: string[]) => cs.map((c) => gem(c)).join("");

function miniCard(points: number, bonus: string, cost: [string, number][], tier = 1): string {
	return `<span class="wg-card wg-tier${tier}">
		<span class="wg-card-top"><b>${points || ""}</b>${gem(bonus)}</span>
		<span class="wg-card-cost">${cost.map(([c, n]) => gem(c, n)).join("")}</span>
	</span>`;
}

interface Page {
	title: string;
	body: string;
}

const PAGES: Page[] = [
	{
		title: "游戏目标",
		body: `
			<p>你是一名宝石商人。收集宝石，买下矿山、商队和店铺（<b>发展卡</b>），吸引<b>贵族</b>来访，积累<b>声望分</b>。</p>
			<div class="wg-goal">${gems("diamond", "sapphire", "emerald")} <span>→</span> ${miniCard(1, "ruby", [
				["diamond", 1],
				["sapphire", 1],
				["emerald", 1],
			])} <span>→</span> <span class="wg-noble">贵族<br />+3</span> <span>→</span> <span class="wg-target">15 分</span></div>
			<p>有人达到 <b>15 分</b>后，打完这一轮，<b>分数最高者获胜</b>。</p>
			<p class="wg-dim">2–4 人对局。每回合只能做一件事，所以要想好先做什么。</p>`,
	},
	{
		title: "每回合：四选一",
		body: `
			<ol class="wg-actions">
				<li><span class="wg-act">${gems("diamond", "ruby", "onyx")}</span><span><b>拿 3 枚不同颜色的宝石</b></span></li>
				<li><span class="wg-act">${gems("emerald", "emerald")}</span><span><b>拿 2 枚同色宝石</b><br /><span class="wg-dim">只有公库里这种颜色还剩至少 4 枚时才行</span></span></li>
				<li><span class="wg-act">${gem("gold")}</span><span><b>保留 1 张卡</b>，同时拿 1 枚黄金<br /><span class="wg-dim">可以保留桌上的卡，也可以从牌堆盲抽；最多同时保留 3 张</span></span></li>
				<li><span class="wg-act">${miniCard(0, "sapphire", [["onyx", 3]])}</span><span><b>购买 1 张卡</b><br /><span class="wg-dim">桌上的或你保留的都可以</span></span></li>
			</ol>`,
	},
	{
		title: "宝石与黄金",
		body: `
			<p>五种宝石：${gem("diamond")} 白玉 ${gem("sapphire")} 青金 ${gem("emerald")} 翡翠 ${gem("ruby")} 赤玉 ${gem("onyx")} 墨玉</p>
			<p>${gem("gold")} <b>黄金是万能的</b>，买卡时可以当作任何一种颜色。它只能通过“保留卡牌”获得。</p>
			<p>手上的宝石（含黄金）<b>最多 10 枚</b>。拿完超过 10 枚，就要选几枚退回公库。</p>
			<p class="wg-dim">买卡花掉的宝石会回到公库，别人还能再拿。</p>`,
	},
	{
		title: "发展卡：永久折扣",
		body: `
			<div class="wg-anatomy">
				${miniCard(
					2,
					"ruby",
					[
						["diamond", 3],
						["emerald", 5],
					],
					2
				)}
				<ul>
					<li>左上数字：<b>声望分</b>（没有数字就是 0 分）</li>
					<li>右上宝石：<b>奖励</b>，买下后永久算作 1 枚这种宝石</li>
					<li>下方：<b>价格</b></li>
				</ul>
			</div>
			<p>卡牌奖励不会花掉。比如你已有 2 张 ${gem("emerald")} 奖励卡，买一张要 5 绿的卡，只需再付 3 枚 ${gem("emerald")}。</p>
			<p>卡分三级：一级便宜、分低；三级贵、分高。<b>先用便宜的卡攒折扣，再去买高分卡</b>，是最常见的思路。</p>`,
	},
	{
		title: "贵族",
		body: `
			<div class="wg-anatomy">
				<span class="wg-noble wg-noble-big">+3<span class="wg-noble-req">${gem("diamond", 4)}${gem("onyx", 4)}</span></span>
				<p>贵族要求的是<b>卡牌奖励</b>（买到的卡），不是手上的宝石。</p>
			</div>
			<p>回合结束时，只要你的奖励满足某位贵族的要求，他就会<b>自动来访</b>，送你 <b>3 分</b>，不占用行动。</p>
			<p>同时满足多位时，你选一位，其余的以后还有机会。</p>`,
	},
	{
		title: "游戏结束",
		body: `
			<p>有玩家达到 <b>15 分</b>时，这一轮继续打完，让每个人行动次数相同，然后结算。</p>
			<p><b>分数最高者获胜</b>；平分时，<b>买卡较少</b>的一方获胜。</p>
			<p class="wg-dim">玩家面板上的 ⊣ 标记表示一轮里最后行动的人。</p>
			<p class="wg-dim">极少数情况下你没有任何合法行动，这时可以用 1 枚宝石换 1 枚别的颜色，或退回 2 枚同色宝石。连这也做不到时，会自动跳过你这一回合。</p>`,
	},
	{
		title: "怎么操作",
		body: `
			<ul class="wg-howto">
				<li><b>拿宝石</b>：点击公库里的宝石选好，再点“拿取”确认；点错了点“清空”。</li>
				<li><b>买卡</b>：买得起的卡会<b>发光</b>，直接点击它。</li>
				<li><b>保留</b>：先点公库里的${gem("gold")}黄金，再点一张卡或一个牌堆。</li>
				<li><b>军师</b>：开启后，“军师”面板会显示各家胜率、推荐最好的 3 步，并点评你上一步走得如何。点击推荐即可照着走。</li>
				<li><b>公平</b>：${AI_FAIR_NOTE}</li>
			</ul>
			<p class="wg-dim">随时可以点右下角的“规则”再看一遍。祝你好运！</p>`,
	},
];

const STYLE = `
	.wg-overlay { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center;
		padding: 16px; background: rgba(20, 14, 6, 0.55); overflow-y: auto; }
	.wg-panel { background: var(--bg-panel); color: var(--text); border: 1px solid var(--line); border-radius: 6px; padding: 26px 30px;
		max-width: 520px; width: 100%; box-shadow: inset 0 0 0 4px var(--bg-panel), inset 0 0 0 5px var(--frame), 0 10px 40px rgba(0, 0, 0, 0.25);
		display: flex; flex-direction: column; gap: 14px; line-height: 1.7; font-family: var(--font-body); margin: auto; }
	.wg-panel h1, .wg-panel h2 { margin: 0; font-family: var(--font-display); font-weight: 400; color: var(--vermilion); text-align: center; }
	.wg-panel h1 { font-size: 34px; letter-spacing: 0.2em; }
	.wg-panel h2 { font-size: 26px; letter-spacing: 0.1em; }
	.wg-panel p { margin: 0; }
	.wg-panel ul, .wg-panel ol { margin: 0; padding-left: 1.2em; }
	.wg-dim { color: var(--text-dim); font-size: 13px; }
	.wg-sub { text-align: center; color: var(--text-dim); margin-top: -8px !important; }
	.wg-option { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 4px; background: var(--bg-elevated); }
	.wg-option-label { font-weight: 700; }
	.wg-option-sub { font-size: 13px; color: var(--text-dim); line-height: 1.5; }
	.wg-choice { display: flex; gap: 6px; }
	.wg-choice button { flex: 1 1 0; padding: 7px 0; font-size: 15px; }
	.wg-choice button[aria-pressed="true"], .wg-tab[aria-pressed="true"] { border-color: var(--gold); color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); font-weight: 700; }
	.wg-go { padding: 10px 16px; font-size: 18px; border-color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); }
	.wg-nav { display: flex; align-items: center; gap: 10px; }
	.wg-nav .wg-dots { flex: 1 1 auto; display: flex; justify-content: center; gap: 6px; }
	.wg-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--line); }
	.wg-dot.on { background: var(--gold); }
	.wg-nav button { padding: 6px 14px; }
	.wg-nav button:disabled { opacity: 0.35; cursor: default; }
	.wg-nav .wg-next { border-color: var(--gold); box-shadow: 0 0 0 2px var(--gold-soft); }
	.wg-skip { align-self: flex-end; background: none; border: none; color: var(--text-dim); padding: 0; font-size: 13px; cursor: pointer; margin-bottom: -10px; }
	.wg-page { min-height: 300px; display: flex; flex-direction: column; gap: 12px; }
	.wg-gem { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%;
		vertical-align: middle; margin: 0 1px; font-size: 12px; font-weight: 700; color: #fff; text-shadow: 0 0 2px rgba(0, 0, 0, 0.6);
		border: 1px solid rgba(0, 0, 0, 0.25); box-shadow: inset 0 -3px 4px rgba(0, 0, 0, 0.2), inset 0 2px 3px rgba(255, 255, 255, 0.35); }
	.wg-diamond { background: var(--diamond); color: #333; text-shadow: none; }
	.wg-sapphire { background: var(--sapphire); }
	.wg-emerald { background: var(--emerald); }
	.wg-ruby { background: var(--ruby); }
	.wg-onyx { background: var(--onyx); }
	.wg-gold { background: #e2b740; }
	.wg-card { display: inline-flex; flex-direction: column; justify-content: space-between; width: 62px; height: 88px; padding: 4px;
		border-radius: 5px; border: 1px solid var(--line); background: var(--bg-elevated); vertical-align: middle; flex: none; }
	.wg-tier2 { background: linear-gradient(180deg, var(--bg-elevated), rgba(160, 122, 36, 0.15)); }
	.wg-card-top { display: flex; justify-content: space-between; align-items: center; }
	.wg-card-top b { font-size: 20px; line-height: 1; padding-left: 2px; }
	.wg-card-cost { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
	.wg-card-cost .wg-gem { width: 18px; height: 18px; font-size: 11px; }
	.wg-noble { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; width: 54px; height: 54px;
		border-radius: 5px; background: var(--noble-bg); color: var(--noble-text); font-weight: 700; font-size: 13px; line-height: 1.2;
		border: 1px solid var(--line); vertical-align: middle; flex: none; }
	.wg-noble-big { width: 76px; height: 76px; font-size: 20px; gap: 4px; }
	.wg-noble-req { display: flex; gap: 2px; }
	.wg-target { font-family: var(--font-display); font-size: 24px; color: var(--vermilion); }
	.wg-goal { display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap; padding: 6px 0; }
	.wg-goal > span:not([class]) { color: var(--text-dim); }
	.wg-actions { list-style: none; padding: 0 !important; display: flex; flex-direction: column; gap: 10px; }
	.wg-actions li { display: flex; align-items: center; gap: 12px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 4px; background: var(--bg-elevated); line-height: 1.5; }
	.wg-act { flex: 0 0 82px; display: flex; justify-content: center; }
	.wg-act .wg-card { width: 40px; height: 54px; padding: 3px; }
	.wg-act .wg-card .wg-gem { width: 15px; height: 15px; font-size: 10px; }
	.wg-anatomy { display: flex; align-items: center; gap: 16px; }
	.wg-anatomy .wg-card { transform: scale(1.3); margin: 14px 10px; }
	.wg-howto { display: flex; flex-direction: column; gap: 8px; }
	@media (max-width: 480px) {
		.wg-panel { padding: 20px 16px; }
		.wg-act { flex-basis: 70px; }
	}
`;

function ensureStyle(): void {
	if (document.getElementById("wg-style")) {
		return;
	}
	const style = document.createElement("style");
	style.id = "wg-style";
	style.textContent = STYLE;
	document.head.appendChild(style);
}

function overlay(): HTMLElement {
	ensureStyle();
	const el = document.createElement("div");
	el.className = "wg-overlay";
	document.body.appendChild(el);
	return el;
}

// The rules walkthrough, page by page. Escape or "跳过" closes it.
export function showRules(onClose?: () => void): void {
	const root = overlay();
	root.innerHTML = `
		<div class="wg-panel" role="dialog" aria-modal="true" aria-labelledby="wg-title">
			<button type="button" class="wg-skip">跳过 ✕</button>
			<div class="wg-page"></div>
			<div class="wg-nav">
				<button type="button" class="wg-prev">上一页</button>
				<span class="wg-dots"></span>
				<button type="button" class="wg-next"></button>
			</div>
		</div>`;
	const page = root.querySelector<HTMLElement>(".wg-page")!;
	const dots = root.querySelector<HTMLElement>(".wg-dots")!;
	const prev = root.querySelector<HTMLButtonElement>(".wg-prev")!;
	const next = root.querySelector<HTMLButtonElement>(".wg-next")!;
	let index = 0;

	function close(): void {
		document.removeEventListener("keydown", onKey);
		root.remove();
		onClose?.();
	}

	function render(): void {
		const { title, body } = PAGES[index]!;
		page.innerHTML = `<h2 id="wg-title">${title}</h2>${body}`;
		dots.innerHTML = PAGES.map((_, i) => `<span class="wg-dot${i === index ? " on" : ""}"></span>`).join("");
		prev.disabled = index === 0;
		next.textContent = index === PAGES.length - 1 ? "开始吧" : `下一页（${index + 1}/${PAGES.length}）`;
		next.focus();
	}

	function onKey(e: KeyboardEvent): void {
		if (e.key === "Escape") {
			close();
		} else if (e.key === "ArrowRight" && index < PAGES.length - 1) {
			index++;
			render();
		} else if (e.key === "ArrowLeft" && index > 0) {
			index--;
			render();
		}
	}

	prev.addEventListener("click", () => {
		index--;
		render();
	});
	next.addEventListener("click", () => {
		if (index === PAGES.length - 1) {
			close();
			return;
		}
		index++;
		render();
	});
	root.querySelector(".wg-skip")!.addEventListener("click", close);
	document.addEventListener("keydown", onKey);
	render();
}

// First-visit screen: ask whether to walk through the rules and whether to turn on the Coach.
export function showWelcome(onDone: () => void): void {
	const root = overlay();
	root.innerHTML = `
		<div class="wg-panel" role="dialog" aria-modal="true" aria-label="欢迎">
			<h1>中国有宝石</h1>
			<p class="wg-sub">欢迎！第一次来，先做两个小选择。</p>
			<div class="wg-option">
				<span class="wg-option-label">新手指导</span>
				<span class="wg-option-sub">用几页图解讲清规则和操作，大约两分钟。</span>
				<div class="wg-choice" data-key="tutorial">
					<button type="button" data-value="1">讲讲规则</button>
					<button type="button" data-value="0">我会玩，跳过</button>
				</div>
			</div>
			<div class="wg-option">
				<span class="wg-option-label">教练模式（军师）</span>
				<span class="wg-option-sub">轮到你时，军师会显示各家胜率、推荐最好的几步，并点评你的每一步。适合边玩边学。</span>
				<div class="wg-choice" data-key="coach">
					<button type="button" data-value="1">开启</button>
					<button type="button" data-value="0">关闭</button>
				</div>
			</div>
			<p class="wg-dim" style="text-align:center">这些都可以之后在开局界面里更改。</p>
			<button type="button" class="wg-go">进入游戏</button>
		</div>`;

	const choice = { tutorial: true, coach: true };
	const groups = root.querySelectorAll<HTMLElement>(".wg-choice");
	function render(): void {
		groups.forEach((group) => {
			const key = group.dataset.key as keyof typeof choice;
			group.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
				b.setAttribute("aria-pressed", String((b.dataset.value === "1") === choice[key]));
			});
		});
	}
	groups.forEach((group) => {
		const key = group.dataset.key as keyof typeof choice;
		group.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
			b.addEventListener("click", () => {
				choice[key] = b.dataset.value === "1";
				render();
			});
		});
	});
	root.querySelector(".wg-go")!.addEventListener("click", () => {
		write(WELCOMED_KEY, "1");
		setCoachEnabled(choice.coach);
		root.remove();
		if (choice.tutorial) {
			showRules(onDone);
		} else {
			onDone();
		}
	});
	render();
}
