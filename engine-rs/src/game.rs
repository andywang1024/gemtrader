// One game slot of a pool: plays self-play or arena games one after another, stopping whenever
// its search needs a network evaluation. Mirrors tools/selfplay.ts and tools/arena.ts.

use crate::analysis::{describe, greedy_action, parse_rule, probe, round_of, Rule};
use crate::features::{encode, seat_order, FEATURE_SIZE, MAX_SEATS};
use crate::heuristic::{heuristic_priors, heuristic_values};
use crate::mcts::{sample_by_visits, Evaluation, Search, SearchCfg, Step, PASS};
use crate::rng::{js_u32, Mulberry32};
use crate::sim::{Legal, Sim, A_NOBLE, N_ACTIONS};
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub const OUT_FLOATS: usize = N_ACTIONS + 2 * MAX_SEATS;
pub const NO_REQUEST: u8 = 255;
// Record layouts. 1 = selfplay.ts (features, policy u16, value f32[4]).
// 2 = adds root q f32[4], score margin f32[4], flags (bit 0: policy valid), player count.
pub const RECORD1: usize = FEATURE_SIZE + N_ACTIONS * 2 + MAX_SEATS * 4;
pub const RECORD2: usize = RECORD1 + MAX_SEATS * 8 + 2;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
	// "nn" (uses `net`), "heuristic" or "uniform"
	pub eval: String,
	#[serde(default)]
	pub net: u8,
	pub sims: u32,
	#[serde(default)]
	pub temperature: f64,
	// Overrides the pool's c_puct / score_lambda for this bot (arena only).
	#[serde(default)]
	pub c_puct: Option<f64>,
	#[serde(default)]
	pub score_lambda: Option<f64>,
	// Ablation rule name from tools/rules.ts (arena only).
	#[serde(default)]
	pub rule: Option<String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
	pub mode: String,
	pub threads: usize,
	pub slots: usize,
	pub slot_size: usize,
	pub total_games: u64,
	pub seed_base: u64,
	// self-play
	pub evaluator: Bot,
	pub full_sims: u32,
	pub fast_sims: u32,
	pub full_prob: f64,
	pub root_noise: f64,
	pub early_moves_per_player: u16,
	pub mix: [f64; 3],
	pub record_format: u8,
	pub value_only: bool,
	// both
	pub c_puct: f64,
	pub score_lambda: f64,
	// arena
	pub players: usize,
	pub bots: Vec<Bot>,
	// "rotate": seat s plays bots[(s + game) % len]. "pool" (tools/ablate.ts, decisions.ts):
	// bots = [champion under test, champion, greedy, mcts-h]; the tested bot sits at game % 4,
	// the others are 3 champions ("strong") or greedy / mcts-h by turns ("casual").
	pub layout: String,
	pub pool: String,
	// Log every decision of bot 0 (describe() lines) and probe some of them.
	pub log_decisions: bool,
	pub probe_prob: f64,
}

impl Default for Config {
	fn default() -> Self {
		Config {
			mode: "selfplay".into(),
			threads: 0,
			slots: 2,
			slot_size: 256,
			total_games: 0,
			seed_base: 0,
			evaluator: Bot {
				eval: "nn".into(),
				net: 0,
				sims: 0,
				temperature: 0.0,
				c_puct: None,
				score_lambda: None,
				rule: None,
			},
			full_sims: 300,
			fast_sims: 50,
			full_prob: 0.5,
			root_noise: 0.3,
			early_moves_per_player: 6,
			mix: [0.0, 0.0, 1.0],
			record_format: 2,
			value_only: true,
			c_puct: 0.4,
			score_lambda: 0.0,
			players: 4,
			bots: Vec::new(),
			layout: "rotate".into(),
			pool: "strong".into(),
			log_decisions: false,
			probe_prob: 0.15,
		}
	}
}

