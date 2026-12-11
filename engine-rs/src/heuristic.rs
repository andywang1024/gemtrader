// Port of packages/engine/src/bot/heuristic.ts (the mcts-h evaluator used as an eval anchor).

use crate::data::*;
use crate::sim::{gold_needed, Legal, Player, Sim, GOLD, N_ACTIONS};

const PRESTIGE_TARGET: f64 = 15.0;

fn card_progress(p: &Player, card: u8) -> f64 {
	let mut short = 0i32;
	let mut total = 0i32;
	let base = card as usize * 5;
	for c in 0..5 {
		let need = (CARD_COST[base + c] as i32 - p.bonus[c] as i32).max(0);
		total += need;
		short += (need - p.tokens[c] as i32).max(0);
	}
	short = (short - p.tokens[GOLD] as i32).max(0);
	if total == 0 {
		1.0
	} else {
		1.0 - short as f64 / total as f64
	}
}

pub fn seat_score(s: &Sim, seat: usize) -> f64 {
	let p = &s.players[seat];
	let mut score = p.points as f64;
	let bonus_total: i32 = p.bonus.iter().map(|&b| b as i32).sum();
	let early = (1.0 - p.points as f64 / PRESTIGE_TARGET).max(0.0);
	score += bonus_total as f64 * 0.55 * early;
	for c in 0..5 {
		score += (p.tokens[c].min(4) as f64) * 0.18;
	}
	score += p.tokens[GOLD] as f64 * 0.3;
	if seat == s.current && s.returning > 0 {
		score -= s.returning as f64 * 0.3;
	}
	for &noble in s.noble_list() {
		let mut missing = 0i32;
		for c in 0..5 {
			missing += (NOBLE_REQ[noble as usize * 5 + c] as i32 - p.bonus[c] as i32).max(0);
		}
		score += 3.0 / (1.0 + missing as f64).powf(1.6);
	}
	for &card in p.reserved() {
		let progress = card_progress(p, card);
		score += CARD_POINTS[card as usize] as f64 * 0.45 * (progress * progress);
	}
	for t in 0..3 {
		let mut best = 0f64;
		for &card in s.row(t) {
			if gold_needed(p, card) <= p.tokens[GOLD] as i32 {
				best = best.max(CARD_POINTS[card as usize] as f64 * 0.25 + 0.15);
			}
		}
		score += best;
	}
	score
}

pub fn heuristic_values(s: &Sim) -> [f64; 4] {
	if s.ended {
		return s.outcome();
	}
	let mut scores = [f64::NEG_INFINITY; 4];
	for i in 0..s.n {
		if !s.players[i].dropped {
			scores[i] = seat_score(s, i);
		}
	}
	let max = scores[..s.n].iter().cloned().fold(f64::NEG_INFINITY, f64::max);
	let mut exps = [0f64; 4];
	let mut sum = 0f64;
	for i in 0..s.n {
		exps[i] = ((scores[i] - max) / 2.2).exp();
		sum += exps[i];
	}
	for e in exps.iter_mut().take(s.n) {
		*e /= sum;
	}
	exps
}

pub fn heuristic_priors(s: &Sim, legal: &Legal, logits: &mut [f32; N_ACTIONS]) {
	logits.fill(-1e9);
	let me = s.current;
	for &a in legal.as_slice() {
		let mut next = *s;
		next.apply(a as usize);
		let score = if next.ended {
			next.outcome()[me] * 20.0
		} else {
			let mut best_other = f64::NEG_INFINITY;
			for i in 0..next.n {
				if i != me && !next.players[i].dropped {
					best_other = best_other.max(seat_score(&next, i));
				}
			}
			seat_score(&next, me) - 0.5 * best_other
		};
		logits[a as usize] = (score * 1.5) as f32;
	}
}
