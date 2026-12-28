/*
 * スマホで下から出るシート（詳細・追加・検索）の開閉。
 *
 * ・下へスワイプすると閉じる（引いている間はシートが少し縮んでついてくる）
 * ・端末の「戻る」で閉じられるよう、開くときに履歴を1つ積む
 * ・追加と検索は、背景を押して離したときだけ閉じる（入力欄から指を滑らせて外で離したときに閉じないように）。詳細は背景では閉じない
 */
import { setHtml } from '../html.js';
import { isWide } from '../state.js';

const st = { pushed: false, leaving: 0, renewed: false, next: null, locked: false, lockY: 0, dismissing: false, closeTimer: 0, actTimer: 0, dismissTimer: 0, thenTimer: 0, thenFallback: 0, thenPop: null, raf1: 0, raf2: 0, downOnBackdrop: false, onClosed: null };

function box() { return document.getElementById('sheet'); }

export function isSheetOpen() {
  const b = box();
  return !!(b && b.firstElementChild);
}

function lockScroll(on) {
  const de = document.documentElement;
  if (on) {
    /* 戻す位置（st.lockY）は showSheet が中身を入れる前に読んでおく。入れたあとに読むと、新しいシートの見た目の計算をその場でさせてしまう */
    de.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  } else {
    de.style.overflow = '';
    document.body.style.overflow = '';
    /* 位置が変わっていないのに scrollTo を呼ぶと、overflow を戻した直後のページ全体に強制レイアウトが走るため省く */
    if (window.scrollY !== st.lockY) window.scrollTo(0, st.lockY);
  }
}

function unlock() {
  if (st.locked) { st.locked = false; lockScroll(false); }
}

/* 出す動きの予約（2コマ先と時間の保険）を止める。閉じたあとや作り直したあとに、古いシートへ is-active を付けないように */
function stopOpen() {
  clearTimeout(st.actTimer);
  cancelAnimationFrame(st.raf1); cancelAnimationFrame(st.raf2);
  st.raf1 = st.raf2 = 0;
}

function clearPendingTimers() {
  clearTimeout(st.closeTimer);
  clearTimeout(st.dismissTimer);
  clearTimeout(st.thenTimer);
  clearTimeout(st.thenFallback);
  if (st.thenPop) { window.removeEventListener('popstate', st.thenPop); st.thenPop = null; }
  st.closeTimer = st.dismissTimer = st.thenTimer = st.thenFallback = 0;
}

/* シートを出す。h は .sheet ごと組み立てた HTML */
export function showSheet(h, opts = {}) {
  clearPendingTimers();
  stopOpen();
  /* 引き下げて閉じている途中で開いたときは、「閉じている途中」の印を外す。残すと、この板を閉じるときに動きなしで消える */
  st.dismissing = false;
  st.next = null;
  st.renewed = !!st.leaving;
  const lock = opts.lockOnWide || !isWide();
  if (lock && !st.locked) st.lockY = window.scrollY;
  const b = box();
  setHtml(b, h);
  if (lock) opened();
  /* 出す動きは2コマ目から始める。1コマ目は、新しいシートの見た目の計算と層づくりに使わせる。
     同じコマに重ねると、出始めの数コマが飛ぶ。画面が裏にあると描画が止まるので、時間でも出す */
  const activate = () => {
    st.raf1 = st.raf2 = 0;
    clearTimeout(st.actTimer);
    const sh = b.querySelector('.sheet');
    if (sh && !sh.classList.contains('out')) sh.classList.add('is-active');
  };
  st.raf1 = requestAnimationFrame(() => { st.raf2 = requestAnimationFrame(activate); });
  st.actTimer = setTimeout(activate, 80);
}

function setSheetOpenClass(on) {
  document.body.classList.toggle('sheet-open', on);
  const bar = document.getElementById('tabbar');
  if (bar) bar.classList.toggle('sheet-hidden', on);
}

function opened() {
  if (!st.locked) { st.locked = true; lockScroll(true); }
  setSheetOpenClass(true);
  if (!st.pushed) { st.pushed = true; window.history.pushState({ sheet: 1 }, ''); }
  bindGesture();
}

/* 積んだ履歴を1つ戻す。戻り終わり（popstate）は少し遅れて届くので、それまでに重ねて呼ばれても1回しか戻らない。
   会社を消したときのように、描き直しと処理の両方が閉じようとすることがあり、2回戻るとアプリの前に見ていたページへ出てしまう。
   届かなかったときに閉じられなくならないよう、時間でも解く */
function goBack() {
  st.renewed = false;
  if (st.leaving) return;
  st.leaving = setTimeout(() => { st.leaving = 0; }, 700);
  window.history.back();
}

function arrived() {
  clearTimeout(st.leaving);
  st.leaving = 0;
}

