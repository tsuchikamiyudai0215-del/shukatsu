/*
 * 会社の詳細。スマホは下から出るシート、幅 1000px 以上は右のパネル。
 * タブは 概要／予定／選考ルート。
 *
 * 状態を変える操作は store.mutate を通す（Domain.apply で先に画面を変え、裏で送る）。
 * 会社の追加・削除や予定の追加など、先に画面を変えないものは store.run で待つ。
 */
import { html, join, setHtml, safeUrl } from '../html.js';
import { ui, saveUi, isWide, setSetOpen, setOpenInChrome, stagePalette, rememberStage, eventKindPalette, rememberEventKind } from '../state.js';
import * as store from '../store.js';
import { call } from '../api.js';
import { isLocal } from '../prefs.js';
import { logo, keepLogos, manualValue, setManualUrl, refetch, fromFile, forgetLogo, copyFileLogo } from '../logo.js';
import { toast, toastUndo, busy, copyText } from '../ui/notice.js';
import { showSheet, closeSheet } from '../ui/sheet.js';
import { bindReorder } from '../ui/reorder.js';
import { dtField, dtValue, snapFields, restoreFields } from './fields.js';
import { syncDts } from '../ui/reel.js';
import { ask } from '../ui/dialog.js';
import { selectBox, syncSelects } from '../ui/select.js';
import { section, rowBtn } from './ig.js';
import { rem, dueRem, since, fdate, ftime, evActive, evOngoing, evWhen, evDays, spanText, byStart, gcalUrl } from '../format.js';

const LABEL = { todo: '対応中', waiting: '結果待ち', offer: '内定', joined: '参加決定', failed: '選考終了', skipped: '見送り' };
const INDUSTRY_HINTS = ['IT・SIer', 'メーカー', 'インフラ', '通信', '航空・運輸', '金融', '商社', '不動産・建設', 'コンサル',
  '人材・広告', '小売・サービス', '医薬・化学', '公共・その他'];
let industryChoicesCache = null;
const industryOptsCache = Object.create(null);
function industryChoices() {
  if (!industryChoicesCache) {
    industryChoicesCache = Domain.INDUSTRY_NAMES.concat(INDUSTRY_HINTS).filter((x, i, a) => a.indexOf(x) === i);
  }
  return industryChoicesCache;
}
function industryOptionsHtml(cur) {
  const names = industryChoices();
  const custom = !!cur && !names.includes(cur);
  const key = custom ? '__c:' + cur : cur;
  if (!industryOptsCache[key]) {
    industryOptsCache[key] = html`<option value=""${cur ? '' : html` selected`}>未設定</option>${names.map((x) => html`<option value="${x}"${x === cur ? html` selected` : ''}>${x}</option>`)}${custom && html`<option value="${cur}" selected>${cur}</option>`}<option value="${IND_OWN}">自分で入力…</option>`;
  }
  return industryOptsCache[key];
}

let evKindKey = '';
let evKindOpts = null;
function eventKindOptionsHtml() {
  const list = eventKindPalette();
  const key = list.join('\n');
  if (key !== evKindKey || !evKindOpts) {
    evKindKey = key;
    evKindOpts = html`${list.map((k) => html`<option>${k}</option>`)}<option value="${KIND_OWN}">自分で入力…</option>`;
  }
  return evKindOpts;
}

let stagePalKey = '';
let stagePalOpts = null;
function stageOptionsHtml() {
  const list = stagePalette();
  const key = list.join('\n');
  if (key !== stagePalKey || !stagePalOpts) {
    stagePalKey = key;
    stagePalOpts = html`${list.map((p) => html`<option>${p}</option>`)}`;
  }
  return stagePalOpts;
}

let rerenderAll = () => {};
export function onDetailRerender(fn) { rerenderAll = fn; }

function current() { return ui.openId ? store.company(ui.openId) : null; }
function eventsOf(id) { return store.eventsOf(id).sort(byStart); }

/* ホーム画面のアイコンから全画面で開いているか。window が変わらない限り結果は同じなので1回だけ調べる */
let standaloneWin = null;
let standaloneVal = false;
function standalone() {
  if (standaloneWin === window) return standaloneVal;
  standaloneWin = window;
  try {
    standaloneVal = window.navigator.standalone === true
      || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  } catch (e) { standaloneVal = false; }
  return standaloneVal;
}

/* もう Chrome のタブの中にいるか。そのときは Chrome 行きの URL にしても、自分宛てなので何も起きない */
function inChromeTab(ua) {
  if (standalone()) return false;
  if (/CriOS/i.test(ua)) return true;
  return /Android/i.test(ua) && /Chrome\//i.test(ua) && !/; wv\)|SamsungBrowser|EdgA|OPR|YaBrowser/i.test(ua);
}

