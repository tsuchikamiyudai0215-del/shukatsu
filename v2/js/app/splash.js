/*
 * 起動の幕と、ガラスの用意。
 */

/* ガラスを待って幕を残しておく長さの上限。間に合わない端末では、ガラスが付く前の見た目のまま先に見せる */
const SPLASH_WAIT_MS = 500;
/* そのうち、一覧を描くのを待たせてよい長さ */
const LIST_WAIT_MS = 150;
/* 幕が薄くなる長さ。css の #splash の transition と同じ */
const FADE_MS = 180;

let lifted = false;
let timer = 0;
/* 一覧を描く前に、もう待った長さ */
let waited = 0;

export function resetSplash() {
  clearTimeout(timer);
  timer = 0;
  waited = 0;
  lifted = false;
}

/** 幕をもう外し始めたか */
export function splashLifted() { return lifted; }

/** 幕がまだ画面を覆っているか */
export function splashCovers() {
  const el = document.getElementById('splash');
  return !!el && !el.classList.contains('gone');
}

/* ガラスの用意。起動の始め・幕を外す所・画面部品の先読みから呼ぶので、1回だけ始めて同じ返事を返す。
   WebGL2 がある端末では ui/glass.js が使う下位4モジュールも同時に読み、受け取った物をそのまま渡す。
   ui/glass.js の中でもう一度頼むと、返事が次の描画のあとに回され、その分だけ幕が外れるのが遅れる */
let glassUp = null;
let ui = null;
export function loadGlass() {
  if (!glassUp) {
    if (typeof WebGL2RenderingContext === 'undefined') {
      glassUp = import('../ui/glass.js').then((m) => m.startGlass()).catch(() => false);
    } else {
      glassUp = Promise.all([
        import('../ui/glass.js').then((m) => (ui = m)),
        import('../glass/engine.js'),
        import('../glass/glass-layer.js'),
        import('../glass/glass-lens.js'),
        import('../glass/dom-snapshot.js')
      ]).then(([m, ...got]) => m.startGlass(got)).catch(() => false);
    }
  }
  return glassUp;
}

/** 一覧を描く前に、ガラスの用意を少しだけ待つ。用意ができてから描くと、幕の裏でガラスの無い一覧を一度描いて、
    すぐ描き直すむだが無くなり、幕が早く外れる。間に合わない端末では、待つのをやめて先に描く */
export function glassFirst() {
  const from = performance.now();
  return new Promise((done) => {
    const late = setTimeout(done, LIST_WAIT_MS);
    loadGlass().then(() => { clearTimeout(late); done(); });
  }).then(() => { waited = performance.now() - from; });
}

/** 起動の幕を薄くして外す。glass を渡すと、ガラスが描けてから外す。先に外すと、ガラスの無い見た目（白い札や灰色の板）が
    ちらっと出て、ガラスが付いた瞬間に画面じゅうの色が変わって見える */
export function hideSplash(glass) {
  if (lifted) return;
  lifted = true;
  const el = document.getElementById('splash');
  if (!el) return;
  clearTimeout(timer);
  const wait = timer = setTimeout(off, glass ? Math.max(0, SPLASH_WAIT_MS - waited) : 0);
  const nextRaf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0));
  /* 一覧を並べ終えたそのコマで、ガラスまで描いて幕を外し始める。ガラスを次のコマに回すと、幕の裏でガラスの無い一覧を一度描いてしまう。
     大きさを測る見張りは作った順に呼ばれるので、部品の見張りがそろったあとに作れば、全部のガラスの大きさが決まってから呼ばれる */
  if (glass) nextRaf(() => loadGlass().then((on) => {
    if (!on || typeof ResizeObserver !== 'function') { nextRaf(off); return; }
    const laid = new ResizeObserver(() => { laid.disconnect(); ui.drawGlassNow(); off(); });
    laid.observe(el);
  }));
  else off();
  function off() {
    /* 時間切れで先に外したあとや、アプリを止めたあとに、もう一度は動かさない */
    if (timer !== wait) return;
    clearTimeout(wait);
    el.classList.add('gone');
    /* 薄くなり始めるのは、次に描けたコマから。ガラスを描く最初の1コマは重いので、その分まで数えると、
       薄くなりきる前に外れて、残りが1コマで消える */
    nextRaf(() => { if (timer === wait) timer = setTimeout(() => { timer = 0; el.remove(); }, FADE_MS); });
  }
}