pub struct Shared {
	pub cfg: Config,
	pub next_game: AtomicU64,
	pub games_done: AtomicU64,
	pub records: Mutex<Vec<u8>>,
	pub summaries: Mutex<String>,
	pub decisions: Mutex<String>,
	pub probes: Mutex<String>,
	pub probe_feats: Mutex<Vec<u8>>,
}

#[derive(PartialEq)]
enum Phase {
	NewGame,
	StartMove,
	Waiting,
	Idle,
}

struct Pending {
	record: Vec<u8>,
	order: [usize; MAX_SEATS],
}

pub struct Game {
	phase: Phase,
	id: u64,
	sim: Sim,
	rand: Mulberry32,
	search: Search,
	full: bool,
	bot: usize,
	seat_bot: [usize; MAX_SEATS],
	pending: Vec<Pending>,
	ev: Evaluation,
	scratch: Legal,
	turns0: u32,
}

// GT_TRACE=<game id> prints that game's moves and visit counts to stderr.
fn trace_game() -> Option<u64> {
	static TRACE: std::sync::OnceLock<Option<u64>> = std::sync::OnceLock::new();
	*TRACE.get_or_init(|| std::env::var("GT_TRACE").ok().and_then(|v| v.parse().ok()))
}

fn player_count_for(game: u64, mix: &[f64; 3]) -> usize {
	let r = ((game as f64 * 0.6180339887) % 1.0) * (mix[0] + mix[1] + mix[2]);
	if r < mix[0] {
		2
	} else if r < mix[0] + mix[1] {
		3
	} else {
		4
	}
}

// Raw network output (policy logits, value logits and score margins by seat slot) for `s`.
pub fn read_output(s: &Sim, out: &[f32], ev: &mut Evaluation) {
	ev.logits.copy_from_slice(&out[..N_ACTIONS]);
	let order = seat_order(s);
	let mut max = f64::NEG_INFINITY;
	for k in 0..s.n {
		if !s.players[order[k]].dropped {
			max = max.max(out[N_ACTIONS + k] as f64);
		}
	}
	ev.values = [0.0; 4];
	ev.scores = [0.0; 4];
	let mut sum = 0.0;
	for k in 0..s.n {
		let seat = order[k];
		if !s.players[seat].dropped {
			ev.values[seat] = (out[N_ACTIONS + k] as f64 - max).exp();
			sum += ev.values[seat];
			ev.scores[seat] = out[N_ACTIONS + MAX_SEATS + k] as f64;
		}
	}
	for v in ev.values.iter_mut().take(s.n) {
		*v /= sum;
	}
}

fn internal_eval(kind: &str, s: &Sim, legal: &Legal, ev: &mut Evaluation) {
	ev.scores = [0.0; 4];
	if kind == "heuristic" {
		heuristic_priors(s, legal, &mut ev.logits);
		ev.values = heuristic_values(s);
	} else {
		ev.logits = [0.0; N_ACTIONS];
		ev.values = [0.0; 4];
		for i in 0..s.n {
			ev.values[i] = 1.0 / s.n as f64;
		}
	}
}

impl Game {
	pub fn new() -> Self {
		let sim = Sim::setup(2, "x");
		Game {
			phase: Phase::NewGame,
			id: 0,
			sim,
			rand: Mulberry32::new(0),
			search: Search::new(&sim),
			full: false,
			bot: 0,
			seat_bot: [0; MAX_SEATS],
			pending: Vec::new(),
			ev: Evaluation::new(),
			scratch: Legal::new(),
			turns0: 0,
		}
	}

