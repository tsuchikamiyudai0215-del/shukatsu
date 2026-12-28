/*
 * 選考ルートの処理。段階の並べ替え・追加・削除・つなぐ印・現在地。
 */
import { ui, rememberStage } from '../../state.js';
import * as store from '../../store.js';
import { toast } from '../../ui/notice.js';
import { ask } from '../../ui/dialog.js';
import { bindReorder } from '../../ui/reorder.js';
import { current, field, val, act } from './common.js';

function saveRoute(route, stage, label) {
  try {
    /* 続けて並べ替えることが多いので、400ms 待ってまとめて送る */
    store.mutate(ui.openId, 'setRoute', { route, stage: stage || '' }, { delay: 400 });
    if (label) toast(label, true);
  } catch (e) {
    toast(e.message);
  }
}

/* 画面に出ている段階。描き直しを待たせている間（入力中・行をつかんでいる間）は、ほかの端末で変わった今のルートと
   番号がずれることがあるので、何番目かではなく名前（data-s）で受ける。今のルートに無ければ、知らせて空文字を返す */
function shown(el) {
  const s = (el.closest('[data-s]') || el).dataset.s;
  if (Domain.routeOf(current()).includes(s)) return s;
  toast('ほかの端末で選考ルートが変わっています。もう一度押してください。');
  return '';
}

/* 段階を i 番目から to 番目へ動かす */
export function moveStage(from, to) {
  const rt = Domain.routeOf(current());
  if (from < 0 || from >= rt.length || to < 0 || to >= rt.length || from === to) return;
  const [s] = rt.splice(from, 1);
  rt.splice(to, 0, s);
  saveRoute(rt, '', s + ' を動かしました。');
}

/* 今の段階も消せる。そのときは、どこが現在地になるかを先に見せて確かめる。⊖ と左右のスワイプから */
async function removeStage(name) {
  const id = ui.openId;
  const c = current();
  if (!name) return;
  const to = Domain.removalTarget(c, name);
  if (to && !(await ask({ title: '今の段階を消しますか？', message: name + 'を消して、現在地を' + to + 'にします。', ok: '消す', tone: 'red' }))) return;
  /* 待っている間に別の会社へ移っていたら、何もしない */
  if (ui.openId !== id) return;
  act('removeStage', { stage: name }, to ? name + ' を消して、' + to + ' を現在地にしました。' : name + ' を外しました。');
}

/** 並べ替えとスワイプでの削除を、ルートの一覧に付ける。ルートのタブでなければ何もしない */
export function bindRoute(box) {
  const list = box.querySelector('.rlist');
  const rows = () => Array.from(list.querySelectorAll('.rrow[data-s]'));
  bindReorder(list, {
    onMove: (from, to) => {
      /* つかんでいる間にルートが変わっていたら、並べた結果が決められないので動かさない */
      if (rows().map((r) => r.dataset.s).join('\n') !== Domain.routeOf(current()).join('\n')) {
        toast('ほかの端末で選考ルートが変わったので、並べ替えませんでした。');
        return;
      }
      moveStage(from, to);
    },
    onRemove: (i) => removeStage(shown(rows()[i]))
  });
}

export const routeActions = {
  'route-cur': (el) => {
    /* 行を左右にスワイプしたあとに来る click では、現在地を変えない */
    const r = el.closest && el.closest('.rrow');
    if (r && r.dataset.swiped) return;
    const c = current();
    const rt = Domain.routeOf(c), s = shown(el);
    if (!s || Domain.position(c) === s) return;
    /* 知らせる文言は、同じ操作を Domain で先にかけた結果から作る（状態の変わり方をここに書かない）。
       かけられないときは文言なしで送り、理由は保存のところで出る */
    let next = null;
    try { next = Domain.apply(c, { type: 'setRoute', route: rt, stage: s }, new Date()); } catch (e) { /* 下で送って理由を出す */ }
    const goalNow = next && (next.status === 'offer' || next.status === 'joined');
    const goalWas = c.status === 'offer' || c.status === 'joined';
    const goal = next && next.status === 'joined' ? '参加決定' : '内定';
    /* 締切は前の段階のものなので外れる。黙って消えると驚くので知らせる */
    const dueOff = next && c.dueAt && !next.dueAt ? '締切は外しました。' : '';
    const label = next ? s + ' を現在地にしました。' + (goalNow && !goalWas ? goal + 'にしました。' : goalWas && !goalNow ? '対応中に戻しました。' : '') + dueOff : '';
    saveRoute(rt, s, label);
  },
  'route-rm': (el) => removeStage(shown(el)),
  'route-link': (el) => {
    const c = current();
    const rt = Domain.routeOf(c), name = shown(el), next = rt[rt.indexOf(name) + 1];
    if (!name) return;
    const on = !Domain.isLinked(c, name);
    act('setLink', { stage: name, on }, on ? name + ' と ' + next + ' をつなぎました。' : name + ' と ' + next + ' を切りました。');
  },
  'route-add': () => {
    const c = current();
    const v = val('addStage');
    const rt = Domain.routeOf(c);
    if (rt.includes(v)) { toast('すでにその段階があります。'); return; }
    saveRoute(rt.concat(v), '', v + ' を追加しました。');
  },
  'route-custom': () => {
    const c = current();
    const v = val('newStage');
    if (!v) { toast('段階の名前を入れてください。'); return; }
    const rt = Domain.routeOf(c);
    if (rt.includes(v)) { toast('すでにその段階があります。'); return; }
    rememberStage(v);
    const el = field('newStage');
    if (el) el.value = '';
    saveRoute(rt.concat(v), '', v + ' を追加しました。');
  }
};
