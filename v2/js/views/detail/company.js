/*
 * 会社の処理。進み具合（完了・通過・落選など）・締切・マイページ・業種・名前・ロゴ・引き継ぎ・削除。
 */
import { ui, saveUi, setOpenInChrome } from '../../state.js';
import * as store from '../../store.js';
import { call } from '../../api.js';
import { setManualUrl, refetch, fromFile, forgetLogo, copyFileLogo } from '../../logo.js';
import { toast, copyText } from '../../ui/notice.js';
import { ask } from '../../ui/dialog.js';
import { dtValue } from '../fields.js';
import { current, root, field, val, act, actUndo, runBusy } from './common.js';
import { IND_OWN } from './parts.js';
import { renderDetail, closeDetail, rerenderAll } from './paint.js';

export const companyActions = {
  /* この2つは進むボタン（app/events.js の MELT_MS）。開いている会社ではなく、押したときの会社（id）にかける */
  done: (el, e, id) => actUndo('done', '結果待ちに移しました。', id),
  advance: (el, e, id) => {
    const c = store.company(id);
    const next = c && Domain.nextStage(c);
    actUndo('advance', next ? next + ' に進みました。' : '次へ進みました。', id);
  },
  pass: () => {
    const c = current();
    const final = c && Domain.isFinalStep(c);
    const goal = c && Domain.goalOf(c.term) === 'joined' ? '参加決定' : '内定';
    actUndo('pass', final ? goal + 'として記録しました。' : '通過を記録しました。');
  },
  /* 落選と見送りは、取り消せるようになったので確かめない（押してすぐ「取り消す」で戻せる） */
  fail: () => actUndo('fail', '選考終了として記録しました。'),
  reopen: async () => {
    const c = current();
    if (!c) return;
    /* 戻すと落ちた段階と結果日が消え、記録タブの落選も減る。受け直しは別の行で記録を残すのが決まり */
    if (c.status === 'failed'
      && !(await ask({ title: '対応中に戻しますか？', message: '落選の記録が消えます。受け直すなら、設定の『同じマイページで別の選考を追加』を使うと記録が残ります。', ok: '戻す', tone: 'red' }))) return;
    if (ui.openId !== c.id) return;
    actUndo('reopen', '対応中に戻しました。', c.id);
  },
  join: () => actUndo('join', '参加決定にしました。'),
  skip: () => actUndo('skip', '見送りにしました。'),
  'set-due': () => {
    const v = dtValue('coDue', root());
    if (!v) { toast('日付を入れてください。'); return; }
    act('setDue', { dueAt: v, hasTime: true }, '締切を保存しました。');
  },
  'clear-due': async () => {
    const c = current();
    const ev = c && Domain.linkedEvent(c, store.eventsOf(c.id));
    if (ev && !(await ask({ title: '締切を未定にしますか？', message: 'つながっている予定（' + ev.kind + '）も削除します。', ok: '未定にする', tone: 'red' }))) return;
    if (!c || ui.openId !== c.id) return;
    act('setDue', { dueAt: '' }, ev ? '締切を未定にして、予定も削除しました。' : '締切を未定にしました。', c.id);
  },
  'set-info': () => act('setInfo', { url: val('coUrl'), loginId: val('coId') }, 'マイページを保存しました。'),
  'set-folder': () => {
    const input = field('coFolder'), url = val('coFolder');
    /* 入力中は描き直しを待つ作りなので、先に入力を終えて、概要のボタンがすぐ出るようにする */
    if (input) input.blur();
    act('setFolder', { url }, url ? 'フォルダを保存しました。' : 'フォルダを外しました。');
  },
  'set-industry': () => {
    const v = val('indVal');
    /* 入力中は描き直しを待つ作りなので、先に入力を終えて、プルダウンに今の業種が出るようにする */
    const input = field('indVal');
    if (input) input.blur();
    act('setIndustry', { industry: v }, v ? '業種を「' + v + '」にしました。' : '業種を空にしました。');
  },
  rename: async () => {
    const c = current();
    const v = val('renName');
    if (!v) { toast('新しい会社名を入れてください。'); return; }
    if (v === c.name) { toast('今と同じ名前です。'); return; }
    if (Domain.duplicateOf(store.companies(), v, c.term, c.id)) { toast('その名前はすでに登録されています。'); return; }
    if (!(await ask({ title: '会社名を変えますか？', message: c.name + ' を「' + v + '」に変えます。', ok: '変える' }))) return;
    if (ui.openId !== c.id) return;
    act('rename', { name: v }, '会社名を変えました。', c.id);
  },

  'copy-id': () => {
    const c = current();
    if (c) copyText(c.loginId, 'ログインID');
  },
  /* 押したときに1社分だけ取りに行き、そのまま控え帳へ。変数にも画面にも残さない */
  'copy-pw': () => {
    const id = ui.openId;
    copyText(call('getPassword', { id }).then((r) => {
      if (!r.pw) throw new Error('パスワードが登録されていません。');
      return r.pw;
    }), 'パスワード');
  },
  'set-pw': async () => {
    const el = field('coPw');
    if (!el || !el.value) { toast('パスワードを入れてください。'); return; }
    const r = await runBusy('setPassword', { id: ui.openId, pw: el.value }, 'パスワードを保存しました。');
    /* 保存の間に描き直していることがあるので、欄は探し直してから空にする */
    /* 保存できなかったときは、入れた文字を残してもう一度押せるようにする */
    if (!r) return;
    const now = field('coPw');
    if (now) now.value = '';
    el.value = '';
  },

  carry: async () => {
    const c = current();
    if (!(await ask({ title: '本選考に引き継ぎますか？', message: c.name + ' の会社名・マイページ・パスワード・ロゴ・書類フォルダを写した行を作ります。', ok: '引き継ぐ' }))) return;
    const r = await runBusy('carryOver', { id: c.id }, '本選考に引き継ぎました。');
    if (!r) return;
    copyFileLogo(c.id, r.company.id);
    ui.term = '本選考';
    /* 区分は端末に覚えているので、開き直しても本選考のままにする（検索から開いたときと同じ） */
    saveUi();
    ui.openId = r.company.id;
    ui.tab = 'info';
    rerenderAll(true);     // 区分が切り替わるので、切り替えの動きを見せる
  },
  split: async () => {
    const c = current();
    const v = val('splitName');
    if (!v) { toast('新しい選考の名前を入れてください。'); return; }
    if (Domain.duplicateOf(store.companies(), v, c.term)) { toast('その名前はすでに登録されています。'); return; }
    if (!(await ask({ title: '別の選考を追加しますか？', message: '「' + v + '」を追加します。' + c.name + ' のマイページURL・ID・パスワード・ロゴ・業種を引き継ぎます。', ok: '追加する' }))) return;
    const r = await runBusy('splitCompany', { id: c.id, name: v }, v + ' を追加しました。');
    if (!r) return;
    copyFileLogo(c.id, r.company.id);
    ui.openId = r.company.id;
    ui.tab = 'info';
    rerenderAll(false);
  },
  'delete-company': async () => {
    const c = current();
    const n = store.eventsOf(c.id).length;
    /* 元に戻せないので、ボタン1つで決めさせず、つまみを右端まで引かせる */
    if (!(await ask({ title: c.name + ' を削除しますか？', message: Domain.termOf(c.term) + 'の選考の記録' + (n ? 'と予定' + n + '件' : '') + 'が消え、元には戻せません。', slide: '引いて削除', tone: 'red' }))) return;
    const r = await runBusy('deleteCompany', { id: c.id }, c.name + ' を削除しました。');
    if (!r) return;
    forgetLogo(c.id);
    closeDetail();
    rerenderAll(false);
  },

  'logo-set': async () => {
    const v = val('logoUrl');
    if (!v) { toast('画像のURLを入れてください。'); return; }
    if (!/^https:\/\//i.test(v)) { toast('画像のURLは https:// から始めてください。'); return; }
    try {
      await setManualUrl(ui.openId, v);
      toast('ロゴを設定しました。', true);
    } catch (e) {
      toast('ロゴを保存できませんでした：' + e.message);
    }
  },
  'logo-get': async () => {
    toast('ロゴを探しています…', true);
    const url = await refetch(ui.openId);
    if (url === undefined) return;
    if (url == null) toast('今は混んでいて探せませんでした。1分ほど待ってから試してください。');
    else toast(url === 'none' ? 'ロゴが見つかりませんでした。' : 'ロゴを取り直しました。', url !== 'none');
  }
};

/* change で動くもの（チェックボックスとファイル選択） */
export const companyChanges = {
  chrome: (el) => {
    setOpenInChrome(el.checked);
    toast(el.checked ? 'マイページを Chrome で開きます。' : '標準のブラウザで開きます。', true);
    renderDetail();
  },
  'industry-pick': (el) => {
    if (el.value === IND_OWN) {
      /* 広い画面では前の会社の詳細が裏に残ることがあるので、開いている詳細の中から探す */
      const box = field('indOwn');
      if (box) box.style.display = 'block';
      const input = field('indVal');
      if (input) input.focus();
      return;
    }
    act('setIndustry', { industry: el.value }, el.value ? '業種を「' + el.value + '」にしました。' : '業種を空にしました。');
  },
  'logo-file': (el) => {
    const f = el.files && el.files[0];
    el.value = '';
    fromFile(f, ui.openId).then(() => toast('ロゴを設定しました（この端末にだけ保存します）。', true), (e) => toast(e.message));
  }
};
