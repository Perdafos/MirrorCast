// Menulis ulang SPS H.264 agar memuat bitstream_restriction (max_num_reorder_frames = 0).
// SPS dari MediaCodec Android tidak menyebutkannya, sehingga decoder hardware Chrome menahan
// beberapa frame (sebanyak ukuran DPB) sebelum menampilkannya. Hasilnya: gambar terasa tertunda.
// Teknik yang sama dipakai WebRTC. Jika ada yang gagal di-parse, SPS asli dipakai apa adanya.

class BitReader {
  constructor(b) { this.b = b; this.p = 0; }
  u1() {
    if (this.p >= this.b.length * 8) throw new Error('eof');
    const v = (this.b[this.p >> 3] >> (7 - (this.p & 7))) & 1; this.p++; return v;
  }
  u(n) { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + this.u1(); return v; }
  ue() { let z = 0; while (this.u1() === 0) if (++z > 32) throw new Error('ue'); return z ? 2 ** z - 1 + this.u(z) : 0; }
  se() { const k = this.ue(); return k % 2 ? (k + 1) / 2 : -k / 2; }
}

class BitWriter {
  constructor() { this.bytes = []; this.cur = 0; this.n = 0; }
  bit(v) { this.cur = (this.cur << 1) | (v & 1); if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0; } }
  u(v, n) { for (let i = n - 1; i >= 0; i--) this.bit(Math.floor(v / 2 ** i) & 1); }
  ue(v) { const x = v + 1; let len = 0; while (2 ** (len + 1) <= x) len++; this.u(0, len); this.u(x, len + 1); }
  se(v) { this.ue(v > 0 ? 2 * v - 1 : -2 * v); }
}

function unescape(b) {
  const o = []; let z = 0;
  for (const x of b) { if (z >= 2 && x === 3) { z = 0; continue; } o.push(x); z = x === 0 ? z + 1 : 0; }
  return Uint8Array.from(o);
}
function escape(b) {
  const o = []; let z = 0;
  for (const x of b) { if (z >= 2 && x <= 3) { o.push(3); z = 0; } o.push(x); z = x === 0 ? z + 1 : 0; }
  return o;
}

const HIGH = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];

// nal = Uint8Array SPS lengkap dengan byte header. opts.strip hanya untuk pengujian (hapus VUI).
function patchSps(nal, opts = {}) {
  const r = new BitReader(unescape(nal.subarray(1))), w = new BitWriter();
  const cu = n => { const v = r.u(n); w.u(v, n); return v; };
  const cue = () => { const v = r.ue(); w.ue(v); return v; };
  const cse = () => { const v = r.se(); w.se(v); return v; };
  const hrd = () => { const n = cue(); cu(4); cu(4); for (let i = 0; i <= n; i++) { cue(); cue(); cu(1); } cu(5); cu(5); cu(5); cu(5); };

  const profile = cu(8); cu(8); cu(8); cue();
  if (HIGH.includes(profile)) {
    const chroma = cue(); if (chroma === 3) cu(1);
    cue(); cue(); cu(1);
    if (cu(1)) for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) if (cu(1)) {
      let last = 8, next = 8;
      for (let j = 0, n = i < 6 ? 16 : 64; j < n; j++) { if (next !== 0) next = (last + cse() + 256) % 256; last = next === 0 ? last : next; }
    }
  }
  cue();                                   // log2_max_frame_num_minus4
  const poc = cue();
  if (poc === 0) cue();
  else if (poc === 1) { cu(1); cse(); cse(); const n = cue(); for (let i = 0; i < n; i++) cse(); }
  const refs = cue(); cu(1);               // max_num_ref_frames, gaps_in_frame_num
  cue(); cue();                            // lebar / tinggi (macroblock)
  if (!cu(1)) cu(1);                       // frame_mbs_only_flag [+ mb_adaptive_frame_field_flag]
  cu(1);                                   // direct_8x8_inference_flag
  if (cu(1)) { cue(); cue(); cue(); cue(); } // frame cropping
  const hasVui = r.u1();
  const dec = Math.max(refs, 1);

  const restriction = () => { w.bit(1); w.ue(0); w.ue(0); w.ue(15); w.ue(15); w.ue(0); w.ue(dec); };
  if (opts.strip) w.bit(0);
  else if (!hasVui) { w.bit(1); w.u(0, 8); w.bit(1); restriction(); }
  else {
    w.bit(1);
    if (cu(1)) { if (cu(8) === 255) { cu(16); cu(16); } }            // aspect ratio
    if (cu(1)) cu(1);                                                // overscan
    if (cu(1)) { cu(3); cu(1); if (cu(1)) { cu(8); cu(8); cu(8); } } // video signal
    if (cu(1)) { cue(); cue(); }                                     // chroma location
    if (cu(1)) { cu(32); cu(32); cu(1); }                            // timing
    const nalHrd = cu(1); if (nalHrd) hrd();
    const vclHrd = cu(1); if (vclHrd) hrd();
    if (nalHrd || vclHrd) cu(1);                                     // low_delay_hrd_flag
    cu(1);                                                           // pic_struct_present_flag
    if (r.u1()) {                                                    // bitstream_restriction ada: paksa reorder = 0
      const mv = r.u1(), a = r.ue(), b = r.ue(), c = r.ue(), d = r.ue(); r.ue(); const mdfb = r.ue();
      w.bit(1); w.bit(mv); w.ue(a); w.ue(b); w.ue(c); w.ue(d); w.ue(0); w.ue(Math.max(mdfb, dec));
    } else { w.bit(1); restriction(); }
  }
  w.bit(1); while (w.n !== 0) w.bit(0);    // rbsp_trailing_bits
  return Uint8Array.from([nal[0], ...escape(w.bytes)]);
}

function splitNals(d) {
  const idx = [];
  for (let i = 0; i + 3 <= d.length; i++) if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1) { idx.push(i + 3); i += 2; }
  return idx.map((s, k) => {
    let e = k + 1 < idx.length ? idx[k + 1] - 3 : d.length;
    while (e > s && d[e - 1] === 0) e--;
    return d.subarray(s, e);
  });
}

// d = konfigurasi Annex-B (SPS + PPS) -> versi dengan SPS yang sudah ditambal
function patchConfig(d, opts) {
  try {
    const out = [];
    for (const n of splitNals(d)) out.push(0, 0, 0, 1, ...((n[0] & 0x1f) === 7 ? patchSps(n, opts) : n));
    return Uint8Array.from(out);
  } catch (e) { return d; }
}

module.exports = { patchConfig, patchSps, splitNals };
