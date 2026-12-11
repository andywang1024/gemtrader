// Strategy-analysis helpers, ported from packages/engine/tools/rules.ts and decisions.ts: the
// ablation move filters, the greedy bot, the per-decision description and the resource probes.
// Probe positions are not evaluated here: their features go to the caller's GPU batch.

use crate::data::*;
use crate::features::{encode, FEATURE_SIZE};
use crate::heuristic::seat_score;
use crate::rng::Mulberry32;
use crate::sim::*;
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Rule {
	None,
	NoReserve,
	NoBlindReserve,
	NoDouble,
	Tier1Cap(u8),
	NoEarlyT3,
	AlwaysBuy,
	TokenHoardCap8,
}

pub fn parse_rule(name: &str) -> Rule {
	match name {
		"" | "none" => Rule::None,
		"no-reserve" => Rule::NoReserve,
		"no-blind-reserve" => Rule::NoBlindReserve,
		"no-double" => Rule::NoDouble,
		"tier1-cap-5" => Rule::Tier1Cap(5),
		"tier1-cap-7" => Rule::Tier1Cap(7),
		"no-early-t3" => Rule::NoEarlyT3,
		"always-buy" => Rule::AlwaysBuy,
		"token-hoard-cap-8" => Rule::TokenHoardCap8,
		_ => panic!("unknown ablation rule {name}"),
	}
}

pub fn round_of(s: &Sim) -> u32 {
	s.move_count as u32 / s.n as u32 + 1
}

pub fn action_tier(s: &Sim, a: usize) -> i32 {
	if (A_RESERVE_TABLE..A_RESERVE_DECK).contains(&a) {
		return ((a - A_RESERVE_TABLE) >> 2) as i32;
	}
	if (A_RESERVE_DECK..A_BUY_TABLE).contains(&a) {
		return (a - A_RESERVE_DECK) as i32;
	}
	if (A_BUY_TABLE..A_BUY_RESERVED).contains(&a) {
		return ((a - A_BUY_TABLE) >> 2) as i32;
	}
	if (A_BUY_RESERVED..A_SWAP).contains(&a) {
		return CARD_TIER[s.players[s.current].reserved[a - A_BUY_RESERVED] as usize] as i32;
	}
	-1
}

fn is_buy(a: usize) -> bool {
	(A_BUY_TABLE..A_SWAP).contains(&a)
}

fn tokens_gained(a: usize) -> i32 {
	if a < A_TAKE2_DIFF {
		3
	} else if a < A_TAKE1 {
		2
	} else if a < A_DOUBLE {
		1
	} else if a < A_RESERVE_TABLE {
		2
	} else {
		0
	}
}

fn can_buy_points(s: &Sim) -> bool {
	let p = &s.players[s.current];
	for t in 0..3 {
		for &card in s.row(t) {
			if CARD_POINTS[card as usize] >= 1 && can_afford(p, card) {
				return true;
			}
		}
	}
	p.reserved().iter().any(|&card| CARD_POINTS[card as usize] >= 1 && can_afford(p, card))
}

pub fn allowed(rule: Rule, s: &Sim, a: usize) -> bool {
	match rule {
		Rule::None => true,
		Rule::NoReserve => !(A_RESERVE_TABLE..A_BUY_TABLE).contains(&a),
		Rule::NoBlindReserve => !(A_RESERVE_DECK..A_BUY_TABLE).contains(&a),
		Rule::NoDouble => !(A_DOUBLE..A_RESERVE_TABLE).contains(&a),
		Rule::Tier1Cap(cap) => !is_buy(a) || action_tier(s, a) != 0 || s.players[s.current].tier_cards[0] < cap,
		Rule::NoEarlyT3 => action_tier(s, a) != 2 || round_of(s) >= 10,
		Rule::AlwaysBuy => is_buy(a) || a >= A_SWAP || !can_buy_points(s),
		Rule::TokenHoardCap8 => {
			let g = tokens_gained(a);
			s.players[s.current].token_sum() + g <= 8 || g == 0
		}
	}
}

// Keeps the allowed moves; leaves the list alone when the rule forbids all of them.
pub fn filter(rule: Rule, s: &Sim, legal: &mut Legal) {
	if rule == Rule::None {
		return;
	}
	let mut kept = [0u8; N_ACTIONS];
	let mut n = 0;
	for &a in legal.as_slice() {
		if allowed(rule, s, a as usize) {
			kept[n] = a;
			n += 1;
		}
	}
	if n > 0 {
		legal.a[..n].copy_from_slice(&kept[..n]);
		legal.len = n;
	}
}

