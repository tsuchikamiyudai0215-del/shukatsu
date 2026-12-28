/*
 * 入力中か、押している最中か。裏の変更で描き直すのを待たせるために見る。
 * 起動のときから要るので、入力欄の部品（views/fields.js）から分けて軽く置く。
 */

/* 入力中か。裏の再取得で描き直すのを、ここで待たせる。選考ルートの行をつかんで動かしている間も同じ扱い。
   一覧（選ぶ欄・日時のリール）や確認を開いている間も待たせる。描き直すと、開いたボタンが消えて一覧が宙に浮くため */
export function isEditing() {
  if (document.body && document.body.classList.contains('route-dragging')) return true;
  if (document.querySelector('.gmenu:not(.closing),.dlgwrap:not(.out)')) return true;
  const a = document.activeElement;
  return !!(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}

/* 離してから click が来るまでの長さの上限。指では、離した知らせと click が別々に届く */
const CLICK_MS = 120;
let pressing = false;
let timer = 0;
const held = new Set();

/** 裏の変更での描き直しは、これを通す。押している最中に描くと、ボタンが入れ替わって押したことにならないので、離してから1回だけする */
export function afterPress(fn) { if (pressing) held.add(fn); else fn(); }

/** 押しているかを見張る。返す関数で外す */
export function watchPress() {
  const flush = (ms) => {
    if (pressing || !held.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      /* 続けて押し始めていたら、そちらを離したときにする */
      if (pressing) return;
      const fns = Array.from(held);
      held.clear();
      fns.forEach((fn) => fn());
    }, ms);
  };
  const down = () => { pressing = true; };
  const up = () => { pressing = false; flush(CLICK_MS); };
  const click = () => flush(0);
  const types = { pointerdown: down, pointerup: up, pointercancel: up, click };
  Object.keys(types).forEach((t) => document.addEventListener(t, types[t], true));
  /* 押したままほかの窓へ移ると、離した知らせが来ない。中の欄からフォーカスが外れた知らせは受けないよう、capture にしない */
  window.addEventListener('blur', up);
  return () => {
    Object.keys(types).forEach((t) => document.removeEventListener(t, types[t], true));
    window.removeEventListener('blur', up);
    clearTimeout(timer);
    held.clear();
    pressing = false;
  };
}
