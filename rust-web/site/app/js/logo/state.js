/*
 * ロゴの、この起動の間だけの控え。中身を替えるときも入れ物（L）は変えない。
 */
import * as storage from '../storage.js';

export const L = {};

export function resetState() {
  /* 起動し直したら、前の起動の探し物は途中で捨てる */
  L.gen = (L.gen || 0) + 1;
  L.ok = new Set();         // 一度表示できた URL（描き直しのちらつきを防ぐ）
  L.dead = new Set();       // 開いている間にドメイン候補が全部失敗した会社（再描画のたびに失敗を繰り返さない）
  L.pool = new Map();       // URL → 読み終わった img（描き直しで使い回す）
  L.tried = new Set();      // 探しに行った会社
  L.turns = new Map();      // 会社ごとに、ロゴを決め直した回数
  L.queue = [];
  L.running = 0;
  L.files = storage.getJson('file_logos', {});   // id → 端末で選んだ画像（data URL）
  L.legacyChecked = false;
  L.onChange = null;
}

export function onLogoChange(fn) { L.onChange = fn; }

/* 端末で選んだ画像の控えを保存する */
export function saveFiles() { storage.setJson('file_logos', L.files); }

/* 手動で決めたロゴか（端末で選んだ画像か、手で入れた URL） */
export function isManual(c) { return !!L.files[c.id] || !!c.logoManual; }
