/*
 * 下に出る短いお知らせ（トースト）、上のくるくる（更新中の印）、保存中の覆い。
 */
import { html, setHtml } from '../html.js';

let toastTimer = 0;
let toastCleanTimer = 0;
let staleTimer = 0;
let staleReset = 0;

/* 文字は中の箱（.nbody）にだけ書く。お知らせそのものに書くと、ガラス（js/ui/glass.js）が先頭に置いた canvas まで消えるため。
   箱は display:contents なので、並び方は今までと同じ */
function bodyOf(el) {
  let b = el.querySelector(':scope > .nbody');
  if (!b) {
    b = document.createElement('span');
    b.className = 'nbody';
    el.appendChild(b);
  }
  return b;
}

export function toast(msg, ok) {
  const el = document.getElementById('toast');
  if (!el) return;
  /* 「取り消す」を出している間は、うまくいった知らせで上書きしない。消すと、まだ間に合うのに取り消せなくなる。
     だめだった知らせは、気づいてほしいので上書きする */
  if (ok && el.classList.contains('undo') && el.classList.contains('on')) return;
  clearTimeout(toastCleanTimer);
  bodyOf(el).textContent = msg;
  el.classList.remove('undo');
  el.style.borderColor = ok ? 'rgba(48,209,88,.6)' : 'rgba(255,69,58,.6)';
  /* ガラスのときは縁の色が消えるので、うまくいったか・だめだったかは頭の点の色で見せる */
  el.dataset.tone = ok ? 'ok' : 'ng';
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ok ? 2200 : 3600);
}

/**
 * 「取り消す」付きのお知らせ。ms の間だけ出し、押されたら onUndo を呼ぶ。
 * 押し間違いは押した直後に気づくことが多いので、あとから探す「1段階戻す」ボタンより、ここで直せるようにする
 */
export function toastUndo(msg, onUndo, ms) {
  const el = document.getElementById('toast');
  if (!el) return;
  clearTimeout(toastCleanTimer);
  const body = bodyOf(el);
  setHtml(body, html`<span>${msg}</span><button type="button">取り消す</button>`);
  delete el.dataset.tone;
  body.querySelector('button').addEventListener('click', (e) => {
    e.stopPropagation();
    clearTimeout(toastTimer);
    clearTimeout(toastCleanTimer);
    el.classList.remove('on', 'undo');
    onUndo();
  }, { once: true });
  el.classList.add('undo', 'on');
  el.style.borderColor = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('on', 'undo');
    /* 消える動きが終わったらボタンを外し、onUndo が握っている会社データの参照を残さない */
    toastCleanTimer = setTimeout(() => {
      toastCleanTimer = 0;
      if (!el.classList.contains('on')) bodyOf(el).textContent = '';
    }, 340);
  }, ms);
}

/* 更新中の印。文字は読み上げにだけ渡す */
const SPIN = html`<svg class="spinner" viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round" role="img" aria-label="更新中"><circle cx="12" cy="12" r="9" stroke="rgba(255,255,255,.28)"/><path d="M12 3a9 9 0 0 1 9 9" stroke="#fff"/></svg>`;

/* msg があれば赤枠で出して、しばらくしたら消す。無ければ、くるくるを出したままにする */
export function staleShow(msg) {
  const el = document.getElementById('stale');
  if (!el) return;
  clearTimeout(staleTimer);
  clearTimeout(staleReset);
  if (msg) stalePullEnd();
  if (msg) bodyOf(el).textContent = msg; else setHtml(bodyOf(el), SPIN);
  el.classList.toggle('spin', !msg);
  el.style.borderColor = msg ? 'rgba(255,69,58,.5)' : '';
  el.classList.add('on');
  if (msg) staleTimer = setTimeout(staleHide, 3200);
}

export function staleHide() {
  const el = document.getElementById('stale');
  if (!el) return;
  clearTimeout(staleTimer);
  el.classList.remove('on');
  clearTimeout(staleReset);
  /* 引いている途中に裏の取り直しが済んでも、指についている丸は消さない */
  if (el.classList.contains('pull')) return;
  staleReset = setTimeout(() => {
    bodyOf(el).textContent = '';
    el.classList.add('spin');
    el.style.borderColor = '';
  }, 320);
}

/* 引っぱって更新。更新中のくるくると同じ丸を、引いた分だけ下げる。別の丸にすると、起動してすぐ引いたときに2個並ぶ */
export function stalePull(dist) {
  const el = document.getElementById('stale');
  if (!el) return;
  const on = el.classList.contains('on');
  /* 取れなかった知らせを出している間は、読めるように残す */
  if (on && !el.classList.contains('spin')) return;
  clearTimeout(staleReset);
  if (!el.querySelector('.spinner')) setHtml(bodyOf(el), SPIN);
  el.classList.add('spin', 'pull');
  el.style.borderColor = '';
  /* もう回っているときは、濃さも大きさもそのままで、下がるだけにする */
  const t = on ? 1 : Math.min(1, dist / 90);
  el.style.opacity = t.toFixed(2);
  el.style.transform = 'translate3d(-50%,' + Math.min(56, dist * 0.6).toFixed(1) + 'px,0) scale(' + (0.7 + t * 0.3).toFixed(2) + ')';
  el.querySelector('.spinner').style.transform = 'rotate(' + dist * 3 + 'deg)';
}

/* 指を離した。あとは CSS の動きで、回っているなら上の決まった場所へ、そうでなければ画面の外へ戻る */
export function stalePullEnd() {
  const el = document.getElementById('stale');
  if (!el || !el.classList.contains('pull')) return;
  el.classList.remove('pull');
  el.style.opacity = el.style.transform = '';
  const s = el.querySelector('.spinner');
  if (s) s.style.transform = '';
}

/* くるくるだけを引っこめる。取れなかった知らせが出ていたら残す */
export function spinHide() {
  const el = document.getElementById('stale');
  if (el && el.classList.contains('spin')) staleHide();
}

export function busy(on) {
  const el = document.getElementById('busy');
  if (el) el.style.display = on ? 'flex' : 'none';
}
export function isBusy() {
  const el = document.getElementById('busy');
  return !!el && el.style.display === 'flex';
}

export function clearNoticeTimers() {
  clearTimeout(toastTimer);
  clearTimeout(toastCleanTimer);
  clearTimeout(staleTimer);
  clearTimeout(staleReset);
}

/* 控え帳（クリップボード）へ。Safari は押した直後でないと書けないので、
   中身がまだ届いていないときは、届く約束（Promise）ごと渡す */
export async function copyText(textOrPromise, label) {
  const done = () => toast((label || '') + 'をコピーしました。', true);
  try {
    const nav = window.navigator;
    if (textOrPromise && typeof textOrPromise.then === 'function' && window.ClipboardItem && nav.clipboard && nav.clipboard.write) {
      const blob = textOrPromise.then((t) => new Blob([t], { type: 'text/plain' }));
      await nav.clipboard.write([new window.ClipboardItem({ 'text/plain': blob })]);
      return done();
    }
    const text = await textOrPromise;
    if (nav.clipboard && nav.clipboard.writeText) {
      await nav.clipboard.writeText(text);
      return done();
    }
    if (legacyCopy(text)) return done();
    toast('コピーできませんでした。');
  } catch (e) {
    toast(e && e.message && !/clipboard|denied|allowed/i.test(e.message) ? e.message : 'コピーできませんでした。');
  }
}

function legacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    ta.value = '';
    return ok;
  } catch (e) {
    return false;
  }
}
