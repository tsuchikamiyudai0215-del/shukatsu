/*
 * 起動の幕と、ガラスの用意。
 */

/* ガラスを待って幕を残しておく長さの上限。間に合わない端末では、ガラスが付く前の見た目のまま先に見せる */
const SPLASH_WAIT_MS = 500;

let lifted = false;
let timer = 0;

export function resetSplash() {
  clearTimeout(timer);
  timer = 0;
  lifted = false;
}

/** 幕をもう外し始めたか */
export function splashLifted() { return lifted; }

/** 幕がまだ画面を覆っているか */
export function splashCovers() {
  const el = document.getElementById('splash');
  return !!el && !el.classList.contains('gone');
}

/* ガラスの用意。幕を外す所と、画面部品の先読みの両方から呼ぶので、1回だけ始めて同じ返事を返す。
   WebGL2 がある端末では ui/glass.js が使う下位4モジュールも同時に読み始め、直列の通信待ちを省く */
let glassUp = null;
export function loadGlass() {
  if (!glassUp) {
    if (typeof WebGL2RenderingContext === 'undefined') {
      glassUp = import('../ui/glass.js').then((m) => m.startGlass()).catch(() => false);
    } else {
      glassUp = Promise.all([
        import('../ui/glass.js'),
        import('../glass/engine.js'),
        import('../glass/glass-layer.js'),
        import('../glass/glass-lens.js'),
        import('../glass/dom-snapshot.js')
      ]).then(([m]) => m.startGlass()).catch(() => false);
    }
  }
  return glassUp;
}

/** 起動の幕を薄くして外す。glass を渡すと、ガラスが描けてから外す。先に外すと、ガラスの無い見た目（白い札や灰色の板）が
    ちらっと出て、ガラスが付いた瞬間に画面じゅうの色が変わって見える */
export function hideSplash(glass) {
  if (lifted) return;
  lifted = true;
  const el = document.getElementById('splash');
  if (!el) return;
  clearTimeout(timer);
  const wait = timer = setTimeout(off, glass ? SPLASH_WAIT_MS : 0);
  const nextRaf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0));
  /* 初回描画の rAF 内でガラスの非同期読込を開始し、初回レイアウトと並列に解釈を進める。
     begin() が engine.frame() を次 rAF へ積んだ直後に off を同じ rAF へ積むことで、ガラス描画完了フレームで幕を外す */
  if (glass) nextRaf(() => loadGlass().then(() => nextRaf(off)));
  else off();
  function off() {
    /* 時間切れで先に外したあとや、アプリを止めたあとに、もう一度は動かさない */
    if (timer !== wait) return;
    clearTimeout(wait);
    el.classList.add('gone');
    timer = setTimeout(() => { timer = 0; el.remove(); }, 340);
  }
}
