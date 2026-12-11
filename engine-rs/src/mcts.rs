// Port of packages/engine/src/bot/mcts.ts as a resumable search: whenever a position needs the
// network, the search hands it back to the caller and continues once the result is supplied.
// With score_lambda = 0 and the same evaluations it visits exactly what the TS search visits.
//
// Storage differs from the TS dense per-node arrays: a node keeps one 64-byte edge per action
// that has been legal there, sorted by action, so a selection pass reads a few contiguous cache
// lines. Legal lists are ascending (sim.rs builds them block by block), so edges and legal
// moves are merged in step.

use crate::analysis::{filter, Rule};
use crate::rng::Mulberry32;
use crate::sim::{Legal, Sim, N_ACTIONS};

// Search result when the mover has no legal move (see Sim::pass).
pub const PASS: usize = usize::MAX;

pub struct Evaluation {
	pub logits: [f32; N_ACTIONS],
	// Win share per absolute seat.
	pub values: [f64; 4],
	// Predicted score margin per absolute seat (0 when the evaluator has no score head).
	pub scores: [f64; 4],
}

impl Evaluation {
	pub fn new() -> Self {
		Evaluation { logits: [0.0; N_ACTIONS], values: [0.0; 4], scores: [0.0; 4] }
	}
}

impl Default for Evaluation {
	fn default() -> Self {
		Self::new()
	}
}

#[derive(Clone, Copy)]
pub struct SearchCfg {
	pub sims: u32,
	pub c_puct: f64,
	pub root_noise: f64,
	pub score_lambda: f64,
	// Ablation filter on the observer's own moves (tools/rules.ts); Rule::None plays normally.
	pub rule: Rule,
}

#[derive(Clone, Copy, Default)]
#[repr(C, align(64))]
struct Edge {
	vsum: [f64; 4],
	ssum: [f32; 4],
	logit: f32,
	visits: u32,
	child: u32,
	action: u8,
}

#[derive(Clone, Copy, Default)]
struct Node {
	start: u32,
	len: u16,
	cap: u16,
	total: u32,
	logits: u32,
}

struct Tree {
	nodes: Vec<Node>,
	edges: Vec<Edge>,
	logits: Vec<f32>,
}

impl Tree {
	fn new() -> Self {
		Tree { nodes: Vec::new(), edges: Vec::new(), logits: Vec::new() }
	}
	fn reset(&mut self) {
		self.nodes.clear();
		self.edges.clear();
		self.logits.clear();
	}
	fn alloc(&mut self, logits: &[f32; N_ACTIONS], legal: &Legal) -> u32 {
		let start = self.edges.len() as u32;
		let cap = legal.len + 2;
		for &a in legal.as_slice() {
			self.edges.push(Edge { logit: logits[a as usize], action: a, ..Edge::default() });
		}
		self.edges.resize(start as usize + cap, Edge::default());
		let at = self.logits.len() as u32;
		self.logits.extend_from_slice(logits);
		self.nodes.push(Node { start, len: legal.len as u16, cap: cap as u16, total: 0, logits: at });
		(self.nodes.len() - 1) as u32
	}
	// Index of the edge for `action` at `node`, inserting one (kept sorted) if needed.
	fn edge_for(&mut self, node: u32, action: u8) -> usize {
		let nd = self.nodes[node as usize];
		let (s, len) = (nd.start as usize, nd.len as usize);
		let mut pos = len;
		for i in 0..len {
			let a = self.edges[s + i].action;
			if a == action {
				return s + i;
			}
			if a > action {
				pos = i;
				break;
			}
		}
		if len == nd.cap as usize {
			let new_start = self.edges.len();
			let new_cap = len * 2 + 2;
			self.edges.extend_from_within(s..s + len);
			self.edges.resize(new_start + new_cap, Edge::default());
			let n = &mut self.nodes[node as usize];
			n.start = new_start as u32;
			n.cap = new_cap as u16;
		}
		let nd = self.nodes[node as usize];
		let s = nd.start as usize;
		self.edges.copy_within(s + pos..s + len, s + pos + 1);
		let logit = self.logits[nd.logits as usize + action as usize];
		self.edges[s + pos] = Edge { logit, action, ..Edge::default() };
		self.nodes[node as usize].len += 1;
		s + pos
	}
}

