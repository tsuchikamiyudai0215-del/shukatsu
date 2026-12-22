/*
 * QR コードを作る（連携リンクをスマホのカメラで読ませるため）。
 *
 * 外のライブラリは使わない。リンクには同期キーが入るので、よそのコードや外のサービスには渡したくないため。
 * 作れるのはバイト列（UTF-8）・誤り訂正 M・型番 1〜20 だけ（連携リンクには十分。最大 666 バイト）。
 * 返すのは「黒なら true」の2次元の配列。描くのは画面の側（views/data.js）。
 */

/* 型番ごとの [1ブロックの誤り訂正の語数, 短いブロックの数, その語数, 長いブロックの数, その語数]（誤り訂正 M） */
const BLOCKS_M = [
  null,
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
  [30, 1, 50, 4, 51], [22, 6, 36, 2, 37], [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46], [28, 10, 46, 1, 47], [26, 9, 43, 4, 44], [26, 3, 44, 11, 45], [26, 3, 41, 13, 42]
];

/* 位置合わせの印を置く行（と列） */
const ALIGN = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]
];

const MAX_VERSION = 20;

const dataWords = (v) => { const b = BLOCKS_M[v]; return b[1] * b[2] + b[3] * b[4]; };

// ============================================================
// リード・ソロモン（GF(256)、x^8 + x^4 + x^3 + x^2 + 1）
// ============================================================

function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree) {
  const r = new Array(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      r[j] = gfMul(r[j], root);
      if (j + 1 < degree) r[j] ^= r[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return r;
}

/* data の誤り訂正の語（divisor と同じ数）を返す */
export function rsRemainder(data, degree) {
  const div = rsDivisor(degree);
  const r = new Array(degree).fill(0);
  for (const b of data) {
    const f = b ^ r.shift();
    r.push(0);
    for (let i = 0; i < degree; i++) r[i] ^= gfMul(div[i], f);
  }
  return r;
}

// ============================================================
// 語の並びを作る
// ============================================================

function utf8(text) {
  return Array.from(new TextEncoder().encode(String(text)));
}

/* データの語（埋め草まで）。入らなければ null */
function encodeData(bytes, v) {
  const cap = dataWords(v) * 8;
  const countBits = v <= 9 ? 8 : 16;
  if (4 + countBits + bytes.length * 8 > cap) return null;
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, countBits);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; words.length < cap / 8; pad ^= 0xec ^ 0x11) words.push(pad);
  return words;
}

/* ブロックに分けて誤り訂正を付け、読む順に交互に並べる */
function interleave(words, v) {
  const [ec, n1, d1, n2, d2] = BLOCKS_M[v];
  const blocks = [];
  let k = 0;
  for (let i = 0; i < n1 + n2; i++) {
    const len = i < n1 ? d1 : d2;
    const d = words.slice(k, k + len);
    k += len;
    blocks.push({ d, e: rsRemainder(d, ec) });
  }
  const out = [];
  for (let i = 0; i < Math.max(d1, d2); i++) blocks.forEach((b) => { if (i < b.d.length) out.push(b.d[i]); });
  for (let i = 0; i < ec; i++) blocks.forEach((b) => out.push(b.e[i]));
  return out;
}

// ============================================================
// 面に置く
// ============================================================

/* 書式の 15 ビット（誤り訂正 M は 00）。BCH(15,5) と決まった XOR */
export function formatBits(mask) {
  const data = (0 << 3) | mask;
  let r = data;
  for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
  return ((data << 10) | r) ^ 0x5412;
}

/* 型番の 18 ビット（型番 7 から）。BCH(18,6) */
export function versionBits(v) {
  let r = v;
  for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
  return (v << 12) | r;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
];