pub fn action_scores(s: &Sim, legal: &Legal, out: &mut [f64; N_ACTIONS]) {
	let me = s.current;
	for (i, &a) in legal.as_slice().iter().enumerate() {
		let mut next = *s;
		next.apply(a as usize);
		out[i] = if next.ended {
			next.outcome()[me] * 20.0
		} else {
			let mut best_other = f64::NEG_INFINITY;
			for k in 0..next.n {
				if k != me && !next.players[k].dropped {
					best_other = best_other.max(seat_score(&next, k));
				}
			}
			seat_score(&next, me) - 0.5 * best_other
		};
	}
}

// greedyPolicy from bot/players.ts: one-ply heuristic look-ahead on a determinized copy.
pub fn greedy_action(s: &Sim, rand: &mut Mulberry32) -> usize {
	let d = s.determinize(s.current, rand);
	let mut legal = Legal::new();
	d.legal(&mut legal);
	if legal.len == 0 {
		return crate::mcts::PASS;
	}
	let mut scores = [0f64; N_ACTIONS];
	action_scores(&d, &legal, &mut scores);
	let mut best = f64::NEG_INFINITY;
	let mut choice = legal.a[0] as usize;
	for i in 0..legal.len {
		let v = scores[i] + rand.next() * 1e-6;
		if v > best {
			best = v;
			choice = legal.a[i] as usize;
		}
	}
	choice
}

fn kind(a: usize) -> &'static str {
	if a >= A_NOBLE {
		"noble"
	} else if a >= A_SWAP {
		"swap"
	} else if a >= A_BUY_RESERVED {
		"buyReserved"
	} else if a >= A_BUY_TABLE {
		"buy"
	} else if a >= A_RESERVE_DECK {
		"reserveDeck"
	} else if a >= A_RESERVE_TABLE {
		"reserve"
	} else if a >= A_DOUBLE {
		"double"
	} else {
		"take3"
	}
}

fn shortfall(p: &Player, card: u8) -> i32 {
	(gold_needed(p, card) - p.tokens[GOLD] as i32).max(0)
}

fn noble_gaps(s: &Sim, p: &Player) -> Vec<i32> {
	s.noble_list()
		.iter()
		.map(|&id| (0..5).map(|c| (NOBLE_REQ[id as usize * 5 + c] as i32 - p.bonus[c] as i32).max(0)).sum())
		.collect()
}

fn card_of(s: &Sim, a: usize) -> Option<u8> {
	if (A_RESERVE_TABLE..A_RESERVE_DECK).contains(&a) {
		let slot = a - A_RESERVE_TABLE;
		return Some(s.table[slot >> 2][slot & 3]);
	}
	if (A_BUY_TABLE..A_BUY_RESERVED).contains(&a) {
		let slot = a - A_BUY_TABLE;
		return Some(s.table[slot >> 2][slot & 3]);
	}
	if (A_BUY_RESERVED..A_SWAP).contains(&a) {
		return Some(s.players[s.current].reserved[a - A_BUY_RESERVED]);
	}
	None
}

