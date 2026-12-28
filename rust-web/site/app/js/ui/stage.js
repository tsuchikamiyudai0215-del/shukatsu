/*
 * 中身を数コマに分けて並べる。
 *
 * 1コマに全部並べると、初めてのレイアウトと描画が重なって引っかかる。見える所だけを先に描き、
 * 残りは1コマに1つずつ後ろへ足す。詳細・記録・アカウントが使う。
 * 足している途中で中身が古くなったら（別の会社を開いた・閉じた・描き直した）、残りは捨てる。
 */
import { setHtml } from '../html.js';

/** 分けて並べてよいか。動きを出せないブラウザでは、1回で全部並べる */
export function canStage(el) {
  return !!el && typeof el.animate === 'function' && typeof requestAnimationFrame === 'function';
}

/** 今ある中身を作り直さずに、後ろへ足す */
export function appendHtml(el, h) {
  const box = el.ownerDocument.createElement('div');
  setHtml(box, h);
  while (box.firstChild) el.appendChild(box.firstChild);
}

/** 画面1つにつき1つ作る。新しく並べ始めると、前の続きは捨てる */
export function createStage() {
  let raf = 0, timer = 0;

  const cancel = () => {
    if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
  };

  /* コマの描画と重ならないよう、描き終えたすぐあとに動かす */
  const nextFrame = (fn) => {
    raf = requestAnimationFrame(() => {
      raf = 0;
      timer = setTimeout(() => { timer = 0; fn(); }, 0);
    });
  };

  /**
   * steps を1コマに1つずつ動かす。
   * alive が false を返したら、残りと done は動かさない
   */
  const run = (steps, { alive, done }) => {
    cancel();
    let i = 0;
    const step = () => {
      if (!alive()) return;
      steps[i++]();
      if (i < steps.length) nextFrame(step);
      else if (done) done();
    };
    if (steps.length) nextFrame(step);
  };

  return { run, cancel };
}