/* 決まった印（ファインダー・タイミング・位置合わせ・書式と型番の場所）を置いた面を作る */
function baseGrid(v) {
  const n = v * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = dark; fixed[y][x] = true; } };

  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);
  const al = ALIGN[v];
  const last = al.length - 1;
  al.forEach((ay, i) => al.forEach((ax, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  /* 書式と型番の場所は、仮に置いて押さえておく（中身は最後に書く） */
  drawFormat(set, n, 0);
  if (v >= 7) drawVersion(set, n, v);
  return { n, m, fixed };
}

function drawFormat(set, n, mask) {
  const bits = formatBits(mask);
  const bit = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
  set(8, n - 8, true);
}

function drawVersion(set, n, v) {
  const bits = versionBits(v);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = n - 11 + (i % 3);
    const b = Math.floor(i / 3);
    set(a, b, dark);
    set(b, a, dark);
  }
}

/* 右下から2列ずつ、上下に折り返しながら語を置く（6列目はタイミングなので飛ばす） */
function drawData(g, words) {
  const { n, m, fixed } = g;
  let i = 0;
  const total = words.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (fixed[y][x]) continue;
        m[y][x] = i < total ? ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1 : false;
        i++;
      }
    }
  }
}

function applyMask(g, mask) {
  const out = g.m.map((row) => row.slice());
  const f = MASKS[mask];
  for (let y = 0; y < g.n; y++) for (let x = 0; x < g.n; x++) if (!g.fixed[y][x] && f(x, y)) out[y][x] = !out[y][x];
  const set = (x, y, dark) => { out[y][x] = dark; };
  drawFormat(set, g.n, mask);
  return out;
}

/* 読み取りにくさの点数（小さいほどよい）。同じ色の長い並び・2x2 の塊・ファインダーに似た並び・黒の割合 */
function penalty(m) {
  const n = m.length;
  let p = 0;
  const line = (get) => {
    let s = 0;
    for (let i = 0; i < n; i++) {
      let run = 1;
      for (let j = 1; j <= n; j++) {
        if (j < n && get(i, j) === get(i, j - 1)) { run++; continue; }
        if (run >= 5) s += run - 2;
        run = 1;
      }
      for (let j = 0; j + 11 <= n; j++) {
        const a = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
        let f = true;
        let b = true;
        for (let k = 0; k < 11; k++) {
          const c = get(i, j + k) ? 1 : 0;
          if (c !== a[k]) f = false;
          if (c !== a[10 - k]) b = false;
        }
        if (f) s += 40;
        if (b) s += 40;
      }
    }
    return s;
  };
  p += line((i, j) => m[i][j]);
  p += line((i, j) => m[j][i]);
  let dark = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (m[y][x]) dark++;
      if (y + 1 < n && x + 1 < n && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
    }
  }
  p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
  return p;
}

/**
 * 文字列を QR にする。返すのは m[y][x]（黒なら true）。長すぎれば例外
 */
export function makeQr(text) {
  const bytes = utf8(text);
  let v = 1;
  let words = null;
  for (; v <= MAX_VERSION; v++) { words = encodeData(bytes, v); if (words) break; }
  if (!words) throw new Error('QR にするには長すぎます。');
  const g = baseGrid(v);
  drawData(g, interleave(words, v));
  let best = null;
  let bestP = Infinity;
  for (let k = 0; k < 8; k++) {
    const m = applyMask(g, k);
    const p = penalty(m);
    if (p < bestP) { best = m; bestP = p; }
  }
  return best;
}

/* SVG の path の d。横に続く黒をまとめて1本の四角にする（周りに4マスの余白） */
export function qrPath(m) {
  let d = '';
  for (let y = 0; y < m.length; y++) {
    for (let x = 0; x < m.length; x++) {
      if (!m[y][x]) continue;
      let w = 1;
      while (x + w < m.length && m[y][x + w]) w++;
      d += 'M' + (x + 4) + ' ' + (y + 4) + 'h' + w + 'v1h-' + w + 'z';
      x += w - 1;
    }
  }
  return d;
}