pub enum Step<'a> {
	NeedEval(&'a Sim, &'a Legal),
	Done,
}

#[derive(PartialEq, Clone, Copy)]
enum State {
	Idle,
	WaitRoot,
	WaitLeaf,
	Done,
}

pub struct Search {
	tree: Tree,
	seats: usize,
	cfg: SearchCfg,
	observer: usize,
	position: Sim,
	root_sim: Sim,
	root_legal: Legal,
	noise: [f64; N_ACTIONS],
	has_noise: bool,
	sims_done: u32,
	// (node, edge index) of every step of the current simulation.
	path: Vec<(u32, u32)>,
	leaf: Sim,
	leaf_legal: Legal,
	scratch: Legal,
	priors: [f64; N_ACTIONS],
	slot_edge: [u32; N_ACTIONS],
	state: State,
	pub action: usize,
	pub visits: [f32; N_ACTIONS],
	pub root_values: [f64; 4],
	pub root_scores: [f64; 4],
}

impl Search {
	pub fn new(position: &Sim) -> Self {
		Search {
			tree: Tree::new(),
			seats: 4,
			cfg: SearchCfg { sims: 1, c_puct: 0.4, root_noise: 0.0, score_lambda: 0.0, rule: Rule::None },
			observer: 0,
			position: *position,
			root_sim: *position,
			root_legal: Legal::new(),
			noise: [0.0; N_ACTIONS],
			has_noise: false,
			sims_done: 0,
			path: Vec::with_capacity(64),
			leaf: *position,
			leaf_legal: Legal::new(),
			scratch: Legal::new(),
			priors: [0.0; N_ACTIONS],
			slot_edge: [u32::MAX; N_ACTIONS],
			state: State::Idle,
			action: 0,
			visits: [0.0; N_ACTIONS],
			root_values: [0.0; 4],
			root_scores: [0.0; 4],
		}
	}

