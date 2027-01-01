/*
 * 詳細の中身の HTML を組み立てる。会社と「今の様子」を受け取って html`` を返すだけで、画面には触らない。
 * どこにいつ入れるかは paint.js が決める。
 */
import { html, join, safeUrl } from '../../html.js';
import { ui, stagePalette, eventKindPalette } from '../../state.js';
import * as store from '../../store.js';
import { logo, manualValue } from '../../logo.js';
import { dtField } from '../fields.js';
import { selectBox } from '../../ui/select.js';
import { section, rowBtn } from '../ig.js';
import { rem, dueRem, since, fdate, ftime, evActive, evOngoing, evWhen, evDays, spanText, byStart, gcalUrl } from '../../format.js';
import { myPageLink } from './mypage.js';

/** 会社の今の様子。1回の描画の間は同じ時刻と同じ予定で組み立てるよう、先にまとめて取っておく */
export function viewOf(c) {
  const now = Date.now();
  const nowDate = new Date(now);
  return { now, nowDate, st: Domain.viewStatus(c, nowDate), evs: store.eventsOf(c.id) };
}

// ============================================================
// 見出しとタブ
// ============================================================

const LABEL = { todo: '対応中', waiting: '結果待ち', offer: '内定', joined: '参加決定', failed: '選考終了', skipped: '見送り' };

/* 本選考への引き継ぎは、区分ごとに1回押すだけなので、概要のボタンの列には並べず、上のタブの右端に小さく置く */
function carryHtml(c) {
  if (Domain.termOf(c.term) === '本選考' || c.kind === 'mgmt') return '';
  return store.hasMainCompany(c.name)
    ? html`<span class="carry done">本選考あり</span>`
    : html`<button class="carry" data-act="carry" aria-label="本選考に引き継ぐ">本選考へ ›</button>`;
}

export function headHtml(c, { st, evs }) {
  const col = st === 'waiting' ? 'var(--wait)' : (st === 'offer' || st === 'joined') ? 'var(--go)' : 'var(--muted)';
  const tabs = [['info', '概要'], ['events', '予定 ' + evs.length], ['route', '選考ルート']];
  return html`<div class="grab"></div><button class="sideclose" data-act="close-detail" aria-label="閉じる"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button><div style="display:flex;align-items:center;gap:12px">${logo(c, 56)}<div><div style="font-size:19px;font-weight:700;letter-spacing:-.01em">${c.name}</div><div style="font-family:var(--mono);font-size:11px;color:${col};margin-top:3px">${Domain.position(c)} ${LABEL[st]}</div></div></div><div class="tabs"><span class="tabseg">${tabs.map(([k, lab]) => html`<button data-act="tab" data-v="${k}" class="${ui.tab === k ? 'on' : ''}">${lab}</button>`)}</span>${carryHtml(c)}</div>`;
}

// ============================================================
// 概要
// ============================================================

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