	fn begin(&mut self, sh: &Shared) -> bool {
		let index = sh.next_game.fetch_add(1, Ordering::Relaxed);
		if sh.cfg.total_games > 0 && index >= sh.cfg.total_games {
			return false;
		}
		let game = index + sh.cfg.seed_base;
		self.id = game;
		self.pending.clear();
		let g = game as f64;
		if sh.cfg.mode == "arena" {
			let n = sh.cfg.players;
			self.sim = Sim::setup(n, &format!("arena-{game}"));
			self.rand = Mulberry32::new(js_u32(g * 2654435761.0));
			for seat in 0..n {
				self.seat_bot[seat] = if sh.cfg.layout == "pool" {
					let tested = (game % 4) as usize;
					let k = (seat + 4 - tested + 3) % 4;
					if seat == tested {
						0
					} else if sh.cfg.pool == "strong" {
						1
					} else if (game as usize + k) % 2 == 0 {
						2
					} else {
						3
					}
				} else {
					((seat as u64 + game) % sh.cfg.bots.len() as u64) as usize
				};
			}
			self.turns0 = 0;
		} else {
			let n = player_count_for(game, &sh.cfg.mix);
			self.sim = Sim::setup(n, &format!("selfplay-{game}"));
			self.rand = Mulberry32::new(js_u32(g * 2246822519.0 + 12345.0));
		}
		true
	}

	fn finish_game(&mut self, sh: &Shared) {
		let s = &self.sim;
		let shares = s.outcome();
		let margins = s.score_margins();
		let fmt = sh.cfg.record_format;
		let mut bytes = Vec::new();
		for p in self.pending.iter_mut() {
			for k in 0..MAX_SEATS {
				let (z, m) = if k < s.n { (shares[p.order[k]], margins[p.order[k]]) } else { (0.0, 0.0) };
				let at = FEATURE_SIZE + N_ACTIONS * 2 + k * 4;
				p.record[at..at + 4].copy_from_slice(&(z as f32).to_le_bytes());
				if fmt == 2 {
					let at = RECORD1 + MAX_SEATS * 4 + k * 4;
					p.record[at..at + 4].copy_from_slice(&(m as f32).to_le_bytes());
				}
			}
			bytes.extend_from_slice(&p.record);
		}
		let points: Vec<String> = s.players[..s.n].iter().map(|p| p.points.to_string()).collect();
		let line = if sh.cfg.mode == "arena" {
			let nb = sh.cfg.bots.len();
			let mut by_bot = vec![0.0; nb];
			for seat in 0..s.n {
				by_bot[self.seat_bot[seat]] += shares[seat];
			}
			let mut margin = vec![0.0; nb];
			for seat in 0..s.n {
				margin[self.seat_bot[seat]] += margins[seat] * 10.0;
			}
			format!(
				"{{\"game\":{},\"players\":{},\"moves\":{},\"rounds\":{},\"turns0\":{},\"cards\":[{}],\"points\":[{}],\"seatBot\":[{}],\"shares\":{:?},\"margins\":{:?}}}\n",
				self.id,
				s.n,
				s.move_count,
				round_of(s),
				self.turns0,
				s.players[..s.n].iter().map(|p| p.cards.to_string()).collect::<Vec<_>>().join(","),
				points.join(","),
				self.seat_bot[..s.n].iter().map(|b| b.to_string()).collect::<Vec<_>>().join(","),
				by_bot,
				margin
			)
		} else {
			format!(
				"{{\"game\":{},\"players\":{},\"moves\":{},\"points\":[{}],\"samples\":{}}}\n",
				self.id,
				s.n,
				s.move_count,
				points.join(","),
				self.pending.len()
			)
		};
		if !bytes.is_empty() {
			sh.records.lock().unwrap().extend_from_slice(&bytes);
		}
		sh.summaries.lock().unwrap().push_str(&line);
		sh.games_done.fetch_add(1, Ordering::Relaxed);
		self.pending.clear();
	}

