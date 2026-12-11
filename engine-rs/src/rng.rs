// Bit-exact ports of the engine's two random generators: mulberry32 (bot/rng.ts) and
// seedrandom's default ARC4 generator (prng.ts, used by setup()).

pub struct Mulberry32(u32);

impl Mulberry32 {
	pub fn new(seed: u32) -> Self {
		Mulberry32(seed)
	}
	#[inline]
	pub fn next(&mut self) -> f64 {
		self.0 = self.0.wrapping_add(0x6d2b79f5);
		let mut t = self.0;
		t = (t ^ (t >> 15)).wrapping_mul(t | 1);
		t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
		((t ^ (t >> 14)) as f64) / 4294967296.0
	}
}

// JavaScript's ToUint32 of a double (used for seeds like `game * 2246822519 + 12345`).
pub fn js_u32(x: f64) -> u32 {
	if !x.is_finite() {
		return 0;
	}
	x.trunc().rem_euclid(4294967296.0) as u32
}

pub fn shuffle(items: &mut [u8], next: &mut impl FnMut() -> f64) {
	let mut i = items.len();
	while i > 1 {
		i -= 1;
		let j = (next() * (i as f64 + 1.0)).floor() as usize;
		items.swap(i, j);
	}
}

pub struct SeedRandom {
	i: u8,
	j: u8,
	s: [u8; 256],
}

impl SeedRandom {
	pub fn new(seed: &str) -> Self {
		let mut key: Vec<u32> = Vec::new();
		let mut smear: i32 = 0;
		for (j, ch) in seed.encode_utf16().enumerate() {
			let at = j & 255;
			while key.len() <= at {
				key.push(0);
			}
			smear ^= key[at].wrapping_mul(19) as i32;
			key[at] = (smear.wrapping_add(ch as i32) & 255) as u32;
		}
		if key.is_empty() {
			key.push(0);
		}
		let mut s = [0u8; 256];
		for (i, v) in s.iter_mut().enumerate() {
			*v = i as u8;
		}
		let mut j: u8 = 0;
		let keylen = key.len();
		for i in 0..256 {
			let t = s[i];
			j = j.wrapping_add(key[i % keylen] as u8).wrapping_add(t);
			s[i] = s[j as usize];
			s[j as usize] = t;
		}
		let mut me = SeedRandom { i: 0, j: 0, s };
		for _ in 0..256 {
			me.byte();
		}
		me
	}
	#[inline]
	fn byte(&mut self) -> u8 {
		self.i = self.i.wrapping_add(1);
		let t = self.s[self.i as usize];
		self.j = self.j.wrapping_add(t);
		let sj = self.s[self.j as usize];
		self.s[self.i as usize] = sj;
		self.s[self.j as usize] = t;
		self.s[sj.wrapping_add(t) as usize]
	}
	fn g(&mut self, count: u32) -> f64 {
		let mut r = 0f64;
		for _ in 0..count {
			r = r * 256.0 + self.byte() as f64;
		}
		r
	}
	pub fn next(&mut self) -> f64 {
		let significance = 2f64.powi(52);
		let overflow = 2f64.powi(53);
		let mut n = self.g(6);
		let mut d = 2f64.powi(48);
		let mut x = 0u32;
		while n < significance {
			n = (n + x as f64) * 256.0;
			d *= 256.0;
			x = self.g(1) as u32;
		}
		while n >= overflow {
			n /= 2.0;
			d /= 2.0;
			x >>= 1;
		}
		(n + x as f64) / d
	}
}
