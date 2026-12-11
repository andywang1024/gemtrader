// Port of packages/engine/src/bot/sim.ts. Same action space, same list orders, same random
// draws, so a game played here matches the TypeScript bot move for move.

use crate::data::*;
use crate::rng::{shuffle, Mulberry32, SeedRandom};

pub const GOLD: usize = 5;
pub const N_ACTIONS: usize = 96;
pub const A_TAKE3: usize = 0;
pub const A_TAKE2_DIFF: usize = 10;
pub const A_TAKE1: usize = 20;
pub const A_DOUBLE: usize = 25;
pub const A_RESERVE_TABLE: usize = 30;
pub const A_RESERVE_DECK: usize = 42;
pub const A_BUY_TABLE: usize = 45;
pub const A_BUY_RESERVED: usize = 57;
pub const A_SWAP: usize = 60;
pub const A_NOBLE: usize = 85;
pub const A_RETURN: usize = 90;
pub const MAX_SIM_MOVES: u16 = 600;
const MAX_TOKENS: i32 = 10;
const MAX_RESERVED: usize = 3;
const PRESTIGE_TARGET: i16 = 15;
const TAKE2_MIN_BANK: i8 = 4;
const SWAP_MIN_TOKENS: i8 = 2;

#[derive(Clone, Copy, Default)]
pub struct Player {
	pub tokens: [i8; 6],
	pub bonus: [i8; 5],
	pub points: i16,
	pub cards: u8,
	pub tier_cards: [u8; 3],
	pub reserved: [u8; 3],
	pub reserved_public: [bool; 3],
	pub n_reserved: u8,
	pub nobles: u8,
	pub dropped: bool,
}

impl Player {
	pub fn token_sum(&self) -> i32 {
		self.tokens.iter().map(|&t| t as i32).sum()
	}
	pub fn reserved(&self) -> &[u8] {
		&self.reserved[..self.n_reserved as usize]
	}
	fn remove_reserved(&mut self, index: usize) {
		let n = self.n_reserved as usize;
		for i in index..n - 1 {
			self.reserved[i] = self.reserved[i + 1];
			self.reserved_public[i] = self.reserved_public[i + 1];
		}
		self.n_reserved -= 1;
	}
}

#[derive(Clone, Copy)]
pub struct Sim {
	pub n: usize,
	pub bank: [i8; 6],
	pub decks: [[u8; 40]; 3],
	pub deck_len: [u8; 3],
	pub table: [[u8; 4]; 3],
	pub table_len: [u8; 3],
	pub nobles: [u8; 5],
	pub n_nobles: u8,
	pub current: usize,
	pub pending: [u8; 5],
	pub n_pending: u8,
	pub last_round: bool,
	pub last_player: usize,
	pub ended: bool,
	pub move_count: u16,
	pub returning: u8,
	pub players: [Player; 4],
}

pub struct Legal {
	pub a: [u8; N_ACTIONS],
	pub len: usize,
}

impl Legal {
	pub fn new() -> Self {
		Legal { a: [0; N_ACTIONS], len: 0 }
	}
	#[inline]
	fn push(&mut self, a: usize) {
		self.a[self.len] = a as u8;
		self.len += 1;
	}
	#[inline]
	pub fn as_slice(&self) -> &[u8] {
		&self.a[..self.len]
	}
}

impl Default for Legal {
	fn default() -> Self {
		Self::new()
	}
}

pub fn gold_needed(p: &Player, card: u8) -> i32 {
	let base = card as usize * 5;
	let mut gold = 0;
	for c in 0..5 {
		let missing = CARD_COST[base + c] as i32 - p.bonus[c] as i32 - p.tokens[c] as i32;
		if missing > 0 {
			gold += missing;
		}
	}
	gold
}

#[inline]
pub fn can_afford(p: &Player, card: u8) -> bool {
	gold_needed(p, card) <= p.tokens[GOLD] as i32
}

fn noble_eligible(p: &Player, noble: u8) -> bool {
	let base = noble as usize * 5;
	(0..5).all(|c| p.bonus[c] >= NOBLE_REQ[base + c])
}

impl Sim {
	pub fn deck(&self, t: usize) -> &[u8] {
		&self.decks[t][..self.deck_len[t] as usize]
	}
	pub fn row(&self, t: usize) -> &[u8] {
		&self.table[t][..self.table_len[t] as usize]
	}
	pub fn noble_list(&self) -> &[u8] {
		&self.nobles[..self.n_nobles as usize]
	}
	fn deck_shift(&mut self, t: usize) -> Option<u8> {
		let len = self.deck_len[t] as usize;
		if len == 0 {
			return None;
		}
		let card = self.decks[t][0];
		self.decks[t].copy_within(1..len, 0);
		self.deck_len[t] -= 1;
		Some(card)
	}

