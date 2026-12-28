/*
 * 選考ルートの行の指の動き。≡をつかんで上下に動かすと並べ替え、行を左右にスワイプすると削除。
 * 決まったら onMove(from, to) か onRemove(i) を呼ぶだけで、保存や確かめは呼んだ側が行う。
 * 行は .rrow[data-i]、つかむところは .rgrip。行の間に「つなぐ／切る」の段があるので、
 * すき間を空けるときは「となりの行の位置」まで動かす（行の高さ分だけ動かすと、段の分ずれる）。
 */

/* これより横に動いたらスワイプとみなす。縦のスクロールと取り違えないよう、横の方が大きいときだけ */
const SWIPE_START = 10;
/* これより横に払ったら削除する */
const SWIPE_REMOVE = 96;

export function bindReorder(list, { onMove, onRemove }) {
  if (!list || list.dataset.bound) return;
  list.dataset.bound = '1';
  const rows = () => Array.from(list.querySelectorAll('.rrow[data-i]'));

  let drag = null;
  let sw = null;
  let watching = false;

  const watch = () => {
    if (watching) return;
    watching = true;
    list.addEventListener('pointermove', onPointerMove);
    list.addEventListener('pointerup', onPointerEnd);
    list.addEventListener('pointercancel', onLost);
    list.addEventListener('lostpointercapture', onLost);
  };
  const unwatch = () => {
    if (!watching) return;
    watching = false;
    list.removeEventListener('pointermove', onPointerMove);
    list.removeEventListener('pointerup', onPointerEnd);
    list.removeEventListener('pointercancel', onLost);
    list.removeEventListener('lostpointercapture', onLost);
  };

  /* つかんだ行の真ん中が、どの行の真ん中を越えたかで行き先を決める */
  const destOf = (d) => {
    const { all, from, tops, h, dy } = d;
    const mid = tops[from] + dy + h / 2;
    let to = from;
    for (let k = 0; k < all.length; k++) {
      if (k === from) continue;
      const c = tops[k] + h / 2;
      if (k > from && mid > c) to = k;
      if (k < from && mid < c && to === from) to = k;
    }
    return to;
  };

  /* 指の動きは1コマに何回も届くので、書くのは次の描画の前に1回だけ。
     ほかの行をずらすのは、行き先が変わったときだけ（変わらないのに全部の行へ書くと、そのたびに見た目の計算がやり直しになる） */
  const drawDrag = () => {
    if (!drag) return;
    drag.raf = 0;
    const { all, from, tops } = drag;
    drag.row.style.transform = 'translate3d(0,' + drag.dy + 'px,0)';
    const to = destOf(drag);
    if (to === drag.to) return;
    drag.to = to;
    all.forEach((r, k) => {
      if (k === from) return;
      let shift = 0;
      if (to > from && k > from && k <= to) shift = tops[k - 1] - tops[k];
      if (to < from && k >= to && k < from) shift = tops[k + 1] - tops[k];
      r.style.transform = shift ? 'translate3d(0,' + shift + 'px,0)' : '';
    });
  };

  const drawSwipe = () => {
    if (!sw) return;
    sw.raf = 0;
    sw.row.style.transform = 'translate3d(' + sw.dx + 'px,0,0)';
    sw.row.classList.toggle('far', Math.abs(sw.dx) > SWIPE_REMOVE);
  };

  function onPointerMove(e) {
    if (drag && e.pointerId === drag.id) {
      drag.dy = e.clientY - drag.y0;
      if (!drag.raf) drag.raf = requestAnimationFrame(drawDrag);
      return;
    }
    if (sw && e.pointerId === sw.id) {
      const dx = e.clientX - sw.x0, dy = e.clientY - sw.y0;
      if (!sw.on) {
        if (Math.abs(dy) > SWIPE_START && Math.abs(dy) >= Math.abs(dx)) { sw = null; unwatch(); return; }
        if (Math.abs(dx) < SWIPE_START) return;
        sw.on = true;
        sw.row.classList.add('swipe');
      }
      sw.dx = dx;
      if (!sw.raf) sw.raf = requestAnimationFrame(drawSwipe);
    }
  }

  /* 指を離さないまま操作が終わった（着信や通知で取られたなど）ときは、並べ替えも削除もせずに元へ戻す。
     そのままだと route-dragging が残り、裏の再取得でいつまでも描き直さなくなる */
  function onLost(e) {
    if (sw && e.pointerId === sw.id) {
      if (sw.raf) cancelAnimationFrame(sw.raf);
      const { row } = sw;
      sw = null;
      unwatch();
      row.classList.remove('swipe', 'far');
      row.style.transform = '';
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.raf) cancelAnimationFrame(drag.raf);
    const { all } = drag;
    drag = null;
    unwatch();
    all.forEach((r) => { r.style.transform = ''; r.classList.remove('lift'); });
    document.body.classList.remove('route-dragging');
  }

  function onPointerEnd(e) {
    if (drag && (!e || e.pointerId === drag.id)) {
      if (drag.raf) cancelAnimationFrame(drag.raf);
      const to = destOf(drag);
      const { all, from } = drag;
      drag = null;
      unwatch();
      all.forEach((r) => { r.style.transform = ''; r.classList.remove('lift'); });
      document.body.classList.remove('route-dragging');
      if (to !== from) onMove(from, to);
      return;
    }
    if (sw && (!e || e.pointerId === sw.id)) {
      if (sw.raf) cancelAnimationFrame(sw.raf);
      const { row, on, dx } = sw;
      sw = null;
      unwatch();
      if (!on) return;
      row.classList.remove('swipe', 'far');
      row.style.transform = '';
      /* スワイプのあとに来る click で、現在地が変わらないようにする */
      row.dataset.swiped = '1';
      setTimeout(() => { delete row.dataset.swiped; }, 350);
      if (Math.abs(dx) > SWIPE_REMOVE) onRemove(rows().indexOf(row));
    }
  }

  /* 普段は pointerdown を1つだけ置き、指が触れている間だけ move / up を見張る */
  list.addEventListener('pointerdown', (e) => {
    if (drag || sw) return;
    const grip = e.target.closest && e.target.closest('.rgrip');
    if (grip) {
      const row = grip.closest('.rrow');
      const all = rows();
      const from = all.indexOf(row);
      if (from < 0) return;
      e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* 取れなくても動く */ }
      drag = { id: e.pointerId, grip, row, all, from, to: from, y0: e.clientY, dy: 0, raf: 0,
        tops: all.map((r) => r.getBoundingClientRect().top), h: row.getBoundingClientRect().height };
      row.classList.add('lift');
      /* 動かしている間は、裏の再取得で描き直さない（入力中と同じ扱い） */
      document.body.classList.add('route-dragging');
      watch();
      return;
    }
    if (e.target.closest && e.target.closest('.rminus')) return;
    const row = e.target.closest && e.target.closest('.rrow[data-i]');
    if (!row) return;
    sw = { id: e.pointerId, row, x0: e.clientX, y0: e.clientY, on: false, dx: 0, raf: 0 };
    watch();
  });
}
