// Port of packages/engine/src/bot/features.ts, written straight to bytes the way selfplay.ts
// stores them: round(f32(x) * 255).

use crate::data::*;
use crate::sim::{Player, Sim, GOLD};

pub const MAX_SEATS: usize = 4;
const SEAT_FEATURES: usize = 16;
const CARD_FEATURES: usize = 24;
const NOBLE_FEATURES: usize = 1 + 5 + MAX_SEATS;
pub const GLOBAL_FEATURES: usize = 3 + 2 + 6 + 3 + MAX_SEATS;
const TABLE_OFFSET: usize = GLOBAL_FEATURES + MAX_SEATS * SEAT_FEATURES;
const RESERVED_OFFSET: usize = TABLE_OFFSET + 12 * CARD_FEATURES;
const NOBLE_OFFSET: usize = RESERVED_OFFSET + MAX_SEATS * 3 * CARD_FEATURES;
const RETURN_OFFSET: usize = NOBLE_OFFSET + 5 * NOBLE_FEATURES;
pub const FEATURE_SIZE: usize = RETURN_OFFSET + 2;

#[inline]
fn q(x: f64) -> u8 {
	let f = x as f32 as f64;
	// Wraps like a store into a Node Buffer (only reachable with 4+ nobles, as in the TS records).
	((f * 255.0 + 0.5).floor() as i64) as u8
}

#[inline]
fn clip(x: f64) -> f64 {
	x.clamp(0.0, 1.0)
}

fn write_card(out: &mut [u8], at: usize, card: u8, seats: &[Option<&Player>; MAX_SEATS]) {
	let c = card as usize;
	out[at] = 255;
	out[at + 2 + CARD_TIER[c] as usize] = 255;
	out[at + 5 + CARD_BONUS[c] as usize] = 255;
	out[at + 10] = q(CARD_POINTS[c] as f64 / 5.0);
	let base = c * 5;
	for k in 0..5 {
		out[at + 11 + k] = q(CARD_COST[base + k] as f64 / 7.0);
	}
	for (k, seat) in seats.iter().enumerate() {
		let Some(p) = seat else { continue };
		let mut short = 0i32;
		for k2 in 0..5 {
			short += (CARD_COST[base + k2] as i32 - p.bonus[k2] as i32 - p.tokens[k2] as i32).max(0);
		}
		out[at + 16 + k * 2] = q(clip(short as f64 / 10.0));
		out[at + 17 + k * 2] = if short <= p.tokens[GOLD] as i32 { 255 } else { 0 };
	}
}

pub fn seat_order(s: &Sim) -> [usize; MAX_SEATS] {
	let mut order = [0; MAX_SEATS];
	for (k, o) in order.iter_mut().enumerate().take(s.n) {
		*o = (s.current + k) % s.n;
	}
	order
}

pub fn encode(s: &Sim, out: &mut [u8]) {
	out[..FEATURE_SIZE].fill(0);
	let order = seat_order(s);
	let mut seats: [Option<&Player>; MAX_SEATS] = [None; MAX_SEATS];
	for k in 0..s.n {
		seats[k] = Some(&s.players[order[k]]);
	}
	out[s.n - 2] = 255;
	out[3] = if s.last_round { 255 } else { 0 };
	out[4] = if s.n_pending > 0 { 255 } else { 0 };
	for c in 0..6 {
		out[5 + c] = q(s.bank[c] as f64 / 7.0);
	}
	out[11] = q(s.deck_len[0] as f64 / 40.0);
	out[12] = q(s.deck_len[1] as f64 / 30.0);
	out[13] = q(s.deck_len[2] as f64 / 20.0);
	for k in 0..s.n {
		out[14 + k] = if order[k] == s.last_player { 255 } else { 0 };
	}
	for (k, seat) in seats.iter().enumerate() {
		let Some(p) = seat else { continue };
		let at = GLOBAL_FEATURES + k * SEAT_FEATURES;
		out[at] = if p.dropped { 0 } else { 255 };
		for c in 0..5 {
			out[at + 1 + c] = q(p.tokens[c] as f64 / 7.0);
			out[at + 7 + c] = q(clip(p.bonus[c] as f64 / 7.0));
		}
		out[at + 6] = q(p.tokens[GOLD] as f64 / 5.0);
		out[at + 12] = q(clip(p.points as f64 / 20.0));
		out[at + 13] = q(clip(p.cards as f64 / 25.0));
		out[at + 14] = q(p.n_reserved as f64 / 3.0);
		out[at + 15] = q(p.nobles as f64 / 3.0);
	}
	for t in 0..3 {
		for (i, &card) in s.row(t).iter().enumerate() {
			write_card(out, TABLE_OFFSET + (t * 4 + i) * CARD_FEATURES, card, &seats);
		}
	}
	for k in 0..s.n {
		let p = seats[k].unwrap();
		for i in 0..p.n_reserved as usize {
			let at = RESERVED_OFFSET + (k * 3 + i) * CARD_FEATURES;
			let card = p.reserved[i];
			if k == 0 || p.reserved_public[i] {
				write_card(out, at, card, &seats);
			} else {
				out[at] = 255;
				out[at + 1] = 255;
				out[at + 2 + CARD_TIER[card as usize] as usize] = 255;
			}
		}
	}
	for (i, &noble) in s.noble_list().iter().enumerate() {
		let at = NOBLE_OFFSET + i * NOBLE_FEATURES;
		let nb = noble as usize * 5;
		out[at] = 255;
		for c in 0..5 {
			out[at + 1 + c] = q(NOBLE_REQ[nb + c] as f64 / 4.0);
		}
		for (k, seat) in seats.iter().enumerate() {
			let Some(p) = seat else { continue };
			let mut missing = 0i32;
			for c in 0..5 {
				missing += (NOBLE_REQ[nb + c] as i32 - p.bonus[c] as i32).max(0);
			}
			out[at + 6 + k] = q(missing as f64 / 9.0);
		}
	}
	if s.returning > 0 {
		out[RETURN_OFFSET] = 255;
		out[RETURN_OFFSET + 1] = q(s.returning as f64 / 3.0);
	}
}