/** 概要のまとまりを、上から順に並べた配列。先に見える分だけを描けるよう、つなげずに返す */
export function infoParts(c, { now, nowDate, st, evs }) {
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
    /* 押すと矢印のしずくが本体に溶け込んでから進む（app/events.js が少し待つ）。1画面に1つだけ */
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

// ============================================================
// この会社の設定
// ============================================================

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

/* Chrome で開くかどうかは鍵に入れない。入れると切り替えのたびに設定欄ごと作り直され、スイッチのつまみが滑らずに飛ぶ。
   input の checked は押した時点で正しく、マイページのリンクは上半分の差し替えで直る */
export function settingsKeyOf(c) {
  return c.id + '\n' + (c.kind || '') + '\n' + c.name + '\n' + (c.url || '') + '\n' + (c.loginId || '') + '\n' + (c.industry || '') + '\n' + manualValue(c);
}

/* 業種はプルダウンから選ぶ。スマホでは文字の欄に付けた候補がプルダウンにならず、キーボードの上にしか出ないため。
   候補に無い名前は「自分で入力」で入れられるようにしておく */
export const IND_OWN = '__own';
function industryField(c, names, row) {
  const cur = c.industry || '';
  const custom = !!cur && !names.includes(cur);
  return html`${selectBox({ id: 'indSel', opts: industryOptionsHtml(cur), label: cur || '未設定', name: '業種', change: 'industry-pick', nokeep: true })}<div id="indOwn" style="display:none;margin-top:8px">${row('indVal', custom ? cur : '', 'set-industry', '保存', '例：NTT系')}</div>`;
}

/* 登録し直すときだけ触る欄。普段は畳んでおく（開閉は端末に覚える） */
export function settingsHtml(c) {
  const isCo = c.kind !== 'mgmt';
  const names = industryChoices();
  const row = (id, value, act, label, placeholder) => html`<div style="display:flex;gap:8px"><input class="f" style="flex:1 1 0;min-width:0;margin:0" id="${id}" value="${value}" placeholder="${placeholder || ''}"><button class="gh" style="padding:0 14px;color:var(--text)" data-act="${act}">${label}</button></div>`;
  /* 中身は概要と同じ「探す」の形のまとまり。押すものは青い文字の行、消すものは赤い文字の行にする */
  const mypage = section('key', 'var(--n-8)', 'マイページの登録', html`<div class="ig-body"><input class="f" id="coUrl" placeholder="https://…（マイページのURL）" value="${c.url}" style="margin:0"><input class="f" id="coId" placeholder="ログインID" value="${c.loginId}"></div>${rowBtn('set-info', 'マイページを保存する', 'blue')}<div class="ig-body"><div style="display:flex;gap:8px"><input class="f" style="flex:1 1 0;min-width:0;margin:0" id="coPw" type="password" autocomplete="new-password" placeholder="パスワード（変えるときだけ入力）"><button class="gh" style="padding:0 14px;color:var(--text)" data-act="set-pw">保存</button></div></div><label class="ig-row ichk"><span>マイページを Chrome で開く</span><input type="checkbox" class="sw" id="chromeSw" data-change="chrome"${ui.openInChrome ? html` checked` : ''}></label>`);
  const company = isCo && html`${section('list', 'var(--go)', '書類フォルダ', html`<div class="ig-body">${row('coFolder', c.folderUrl, 'set-folder', '保存', 'Google Drive のリンクを貼る')}</div>`)}${section('tag', 'var(--wait)', '業種', html`<div class="ig-body">${industryField(c, names, row)}</div>`)}${section('pencil', 'var(--blue)', '会社名', html`<div class="ig-body">${row('renName', c.name, 'rename', '変更')}</div>`)}${section('split', 'var(--indigo)', '同じマイページで別の選考を追加', html`<div class="ig-body">${row('splitName', '', 'split', '追加', '例：' + Domain.shortName(c.name) + '（業務企画職）')}</div>`)}`;
  const logoSec = section('photo', '#FF375F', 'ロゴ', html`<div class="ig-body">${row('logoUrl', manualValue(c), 'logo-set', '適用', '画像URLを貼って上書き')}</div>${rowBtn('logo-get', '自動で取り直す', 'blue')}<label class="irow blue">画像ファイルから選ぶ<input type="file" accept="image/*" style="display:none" data-change="logo-file"></label>`);
  const del = section('trash', 'var(--hot)', 'この会社を削除', html`${rowBtn('delete-company', '削除する', 'red')}`);
  return html`<details class="setwrap acc" id="setwrap"${ui.setOpen ? html` open` : ''}><summary>この会社の設定</summary>${mypage}${company}${logoSec}${del}</details>`;
}

// ============================================================
// 予定
// ============================================================

/* 予定の種別は候補から選び、無ければ「自分で入力…」で名前を付ける（入れた名前は次から候補に出る） */
export const KIND_OWN = '__own';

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

function eventsTab(c, v) {
  const { now } = v;
  const evs = v.evs.slice().sort(byStart);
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

// ============================================================
// 選考ルート
// ============================================================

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

function routeTab(c) {
  const rt = Domain.routeOf(c), cur = Domain.position(c);
  /* ⊖ で削除、段階名を押すと現在地、≡ をつかんで並べ替え（左右のスワイプでも削除）。ボタンは行ごとに2つだけにする */
  const row = (s, i) => html`<div class="rrow${cur === s ? ' cur' : ''}" data-i="${i}" data-s="${s}"><button class="rminus" data-act="route-rm" data-v="${i}" aria-label="${s}を削除"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9.2"/><path d="M7.5 12h9" stroke-linecap="round"/></svg></button><button class="rname" data-act="route-cur" data-v="${i}">${s}${cur === s && html`<span class="rcur">現在</span>`}</button><span class="rgrip" aria-label="${s}を並べ替え"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 8h14M5 12h14M5 16h14"/></svg></span></div>`;
  /* 段階 i と i+1 の境目。つなぐと、2つの結果が1回で出る扱いになる */
  const joint = (i) => {
    const on = Domain.isLinked(c, rt[i]), verb = on ? '切る' : 'つなぐ';
    return html`<div class="rjoint${on ? ' on' : ''}"><button class="gh" data-act="route-link" data-v="${i}" data-s="${rt[i]}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${rt[i]}と${rt[i + 1]}を${verb}">${verb}</button></div>`;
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

/** 予定と選考ルートのタブの中身を、上半分（すぐ見える所）と下半分に分けて返す */
export function tabHalves(name, c, v) {
  return name === 'route' ? routeTab(c) : eventsTab(c, v);
}

/** 今のタブの中身を丸ごと。概要では、設定欄を残したまま上だけ替えられるよう、上の分（top）と設定欄の鍵も返す */
export function paneParts(c, v) {
  if (ui.tab !== 'info') return { pane: join(tabHalves(ui.tab, c, v)), top: null, setKey: '' };
  const top = join(infoParts(c, v));
  return { pane: html`${top}${settingsHtml(c)}`, top, setKey: settingsKeyOf(c) };
}
