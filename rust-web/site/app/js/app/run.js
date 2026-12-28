/*
 * 起動1回分の後始末。
 * 起動している間に付けた受け取り口は、ここに片付け方を預けておき、止めるときにまとめて外す（テストで何度も起動し直すため）。
 */
let count = 0;
let current = 0;
let cleanups = [];

export function beginRun() { current = ++count; cleanups = []; }

export function endRun() { current = 0; }

/** 今の起動の番号。止まっていれば 0。後から届いた返事が、前の起動のものかを見分ける */
export function runId() { return current; }

/** 止めるときに動かすものを預ける */
export function onStop(fn) { cleanups.push(fn); }

export function listen(target, type, fn, opts) {
  target.addEventListener(type, fn, opts);
  onStop(() => target.removeEventListener(type, fn, opts));
}

export function cleanUp() {
  /* 1つが失敗しても、残りは片付ける */
  cleanups.forEach((fn) => { try { fn(); } catch (e) { /* 何もしない */ } });
  cleanups = [];
}
