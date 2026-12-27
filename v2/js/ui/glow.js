/*
 * 一覧の行（.row・記録の会社ごとの行 .coRow）を押した所から、光をふわっと広げる。
 * 行はガラスをやめて平らな材質にしたので、指の下で「押せた」ことをこの光で見せる。
 * 光そのものは CSS（app.css の .row::after）で、ここは押した座標を --gx/--gy に入れて印を付けるだけ。
 *
 * ・名前の違う2つの印（glow-a / glow-b）を交互に付ける。続けて押しても、そのたびに最初から流れる
 *   （見た目の計算を強制して流し直さなくて済む。views/detail/paint.js の swap と同じ考え）
 * ・指で触ったときは少し待ってから光らせる。スクロールしようと触っただけで光ると、スクロールのたびに行がちらつく。
 *   ブラウザがスクロールに切り替えると pointercancel が来るので、そこでやめる
 */
const SEL = '.row, .coRow';
/* 指で触ってから光らせるまで。iPhone の一覧が押した色に変わるのと同じくらい */
const TOUCH_DELAY_MS = 70;

/** root の中の行で光を出す。外すための関数を返す */
export function attachPressGlow(root) {
  if (!root || typeof root.addEventListener !== 'function') return () => {};
  let flip = false;
  let timer = 0;
  let pending = null;

  const light = (el, x, y) => {
    el.style.setProperty('--gx', x + 'px');
    el.style.setProperty('--gy', y + 'px');
    flip = !flip;
    el.classList.remove(flip ? 'glow-b' : 'glow-a');
    el.classList.add(flip ? 'glow-a' : 'glow-b');
  };
  const flush = () => {
    clearTimeout(timer);
    timer = 0;
    if (pending) { const p = pending; pending = null; light(p.el, p.x, p.y); }
  };
  const down = (e) => {
    if (e.button > 0 || e.isPrimary === false) return;
    const t = e.target;
    const el = t && t.closest ? t.closest(SEL) : null;
    if (!el || !root.contains(el)) return;
    const r = el.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left), y = Math.round(e.clientY - r.top);
    clearTimeout(timer);
    if (e.pointerType === 'touch') {
      pending = { el, x, y };
      timer = setTimeout(flush, TOUCH_DELAY_MS);
    } else {
      pending = null;
      light(el, x, y);
    }
  };
  /* 待っている間に指を離した（すばやいタップ）なら、すぐ光らせる */
  const up = () => { if (pending) flush(); };
  /* スクロールに変わったら光らせない */
  const cancel = () => { clearTimeout(timer); timer = 0; pending = null; };
  /* 終わったら印を外す。残すと ::after が層のまま残る */
  const end = (e) => {
    if (!/^pressGlow/.test(e.animationName || '')) return;
    const el = e.target;
    if (el && el.classList) el.classList.remove('glow-a', 'glow-b');
  };

  root.addEventListener('pointerdown', down, { passive: true });
  root.addEventListener('pointerup', up, { passive: true });
  root.addEventListener('pointercancel', cancel, { passive: true });
  root.addEventListener('animationend', end);
  return () => {
    cancel();
    root.removeEventListener('pointerdown', down);
    root.removeEventListener('pointerup', up);
    root.removeEventListener('pointercancel', cancel);
    root.removeEventListener('animationend', end);
  };
}
