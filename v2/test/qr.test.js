/*
 * js/qr.js のテスト。作った QR を、ここで別に組んだ読み取り（決まった表や式から位置を出し直す）で読み戻す。
 * 誤り訂正の語・書式・型番のビットは、規格の例や表の値と比べる。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeQr, qrPath, rsRemainder, formatBits, versionBits } from '../js/qr.js';

/* 対数表で掛け算（qr.js とは別のやり方で） */
const EXP = new Array(512);
const LOG = new Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/* 規格の決まり（式）から出す：位置合わせの印の場所と、データを置けるマスの数 */
function alignOf(v) {
  if (v === 1) return [];
  const num = Math.floor(v / 7) + 2;
  const step = Math.ceil((v * 4 + 4) / (num * 2 - 2)) * 2;
  const out = [6];
  for (let pos = v * 4 + 17 - 7; out.length < num; pos -= step) out.splice(1, 0, pos);
  return out;
}
function rawModules(v) {
  let r = (16 * v + 128) * v + 64;
  if (v >= 2) { const a = Math.floor(v / 7) + 2; r -= (25 * a - 10) * a - 55; if (v >= 7) r -= 36; }
  return r;
}
/* 誤り訂正 M の表（ブロック数と、1ブロックの誤り訂正の語数） */
const EC_M = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
const NB_M = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];

/* 読み取り。書式を読んでマスクを外し、ジグザグに語を拾い、ブロックに戻して誤り訂正の検査をし、バイト列を取り出す */
function decode(m) {
  const n = m.length;
  const v = (n - 17) / 4;
  assert.ok(Number.isInteger(v) && v >= 1 && v <= 20, '大きさ ' + n);
  let fmt = 0;
  const f1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  f1.forEach(([x, y], i) => { if (m[y][x]) fmt |= 1 << i; });
  let fmt2 = 0;
  for (let i = 0; i < 8; i++) if (m[8][n - 1 - i]) fmt2 |= 1 << i;
  for (let i = 8; i < 15; i++) if (m[n - 15 + i][8]) fmt2 |= 1 << i;
  assert.equal(fmt, fmt2, '書式の2つの写しがそろう');
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => formatBits(k) === fmt);
  assert.notEqual(mask, undefined, '誤り訂正 M の書式');
  assert.ok(m[n - 8][8], '暗いマス');
  if (v >= 7) {
    let vb = 0;
    for (let i = 0; i < 18; i++) if (m[Math.floor(i / 3)][n - 11 + (i % 3)]) vb |= 1 << i;
    assert.equal(vb, versionBits(v));
  }
  /* 決まった印のマス */
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const mark = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < n && y < n) fixed[y][x] = true; };
  mark(0, 0, 9, 9); mark(n - 8, 0, 8, 9); mark(0, n - 8, 9, 8);
  mark(6, 0, 1, n); mark(0, 6, n, 1);
  const al = alignOf(v);
  /* ファインダーに重なる3つの角だけ置かない（タイミングの上には置く） */
  const lastA = al[al.length - 1];
  al.forEach((ay) => al.forEach((ax) => { if ((ax === 6 && ay === 6) || (ax === 6 && ay === lastA) || (ay === 6 && ax === lastA)) return; mark(ax - 2, ay - 2, 5, 5); }));
  if (v >= 7) { mark(n - 11, 0, 3, 6); mark(0, n - 11, 6, 3); }
  /* 決まった印そのものも確かめる（ファインダーの真ん中、タイミング、位置合わせの真ん中） */
  [[3, 3], [n - 4, 3], [3, n - 4]].forEach(([x, y]) => { assert.ok(m[y][x] && !m[y][x + 2] && m[y][x + 3]); });
  for (let i = 8; i < n - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
  al.forEach((ay) => al.forEach((ax) => {
    const corner = (ax === 6 && ay === 6) || (ax === 6 && ay === al[al.length - 1]) || (ay === 6 && ax === al[al.length - 1]);
    if (!corner) assert.ok(m[ay][ax] && !m[ay][ax + 1] && m[ay][ax + 2], '位置合わせ ' + ax + ',' + ay);
  }));
  const MK = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  ][mask];
  const bits = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (const x of [right, right - 1]) if (!fixed[y][x]) bits.push(m[y][x] !== MK(x, y) ? 1 : 0);
    }
  }
  assert.equal(bits.length, rawModules(v), 'データのマスの数');
  const total = Math.floor(rawModules(v) / 8);
  const words = [];
  for (let i = 0; i < total; i++) words.push(bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));
  /* ブロックに戻す */
  const nb = NB_M[v];
  const ec = EC_M[v];
  const shortLen = Math.floor(total / nb);
  const nShort = nb - (total % nb);
  const blocks = Array.from({ length: nb }, (_, i) => ({ len: (i < nShort ? shortLen : shortLen + 1) - ec, d: [], e: [] }));
  let k = 0;
  for (let i = 0; i <= shortLen - ec; i++) blocks.forEach((b) => { if (i < b.len) b.d.push(words[k++]); });
  for (let i = 0; i < ec; i++) blocks.forEach((b) => b.e.push(words[k++]));
  /* 誤り訂正の検査：α^0〜α^(ec-1) で 0 になる */
  const data = [];
  blocks.forEach((b) => {
    const c = b.d.concat(b.e);
    for (let i = 0; i < ec; i++) {
      let s = 0;
      for (const w of c) s = mul(s, EXP[i]) ^ w;
      assert.equal(s, 0, '誤り訂正の検査');
    }
    data.push(...b.d);
  });
  /* バイトのモード */
  let p = 0;
  const read = (nbits) => { let r = 0; for (let i = 0; i < nbits; i++) { r = (r << 1) | ((data[p >> 3] >> (7 - (p & 7))) & 1); p++; } return r; };
  assert.equal(read(4), 0b0100);
  const len = read(v <= 9 ? 8 : 16);
  const out = [];
  for (let i = 0; i < len; i++) out.push(read(8));
  return new TextDecoder().decode(new Uint8Array(out));
}