	// setup() from state.ts with the seedrandom generator, then simFromState().
	pub fn setup(players: usize, seed: &str) -> Sim {
		let mut rand = SeedRandom::new(seed);
		let mut next = || rand.next();
		let bank = match players {
			2 => 4,
			3 => 5,
			_ => 7,
		};
		let mut s = Sim {
			n: players,
			bank: [bank, bank, bank, bank, bank, 5],
			decks: [[0; 40]; 3],
			deck_len: [0; 3],
			table: [[0; 4]; 3],
			table_len: [0; 3],
			nobles: [0; 5],
			n_nobles: 0,
			current: 0,
			pending: [0; 5],
			n_pending: 0,
			last_round: false,
			last_player: players - 1,
			ended: false,
			move_count: 0,
			returning: 0,
			players: [Player::default(); 4],
		};
		for t in 0..3 {
			let mut ids: Vec<u8> =
				(0..CARD_TIER.len() as u8).filter(|&id| CARD_TIER[id as usize] == t as i8).collect();
			shuffle(&mut ids, &mut next);
			for (i, &id) in ids[..4].iter().enumerate() {
				s.table[t][i] = id;
			}
			s.table_len[t] = 4;
			let rest = &ids[4..];
			s.decks[t][..rest.len()].copy_from_slice(rest);
			s.deck_len[t] = rest.len() as u8;
		}
		let mut nobles: Vec<u8> = (0..NOBLE_POINTS.len() as u8).collect();
		shuffle(&mut nobles, &mut next);
		s.nobles[..players + 1].copy_from_slice(&nobles[..players + 1]);
		s.n_nobles = (players + 1) as u8;
		s
	}

	pub fn legal(&self, out: &mut Legal) {
		out.len = 0;
		if self.ended {
			return;
		}
		let p = &self.players[self.current];
		if self.returning > 0 {
			for c in 0..6 {
				if p.tokens[c] > 0 {
					out.push(A_RETURN + c);
				}
			}
			return;
		}
		if self.n_pending > 0 {
			for &id in &self.pending[..self.n_pending as usize] {
				let index = self.noble_list().iter().position(|&x| x == id).unwrap();
				out.push(A_NOBLE + index);
			}
			return;
		}
		let mut take_mask = 0u8;
		let mut takeable = 0;
		for c in 0..5 {
			if self.bank[c] > 0 {
				take_mask |= 1 << c;
				takeable += 1;
			}
		}
		if takeable >= 3 {
			for (i, &mask) in TAKE3_MASKS.iter().enumerate() {
				if mask & take_mask == mask {
					out.push(A_TAKE3 + i);
				}
			}
		} else if takeable == 2 {
			out.push(A_TAKE2_DIFF + TAKE2_MASKS.iter().position(|&m| m == take_mask).unwrap());
		} else if takeable == 1 {
			out.push(A_TAKE1 + take_mask.trailing_zeros() as usize);
		}
		for c in 0..5 {
			if self.bank[c] >= TAKE2_MIN_BANK {
				out.push(A_DOUBLE + c);
			}
		}
		if (p.n_reserved as usize) < MAX_RESERVED {
			for t in 0..3 {
				for i in 0..self.table_len[t] as usize {
					out.push(A_RESERVE_TABLE + t * 4 + i);
				}
			}
			for t in 0..3 {
				if self.deck_len[t] > 0 {
					out.push(A_RESERVE_DECK + t);
				}
			}
		}
		for t in 0..3 {
			for (i, &card) in self.row(t).iter().enumerate() {
				if can_afford(p, card) {
					out.push(A_BUY_TABLE + t * 4 + i);
				}
			}
		}
		for (i, &card) in p.reserved().iter().enumerate() {
			if can_afford(p, card) {
				out.push(A_BUY_RESERVED + i);
			}
		}
		if out.len == 0 {
			let bankrupt = takeable == 0;
			for give in 0..5 {
				if p.tokens[give] <= 0 {
					continue;
				}
				if bankrupt {
					if p.tokens[give] >= SWAP_MIN_TOKENS {
						out.push(A_SWAP + give * 5 + give);
					}
					continue;
				}
				for receive in 0..5 {
					if receive != give && self.bank[receive] > 0 {
						out.push(A_SWAP + give * 5 + receive);
					}
				}
			}
		}
	}