/* マイページを Chrome で開く URL に置き換える。iOS は googlechrome(s)://、Android は intent:// */
function extHref(url) {
  if (!ui.openInChrome || !url) return url;
  const ua = window.navigator.userAgent || '';
  if (inChromeTab(ua)) return url;
  if (/iPhone|iPad|iPod/i.test(ua)) {
    if (/^https:\/\//i.test(url)) return 'googlechromes://' + url.slice(8);
    if (/^http:\/\//i.test(url)) return 'googlechrome://' + url.slice(7);
    return url;
  }
  if (/Android/i.test(ua)) {
    /* URL の中に intent の指示が書いてあると、開くアプリを変えられるかもしれないので、置き換えずにふつうに開く */
    if (/#Intent;/i.test(url)) return url;
    const m = url.match(/^https?:\/\/(.+)$/i);
    if (!m) return url;
    return 'intent://' + m[1] + '#Intent;scheme=' + (/^https/i.test(url) ? 'https' : 'http') + ';package=com.android.chrome;end';
  }
  return url;
}

/* 別のアプリ（Chrome）へ渡す URL は、同じ画面のまま開く。新しいタブにすると、ホーム画面のアイコンからは何も起きないことがある */
function myPageLink(url) {
  const href = extHref(url);
  const toApp = !/^https?:/i.test(href);
  return html`<a class="big" style="flex:1;margin:0;background:#fff;color:#000"${toApp ? '' : html` target="_blank"`} rel="noopener noreferrer" href="${safeUrl(href)}">マイページ</a>`;
}

// ============================================================
// 描く
// ============================================================

function railHtml(c) {
  const rt = Domain.routeOf(c), cur = Domain.position(c), idx = rt.indexOf(cur), dead = c.status === 'failed';
  return html`<div class="rail">${rt.map((s, i) => {
    const passed = idx >= 0 && i < idx, here = idx === i;
    const col = dead ? 'var(--dim)' : here ? 'var(--text)' : passed ? 'var(--muted)' : 'var(--line)';
    const sz = here ? 8 : 5;
    /* つながった段階は、太い帯と点のまわりの輪で1つのまとまりに見せる */
    const lk = Domain.isLinked(c, s), inGroup = lk || (i > 0 && Domain.isLinked(c, rt[i - 1]));
    const ring = [here && !dead ? '0 0 0 4px rgba(255,255,255,.15)' : '', inGroup ? '0 0 0 ' + (here ? 5 : 3) + 'px rgba(10,132,255,.3)' : ''].filter(Boolean).join(',');
    return html`<div style="display:flex;align-items:center;${i === rt.length - 1 ? 'flex:0 0 auto' : 'flex:1'}"><i style="width:${sz}px;height:${sz}px;background:${col}${ring ? ';box-shadow:' + ring : ''}"></i>${i < rt.length - 1 && html`<u class="${lk ? 'lk' : ''}" style="background:${lk ? 'rgba(10,132,255,.3)' : passed && !dead ? 'var(--muted)' : 'var(--line)'}"></u>`}</div>`;
  })}</div><div class="railtxt">${rt.map((s) => html`<span style="${s === cur ? 'color:var(--text)' : ''}">${s}</span>`)}</div>`;
}

/* 進むボタンの矢印（しずく） */
const ARROW = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5"/></svg>`;


/* 結果待ちの目安。全社の履歴を毎回見て回るのは重いので、store の版と会社の日時が変わらない間は控える */
let expectKey = '';
let expectVal = null;
function expectHtml(c) {
  const k = store.rev() + '|' + c.id + '|' + (c.dueAt || '') + '|' + (c.submittedAt || '');
  if (k !== expectKey) {
    expectKey = k;
    expectVal = Domain.expectedDays(store.companies(), c);
  }
  const ex = expectVal;
  if (!ex) return '';
  return html`<div class="sub" style="margin-top:4px">${(ex.at ? fdate(ex.at) + 'ごろ。' : '') + (ex.scope === 'company'
    ? 'この会社は締切からふだん' + ex.days + '日（' + ex.n + '件から）'
    : 'これまでの平均は締切から' + ex.days + '日（' + ex.n + '件から' + (ex.cut ? '。長すぎる' + ex.cut + '件は除く' : '') + '）')}</div>`;
}

const OUTCOME = { pass: '通過', fail: '落選', offer: '内定', joined: '参加決定' };

/* 結果の履歴。新しいものを上に、1件1行で「段階　締切 → 結果　通過（8日）」と並べる。
   日数と同じ日から数えたことが分かるよう、締切から数えたときは「締切」と付ける */
function historyHtml(c) {
  const h = Domain.historyOf(c).slice().reverse();
  const rows = h.length ? h.map((e) => {
    const d = Domain.resultDays(e);
    const f = Domain.resultFrom(e);
    return html`<div class="ig-row hist"><span class="hs">${e.stage}</span><span class="hd">${f ? (f.by === 'due' ? '締切' : '') + fdate(f.date) + ' → ' : ''}${fdate(e.resultAt)}</span><span class="ho ${e.outcome}">${OUTCOME[e.outcome] || e.outcome}${d != null ? '（' + d + '日）' : ''}</span></div>`;
  }) : html`<div class="ig-body inote">まだありません。</div>`;
  return section('due', 'var(--n-8)', '結果の履歴', rows);
}

/* 面接などの締切は、予定タブの予定とつながる（Domain.syncLinked）。どうなるかを締切の下に一言で書く */
function dueLinkNote(c, evs) {
  const ev = Domain.linkedEvent(c, evs);
  if (ev) return html`<div class="sub" style="margin-top:6px">予定タブの「${ev.kind}」とつながっています。片方を直すと、もう片方も変わります。</div>`;
  if (Domain.scheduleKind(Domain.position(c))) return html`<div class="sub" style="margin-top:6px">締切を入れると、予定タブにも同じ日時の予定を作ります。</div>`;
  return '';
}

/* 参加決定のインターンは、実施日をインターンの予定とつなぐ（Domain.dayEvent）。概要から直すと予定が動く */
function dayLinkNote(c, ev) {
  if (ev.link === 'due') return html`<div class="sub" style="margin-top:6px">予定タブの「${ev.kind}」とつながっています。ここで直すと、予定も変わります。</div>`;
  if (Domain.canLinkDay(c, ev.kind)) return html`<div class="sub" style="margin-top:6px">実施日を保存すると、予定タブの「${ev.kind}」とつなぎます。</div>`;
  return '';
}

function dayFields(ev) {
  const lab = ev.allDay ? ['開始日', '終了日（任意）'] : ['開始日時', '終了日時（任意）'];
  return html`<div class="ig-body"><div class="ilab">${lab[0]}</div>${dtField('dayAt', ev.startAt, '10:00', ev.allDay, { quick: 'event' })}<div class="ilab" style="margin-top:14px">${lab[1]}</div>${dtField('dayEnd', ev.endAt, '17:00', ev.allDay, { quick: 'end:dayAt', optional: true })}</div><div class="ig-row ibtns"><button data-act="set-day" data-v="${ev.id}">実施日を保存</button></div>`;
}

function infoTopParts(c, now, nowDate, st, evs) {
  const parts = [];

  if (st === 'todo') {
    const r = dueRem(c, now);
    parts.push(section('due', 'var(--blue)', '締切まで', html`<div class="ig-body">${r
      ? html`<div class="cd" style="margin-top:0;color:${r.days <= 2 ? 'var(--hot)' : 'var(--text)'}"><b style="font-size:50px">${r.d}</b><s>d</s><b style="font-size:50px">${('0' + r.h).slice(-2)}</b><s>h</s><b style="font-size:50px">${('0' + r.m).slice(-2)}</b><s>m</s></div><div class="sub">${fdate(c.dueAt)}${c.dueHasTime ? ' ' + ftime(c.dueAt) : ' 時刻未設定'}</div>`
      : html`<div style="font-size:15px;color:var(--muted)">締切が未設定です。</div>`}${dueLinkNote(c, evs)}</div><div class="ig-body">${dtField('coDue', c.dueAt, '23:59', false, { quick: 'due' })}</div><div class="ig-row ibtns"><button data-act="set-due">締切を保存</button>${c.dueAt && html`<button data-act="clear-due">未定にする</button>`}</div>`));
  }
  if (st === 'waiting') {
    const d = since(Domain.waitingSince(c), now);
    const goal = Domain.goalOf(c.term) === 'joined' ? '参加決定' : '内定';
    parts.push(section('wait', 'var(--wait)', '結果待ち', html`<div class="ig-body"><div class="cd" style="margin-top:0;color:var(--wait)"><b style="font-size:50px">${d == null ? '—' : d}</b><s>日経過</s></div>${Domain.isAutoSent(c, nowDate) && html`<div class="sub" style="color:var(--wait)">締切を過ぎたので結果待ちにしました。</div>`}${expectHtml(c)}<div style="display:flex;gap:10px;margin-top:16px"><button class="big" style="flex:1;margin:0;background:var(--go);color:#00220E" data-act="pass">${Domain.isFinalStep(c) ? goal : '通過'}</button><button class="big" style="flex:1;margin:0;background:rgba(255,255,255,.1);color:var(--text);font-weight:500" data-act="fail">落選</button></div></div>`));
  }
  if (st === 'joined') {
    const ev = Domain.dayEvent(c, evs, nowDate);
    const rr = ev ? rem(ev.startAt, now) : null;
    const big = (t) => html`<div class="cd" style="margin-top:0;color:var(--go)"><b style="font-size:34px">${t}</b></div><div class="sub">${evWhen(ev)}</div>`;
    parts.push(section('day', 'var(--go)', '実施日まで', html`<div class="ig-body">${rr
      ? html`<div class="cd" style="margin-top:0;color:var(--go)">${rr.days === 0 ? html`<b style="font-size:50px">今日</b>` : html`<b style="font-size:50px">${rr.days}</b><s>日</s>`}</div><div class="sub">${evWhen(ev)}${evDays(ev) > 1 ? '（' + evDays(ev) + '日間）' : ''}</div>`
      : ev ? big(evActive(ev, now) ? '開催中' : '終わりました')
        : html`<div style="font-size:14px;color:var(--muted);line-height:1.7">実施日が未登録です。「予定」タブで、種別「インターン」として日時を入れてください。</div>`}${ev ? dayLinkNote(c, ev) : ''}</div>${ev ? dayFields(ev) : ''}`));
  }

  /* 開いてすぐ使うものを上に。スクロールせずに届く位置に置く */
  if (c.url || c.folderUrl) {
    parts.push(html`<div class="golinks">${c.url && html`${myPageLink(c.url)}`}${c.folderUrl && html`<a class="big" style="flex:1;margin:0;background:var(--ios-fill);color:var(--text);font-weight:500" target="_blank" rel="noopener noreferrer" href="${safeUrl(c.folderUrl)}">書類フォルダ</a>`}</div>`);
  }
  /* ログインID・パスワード・結果日は、1つのまとまりに入れる */
  const kvs = [];
  if (c.loginId) kvs.push(html`<button class="kv idrow" data-act="copy-id"><span>ログインID</span><span class="idval">${c.loginId}<i>コピー</i></span></button>`);
  /* パスワードは押したときだけ取りに行く。画面には伏せ字しか出さない */
  kvs.push(html`<button class="kv idrow" data-act="copy-pw"><span>パスワード</span><span class="idval">••••••<i>コピー</i></span></button>`);
  if (c.resultAt && ['offer', 'joined', 'failed'].includes(st)) kvs.push(html`<div class="kv"><span>結果日</span><span>${fdate(c.resultAt)}</span></div>`);
  parts.push(section('key', 'var(--n-8)', 'ログイン', kvs));

  /* よく押すものは、まとまりの外に大きなボタンで置く */
  /* 「次とまとめて結果が出る」段階は、結果待ちを通らずに次の段階へ進む */
  if (st === 'todo') {
    const [act, text] = Domain.isLinked(c, c.stage) ? ['advance', '提出して' + Domain.nextStage(c) + 'へ'] : ['done', '完了にして結果待ちへ'];
    /* 押すと矢印のしずくが本体に溶け込んでから進む（main.js の onClick が少し待つ）。1画面に1つだけ */
    parts.push(html`<div class="primary"><button class="big actbtn" style="background:var(--blue);color:#fff;margin:0" data-act="${act}"><span class="ab-l">${text}</span><span class="ab-drop" data-glass-drop aria-hidden="true">${ARROW}</span></button></div>`);
  }

  /* たまにしか使わない操作は、文字だけの行にまとめる。段階を1つ戻すのは、押した直後の「取り消す」か、選考ルートのタブで */
  const more = [];
  /* 締切経過で自動送りになっている行は、保存上はまだ対応中なので出さない */
  if (c.status !== 'todo') more.push(rowBtn('reopen', '対応中に戻す', 'blue'));
  if (st === 'waiting') more.push(rowBtn('join', '参加決定にする', 'blue'));
  if (c.dueAt && st === 'todo') {
    more.push(html`<a class="irow blue" target="_blank" rel="noopener noreferrer" href="${safeUrl(gcalUrl(c.name + ' ' + c.stage + ' 締切', c.dueAt, c.url, !c.dueHasTime))}">Googleカレンダーに追加</a>`);
  }
  if (st === 'todo' || st === 'waiting') more.push(rowBtn('skip', '見送りにする', 'red'));
  if (more.length) parts.push(section('more', 'var(--n-7)', 'そのほか', more));
  return parts;
}

function infoTopHtml(c, now, nowDate, st, evs) {
  return join(infoTopParts(c, now, nowDate, st, evs));
}

/* Chrome で開くかどうかは鍵に入れない。入れると切り替えのたびに設定欄ごと作り直され、スイッチのつまみが滑らずに飛ぶ。
   input の checked は押した時点で正しく、マイページのリンクは上半分の差し替えで直る */
function settingsKeyOf(c) {
  return c.id + '\n' + (c.kind || '') + '\n' + c.name + '\n' + (c.url || '') + '\n' + (c.loginId || '') + '\n' + (c.industry || '') + '\n' + manualValue(c);
}

/* 業種はプルダウンから選ぶ。スマホでは文字の欄に付けた候補がプルダウンにならず、キーボードの上にしか出ないため。
   候補に無い名前は「自分で入力」で入れられるようにしておく */
const IND_OWN = '__own';
function industryField(c, names, row) {
  const cur = c.industry || '';
  const custom = !!cur && !names.includes(cur);
  return html`${selectBox({ id: 'indSel', opts: industryOptionsHtml(cur), label: cur || '未設定', name: '業種', change: 'industry-pick', nokeep: true })}<div id="indOwn" style="display:none;margin-top:8px">${row('indVal', custom ? cur : '', 'set-industry', '保存', '例：NTT系')}</div>`;
}

/* 登録し直すときだけ触る欄。普段は畳んでおく（開閉は端末に覚える） */
function settingsHtml(c) {
  const isCo = c.kind !== 'mgmt';
  const names = industryChoices();
  const row = (id, value, act, label, placeholder) => html`<div style="display:flex;gap:8px"><input class="f" style="flex:1 1 0;min-width:0;margin:0" id="${id}" value="${value}" placeholder="${placeholder || ''}"><button class="gh" style="padding:0 14px;color:var(--text)" data-act="${act}">${label}</button></div>`;
  /* 中身は概要と同じ「探す」の形のまとまり。押すものは青い文字の行、消すものは赤い文字の行にする */
  const mypage = section('key', 'var(--n-8)', 'マイページの登録', html`<div class="ig-body"><input class="f" id="coUrl" placeholder="https://…（マイページのURL）" value="${c.url}" style="margin:0"><input class="f" id="coId" placeholder="ログインID" value="${c.loginId}"></div>${rowBtn('set-info', 'マイページを保存する', 'blue')}<div class="ig-body"><div style="display:flex;gap:8px"><input class="f" style="flex:1 1 0;min-width:0;margin:0" id="coPw" type="password" autocomplete="new-password" placeholder="パスワード（変えるときだけ入力）"><button class="gh" style="padding:0 14px;color:var(--text)" data-act="set-pw">保存</button></div></div><label class="ig-row ichk"><span>マイページを Chrome で開く</span><input type="checkbox" class="sw" id="chromeSw" data-change="chrome"${ui.openInChrome ? html` checked` : ''}></label>`);
  const company = isCo && html`${section('tag', 'var(--wait)', '業種', html`<div class="ig-body">${industryField(c, names, row)}</div>`)}${section('pencil', 'var(--blue)', '会社名', html`<div class="ig-body">${row('renName', c.name, 'rename', '変更')}</div>`)}${section('split', 'var(--indigo)', '同じマイページで別の選考を追加', html`<div class="ig-body">${row('splitName', '', 'split', '追加', '例：' + Domain.shortName(c.name) + '（業務企画職）')}</div>`)}`;
  const logoSec = section('photo', '#FF375F', 'ロゴ', html`<div class="ig-body">${row('logoUrl', manualValue(c), 'logo-set', '適用', '画像URLを貼って上書き')}</div>${rowBtn('logo-get', '自動で取り直す', 'blue')}<label class="irow blue">画像ファイルから選ぶ<input type="file" accept="image/*" style="display:none" data-change="logo-file"></label>`);
  const del = section('trash', 'var(--hot)', 'この会社を削除', html`${rowBtn('delete-company', '削除する', 'red')}`);
  return html`<details class="setwrap acc" id="setwrap"${ui.setOpen ? html` open` : ''}><summary>この会社の設定</summary>${mypage}${company}${logoSec}${del}</details>`;
}

/* 予定の種別は候補から選び、無ければ「自分で入力…」で名前を付ける（入れた名前は次から候補に出る） */
const KIND_OWN = '__own';

function eventsTabParts(c, now, rawEvs) {
  const evs = (rawEvs || store.eventsOf(c.id)).slice().sort(byStart);
  /* 登録済みの予定。1件を1行にし、左に残り日数、右に削除 */
  const list = evs.length ? evs.map((ev) => {
    const r = rem(ev.startAt, now), live = evOngoing(ev, now);
    const span = spanText(ev);
    return html`<div class="ig-row"><span class="evd" style="font-size:${r ? '26px' : '13px'};color:${r ? (r.days <= 2 ? 'var(--hot)' : 'var(--text)') : (live ? 'var(--go)' : 'var(--dim)')}">${r ? (r.days === 0 ? '今日' : r.days) : (live ? '開催中' : '—')}</span><div class="evb"><div class="evk">${ev.kind}${span && html`<span>${span}</span>`}</div><div class="sub">${evWhen(ev)}${ev.place ? ' ' + ev.place : ''}${ev.link === 'due' ? (c.status === 'joined' ? '　実施日とつながっています。' : '　締切とつながっています。') : ''}</div></div><button class="evx" data-act="delete-event" data-v="${ev.id}" aria-label="予定を削除">×</button></div>`;
  }) : html`<div class="ig-body inote">予定はまだありません。</div>`;
  /* 追加の欄。終日・連日は手本（iPhone の設定）と同じ切り替えスイッチにする */
  const add = html`<div class="ig-body">${selectBox({ id: 'evKind', opts: eventKindOptionsHtml(), label: eventKindPalette()[0] || '', name: '種別', change: 'evkind-pick' })}<div id="evKindOwnWrap" style="display:none"><input class="f" id="evKindOwn" placeholder="例：リクルーター面談"></div></div><label class="ig-row ichk"><span>終日（時刻を使わない）</span><input type="checkbox" class="sw" id="evAll" data-change="allday"></label><div class="ig-body"><div class="ilab" id="evAtLab">開始日時</div>${dtField('evAt', '', '10:00', false, { quick: 'event' })}<div class="ilab" id="evEndLab" style="margin-top:14px">終了日時（任意）</div>${dtField('evEnd', '', '17:00', false, { quick: 'end:evAt', optional: true })}</div><label class="ig-row ichk" id="evDailyWrap"><span>毎日この時間帯（連日）</span><input type="checkbox" class="sw" id="evDaily"></label><div class="ig-body"><input class="f" id="evPlace" placeholder="場所・オンラインURL" style="margin:0"></div>${rowBtn('add-event', '予定を追加する', 'blue strong')}`;
  return [section('day', 'var(--go)', '予定', list), section('plus', 'var(--blue)', '予定を追加', add)];
}

function eventsTab(c, now, rawEvs) {
  const [listSec, addSec] = eventsTabParts(c, now, rawEvs);
  return html`${listSec}${addSec}`;
}

function routeTabParts(c) {
  const rt = Domain.routeOf(c), cur = Domain.position(c);
  /* ⊖ で削除、段階名を押すと現在地、≡ をつかんで並べ替え（左右のスワイプでも削除）。ボタンは行ごとに2つだけにする */
  const row = (s, i) => html`<div class="rrow${cur === s ? ' cur' : ''}" data-i="${i}"><button class="rminus" data-act="route-rm" data-v="${i}" aria-label="${s}を削除"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9.2"/><path d="M7.5 12h9" stroke-linecap="round"/></svg></button><button class="rname" data-act="route-cur" data-v="${i}">${s}${cur === s && html`<span class="rcur">現在</span>`}</button><span class="rgrip" aria-label="${s}を並べ替え"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 8h14M5 12h14M5 16h14"/></svg></span></div>`;
  /* 段階 i と i+1 の境目。つなぐと、2つの結果が1回で出る扱いになる */
  const joint = (i) => {
    const on = Domain.isLinked(c, rt[i]), verb = on ? '切る' : 'つなぐ';
    return html`<div class="rjoint${on ? ' on' : ''}"><button class="gh" data-act="route-link" data-v="${i}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${rt[i]}と${rt[i + 1]}を${verb}">${verb}</button></div>`;
  };
  /* つながった段階は1つの枠に入れ、枠の上に「ES＋テスト（結果は1回）」と出す */
  let start = 0;
  const gates = Domain.gatesOf(c).map((g, gi, all) => {
    const s0 = start;
    start += g.length;
    const body = g.map((s, k) => html`${k > 0 && joint(s0 + k - 1)}${row(s, s0 + k)}`);
    const box = g.length > 1
      ? html`<div class="rlab">${g.join('＋')}（結果は1回）</div><div class="rgate linked">${body}</div>`
      : html`<div class="rgate">${body}</div>`;
    return html`${box}${gi < all.length - 1 && joint(start - 1)}`;
  });
  const add = html`<div class="ig-body"><div class="ilab">よくある段階から選ぶ</div><div style="display:flex;gap:8px">${selectBox({ id: 'addStage', opts: stageOptionsHtml(), label: stagePalette()[0] || '', name: '段階', style: 'flex:1 1 0;min-width:0' })}<button class="gh" style="padding:0 18px;color:var(--text)" data-act="route-add">追加</button></div><div class="ilab" style="margin-top:14px">自分で名前を付けて追加</div><div style="display:flex;gap:8px"><input class="f" style="flex:1 1 0;min-width:0;margin:0" id="newStage" placeholder="例：リクルーター面談" data-enter="route-custom"><button class="gh" style="padding:0 18px;color:var(--text)" data-act="route-custom">追加</button></div></div>`;
  return [
    html`${section('flag', 'var(--go)', '進み具合', html`<div class="ig-body">${railHtml(c)}</div>`)}${section('list', 'var(--blue)', '選考ルート', html`<div class="ig-body"><div class="rlist">${gates}</div></div>`)}`,
    html`${historyHtml(c)}${section('plus', 'var(--n-7)', '段階を追加', add)}`
  ];
}

function routeTab(c) {
  const [top, tail] = routeTabParts(c);
  return html`${top}${tail}`;
}

function tabParts(c, now, nowDate, st, evs, skipSettings) {
  if (ui.tab === 'events') return { pane: eventsTab(c, now, evs), top: null, setKey: '' };
  if (ui.tab === 'route') return { pane: routeTab(c), top: null, setKey: '' };
  const top = infoTopHtml(c, now, nowDate, st, evs);
  const setKey = settingsKeyOf(c);
  if (skipSettings) return { pane: null, top, setKey };
  const setH = settingsHtml(c);
  return { pane: html`${top}${setH}`, top, setKey };
}

/* 本選考への引き継ぎは、区分ごとに1回押すだけなので、概要のボタンの列には並べず、上のタブの右端に小さく置く */
function carryHtml(c) {
  if (Domain.termOf(c.term) === '本選考' || c.kind === 'mgmt') return '';
  return store.hasMainCompany(c.name)
    ? html`<span class="carry done">本選考あり</span>`
    : html`<button class="carry" data-act="carry" aria-label="本選考に引き継ぐ">本選考へ ›</button>`;
}

function headInnerHtml(c, st, evCount) {
  const col = st === 'waiting' ? 'var(--wait)' : (st === 'offer' || st === 'joined') ? 'var(--go)' : 'var(--muted)';
  const tabs = [['info', '概要'], ['events', '予定 ' + evCount], ['route', '選考ルート']];
  return html`<div class="grab"></div><button class="sideclose" data-act="close-detail" aria-label="閉じる"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button><div style="display:flex;align-items:center;gap:12px">${logo(c, 56)}<div><div style="font-size:19px;font-weight:700;letter-spacing:-.01em">${c.name}</div><div style="font-family:var(--mono);font-size:11px;color:${col};margin-top:3px">${Domain.position(c)} ${LABEL[st]}</div></div></div><div class="tabs"><span class="tabseg">${tabs.map(([k, lab]) => html`<button data-act="tab" data-v="${k}" class="${ui.tab === k ? 'on' : ''}">${lab}</button>`)}</span>${carryHtml(c)}</div>`;
}

function fullParts(c, canKeepSet, prevSetKey) {
  const now = Date.now();
  const nowDate = new Date(now);
  const st = Domain.viewStatus(c, nowDate);
  const evs = store.eventsOf(c.id);
  const head = headInnerHtml(c, st, evs.length);
  const skipSet = !!(canKeepSet && ui.tab === 'info' && prevSetKey === settingsKeyOf(c));
  const tp = tabParts(c, now, nowDate, st, evs, skipSet);
  return {
    head,
    pane: tp.pane,
    top: tp.top,
    setKey: tp.setKey,
    skipSet,
    full: tp.pane ? html`<div class="card-head">${head}</div><div class="tab-pane">${tp.pane}</div>` : null
  };
}

/* 中身は .dbody にだけ書く。カードそのものに書くと、ガラス（js/ui/glass.js）が先頭に置いた canvas まで消えて、
   2社目から板が透明になるため。.dbody は display:contents なので並びは同じ */
function detailBody(card) {
  let b = card.querySelector(':scope > .dbody');
  if (!b) {
    b = document.createElement('div');
    b.className = 'dbody';
    card.appendChild(b);
  }
  return b;
}

export function sideEmpty() {
  const el = document.getElementById('side');
  if (!el) return;
  el.dataset.id = '';
  /* もう出ているなら触らない。作り直すと、一覧のタブを切り替えるたびに案内まで薄く出直す */
  if (el.querySelector('#sideEmpty')) return;
  setHtml(el, html`<div id="sideEmpty"><div style="font-size:22px;font-weight:700;letter-spacing:.2em;color:rgba(255,255,255,.14)">就活</div><div>左の一覧から会社を選ぶと<br>ここに詳細が出ます。</div></div>`);
}

/* 同じ会社を描き直すときは、前と同じ HTML なら触らない（保存完了の応答で2回描き直さない）。
   変わった部分も .tab-pane 自体は残して中身だけ差し替える。要素を作り直して scrollTop を書き戻すと強制リフローになるため。
   見出しとタブの中身の動きも止める。保存のたびに流れ直すと、画面が跳ねて見えるので */
let detailChunkRaf = 0;
let detailChunkTimer = 0;
function cancelDetailChunk() {
  if (detailChunkRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(detailChunkRaf);
  clearTimeout(detailChunkTimer);
  detailChunkRaf = 0;
  detailChunkTimer = 0;
}

function paintInto(card, c, force) {
  cancelDetailChunk();
  const same = card.dataset.id === c.id;
  const head = same ? card.querySelector('.card-head') : null;
  const pane = same ? card.querySelector('.tab-pane') : null;
  const oldSet = (same && pane && ui.tab === 'info' && !force) ? pane.querySelector('#setwrap') : null;
  const parts = fullParts(c, !!oldSet, card._setKey);
  if (same && head && pane) {
    if (head.style.animation !== 'none') head.style.animation = 'none';
    if (pane.style.animation !== 'none') pane.style.animation = 'none';
    const headSame = !force && card._headHtml === parts.head.s;
    /* 概要タブで会社の設定欄（#setwrap）の中身が変わっていないときは、90要素ある設定欄の組み立て直しと再解釈を省き、
       既存の #setwrap 要素をそのまま温存して上半分だけを差し替える */
    if (parts.skipSet && oldSet) {
      const topSame = !force && card._infoTopHtml === parts.top.s;
      if (headSame && topSame) return;
      oldSet.remove();
      const snap = snapFields(card);
      if (!headSame) {
        keepLogos(head, () => setHtml(head, parts.head));
        card._headHtml = parts.head.s;
      }
      if (!topSame) {
        setHtml(pane, parts.top);
        card._infoTopHtml = parts.top.s;
        /* 中身の全体はもう前と違うので、次の比べで「同じ」と取り違えないよう控えを捨てる */
        card._paneHtml = '';
      }
      pane.appendChild(oldSet);
      restoreFields(card, snap);
      return;
    }
    const paneSame = !force && card._paneHtml === parts.pane.s;
    if (headSame && paneSame) return;
    const snap = snapFields(card);
    if (!headSame) {
      keepLogos(head, () => setHtml(head, parts.head));
      card._headHtml = parts.head.s;
    }
    if (!paneSame) {
      setHtml(pane, parts.pane);
      card._paneHtml = parts.pane.s;
      card._infoTopHtml = parts.top ? parts.top.s : '';
      card._setKey = parts.setKey;
      bindReorder(pane.querySelector('.rlist'), { onMove: moveStage, onRemove: removeStageAt });
    }
    restoreFields(card, snap);
    const kindSel = card.querySelector('#evKind'), kindBox = card.querySelector('#evKindOwnWrap');
    if (kindSel && kindBox && kindSel.value === KIND_OWN) kindBox.style.display = 'block';
    return;
  }
  keepLogos(card, () => setHtml(detailBody(card), parts.full));
  card._headHtml = parts.head.s;
  card._paneHtml = parts.pane.s;
  card._infoTopHtml = parts.top ? parts.top.s : '';
  card._setKey = parts.setKey;
  bindReorder(card.querySelector('.rlist'), { onMove: moveStage, onRemove: removeStageAt });
  card.dataset.id = c.id;
  /* 描き直しても「自分で入力…」を選んだままなら、名前の欄も開いたままにする */
  const kindSel = card.querySelector('#evKind'), kindBox = card.querySelector('#evKindOwnWrap');
  if (kindSel && kindBox && kindSel.value === KIND_OWN) kindBox.style.display = 'block';
}

export function renderDetail(force) {
  const c = current();
  if (!c) {
    cancelDetailChunk();
    ui.openId = null;
    if (isWide()) sideEmpty(); else closeSheet();
    return;
  }
  if (isWide()) {
    const side = document.getElementById('side');
    let card = side.querySelector('.card');
    if (!card) {
      setHtml(side, html`<div class="card"><div class="dbody"></div></div>`);
      card = side.querySelector('.card');
    }
    side.dataset.id = c.id;
    paintInto(card, c, force);
    return;
  }
  const card = document.querySelector('#sheet .sheet .card');
  if (card && card.classList.contains('detail')) { paintInto(card, c, force); return; }
  cancelDetailChunk();
  const sheetBox = document.getElementById('sheet');
  const canStage = ui.tab === 'info' && sheetBox && typeof sheetBox.animate === 'function' && typeof requestAnimationFrame === 'function';
  if (!canStage) {
    const parts = fullParts(c, false, '');
    showSheet(html`<div class="sheet"><div class="card detail" data-id="${c.id}"><div class="dbody">${parts.full}</div></div></div>`);
    const openedCard = document.querySelector('#sheet .sheet .card.detail');
    if (openedCard) {
      openedCard._headHtml = parts.head.s;
      openedCard._paneHtml = parts.pane.s;
      openedCard._infoTopHtml = parts.top ? parts.top.s : '';
      openedCard._setKey = parts.setKey;
    }
    return;
  }
  /* スマホで詳細シートを新規に開く1コマ目は、見出しと先頭の主カードだけ配置して初回レイアウトを軽くする。
     シートは2コマ目から下から上がり始めるため、中段と下段・設定欄を続く2コマへ分けて差し込んでも見え方は変わらない */
  const now = Date.now();
  const nowDate = new Date(now);
  const st = Domain.viewStatus(c, nowDate);
  const evs = store.eventsOf(c.id);
  const head = headInnerHtml(c, st, evs.length);
  const topList = infoTopParts(c, now, nowDate, st, evs);
  const firstPart = topList[0] || '';
  const midParts = topList.slice(1, 3);
  const tailParts = topList.slice(3);
  const setKey = settingsKeyOf(c);
  showSheet(html`<div class="sheet"><div class="card detail" data-id="${c.id}"><div class="dbody"><div class="card-head">${head}</div><div class="tab-pane">${firstPart}</div></div></div></div>`);
  const openedCard = document.querySelector('#sheet .sheet .card.detail');
  if (!openedCard) return;
  openedCard._headHtml = head.s;
  openedCard._paneHtml = '';
  openedCard._infoTopHtml = '';
  openedCard._setKey = '';
  const id = c.id;
  const alive = () => openedCard.isConnected && !openedCard.closest('.sheet.out') && ui.openId === id && ui.tab === 'info';
  const appendPart = (pane, h) => {
    const box = document.createElement('div');
    setHtml(box, h);
    while (box.firstChild) pane.appendChild(box.firstChild);
  };
  const nextFrame = (fn) => {
    detailChunkRaf = requestAnimationFrame(() => {
      detailChunkRaf = 0;
      detailChunkTimer = setTimeout(() => { detailChunkTimer = 0; fn(); }, 0);
    });
  };
  nextFrame(() => {
    if (!alive()) return;
    const pane = openedCard.querySelector('.tab-pane');
    if (!pane) return;
    if (midParts.length) appendPart(pane, join(midParts));
    nextFrame(() => {
      if (!alive()) return;
      const setH = settingsHtml(c);
      appendPart(pane, html`${join(tailParts)}${setH}`);
      const topFull = join(topList);
      openedCard._infoTopHtml = topFull.s;
      openedCard._paneHtml = topFull.s + setH.s;
      openedCard._setKey = setKey;
    });
  });
}

/* 詳細を開く。同じ会社を開き直したときも、開いたときの動きは見せる */
export function openDetail(id) {
  const card = isWide() ? document.querySelector('#side .card') : null;
  /* 右に出ている会社をもう一度押したときは、概要のタブへ戻すだけにする。組み立て直すと、同じ中身が丸ごと出直して見える */
  if (card && ui.openId === id && card.dataset.id === id) { detailActions.tab({ dataset: { v: 'info' } }); return; }
  ui.openId = id;
  ui.tab = 'info';
  if (card) card.dataset.id = '';
  renderDetail();
}

export function closeDetail() {
  cancelDetailChunk();
  if (isWide()) { ui.openId = null; sideEmpty(); rerenderAll(false); } else closeSheet();
}

/* 詳細が今、画面に出ているか（スマホでは、ほかのシートが出ていることもある） */
export function detailShown() {
  if (!ui.openId) return false;
  if (isWide()) return true;
  return !!document.querySelector('#sheet .card.detail');
}

// ============================================================
// 操作
// ============================================================

function root() { return isWide() ? document.getElementById('side') : document.querySelector('#sheet .card.detail'); }
function field(id) { const r = root(); return r ? r.querySelector('#' + id) : null; }
function val(id) { const el = field(id); return el ? el.value.trim() : ''; }

/* 状態を変える操作。できない操作ならここで理由を出す。
   確認を挟む操作は、確認を出す前の会社（id）を渡す。確認の間に別の会社を開いていたら、その会社にかけないため */
function act(op, args, label, id = ui.openId) {
  if (!id) return;
  try {
    store.mutate(id, op, args || {});
    if (label) toast(label, true);
  } catch (e) {
    toast(e.message);
  }
}

/* 「取り消す」を出す間。この間は送らずに待たせ、取り消されたら送らずに捨てる */
let UNDO_MS = 5000;
/* テストで待ち時間を縮めるため */
export function setUndoWait(ms) { UNDO_MS = ms; }

/* 完了・通過・落選・見送りなど、状態が大きく変わる操作。押し間違いは直後の「取り消す」で直す */
function actUndo(op, label, id = ui.openId) {
  if (!id) return;
  let item;
  try {
    item = store.mutate(id, op, {}, { delay: UNDO_MS, alone: true, durable: true });
  } catch (e) {
    toast(e.message);
    return;
  }
  toastUndo(label, () => {
    if (store.cancel(id, item)) toast('取り消しました。', true);
    else toast('もう保存していたので、取り消せませんでした。選考ルートのタブで段階を直せます。');
  }, Math.max(UNDO_MS, 2500));
}

async function runBusy(action, args, okMsg) {
  busy(true);
  try {
    const r = await store.run(action, args);
    if (okMsg) toast(okMsg, true);
    return r;
  } catch (e) {
    toast('保存できませんでした：' + e.message);
    return null;
  } finally {
    busy(false);
  }
}

function saveRoute(route, stage, label) {
  try {
    /* 続けて並べ替えることが多いので、400ms 待ってまとめて送る */
    store.mutate(ui.openId, 'setRoute', { route, stage: stage || '' }, { delay: 400 });
    if (label) toast(label, true);
  } catch (e) {
    toast(e.message);
  }
}

function toggleAllDay(on) {
  const r = root();
  if (!r) return;
  ['evAt', 'evEnd'].forEach((id) => { const w = r.querySelector('#' + id + 'Wrap'); if (w) w.className = on ? 'dtf no-time' : 'dtf'; });
  const dw = r.querySelector('#evDailyWrap');
  if (dw) dw.style.display = on ? 'none' : 'flex';
  if (on) { const d = r.querySelector('#evDaily'); if (d) d.checked = false; }
  const a = r.querySelector('#evAtLab'), b = r.querySelector('#evEndLab');
  if (a) a.textContent = on ? '開始日' : '開始日時';
  if (b) b.textContent = on ? '終了日（任意）' : '終了日時（任意）';
}

async function addEvent() {
  const r = root();
  const all = !!(r.querySelector('#evAll') || {}).checked;
  let at = dtValue('evAt', r);
  let end = dtValue('evEnd', r);
  if (all) { at = at && at.slice(0, 10) + 'T00:00'; end = end && end.slice(0, 10) + 'T00:00'; }
  if (!at) { toast(all ? '開始日を入れてください。' : '開始日時を入れてください。'); return; }
  const own = val('evKind') === KIND_OWN;
  const kind = own ? val('evKindOwn') : val('evKind');
  if (!kind) { toast('種別の名前を入れてください。'); return; }
  const endMs = end ? Domain.parseWall(end) : null, startMs = Domain.parseWall(at);
  if (end && endMs != null && (all ? endMs < startMs : endMs <= startMs)) {
    toast(all ? '終了日は開始日より後にしてください。' : '終了は開始より後にしてください。');
    return;
  }
  const id = ui.openId;
  const fields = {
    companyId: id, kind, startAt: at, endAt: all && end === at ? '' : end,
    allDay: all, daily: !all && !!(r.querySelector('#evDaily') || {}).checked, place: val('evPlace')
  };
  let plan;
  try { plan = Domain.linkOnAdd(current(), Domain.createEvent('check', id, fields), store.eventsOf(id), {}); } catch (e) { toast(e.message); return; }
  /* 今の段階の締切がもう別の日時で入っているときは、勝手に上書きせず聞く */
  if (plan.conflict) {
    const c = current();
    /* Esc や外側で閉じただけのときは、足すのをやめる（「予定だけ足す」と同じにしない） */
    const ans = await ask({ message: '今の締切（' + fdate(c.dueAt) + (c.dueHasTime ? ' ' + ftime(c.dueAt) : '') + '）も、この予定の日時に変えますか？\n「予定だけ足す」なら、締切はそのままで予定だけを足します。', ok: '締切も変える', cancel: '予定だけ足す', dismiss: null });
    if (ans === null || ui.openId !== id) return;
    fields.replaceDue = ans;
  }
  const linked = plan.event.link === 'due' || fields.replaceDue;
  /* 参加決定のインターンでつながるのは、締切ではなく実施日 */
  const into = current() && current().status === 'joined' ? '実施日' : '締切';
  const msg = linked ? '予定を追加して、' + into + 'にも入れました。' : fields.daily && fields.endAt ? '連日の予定を追加しました。' : '予定を追加しました。';
  const res = await runBusy('addEvent', fields, msg);
  if (!res) return;
  if (own) rememberEventKind(kind);
  /* 描き直しは書きかけを残すので、追加できた分は先に空にしておく */
  ['evAtD', 'evEndD', 'evPlace', 'evKindOwn'].forEach((id) => { const el = r.querySelector('#' + id); if (el) el.value = ''; });
  ['evAll', 'evDaily'].forEach((id) => { const el = r.querySelector('#' + id); if (el) el.checked = false; });
  /* 種別は最初の候補に戻し、「自分で入力…」の欄を閉じる */
  const kindSel = r.querySelector('#evKind');
  if (kindSel && kindSel.options.length) kindSel.value = kindSel.options[0].value;
  const kindBox = r.querySelector('#evKindOwnWrap');
  if (kindBox) kindBox.style.display = 'none';
  /* 描き直しは変わった所しか書き換えないので、日付のボタンや終日の見た目は、ここで空の欄に合わせる */
  toggleAllDay(false);
  syncDts(r);
  syncSelects(r);
  renderDetail();
}

export const detailActions = {
  'close-detail': () => closeDetail(),
  tab: (el) => {
    /* 今のタブをもう一度押しても、中身は同じなので作り直さない（後から足している途中なら、そのまま続ける） */
    if (ui.tab === el.dataset.v && root() && root().querySelector('.tab-pane')) return;
    cancelDetailChunk();
    ui.tab = el.dataset.v;
    const r = root();
    if (!r) return;
    const pane = r.querySelector('.tab-pane');
    const c = current();
    /* DOM を書き換える前にスクロール位置を戻す。setHtml の直後に scrollTop を触ると強制リフローになるため */
    if (pane && pane.scrollTop) pane.scrollTop = 0;
    /* タブのボタンだけを付け直す（同じ列の「本選考へ ›」の見た目は変えない） */
    r.querySelectorAll('.tabs [data-act="tab"]').forEach((b) => { b.classList.toggle('on', b.dataset.v === ui.tab); });
    if (pane && c) {
      const now = Date.now();
      const nowDate = new Date(now);
      const st = Domain.viewStatus(c, nowDate);
      const evs = store.eventsOf(c.id);
      const card = r.classList.contains('card') ? r : r.querySelector('.card');
      const canStageTab = typeof pane.animate === 'function' && typeof requestAnimationFrame === 'function';
      if (canStageTab && (ui.tab === 'route' || ui.tab === 'events')) {
        /* タブ切替の1コマ目は上側セクションだけを描き、画面下側の追加フォーム・履歴は次コマへ分けて初回レイアウトを軽くする */
        const tabName = ui.tab;
        const [topH, tailH] = tabName === 'route' ? routeTabParts(c) : eventsTabParts(c, now, evs);
        setHtml(pane, topH);
        if (card) {
          card._headHtml = card._headHtml
            ? card._headHtml.replace(/(data-act="tab" data-v="([^"]+)" class=")[^"]*"/g, (_, pre, v) => pre + (v === tabName ? 'on' : '') + '"')
            : headInnerHtml(c, st, evs.length).s;
          card._paneHtml = '';
          card._infoTopHtml = '';
          card._setKey = '';
        }
        if (tabName === 'route') bindReorder(pane.querySelector('.rlist'), { onMove: moveStage, onRemove: removeStageAt });
        const id = c.id;
        detailChunkRaf = requestAnimationFrame(() => {
          detailChunkRaf = 0;
          detailChunkTimer = setTimeout(() => {
            detailChunkTimer = 0;
            if (!pane.isConnected || pane.closest('.sheet.out') || ui.openId !== id || ui.tab !== tabName) return;
            const tmp = document.createElement('div');
            setHtml(tmp, tailH);
            while (tmp.firstChild) pane.appendChild(tmp.firstChild);
            if (card) card._paneHtml = topH.s + tailH.s;
          }, 0);
        });
      } else {
        const tp = tabParts(c, now, nowDate, st, evs, false);
        setHtml(pane, tp.pane);
        if (card) {
          /* 見出し HTML の中身は選んだタブの class="on" しか変わらないので、見出し全体を組み直さずに控えだけ合わせる */
          card._headHtml = card._headHtml
            ? card._headHtml.replace(/(data-act="tab" data-v="([^"]+)" class=")[^"]*"/g, (_, pre, v) => pre + (v === ui.tab ? 'on' : '') + '"')
            : headInnerHtml(c, st, evs.length).s;
          card._paneHtml = tp.pane.s;
          card._infoTopHtml = tp.top ? tp.top.s : '';
          card._setKey = tp.setKey;
        }
        bindReorder(pane.querySelector('.rlist'), { onMove: moveStage, onRemove: removeStageAt });
      }
      /* 中身が横から入る動きを流し直す。swap と swap-b を交互に付ける（app.css） */
      /* 保存で描き直したときに付けた「動かさない」（animation:none）は外す。残っているとタブの動きも止まる */
      pane.style.animation = '';
      const next = pane.classList.contains('swap') ? 'swap-b' : 'swap';
      pane.classList.remove('swap', 'swap-b');
      pane.classList.add(next);
    }
  },

  done: () => actUndo('done', '結果待ちに移しました。'),
  advance: () => {
    const c = current();
    const next = c && Domain.nextStage(c);
    actUndo('advance', next ? next + ' に進みました。' : '次へ進みました。');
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
    copyText(call('getPassword', { id }, { retry: 1, hedge: true }).then((r) => {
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

  'add-event': () => addEvent(),
  'set-day': async (el) => {
    const ev = store.events().find((e) => e.id === el.dataset.v);
    const r = root();
    if (!ev || !r) return;
    let at, end;
    try { at = dtValue('dayAt', r); end = dtValue('dayEnd', r); } catch (e) { toast(e.message); return; }
    if (ev.allDay) { at = at && at.slice(0, 10) + 'T00:00'; end = end && end.slice(0, 10) + 'T00:00'; }
    if (!at) { toast(ev.allDay ? '開始日を入れてください。' : '開始日時を入れてください。'); return; }
    const endMs = end ? Domain.parseWall(end) : null, startMs = Domain.parseWall(at);
    if (end && endMs != null && (ev.allDay ? endMs < startMs : endMs <= startMs)) {
      toast(ev.allDay ? '終了日は開始日より後にしてください。' : '終了は開始より後にしてください。');
      return;
    }
    const res = await runBusy('moveEvent', { id: ev.id, startAt: at, endAt: ev.allDay && end === at ? '' : end, allDay: ev.allDay }, '実施日を保存しました。');
    if (res) renderDetail();
  },
  'delete-event': async (el) => {
    const ev = store.events().find((e) => e.id === el.dataset.v);
    const c = current();
    const linked = ev && ev.link === 'due' && c && c.status === 'todo';
    /* 端末内保存では、カレンダーに予定を入れていない */
    const gone = (linked ? 'つながっている締切も未定になります。' : '') + (isLocal() ? '元には戻せません。' : 'カレンダーからも消えます。');
    if (!(await ask({ title: 'この予定を削除しますか？', message: gone, ok: '削除', tone: 'red' }))) return;
    const r = await runBusy('deleteEvent', { id: el.dataset.v }, '予定を削除しました。');
    if (r) renderDetail();
  },

  'route-cur': (el) => {
    /* 行を左右にスワイプしたあとに来る click では、現在地を変えない */
    const r = el.closest && el.closest('.rrow');
    if (r && r.dataset.swiped) return;
    const c = current();
    const rt = Domain.routeOf(c), s = rt[+el.dataset.v];
    if (Domain.position(c) === s) return;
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
  'route-rm': (el) => removeStageAt(+el.dataset.v),
  'route-link': (el) => {
    const c = current();
    const rt = Domain.routeOf(c), name = rt[+el.dataset.v], next = rt[+el.dataset.v + 1];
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
    if (url == null) toast('今は混んでいて探せませんでした。1分ほど待ってから試してください。');
    else toast(url === 'none' ? 'ロゴが見つかりませんでした。' : 'ロゴを取り直しました。', url !== 'none');
  }
};

/* 段階を i 番目から to 番目へ動かす。≡をつかんで並べ替えたとき */
export function moveStage(from, to) {
  const rt = Domain.routeOf(current());
  if (from < 0 || from >= rt.length || to < 0 || to >= rt.length || from === to) return;
  const [s] = rt.splice(from, 1);
  rt.splice(to, 0, s);
  saveRoute(rt, '', s + ' を動かしました。');
}

/* 今の段階も消せる。そのときは、どこが現在地になるかを先に見せて確かめる。⊖ と左右のスワイプから */
async function removeStageAt(i) {
  const id = ui.openId;
  const c = current();
  const name = Domain.routeOf(c)[i];
  if (!name) return;
  const to = Domain.removalTarget(c, name);
  if (to && !(await ask({ title: '今の段階を消しますか？', message: name + 'を消して、現在地を' + to + 'にします。', ok: '消す', tone: 'red' }))) return;
  /* 待っている間に別の会社へ移っていたら、何もしない */
  if (ui.openId !== id) return;
  act('removeStage', { stage: name }, to ? name + ' を消して、' + to + ' を現在地にしました。' : name + ' を外しました。');
}

/* change で動くもの（チェックボックスとファイル選択） */
export const detailChanges = {
  chrome: (el) => {
    setOpenInChrome(el.checked);
    toast(el.checked ? 'マイページを Chrome で開きます。' : '標準のブラウザで開きます。', true);
    renderDetail();
  },
  allday: (el) => toggleAllDay(el.checked),
  'evkind-pick': (el) => {
    const box = field('evKindOwnWrap');
    if (!box) return;
    box.style.display = el.value === KIND_OWN ? 'block' : 'none';
    if (el.value === KIND_OWN) { const input = field('evKindOwn'); if (input) input.focus(); }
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

/* 設定欄の開閉を覚える */
export function onToggle(e) {
  if (e.target && e.target.id === 'setwrap') setSetOpen(e.target.open);
}