/* 閉じる。履歴を積んでいれば戻る操作で閉じ、popstate で後片付けする */
export function closeSheet() {
  if (!isSheetOpen()) return;
  if (!isWide() && st.pushed) { goBack(); return; }
  closeOverlay();
}

/* 板が下へ抜けきったあとの片付け。閉じている間に頼まれたこと（afterClosing）があれば、ここで続ける */
function closed() {
  box().textContent = '';
  unlock();
  if (st.onClosed) st.onClosed();
  const next = st.next;
  st.next = null;
  if (next) next();
}

function closeOverlay() {
  stopOpen();
  const b = box();
  const sh = b.querySelector('.sheet');
  setSheetOpenClass(false);

  if (st.dismissing || !sh) {
    st.dismissing = false;
    clearTimeout(st.closeTimer);
    closed();
    return;
  }
  sh.classList.remove('is-active');
  sh.classList.add('out');
  clearTimeout(st.closeTimer);
  st.closeTimer = setTimeout(() => {
    /* 閉じている間に別のシートが開いていたら、そちらは消さない */
    if (sh.parentNode === b) closed();
  /* 動きは 0.3 秒だが、始まるのは次のコマから。ちょうどで消すと、カードが下へ抜けきる前にぷつっと消える */
  }, 340);
}

/* 板が閉じている途中なら、抜けきってから fn をする。途中で中身を出すと、消えていく板に書いてしまい、一緒に消える。
   続けて頼まれたら、最後の1つだけをする */
export function afterClosing(fn) {
  const sh = box().querySelector('.sheet');
  if (sh && sh.classList.contains('out')) st.next = fn; else fn();
}

/* 閉じたうえで、閉じ終わってから次の処理をする（検索から詳細へ移るときなど） */
export function closeThen(fn) {
  if (!isSheetOpen()) { fn(); return; }
  if (!isWide() && st.pushed) {
    clearPendingTimers();
    let done = false;
    const after = () => {
      if (done) return;
      done = true;
      clearTimeout(st.thenFallback);
      st.thenFallback = 0;
      if (st.thenPop) { window.removeEventListener('popstate', st.thenPop); st.thenPop = null; }
      st.thenTimer = setTimeout(() => { st.thenTimer = 0; fn(); }, 260);
    };
    st.thenPop = after;
    window.addEventListener('popstate', after);
    st.thenFallback = setTimeout(after, 700);
    goBack();
    return;
  }
  clearPendingTimers();
  stopOpen();
  box().textContent = '';
  unlock();
  fn();
}

/* 画面の幅が変わったときなどに、アニメーション無しで片付ける */
export function dropSheet() {
  clearPendingTimers();
  stopOpen();
  const b = box();
  if (b) b.textContent = '';
  /* 閉じる途中で落としたときに、次に開いたシートが「閉じる途中」と取り違えないようにする。
     pushed は残す。積んだ履歴は残っているので、次に開いたときに積み増さず、閉じるときにその1つを戻す */
  st.dismissing = false;
  st.next = null;
  unlock();
  setSheetOpenClass(false);
}