	fn take_from_table(&mut self, tier: usize, index: usize) -> u8 {
		let len = self.table_len[tier] as usize;
		let card = self.table[tier][index];
		self.table[tier].copy_within(index + 1..len, index);
		self.table_len[tier] -= 1;
		if let Some(next) = self.deck_shift(tier) {
			self.table[tier][self.table_len[tier] as usize] = next;
			self.table_len[tier] += 1;
		}
		card
	}

	fn add_reserved(&mut self, card: u8, visible: bool) {
		let cur = self.current;
		let p = &mut self.players[cur];
		p.reserved[p.n_reserved as usize] = card;
		p.reserved_public[p.n_reserved as usize] = visible;
		p.n_reserved += 1;
		if self.bank[GOLD] > 0 {
			self.bank[GOLD] -= 1;
			p.tokens[GOLD] += 1;
		}
	}

	fn pay_for(&mut self, card: u8) {
		let cur = self.current;
		let base = card as usize * 5;
		let p = &mut self.players[cur];
		for c in 0..5 {
			let need = (CARD_COST[base + c] - p.bonus[c]).max(0);
			let spent = need.min(p.tokens[c]);
			p.tokens[c] -= spent;
			self.bank[c] += spent;
			let gold = need - spent;
			p.tokens[GOLD] -= gold;
			self.bank[GOLD] += gold;
		}
		p.bonus[CARD_BONUS[card as usize] as usize] += 1;
		p.points += CARD_POINTS[card as usize] as i16;
		p.cards += 1;
		p.tier_cards[CARD_TIER[card as usize] as usize] += 1;
	}

	fn visit_noble(&mut self, noble: u8) {
		let n = self.n_nobles as usize;
		let index = self.noble_list().iter().position(|&x| x == noble).unwrap();
		self.nobles.copy_within(index + 1..n, index);
		self.n_nobles -= 1;
		let p = &mut self.players[self.current];
		p.points += NOBLE_POINTS[noble as usize] as i16;
		p.nobles += 1;
	}

	fn post_action(&mut self) {
		if !self.last_round && self.players[..self.n].iter().any(|p| !p.dropped && p.points >= PRESTIGE_TARGET) {
			self.last_round = true;
		}
		if (self.last_round && self.current == self.last_player) || self.move_count >= MAX_SIM_MOVES {
			self.ended = true;
			return;
		}
		// Mirrors advanceTurn in moves.ts: a player with no legal move passes; if all are stuck the game ends.
		let alive = self.players[..self.n].iter().filter(|p| !p.dropped).count();
		let mut passes = 0;
		loop {
			let mut next = self.current;
			loop {
				next = (next + 1) % self.n;
				if !self.players[next].dropped {
					break;
				}
			}
			self.current = next;
			if !self.stuck() {
				return;
			}
			passes += 1;
			if passes >= alive || (self.last_round && self.current == self.last_player) {
				self.ended = true;
				return;
			}
		}
	}

	fn stuck(&self) -> bool {
		if self.bank[..5].iter().any(|&b| b > 0) {
			return false;
		}
		let mut legal = Legal::new();
		self.legal(&mut legal);
		legal.len == 0
	}

	fn end_turn(&mut self) {
		let p = self.players[self.current];
		let mut eligible = 0;
		let mut only = 0;
		for &id in self.noble_list() {
			if noble_eligible(&p, id) {
				eligible += 1;
				only = id;
			}
		}
		if eligible == 1 {
			self.visit_noble(only);
			self.post_action();
		} else if eligible > 1 {
			let mut k = 0;
			for i in 0..self.n_nobles as usize {
				let id = self.nobles[i];
				if noble_eligible(&p, id) {
					self.pending[k] = id;
					k += 1;
				}
			}
			self.n_pending = k as u8;
		} else {
			self.post_action();
		}
	}

	fn take_mask(&mut self, mask: u8) {
		let cur = self.current;
		for c in 0..5 {
			if (mask >> c) & 1 == 1 {
				self.bank[c] -= 1;
				self.players[cur].tokens[c] += 1;
			}
		}
	}

	// A player with no legal move at all passes (bank out of gems, hand of singles, 3 reserved,
	// nothing affordable). The TS bot has no such move and plays `undefined` there.
	pub fn pass(&mut self) {
		self.move_count += 1;
		self.post_action();
	}