	fn record_move(&mut self, sh: &Shared) {
		let cfg = &sh.cfg;
		let visits = &self.search.visits;
		let mut total = 0f64;
		let mut distinct = 0;
		for &v in visits.iter() {
			total += v as f64;
			distinct += (v > 0.0) as usize;
		}
		let policy = self.full;
		if distinct <= 1 || !(policy || (cfg.value_only && cfg.record_format == 2)) {
			return;
		}
		let size = if cfg.record_format == 2 { RECORD2 } else { RECORD1 };
		let mut record = vec![0u8; size];
		encode(&self.sim, &mut record[..FEATURE_SIZE]);
		if policy {
			for a in 0..N_ACTIONS {
				let v = ((visits[a] as f64 / total) * 65535.0 + 0.5).floor() as u16;
				let at = FEATURE_SIZE + a * 2;
				record[at..at + 2].copy_from_slice(&v.to_le_bytes());
			}
		}
		let order = seat_order(&self.sim);
		if cfg.record_format == 2 {
			for k in 0..self.sim.n {
				let at = RECORD1 + k * 4;
				record[at..at + 4].copy_from_slice(&(self.search.root_values[order[k]] as f32).to_le_bytes());
			}
			record[RECORD2 - 2] = policy as u8;
			record[RECORD2 - 1] = self.sim.n as u8;
		}
		self.pending.push(Pending { record, order });
	}

	fn search_cfg(&self, sh: &Shared) -> SearchCfg {
		let cfg = &sh.cfg;
		if cfg.mode == "arena" {
			let bot = &cfg.bots[self.bot];
			SearchCfg {
				sims: bot.sims,
				c_puct: bot.c_puct.unwrap_or(cfg.c_puct),
				root_noise: 0.0,
				score_lambda: bot.score_lambda.unwrap_or(cfg.score_lambda),
				rule: bot.rule.as_deref().map(parse_rule).unwrap_or(Rule::None),
			}
		} else if self.full {
			SearchCfg {
				sims: cfg.full_sims,
				c_puct: cfg.c_puct,
				root_noise: cfg.root_noise,
				score_lambda: cfg.score_lambda,
				rule: Rule::None,
			}
		} else {
			SearchCfg {
				sims: cfg.fast_sims,
				c_puct: cfg.c_puct,
				root_noise: 0.0,
				score_lambda: cfg.score_lambda,
				rule: Rule::None,
			}
		}
	}