function bindGesture() {
  const card = document.querySelector('#sheet .card');
  if (!card || card.dataset.bound) return;
  card.dataset.bound = '1';
  const sheet = card.parentNode;
  let y0 = 0, x0 = 0, t0 = 0, dy = 0, active = false, tracking = false, raf = 0;

  /* 指の下にある入れ物（会社名の候補など）のどれかが下へスクロールしてあれば、閉じずにスクロールを優先する */
  const scrolled = (from) => {
    const pane = card.querySelector('.tab-pane');
    if (pane && pane.scrollTop > 0) return true;
    for (let el = from; el && el !== sheet; el = el.parentNode) if (el.scrollTop > 0) return true;
    return false;
  };
  const apply = () => {
    raf = 0;
    if (!active) return;
    const d = Math.max(0, dy);
    card.style.transform = 'translate3d(0,' + d + 'px,0) scale(' + Math.max(0.9, 1 - d / 2400) + ')';
  };

  /* 指の動きを止められる見張り（passive: false）は、閉じる動きになりうるときだけ付ける。
     付けっぱなしだと、中身を普通にスクロールするときも、ブラウザが毎回この処理を待つので、スクロールがなめらかにならない */
  const onMove = (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const cy = e.touches[0].clientY, cx = e.touches[0].clientX;
    const vdy = cy - y0, vdx = cx - x0;
    if (!active) {
      /* 横に動かした・上へ動かした（中身のスクロール）なら、ブラウザに任せて見張りを外す */
      if (Math.abs(vdx) > Math.abs(vdy) || vdy < -6) { tracking = false; unwatch(); return; }
      /* いちばん上から下へ引くときは、中身の跳ね返り（ブラウザのスクロール）を最初から止める。
         始まってしまうと、あとから止められず、カードの動きと取り合ってカクつく */
      if (vdy > 0 && e.cancelable) e.preventDefault();
      if (vdy > 6) { active = true; card.classList.add('drag'); } else return;
    }
    dy = vdy;
    if (!raf) raf = requestAnimationFrame(apply);
    if (e.cancelable) e.preventDefault();
  };
  const unwatch = () => card.removeEventListener('touchmove', onMove);

  card.addEventListener('touchstart', (e) => {
    /* 引いている途中で2本目の指が触れたときは、見張りを外さない（外すと、指を離すまでシートが途中で止まる） */
    if (e.touches.length !== 1) return;
    unwatch();
    /* キーボードが出ている間は入力中なので、スワイプで閉じない（候補を見ようとして消えてしまう） */
    if (document.body.classList.contains('kb-open')) { tracking = false; return; }
    /* 選考ルートの ≡ は行の並べ替えに使うので、下へ動かしても詳細を閉じない */
    if (e.target.closest && e.target.closest('.rgrip')) { tracking = false; return; }
    /* 中をスクロールしてあるときは閉じない。上まで戻したら、指を離してもう一度引くと閉じる（iPhone の標準のシートと同じ） */
    if (scrolled(e.target)) { tracking = false; return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    t0 = Date.now(); dy = 0; active = false; tracking = true;
    card.classList.remove('spring', 'fly');
    card.addEventListener('touchmove', onMove, { passive: false });
  }, { passive: true });

  const end = (e) => {
    unwatch();
    if (!tracking) return;
    tracking = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (!active) return;
    active = false;
    const v = dy / Math.max(1, Date.now() - t0);
    /* 離したのではなく取り消された（着信など）ときは、閉じずに元の位置へ戻す */
    if (e.type !== 'touchcancel' && (dy > 96 || v > 0.5)) dismiss(); else bounce();
  };
  card.addEventListener('touchend', end, { passive: true });
  card.addEventListener('touchcancel', end, { passive: true });

  function bounce() {
    card.classList.remove('drag');
    card.classList.add('spring');
    card.style.transform = '';
  }
  function dismiss() {
    /* 高さはクラスを変える前に読む。変えたあとに読むと、その場で見た目の計算をさせてしまう */
    const h = window.innerHeight;
    card.classList.remove('drag');
    card.classList.add('fly');
    /* カードは透明にせず、下へ送るだけで消す。透明にすると、まだ画面の途中にいるうちに半透けになり、後ろの一覧と重なって残像に見える */
    card.style.transform = 'translate3d(0,' + Math.max(h, dy + 400) + 'px,0) scale(.96)';
    sheet.classList.remove('is-active');
    sheet.classList.add('out');
    setSheetOpenClass(false);
    st.dismissing = true;
    clearTimeout(st.dismissTimer);
    st.dismissTimer = setTimeout(() => {
      st.dismissTimer = 0;
      if (!isWide() && st.pushed) goBack();
      else closeOverlay();
    /* 暗幕が薄くなり終わる（0.14秒待って0.16秒）まで待つ。早く消すと、暗幕が途中でぷつっと消える */
    }, 300);
  }
}

/* 始めるときに1回呼ぶ。止めるための関数を返す */
export function initSheet(onClosed) {
  st.pushed = false; st.locked = false; st.dismissing = false; st.renewed = false; st.next = null; st.onClosed = onClosed;
  arrived();
  const onPop = () => {
    /* 前の板を閉じるために戻り終わるのを待つ間に、次の板が開いていた。その板は閉じずに、履歴を積み直す */
    const keep = st.leaving && st.renewed && isSheetOpen();
    arrived();
    st.renewed = false;
    st.pushed = false;
    if (keep) { st.pushed = true; window.history.pushState({ sheet: 1 }, ''); return; }
    if (isSheetOpen()) closeOverlay();
  };
  const onDown = (e) => { st.downOnBackdrop = e.target.classList && e.target.classList.contains('sheet'); };
  const onClick = (e) => {
    /* 詳細は、何もないところを押しただけでは閉じない（入力の途中でうっかり消える）。× か下へのスワイプで閉じる */
    if (box().querySelector('.card.detail')) return;
    if (e.target.classList && e.target.classList.contains('sheet') && st.downOnBackdrop) closeSheet();
  };
  window.addEventListener('popstate', onPop);
  const b = box();
  b.addEventListener('pointerdown', onDown, true);
  b.addEventListener('click', onClick);
  return () => {
    clearPendingTimers();
    stopOpen();
    arrived();
    window.removeEventListener('popstate', onPop);
    b.removeEventListener('pointerdown', onDown, true);
    b.removeEventListener('click', onClick);
  };
}
