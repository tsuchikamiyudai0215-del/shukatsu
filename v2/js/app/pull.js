/*
 * 一番上から引っぱって更新する（スマホ）。
 */
import { hasConfig } from '../api.js';
import { toast, staleShow, stalePull, stalePullEnd, spinHide } from '../ui/notice.js';
import { isSheetOpen } from '../ui/sheet.js';
import { listen, onStop } from './run.js';
import { refresh } from './refresh.js';

export function watchPull() {
  let y0 = 0, x0 = 0, pulling = false, watching = false, dist = 0, locked = false, lastScroll = 0, raf = 0;
  /* 指の動きは1コマに何回も届く。そのたびに書くと無駄なので、次の描画の前に1回だけ、そのときの距離で書く */
  const draw = () => {
    raf = 0;
    if (pulling) stalePull(dist);
  };
  const reset = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    stalePullEnd();
  };
  /* 普段のスクロール中に毎フレーム touchmove の処理が走らないよう、一番上から引き始めた間だけ見張りを付ける */
  const unwatchTouch = () => {
    if (!watching) return;
    watching = false;
    document.removeEventListener('touchmove', onMove);
    document.removeEventListener('touchend', onEnd);
    document.removeEventListener('touchcancel', onCancel);
  };
  const onMove = (e) => {
    if (!pulling) { unwatchTouch(); return; }
    if (e.touches.length !== 1) { pulling = false; unwatchTouch(); reset(); return; }
    const dy = e.touches[0].clientY - y0, dx = e.touches[0].clientX - x0;
    if (!locked) {
      if (Math.abs(dx) > Math.abs(dy)) { pulling = false; unwatchTouch(); return; }
      if (Math.abs(dy) < 8) return;
      if (dy <= 0 || window.scrollY > 0) { pulling = false; unwatchTouch(); return; }
      locked = true;
    }
    dist = dy;
    if (dist <= 0 || window.scrollY > 0) { pulling = false; unwatchTouch(); reset(); return; }
    if (!raf) raf = requestAnimationFrame(draw);
  };
  const onCancel = () => {
    pulling = false;
    unwatchTouch();
    reset();
  };
  const onEnd = async () => {
    unwatchTouch();
    if (!pulling) return;
    pulling = false;
    reset();
    if (!(dist > 110 && locked && hasConfig())) return;
    staleShow();
    if (await refresh(true)) toast('最新に更新しました。', true);
    else spinHide();
  };
  listen(window, 'scroll', () => { lastScroll = Date.now(); }, { passive: true });
  listen(document, 'touchstart', (e) => {
    pulling = false; locked = false;
    if (e.touches.length !== 1 || isSheetOpen() || Date.now() - lastScroll < 350 || window.scrollY > 0) { unwatchTouch(); return; }
    if (e.target.closest && e.target.closest('.chiprow,.tabbar,.seg,.tab-pane,#side')) { unwatchTouch(); return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    pulling = true; dist = 0;
    if (!watching) {
      watching = true;
      document.addEventListener('touchmove', onMove, { passive: true });
      document.addEventListener('touchend', onEnd, { passive: true });
      document.addEventListener('touchcancel', onCancel, { passive: true });
    }
  }, { passive: true });
  onStop(() => { unwatchTouch(); if (raf) cancelAnimationFrame(raf); });
}