	fn evaluator<'a>(&self, sh: &'a Shared) -> &'a Bot {
		if sh.cfg.mode == "arena" {
			&sh.cfg.bots[self.bot]
		} else {
			&sh.cfg.evaluator
		}
	}

	fn finish_move(&mut self, sh: &Shared) {
		if self.search.action == PASS {
			self.sim.pass();
			return;
		}
		let arena = sh.cfg.mode == "arena";
		if arena && self.bot == 0 && self.search.action < A_NOBLE {
			self.turns0 += 1;
			if sh.cfg.log_decisions {
				self.log_decision(sh);
			}
		}
		let action = if arena {
			let t = sh.cfg.bots[self.bot].temperature;
			if t > 0.0 {
				sample_by_visits(&self.search.visits, t, &mut self.rand)
			} else {
				self.search.action
			}
		} else {
			self.record_move(sh);
			let early = self.sim.move_count < sh.cfg.early_moves_per_player * self.sim.n as u16;
			if early {
				sample_by_visits(&self.search.visits, 1.0, &mut self.rand)
			} else {
				self.search.action
			}
		};
		if let Some(trace) = trace_game() {
			if trace == self.id {
				let v: Vec<String> = (0..N_ACTIONS).filter(|&a| self.search.visits[a] > 0.0).map(|a| format!("{a}:{}", self.search.visits[a])).collect();
				eprintln!("move {} seat {} action {} v {}", self.sim.move_count, self.sim.current, action, v.join(" "));
			}
		}
		self.sim.apply(action);
	}

	// Advances until the game needs an evaluation (writes the request and returns its net id)
	// or the pool has no games left for this slot (returns NO_REQUEST).
	pub fn advance(&mut self, sh: &Shared, result: Option<&[f32]>, feats: &mut [u8]) -> u8 {
		let mut step_done: bool;
		if self.phase == Phase::Waiting {
			let out = result.expect("missing evaluation");
			let leaf = self.search.pending_position();
			read_output(leaf, out, &mut self.ev);
			step_done = self.resume_loop(sh, true);
			if !step_done {
				return self.emit(sh, feats);
			}
			self.finish_move(sh);
			self.phase = Phase::StartMove;
		}
		loop {
			match self.phase {
				Phase::Idle => return NO_REQUEST,
				Phase::NewGame => {
					if self.begin(sh) {
						self.phase = Phase::StartMove;
					} else {
						self.phase = Phase::Idle;
					}
				}
				Phase::StartMove => {
					if self.sim.ended {
						self.finish_game(sh);
						self.phase = Phase::NewGame;
						continue;
					}
					if sh.cfg.mode == "arena" {
						self.bot = self.seat_bot[self.sim.current];
						if sh.cfg.bots[self.bot].eval == "greedy" {
							let action = greedy_action(&self.sim, &mut self.rand);
							if action == PASS {
								self.sim.pass();
							} else {
								self.sim.apply(action);
							}
							continue;
						}
					} else {
						self.full = self.rand.next() < sh.cfg.full_prob;
					}
					let cfg = self.search_cfg(sh);
					let sim = self.sim;
					let needs = matches!(self.search.start(&sim, cfg, &mut self.rand), Step::NeedEval(..));
					step_done = if needs { self.resume_loop(sh, false) } else { true };
					if !step_done {
						self.phase = Phase::Waiting;
						return self.emit(sh, feats);
					}
					self.finish_move(sh);
				}
				Phase::Waiting => unreachable!(),
			}
		}
	}

	// Feeds internal evaluations until the search either finishes (true) or needs the network
	// (false). With `have_result` the evaluation in self.ev is applied first.
	fn resume_loop(&mut self, sh: &Shared, mut have_result: bool) -> bool {
		let bot = if sh.cfg.mode == "arena" { &sh.cfg.bots[self.bot] } else { &sh.cfg.evaluator };
		let kind = bot.eval.as_str();
		loop {
			if !have_result {
				if kind == "nn" {
					return false;
				}
				let (s, legal) = self.search.pending();
				let s = *s;
				self.scratch.a = legal.a;
				self.scratch.len = legal.len;
				internal_eval(kind, &s, &self.scratch, &mut self.ev);
			}
			have_result = false;
			match self.search.resume(&self.ev, &mut self.rand) {
				Step::Done => return true,
				Step::NeedEval(..) => continue,
			}
		}
	}

	fn log_decision(&mut self, sh: &Shared) {
		let seat = self.sim.current;
		self.sim.legal(&mut self.scratch);
		let legal = self.scratch.len;
		let a = self.search.action;
		let mut row = describe(&self.sim, seat, a, &self.search.visits, self.search.root_values[seat], legal);
		row["pool"] = sh.cfg.pool.clone().into();
		row["game"] = self.id.into();
		let mut line = row.to_string();
		line.push('\n');
		sh.decisions.lock().unwrap().push_str(&line);
		if legal > 1 && self.rand.next() < sh.cfg.probe_prob {
			let mut feats = Vec::new();
			let mut p = probe(&self.sim, seat, &mut self.rand, &mut feats);
			let mut all = sh.probe_feats.lock().unwrap();
			p["start"] = (all.len() / FEATURE_SIZE).into();
			all.extend_from_slice(&feats);
			drop(all);
			p["pool"] = sh.cfg.pool.clone().into();
			p["game"] = self.id.into();
			let mut line = p.to_string();
			line.push('\n');
			sh.probes.lock().unwrap().push_str(&line);
		}
	}

	fn emit(&mut self, sh: &Shared, feats: &mut [u8]) -> u8 {
		self.phase = Phase::Waiting;
		encode(self.search.pending_position(), feats);
		self.evaluator(sh).net
	}
}

impl Default for Game {
	fn default() -> Self {
		Self::new()
	}
}
