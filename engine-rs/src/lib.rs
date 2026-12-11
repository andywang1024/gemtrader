// GemTrader self-play and arena engine for training. Python drives it through the C functions
// below (training/gtrs.py): each call to gt_step advances every game of one slot until each
// needs a network evaluation, so the network runs on the GPU in large batches.

pub mod analysis;
pub mod data;
pub mod features;
pub mod game;
pub mod heuristic;
pub mod mcts;
pub mod rng;
pub mod sim;

use game::{Config, Game, Shared, NO_REQUEST, OUT_FLOATS, RECORD1, RECORD2};
use rayon::prelude::*;
use std::ffi::{c_char, CStr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub use features::FEATURE_SIZE;

pub struct Pool {
	shared: Shared,
	slots: Vec<Mutex<Vec<Game>>>,
	threads: rayon::ThreadPool,
}

impl Pool {
	pub fn new(cfg: Config) -> Pool {
		let threads = if cfg.threads == 0 { std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4) } else { cfg.threads };
		let slots = (0..cfg.slots.max(1)).map(|_| Mutex::new((0..cfg.slot_size).map(|_| Game::new()).collect())).collect();
		Pool {
			shared: Shared {
				cfg,
				next_game: AtomicU64::new(0),
				games_done: AtomicU64::new(0),
				records: Mutex::new(Vec::new()),
				summaries: Mutex::new(String::new()),
				decisions: Mutex::new(String::new()),
				probes: Mutex::new(String::new()),
				probe_feats: Mutex::new(Vec::new()),
			},
			slots,
			threads: rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap(),
		}
	}

	pub fn step(&self, slot: usize, results: Option<&[f32]>, feats: &mut [u8], nets: &mut [u8]) -> usize {
		let mut guard = self.slots[slot].lock().unwrap();
		let games: &mut Vec<Game> = &mut guard;
		let sh = &self.shared;
		self.threads.install(|| {
			games
				.par_iter_mut()
				.zip(feats.par_chunks_mut(FEATURE_SIZE))
				.zip(nets.par_iter_mut())
				.enumerate()
				.with_min_len(4)
				.for_each(|(i, ((game, f), net))| {
					let r = results.map(|r| &r[i * OUT_FLOATS..(i + 1) * OUT_FLOATS]);
					let r = if *net == NO_REQUEST { None } else { r };
					*net = game.advance(sh, r, f);
				});
		});
		nets.iter().filter(|&&n| n != NO_REQUEST).count()
	}
}

fn pool<'a>(p: *mut Pool) -> &'a Pool {
	unsafe { &*p }
}

#[no_mangle]
pub extern "C" fn gt_new(cfg: *const c_char) -> *mut Pool {
	let text = unsafe { CStr::from_ptr(cfg) }.to_string_lossy();
	match serde_json::from_str::<Config>(&text) {
		Ok(cfg) => Box::into_raw(Box::new(Pool::new(cfg))),
		Err(e) => {
			eprintln!("gt_new: bad config: {e}");
			std::ptr::null_mut()
		}
	}
}

#[no_mangle]
pub extern "C" fn gt_free(p: *mut Pool) {
	if !p.is_null() {
		unsafe { drop(Box::from_raw(p)) };
	}
}

#[no_mangle]
pub extern "C" fn gt_feature_size() -> u32 {
	FEATURE_SIZE as u32
}

#[no_mangle]
pub extern "C" fn gt_out_floats() -> u32 {
	OUT_FLOATS as u32
}

#[no_mangle]
pub extern "C" fn gt_record_bytes(format: u32) -> u32 {
	if format == 1 {
		RECORD1 as u32
	} else {
		RECORD2 as u32
	}
}

// `nets` must hold the previous call's request flags for this slot (all NO_REQUEST = 255 on the
// first call); `results` holds OUT_FLOATS floats per entry, or is null on the first call.
#[no_mangle]
pub extern "C" fn gt_step(p: *mut Pool, slot: u32, results: *const f32, feats: *mut u8, nets: *mut u8) -> u32 {
	let pool = pool(p);
	let n = pool.shared.cfg.slot_size;
	let results = if results.is_null() { None } else { Some(unsafe { std::slice::from_raw_parts(results, n * OUT_FLOATS) }) };
	let feats = unsafe { std::slice::from_raw_parts_mut(feats, n * FEATURE_SIZE) };
	let nets = unsafe { std::slice::from_raw_parts_mut(nets, n) };
	pool.step(slot as usize, results, feats, nets) as u32
}

#[no_mangle]
pub extern "C" fn gt_games_done(p: *mut Pool) -> u64 {
	pool(p).shared.games_done.load(Ordering::Relaxed)
}

#[no_mangle]
pub extern "C" fn gt_records_len(p: *mut Pool) -> u64 {
	pool(p).shared.records.lock().unwrap().len() as u64
}

// Moves up to `cap` bytes of finished records (whole records only) into `out`.
#[no_mangle]
pub extern "C" fn gt_take_records(p: *mut Pool, out: *mut u8, cap: u64) -> u64 {
	let pool = pool(p);
	let size = if pool.shared.cfg.record_format == 1 { RECORD1 } else { RECORD2 };
	let mut records = pool.shared.records.lock().unwrap();
	let n = (records.len().min(cap as usize) / size) * size;
	unsafe { std::ptr::copy_nonoverlapping(records.as_ptr(), out, n) };
	records.drain(..n);
	n as u64
}

#[no_mangle]
pub extern "C" fn gt_summaries_len(p: *mut Pool) -> u64 {
	pool(p).shared.summaries.lock().unwrap().len() as u64
}

// Moves the finished-game summaries (JSON lines) into `out` if they fit in `cap` bytes.
#[no_mangle]
pub extern "C" fn gt_take_summaries(p: *mut Pool, out: *mut u8, cap: u64) -> u64 {
	let pool = pool(p);
	let mut text = pool.shared.summaries.lock().unwrap();
	let n = text.len();
	if n > cap as usize {
		return 0;
	}
	unsafe { std::ptr::copy_nonoverlapping(text.as_ptr(), out, n) };
	text.clear();
	n as u64
}

fn text(p: &Pool, which: u32) -> &Mutex<String> {
	match which {
		1 => &p.shared.decisions,
		2 => &p.shared.probes,
		_ => &p.shared.summaries,
	}
}

// Text buffers: 0 = game summaries, 1 = decision lines, 2 = probe lines (JSON lines).
#[no_mangle]
pub extern "C" fn gt_text_len(p: *mut Pool, which: u32) -> u64 {
	text(pool(p), which).lock().unwrap().len() as u64
}

#[no_mangle]
pub extern "C" fn gt_take_text(p: *mut Pool, which: u32, out: *mut u8, cap: u64) -> u64 {
	let mut t = text(pool(p), which).lock().unwrap();
	let n = t.len();
	if n > cap as usize {
		return 0;
	}
	unsafe { std::ptr::copy_nonoverlapping(t.as_ptr(), out, n) };
	t.clear();
	n as u64
}

// Feature rows of every probe position so far (FEATURE_SIZE bytes each); not cleared.
#[no_mangle]
pub extern "C" fn gt_probe_feats_len(p: *mut Pool) -> u64 {
	pool(p).shared.probe_feats.lock().unwrap().len() as u64
}

#[no_mangle]
pub extern "C" fn gt_copy_probe_feats(p: *mut Pool, out: *mut u8, cap: u64) -> u64 {
	let f = pool(p).shared.probe_feats.lock().unwrap();
	let n = f.len().min(cap as usize);
	unsafe { std::ptr::copy_nonoverlapping(f.as_ptr(), out, n) };
	n as u64
}