// describe() from tools/decisions.ts.
pub fn describe(s: &Sim, seat: usize, a: usize, visits: &[f32; N_ACTIONS], value: f64, legal: usize) -> Value {
	let p = &s.players[seat];
	let others: Vec<&Player> = (0..s.n).filter(|&i| i != seat).map(|i| &s.players[i]).collect();
	let opp_max = others.iter().map(|o| o.points).max().unwrap_or(0);
	let mut affordable = [0; 3];
	let mut affordable_ids = Vec::new();
	let mut opp_ids: Vec<u8> = Vec::new();
	for t in 0..3 {
		for &card in s.row(t) {
			if can_afford(p, card) {
				affordable[t] += 1;
				affordable_ids.push(card);
			}
			if others.iter().any(|o| can_afford(o, card)) {
				opp_ids.push(card);
			}
		}
	}
	let total: f64 = visits.iter().map(|&v| v as f64).sum();
	let card = card_of(s, a);
	let gaps = noble_gaps(s, p);
	let table: Vec<u8> = (0..3).flat_map(|t| s.row(t).to_vec()).collect();
	json!({
		"round": round_of(s),
		"points": p.points,
		"oppMax": opp_max,
		"lead": p.points - opp_max,
		"lastRound": s.last_round,
		"bonus": p.bonus,
		"bonusTotal": p.bonus.iter().map(|&b| b as i32).sum::<i32>(),
		"tierCards": p.tier_cards,
		"gems": &p.tokens[..5],
		"tokens": p.token_sum(),
		"gold": p.tokens[GOLD],
		"reserved": p.n_reserved,
		"reservedIds": p.reserved(),
		"affordable": affordable,
		"affordableReserved": p.reserved().iter().filter(|&&id| can_afford(p, id)).count(),
		"nobleGap": gaps.iter().cloned().min().unwrap_or(99).min(99),
		"oppCanBuy": !opp_ids.is_empty(),
		"oppCanBuyPoints": opp_ids.iter().map(|&id| CARD_POINTS[id as usize] as i32).max().unwrap_or(0).max(0),
		"bank": s.bank,
		"action": a,
		"kind": kind(a),
		"legal": legal,
		"tier": action_tier(s, a),
		"card": card,
		"color": card.map(|c| CARD_BONUS[c as usize]),
		"cardPoints": card.map(|c| CARD_POINTS[c as usize]),
		"costTotal": card.map(|c| (0..5).map(|k| CARD_COST[c as usize * 5 + k] as i32).sum::<i32>()),
		"selfShortfall": card.map(|c| shortfall(p, c)),
		"oppShortfall": card.map(|c| others.iter().map(|o| shortfall(o, c)).min().unwrap_or(0)),
		"visitShare": if total > 0.0 { visits[a] as f64 / total } else { 1.0 },
		"value": value,
		"table": table,
		"affordableIds": affordable_ids,
		"oppAffordIds": opp_ids,
	})
}

fn eligible_count(s: &Sim, p: &Player) -> usize {
	noble_gaps(s, p).iter().filter(|&&g| g == 0).count()
}

// probe() from tools/decisions.ts. Returns the probe description (edit labels, in order) and
// appends one feature row per evaluated position to `feats`: row 0 is the unedited position.
pub fn probe(s: &Sim, seat: usize, rand: &mut Mulberry32, feats: &mut Vec<u8>) -> Value {
	let d = s.determinize(seat, rand);
	let mut labels: Vec<String> = vec!["base".into()];
	let push = |x: &Sim, feats: &mut Vec<u8>| {
		let at = feats.len();
		feats.resize(at + FEATURE_SIZE, 0);
		encode(x, &mut feats[at..]);
	};
	push(&d, feats);
	let base_nobles = eligible_count(&d, &d.players[seat]);
	let mut try_edit = |label: String, edit: &dyn Fn(&mut Sim) -> bool, feats: &mut Vec<u8>| {
		let mut x = d;
		if !edit(&mut x) || eligible_count(&x, &x.players[seat]) > base_nobles {
			return;
		}
		push(&x, feats);
		labels.push(label);
	};
	for c in 0..5 {
		try_edit(format!("bonus{c}"), &|x: &mut Sim| {
			x.players[seat].bonus[c] += 1;
			x.players[seat].cards += 1;
			true
		}, feats);
	}
	try_edit("gold".into(), &|x: &mut Sim| {
		if x.players[seat].token_sum() >= 10 || x.bank[GOLD] == 0 {
			return false;
		}
		x.players[seat].tokens[GOLD] += 1;
		x.bank[GOLD] -= 1;
		true
	}, feats);
	for c in 0..5 {
		try_edit(format!("gem{c}"), &|x: &mut Sim| {
			if x.players[seat].token_sum() >= 10 || x.bank[c] == 0 {
				return false;
			}
			x.players[seat].tokens[c] += 1;
			x.bank[c] -= 1;
			true
		}, feats);
	}
	try_edit("point".into(), &|x: &mut Sim| {
		if x.players[seat].points + 1 >= 15 {
			return false;
		}
		x.players[seat].points += 1;
		true
	}, feats);
	let me = &d.players[seat];
	let gaps = noble_gaps(&d, me);
	let mut target: i32 = -1;
	for (i, &g) in gaps.iter().enumerate() {
		if g >= 2 && (target < 0 || g < gaps[target as usize]) {
			target = i as i32;
		}
	}
	if target >= 0 {
		let id = d.nobles[target as usize] as usize;
		for c in 0..5 {
			if NOBLE_REQ[id * 5 + c] > me.bonus[c] {
				try_edit(format!("noble{c}"), &|x: &mut Sim| {
					x.players[seat].bonus[c] += 1;
					x.players[seat].cards += 1;
					true
				}, feats);
			}
		}
	}
	json!({ "round": round_of(s), "points": s.players[seat].points, "labels": labels })
}
