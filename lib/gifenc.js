/* Moment Cut — small animated GIF89a encoder (original code, written for this app; no third-party code).
 *
 *   const pal = MCGif.palette([rgbaA, rgbaB, ...], 255)       // median cut over sampled pixels → [r,g,b, r,g,b, ...]
 *   const enc = new MCGif.Encoder(w, h, { palette: pal, loop: 0 })
 *   enc.addFrame(rgba, { delay: 100 })                         // delay in ms; rgba = Uint8(Clamped)Array w*h*4
 *   const bytes = enc.finish()                                 // Uint8Array, 'image/gif'
 *
 * Size tricks: one global palette (index 255 = transparent), and from the 2nd frame on only the pixels that
 * changed by more than `tolerance` are written; the rest become transparent and the frame is cropped to the
 * changed rectangle (disposal "do not dispose"), so a still frame with 4 moving photos costs little.
 */
(function (root) {
  'use strict';

  /* ---------------- palette: median cut on a 15-bit histogram ---------------- */
  function palette(sources, maxColors) {
    maxColors = Math.max(2, Math.min(256, maxColors | 0 || 255));
    const cnt = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
    for (const px of sources) {
      if (!px) continue;
      const n = px.length >> 2, step = Math.max(1, Math.floor(n / 120000));   // ~120k samples per source
      for (let p = 0; p < n; p += step) {
        const i = p << 2; if (px[i + 3] < 128) continue;
        const r = px[i], g = px[i + 1], b = px[i + 2], k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        cnt[k]++; sr[k] += r; sg[k] += g; sb[k] += b;
      }
    }
    const bins = [];
    for (let k = 0; k < 32768; k++) if (cnt[k]) bins.push(k);
    if (!bins.length) return [0, 0, 0, 255, 255, 255];
    function box(list) {
      let r0 = 31, r1 = 0, g0 = 31, g1 = 0, b0 = 31, b1 = 0, n = 0;
      for (const k of list) {
        const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
        if (r < r0) r0 = r; if (r > r1) r1 = r; if (g < g0) g0 = g; if (g > g1) g1 = g; if (b < b0) b0 = b; if (b > b1) b1 = b;
        n += cnt[k];
      }
      return { list, n, r: r1 - r0, g: g1 - g0, b: b1 - b0, vol: (r1 - r0 + 1) * (g1 - g0 + 1) * (b1 - b0 + 1) };
    }
    const boxes = [box(bins)];
    while (boxes.length < maxColors) {
      // first split by population, later by population × volume (keeps rare but distinct colours)
      const byVol = boxes.length > maxColors * 0.6;
      let bi = -1, best = -1;
      for (let i = 0; i < boxes.length; i++) {
        const B = boxes[i]; if (B.list.length < 2) continue;
        const s = byVol ? B.n * B.vol : B.n;
        if (s > best) { best = s; bi = i; }
      }
      if (bi < 0) break;
      const B = boxes[bi];
      const ax = B.r >= B.g && B.r >= B.b ? 10 : B.g >= B.b ? 5 : 0;
      B.list.sort((a, c) => ((a >> ax) & 31) - ((c >> ax) & 31));
      let half = B.n / 2, acc = 0, cut = 1;
      for (let i = 0; i < B.list.length - 1; i++) { acc += cnt[B.list[i]]; if (acc >= half) { cut = i + 1; break; } cut = i + 1; }
      boxes.splice(bi, 1, box(B.list.slice(0, cut)), box(B.list.slice(cut)));
    }
    const out = [];
    for (const B of boxes) {
      let n = 0, r = 0, g = 0, b = 0;
      for (const k of B.list) { n += cnt[k]; r += sr[k]; g += sg[k]; b += sb[k]; }
      out.push(Math.round(r / n), Math.round(g / n), Math.round(b / n));
    }
    return out;
  }

  /* ---------------- LZW (GIF variant, 8-bit roots) ---------------- */
  // stamp/gen trick: the 2^20 table is never cleared, a new generation just makes old entries stale
  const T_CODE = new Int16Array(1 << 20), T_GEN = new Uint32Array(1 << 20);
  let gen = 1;
  function lzw(indices, out) {
    const MIN = 8, CLEAR = 256, EOI = 257;
    let size = MIN + 1, next = EOI + 1, cur = 0, bits = 0;
    const block = new Uint8Array(255); let bl = 0;
    out.push(MIN);
    const flushBlock = () => { if (!bl) return; out.push(bl); for (let i = 0; i < bl; i++) out.push(block[i]); bl = 0; };
    const emit = (code) => {
      cur |= code << bits; bits += size;
      while (bits >= 8) { block[bl++] = cur & 255; cur >>>= 8; bits -= 8; if (bl === 255) flushBlock(); }
    };
    const reset = () => { gen++; if (gen > 0xfffffff0) { T_GEN.fill(0); gen = 1; } size = MIN + 1; next = EOI + 1; };
    reset();
    emit(CLEAR);
    if (!indices.length) { emit(EOI); if (bits > 0) { block[bl++] = cur & 255; } flushBlock(); out.push(0); return; }
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const c = indices[i], key = (prefix << 8) | c;
      if (T_GEN[key] === gen) { prefix = T_CODE[key]; continue; }
      emit(prefix);
      if (next < 4096) {
        T_GEN[key] = gen; T_CODE[key] = next++;
        if (next > (1 << size) && size < 12) size++;
      } else { emit(CLEAR); reset(); }
      prefix = c;
    }
    emit(prefix);
    if (next === (1 << size) && size < 12) size++;   // same point at which the decoder widens its codes
    emit(EOI);
    while (bits > 0) { block[bl++] = cur & 255; cur >>>= 8; bits = Math.max(0, bits - 8); if (bl === 255) flushBlock(); }
    flushBlock();
    out.push(0);
  }

  /* ---------------- byte writer ---------------- */
  function Bytes() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
  Bytes.prototype.grow = function (k) {
    if (this.n + k <= this.buf.length) return;
    let L = this.buf.length; while (L < this.n + k) L *= 2;
    const b = new Uint8Array(L); b.set(this.buf.subarray(0, this.n)); this.buf = b;
  };
  Bytes.prototype.push = function (v) { if (this.n >= this.buf.length) this.grow(1); this.buf[this.n++] = v; };
  Bytes.prototype.u16 = function (v) { this.push(v & 255); this.push((v >> 8) & 255); };
  Bytes.prototype.str = function (s) { for (let i = 0; i < s.length; i++) this.push(s.charCodeAt(i)); };
  Bytes.prototype.bytes = function () { return this.buf.slice(0, this.n); };

  /* ---------------- encoder ---------------- */
  function Encoder(w, h, opt) {
    opt = opt || {};
    if (!(w > 0 && h > 0 && w < 65536 && h < 65536)) throw new Error('MCGif: bad size');
    this.w = w | 0; this.h = h | 0;
    const pal = (opt.palette || palette([], 255)).slice(0, 255 * 3);
    this.ncol = pal.length / 3 | 0;
    this.pal = new Uint8Array(768); this.pal.set(pal);
    this.T = 255;                                   // transparent index (never a real colour)
    this.tol = opt.tolerance == null ? 10 : +opt.tolerance;   // per-channel-ish distance under which a pixel counts as unchanged
    this.cache = new Int16Array(32768).fill(-1);
    this.prev = null;                               // displayed palette index per pixel
    this.frames = 0;
    const o = this.out = new Bytes();
    o.str('GIF89a'); o.u16(this.w); o.u16(this.h);
    o.push(0xF7); o.push(0); o.push(0);             // global table, 8 bit, 256 entries
    for (let i = 0; i < 768; i++) o.push(this.pal[i]);
    if (opt.loop !== false && opt.loop !== -1) {    // NETSCAPE2.0 loop (0 = forever)
      o.push(0x21); o.push(0xFF); o.push(11); o.str('NETSCAPE2.0'); o.push(3); o.push(1); o.u16(opt.loop | 0); o.push(0);
    }
  }
  Encoder.prototype.nearest = function (r, g, b) {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let v = this.cache[k];
    if (v >= 0) return v;
    // nearest palette colour to the bin's centre
    const cr = (r & 0xF8) + 4, cg = (g & 0xF8) + 4, cb = (b & 0xF8) + 4, P = this.pal;
    let best = 1e9;
    for (let i = 0; i < this.ncol; i++) {
      const dr = P[i * 3] - cr, dg = P[i * 3 + 1] - cg, db = P[i * 3 + 2] - cb;
      const d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
      if (d < best) { best = d; v = i; }
    }
    this.cache[k] = v;
    return v;
  };
  Encoder.prototype.addFrame = function (rgba, opt) {
    opt = opt || {};
    const W = this.w, H = this.h, N = W * H, P = this.pal;
    if (!rgba || rgba.length < N * 4) throw new Error('MCGif: frame size');
    const idx = new Uint8Array(N);
    const first = !this.prev;
    if (first) this.prev = new Uint8Array(N);
    const prev = this.prev, tol2 = this.tol * this.tol * 9;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0, p = 0; y < H; y++) {
      for (let x = 0; x < W; x++, p++) {
        const i = p << 2, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        if (!first) {
          const q = prev[p] * 3, dr = P[q] - r, dg = P[q + 1] - g, db = P[q + 2] - b;
          if (dr * dr * 3 + dg * dg * 4 + db * db * 2 <= tol2) { idx[p] = this.T; continue; }
        }
        const v = this.nearest(r, g, b);
        if (!first && v === prev[p]) { idx[p] = this.T; continue; }
        idx[p] = v; prev[p] = v;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (first) { x0 = 0; y0 = 0; x1 = W - 1; y1 = H - 1; }
    if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }   // nothing changed: a 1×1 transparent frame keeps the timing
    const fw = x1 - x0 + 1, fh = y1 - y0 + 1;
    let sub = idx;
    if (fw !== W || fh !== H) {
      sub = new Uint8Array(fw * fh);
      for (let y = 0; y < fh; y++) sub.set(idx.subarray((y0 + y) * W + x0, (y0 + y) * W + x0 + fw), y * fw);
    }
    const o = this.out, delay = Math.max(2, Math.round((opt.delay == null ? 100 : opt.delay) / 10));
    // graphic control: disposal 1 (keep), transparency on from the 2nd frame
    o.push(0x21); o.push(0xF9); o.push(4); o.push((1 << 2) | (first ? 0 : 1)); o.u16(delay); o.push(first ? 0 : this.T); o.push(0);
    o.push(0x2C); o.u16(x0); o.u16(y0); o.u16(fw); o.u16(fh); o.push(0);
    lzw(sub, o);
    this.frames++;
    return o.n;
  };
  Encoder.prototype.size = function () { return this.out.n; };
  Encoder.prototype.finish = function () { this.out.push(0x3B); return this.out.bytes(); };

  const api = { palette, Encoder, _lzw: lzw };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MCGif = api;
})(typeof window !== 'undefined' ? window : this);