	pub fn start(&mut self, position: &Sim, cfg: SearchCfg, rand: &mut Mulberry32) -> Step<'_> {
		self.cfg = cfg;
		self.position = *position;
		self.observer = position.current;
		self.seats = position.n;
		self.tree.reset();
		self.sims_done = 0;
		self.has_noise = false;
		self.root_sim = position.determinize(self.observer, rand);
		self.root_sim.legal(&mut self.root_legal);
		filter(cfg.rule, &self.root_sim, &mut self.root_legal);
		if self.root_legal.len == 0 {
			self.visits.fill(0.0);
			self.action = PASS;
			self.state = State::Done;
			return Step::Done;
		}
		if self.root_legal.len == 1 {
			// The TS search also evaluates this root, but only for root values nobody records.
			self.visits.fill(0.0);
			self.action = self.root_legal.a[0] as usize;
			self.visits[self.action] = 1.0;
			self.root_values = [0.0; 4];
			self.root_scores = [0.0; 4];
			self.state = State::Done;
			return Step::Done;
		}
		self.state = State::WaitRoot;
		Step::NeedEval(&self.root_sim, &self.root_legal)
	}

	// The position (and its legal moves) the search is waiting to have evaluated.
	pub fn pending(&self) -> (&Sim, &Legal) {
		match self.state {
			State::WaitRoot => (&self.root_sim, &self.root_legal),
			State::WaitLeaf => (&self.leaf, &self.leaf_legal),
			_ => panic!("no pending evaluation"),
		}
	}

	pub fn pending_position(&self) -> &Sim {
		self.pending().0
	}

	pub fn resume(&mut self, ev: &Evaluation, rand: &mut Mulberry32) -> Step<'_> {
		match self.state {
			State::WaitRoot if self.cfg.sims == 0 => {
				// No search: "visits" are the network's move probabilities over the legal moves, so
				// sampling them with a temperature samples softmax(logits / temperature).
				let mut max = f32::NEG_INFINITY;
				for &a in self.root_legal.as_slice() {
					max = max.max(ev.logits[a as usize]);
				}
				self.visits.fill(0.0);
				let mut best = self.root_legal.a[0] as usize;
				for &a in self.root_legal.as_slice() {
					let a = a as usize;
					self.visits[a] = (ev.logits[a] - max).exp().max(1e-30);
					if self.visits[a] > self.visits[best] {
						best = a;
					}
				}
				self.action = best;
				self.root_values = ev.values;
				self.root_scores = ev.scores;
				self.state = State::Done;
				return Step::Done;
			}
			State::WaitRoot => {
				self.tree.alloc(&ev.logits, &self.root_legal);
				if self.cfg.root_noise > 0.0 {
					let alpha = self.cfg.root_noise;
					let mut sum = 0.0;
					for i in 0..self.root_legal.len {
						let g = -(1.0 - rand.next()).ln();
						let x = g.powf(1.0 / alpha);
						self.noise[i] = x;
						sum += x;
					}
					for i in 0..self.root_legal.len {
						self.noise[i] /= sum;
					}
					self.has_noise = true;
				}
			}
			State::WaitLeaf => {
				let &(_, edge) = self.path.last().unwrap();
				let child = self.tree.alloc(&ev.logits, &self.leaf_legal);
				self.tree.edges[edge as usize].child = child + 1;
				self.backup(&ev.values, &ev.scores);
				self.sims_done += 1;
			}
			_ => panic!("resume without a pending evaluation"),
		}
		self.run(rand)
	}

	fn backup(&mut self, values: &[f64; 4], scores: &[f64; 4]) {
		let seats = self.seats;
		for &(node, edge) in &self.path {
			let e = &mut self.tree.edges[edge as usize];
			e.visits += 1;
			for i in 0..seats {
				e.vsum[i] += values[i];
				e.ssum[i] += scores[i] as f32;
			}
			self.tree.nodes[node as usize].total += 1;
		}
	}

	// PUCT selection over the legal moves of this visit; returns (action, edge index).
	fn select(&mut self, node: u32, at_root: bool, seat: usize) -> (usize, usize) {
		let legal = if at_root { &self.root_legal } else { &self.scratch };
		let nd = self.tree.nodes[node as usize];
		let edges = &self.tree.edges[nd.start as usize..(nd.start + nd.len as u32) as usize];
		let logits = &self.tree.logits[nd.logits as usize..nd.logits as usize + N_ACTIONS];
		let lambda = self.cfg.score_lambda;
		let utility = |e: &Edge| -> f64 {
			if lambda == 0.0 {
				e.vsum[seat]
			} else {
				e.vsum[seat] + lambda * e.ssum[seat] as f64
			}
		};
		// Map each legal move to its edge (u32::MAX when it has none yet).
		let mut j = 0;
		let mut max = f64::NEG_INFINITY;
		for (i, &a) in legal.as_slice().iter().enumerate() {
			while j < edges.len() && edges[j].action < a {
				j += 1;
			}
			self.slot_edge[i] = if j < edges.len() && edges[j].action == a { j as u32 } else { u32::MAX };
			max = max.max(logits[a as usize] as f64);
		}
		let mut sum = 0.0;
		for (i, &a) in legal.as_slice().iter().enumerate() {
			let p = (logits[a as usize] as f64 - max).exp();
			self.priors[i] = p;
			sum += p;
		}
		let noise = at_root && self.has_noise;
		let mut visited_value = 0.0;
		let mut visited_count = 0.0;
		for i in 0..legal.len {
			let prior = self.priors[i] / sum;
			self.priors[i] = if noise { 0.75 * prior + 0.25 * self.noise[i] } else { prior };
			let k = self.slot_edge[i];
			if k != u32::MAX {
				let e = &edges[k as usize];
				if e.visits > 0 {
					visited_value += utility(e);
					visited_count += e.visits as f64;
				}
			}
		}
		let fpu = if visited_count > 0.0 { visited_value / visited_count - 0.1 } else { 0.5 };
		let sqrt_total = (nd.total as f64 + 1.0).sqrt();
		let c_puct = self.cfg.c_puct;
		let mut best = f64::NEG_INFINITY;
		let mut choice = 0;
		for i in 0..legal.len {
			let k = self.slot_edge[i];
			let (n, q) = if k == u32::MAX {
				(0.0, fpu)
			} else {
				let e = &edges[k as usize];
				let n = e.visits as f64;
				(n, if n > 0.0 { utility(e) / n } else { fpu })
			};
			let score = q + (c_puct * self.priors[i] * sqrt_total) / (1.0 + n);
			if score > best {
				best = score;
				choice = i;
			}
		}
		let action = legal.a[choice];
		let k = self.slot_edge[choice];
		let edge = if k == u32::MAX { self.tree.edge_for(node, action) } else { nd.start as usize + k as usize };
		(action as usize, edge)
	}

	fn run(&mut self, rand: &mut Mulberry32) -> Step<'_> {
		while self.sims_done < self.cfg.sims {
			let mut s = self.position.determinize(self.observer, rand);
			let mut node = 0u32;
			self.path.clear();
			loop {
				if s.ended {
					let (v, sc) = (s.outcome(), s.score_margins());
					self.backup(&v, &sc);
					self.sims_done += 1;
					break;
				}
				let at_root = node == 0;
				if !at_root {
					s.legal(&mut self.scratch);
					if s.current == self.observer {
						filter(self.cfg.rule, &s, &mut self.scratch);
					}
					if self.scratch.len == 0 {
						let (v, sc) = (s.outcome(), s.score_margins());
						self.backup(&v, &sc);
						self.sims_done += 1;
						break;
					}
				}
				let (action, edge) = self.select(node, at_root, s.current);
				self.path.push((node, edge as u32));
				s.apply(action);
				let child = self.tree.edges[edge].child;
				if child != 0 {
					node = child - 1;
					continue;
				}
				if s.ended {
					let (v, sc) = (s.outcome(), s.score_margins());
					self.backup(&v, &sc);
					self.sims_done += 1;
					break;
				}
				self.leaf = s;
				self.leaf.legal(&mut self.leaf_legal);
				self.state = State::WaitLeaf;
				return Step::NeedEval(&self.leaf, &self.leaf_legal);
			}
		}
		self.finish();
		Step::Done
	}

	fn finish(&mut self) {
		let t = &self.tree;
		let seats = self.seats;
		let root = t.nodes[0];
		let edges = &t.edges[root.start as usize..(root.start + root.len as u32) as usize];
		self.visits.fill(0.0);
		for e in edges {
			self.visits[e.action as usize] = e.visits as f32;
		}
		let mut action = self.root_legal.a[0] as usize;
		for &a in self.root_legal.as_slice() {
			if self.visits[a as usize] > self.visits[action] {
				action = a as usize;
			}
		}
		self.action = action;
		let total = (root.total as f64).max(1.0);
		self.root_values = [0.0; 4];
		self.root_scores = [0.0; 4];
		for e in edges {
			for i in 0..seats {
				self.root_values[i] += e.vsum[i] / total;
				self.root_scores[i] += e.ssum[i] as f64 / total;
			}
		}
		self.state = State::Done;
	}
}

pub fn sample_by_visits(visits: &[f32; N_ACTIONS], temperature: f64, rand: &mut Mulberry32) -> usize {
	let mut weights = [0f64; N_ACTIONS];
	let mut sum = 0.0;
	for a in 0..N_ACTIONS {
		let v = visits[a] as f64;
		weights[a] = if v > 0.0 { if temperature == 1.0 { v } else { v.powf(1.0 / temperature) } } else { 0.0 };
		sum += weights[a];
	}
	let mut r = rand.next() * sum;
	for a in 0..N_ACTIONS {
		r -= weights[a];
		if r <= 0.0 && weights[a] > 0.0 {
			return a;
		}
	}
	weights.iter().position(|&w| w > 0.0).unwrap()
}