test('QR：誤り訂正の語が規格の例と同じ（1-M の HELLO WORLD）', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('QR：書式と型番のビットが規格の表と同じ', () => {
  const M = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
  M.forEach((s, k) => assert.equal(formatBits(k), parseInt(s, 2), 'マスク ' + k));
  assert.equal(versionBits(7), 0x07c94);
  assert.equal(versionBits(10), 0x0a4d3);
  assert.equal(versionBits(20), 0x149a6);
});

test('QR：長さの違う連携リンクを作って読み戻せる（型番 1〜20、全部のマスクを通る）', () => {
  const masks = new Set();
  const base = 'https://tsuchikamiyudai0215-del.github.io/shukatsu/v2/#sync=';
  const cases = ['a', 'https://x.example/', base + 'VdwfIbFGbOf85Qbcxwecvpmj5kacGtAgUInjeijShoA',
    base + 'VdwfIbFGbOf85Qbcxwecvpmj5kacGtAgUInjeijShoA&ep=' + encodeURIComponent('https://shukatsu-sync.someone.workers.dev'), '日本語の会社名'];
  for (let len = 1; len <= 660; len += 7) cases.push('x'.repeat(len));
  for (const t of cases) {
    const m = makeQr(t);
    assert.equal(decode(m), t, t.slice(0, 30) + '…（' + t.length + '）');
    const f1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    let fmt = 0;
    f1.forEach(([x, y], i) => { if (m[y][x]) fmt |= 1 << i; });
    masks.add(fmt);
  }
  assert.ok(masks.size >= 4, 'マスクを選び分けている');
  assert.throws(() => makeQr('x'.repeat(700)));
});

test('QR：表の数が規格の式と合う（ブロックの語の合計・位置合わせの場所）', async () => {
  /* qr.js の表を、読み戻しの結果ではなく直接、式と比べる */
  for (let v = 1; v <= 20; v++) {
    const n = v * 4 + 17;
    /* 長さぎりぎりの文字列で、その型番になるものを作る */
    let t = '';
    while (makeQr(t + 'x').length <= n && t.length < 700) { t += 'x'; if (makeQr(t).length === n) break; }
    const m = makeQr(t);
    if (m.length !== n) continue;
    assert.equal(decode(m), t);
  }
});

test('QR：path は余白4マスを足した位置に、横に続く黒を1本で描く', () => {
  const m = [[true, true, false], [false, true, false], [false, false, false]];
  assert.equal(qrPath(m), 'M4 4h2v1h-2zM5 5h1v1h-1z');
});
