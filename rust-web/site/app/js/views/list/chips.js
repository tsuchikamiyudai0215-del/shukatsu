/*
 * 絞り込みのチップを、見切れないように寄せる。
 */
let chipRaf = 0;
let chipTimer = 0;

export function stopChips() {
  clearTimeout(chipTimer);
  if (chipRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(chipRaf);
  chipRaf = chipTimer = 0;
}

/* 選択中の絞り込みチップが左端や右端のフェード（28px）で見切れていたら、前方へ滑らかに寄せる。
   1フレーム目の描画（Layout/Paint）が終わった直後に座標を読むため rAF → setTimeout(0) で実行し、
   絞り込み時の強制レイアウトと応答遅延（INP）を増やさない */
export function ensureChipVisible(view, smooth) {
  if (!view || typeof requestAnimationFrame !== 'function') return;
  stopChips();
  chipRaf = requestAnimationFrame(() => {
    chipRaf = 0;
    chipTimer = setTimeout(() => {
      chipTimer = 0;
      const row = view.querySelector('.chiprow');
      if (!row || row.clientWidth <= 0 || row.scrollWidth <= row.clientWidth) return;
      const btn = row.querySelector('button.on');
      if (!btn) return;
      const rr = row.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      /* 左端の見切れも、右端のフェード幅（28px）＋余裕（8px）も無ければ動かさない */
      if (br.left >= rr.left && br.right <= rr.right - 36) return;
      const maxScroll = row.scrollWidth - row.clientWidth;
      const leftInRow = br.left - rr.left + row.scrollLeft;
      const target = Math.max(0, Math.min(maxScroll, Math.round(leftInRow - 4)));
      if (Math.abs(target - row.scrollLeft) < 1) return;
      if (typeof row.scrollTo === 'function') {
        try { row.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' }); return; } catch (e) { /* 古い環境は直接書く */ }
      }
      row.scrollLeft = target;
    }, 0);
  });
}