	pub fn apply(&mut self, a: usize) {
		let cur = self.current;
		if a >= A_RETURN {
			let c = a - A_RETURN;
			self.players[cur].tokens[c] -= 1;
			self.bank[c] += 1;
			self.returning -= 1;
			if self.returning == 0 {
				self.end_turn();
			}
			return;
		}
		self.move_count += 1;
		if a >= A_NOBLE {
			let noble = self.nobles[a - A_NOBLE];
			self.visit_noble(noble);
			self.n_pending = 0;
			self.post_action();
			return;
		}
		if a < A_TAKE2_DIFF {
			self.take_mask(TAKE3_MASKS[a - A_TAKE3]);
		} else if a < A_TAKE1 {
			self.take_mask(TAKE2_MASKS[a - A_TAKE2_DIFF]);
		} else if a < A_DOUBLE {
			self.take_mask(1 << (a - A_TAKE1));
		} else if a < A_RESERVE_TABLE {
			let c = a - A_DOUBLE;
			self.bank[c] -= 2;
			self.players[cur].tokens[c] += 2;
		} else if a < A_RESERVE_DECK {
			let slot = a - A_RESERVE_TABLE;
			let card = self.take_from_table(slot >> 2, slot & 3);
			self.add_reserved(card, true);
		} else if a < A_BUY_TABLE {
			let card = self.deck_shift(a - A_RESERVE_DECK).unwrap();
			self.add_reserved(card, false);
		} else if a < A_BUY_RESERVED {
			let slot = a - A_BUY_TABLE;
			let tier = slot >> 2;
			let card = self.table[tier][slot & 3];
			self.pay_for(card);
			self.take_from_table(tier, slot & 3);
		} else if a < A_SWAP {
			let index = a - A_BUY_RESERVED;
			let card = self.players[cur].reserved[index];
			self.pay_for(card);
			self.players[cur].remove_reserved(index);
		} else {
			let give = (a - A_SWAP) / 5;
			let receive = (a - A_SWAP) % 5;
			let p = &mut self.players[cur];
			if give == receive {
				p.tokens[give] -= SWAP_MIN_TOKENS;
				self.bank[give] += SWAP_MIN_TOKENS;
			} else {
				p.tokens[give] -= 1;
				self.bank[give] += 1;
				self.bank[receive] -= 1;
				p.tokens[receive] += 1;
			}
		}
		let excess = self.players[cur].token_sum() - MAX_TOKENS;
		if excess > 0 {
			self.returning = excess as u8;
			return;
		}
		self.end_turn();
	}

	// Win share per seat: winners (most prestige, then fewest cards) split 1 equally.
	pub fn outcome(&self) -> [f64; 4] {
		let ps = &self.players[..self.n];
		let best = ps.iter().filter(|p| !p.dropped).map(|p| p.points).max().unwrap_or(-1);
		let fewest = ps.iter().filter(|p| !p.dropped && p.points == best).map(|p| p.cards).min().unwrap();
		let win = |p: &Player| !p.dropped && p.points == best && p.cards == fewest;
		let count = ps.iter().filter(|p| win(p)).count() as f64;
		let mut out = [0.0; 4];
		for (i, p) in ps.iter().enumerate() {
			if win(p) {
				out[i] = 1.0 / count;
			}
		}
		out
	}

	// Points relative to the table average, / 10: the score head's target.
	pub fn score_margins(&self) -> [f64; 4] {
		let ps = &self.players[..self.n];
		let alive = ps.iter().filter(|p| !p.dropped).count() as f64;
		let mean = ps.iter().filter(|p| !p.dropped).map(|p| p.points as f64).sum::<f64>() / alive;
		let mut out = [0.0; 4];
		for (i, p) in ps.iter().enumerate() {
			if !p.dropped {
				out[i] = (p.points as f64 - mean) / 10.0;
			}
		}
		out
	}

	// determinize() from sim.ts: decks and opponents' blind reserves are reshuffled.
	pub fn determinize(&self, observer: usize, rand: &mut Mulberry32) -> Sim {
		let mut s = *self;
		let mut slots: [(u8, u8, u8); 12] = [(0, 0, 0); 12];
		let mut n_slots = 0;
		for i in 0..s.n {
			if i == observer {
				continue;
			}
			for index in 0..s.players[i].n_reserved as usize {
				if !s.players[i].reserved_public[index] {
					let id = s.players[i].reserved[index];
					let tier = CARD_TIER[id as usize] as usize;
					s.decks[tier][s.deck_len[tier] as usize] = id;
					s.deck_len[tier] += 1;
					slots[n_slots] = (i as u8, index as u8, tier as u8);
					n_slots += 1;
				}
			}
		}
		let mut next = || rand.next();
		for t in 0..3 {
			let len = s.deck_len[t] as usize;
			let deck = &mut s.decks[t][..len];
			deck.sort_unstable();
			shuffle(deck, &mut next);
		}
		for &(player, index, tier) in &slots[..n_slots] {
			let t = tier as usize;
			s.deck_len[t] -= 1;
			s.players[player as usize].reserved[index as usize] = s.decks[t][s.deck_len[t] as usize];
		}
		s
	}
}
