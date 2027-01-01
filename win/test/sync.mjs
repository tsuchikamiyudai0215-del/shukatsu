/*
 * 同期の試し。Windows 版と今のアプリ（Edge）を、手元の同期サーバー（worker/test/server.mjs）をはさんで行き来させる。
 * 本物のサーバーにも、端末にある本物のデータにも触らない（置き場所は一時フォルダ、会社は作り物）。
 *
 *   cd win && cargo build --release
 *   node test/sync.mjs                 全部の組を同時に回す（1分ほど。通知の組は時計の変わり目を待つので、混んでいると2分近くかかる）
 *   node test/sync.mjs 行き来 通信切れ   名前の組だけ
 *
 * 終わるときに、Edge が残した Alt+Tab の白い札を片付ける（tidy.mjs。エクスプローラーが一度再起動する）
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tidy } from './tidy.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const { chromium } = createRequire(import.meta.url)(path.join(ROOT, 'v2/node_modules/playwright'));
const { serve } = await import(pathToFileURL(path.join(ROOT, 'worker/test/server.mjs')).href);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'shukatsu-sync-'));
const PW = 'nagai aikotoba 1234';
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

/* 窓を出さない Windows 版。手順を1行ずつ送る（手順の種類は src/bench/act.rs） */
class Win {
  constructor(t, name) {
    this.dir = path.join(TMP, t.name + '-' + name);
    this.err = '';
    this.p = spawn(path.join(ROOT, 'win/target/release/shukatsu-win.exe'), ['--run', '-'], { env: { ...process.env, SHUKATSU_DATA: this.dir, SHUKATSU_DEV: t.page, WIN_SIZE: '1280x820x1' } });
    this.p.stderr.on('data', (d) => { this.err += d; });
    const wait = this.wait = [];
    readline.createInterface({ input: this.p.stdout }).on('line', (l) => { if (l.startsWith('来ない')) this.err += l; else wait.shift()(l); });
    this.end = new Promise((r) => this.p.on('close', (code) => { this.code = code; r(); }));
    t.after.push(() => this.p.kill());
  }
  async do(...l) { for (const x of l) this.p.stdin.write(x.replace(/\n/g, ' ') + '\n'); }
  async ask(e) {
    this.do('ask=' + e);
    return Promise.race([new Promise((r) => this.wait.push(r)), this.end.then(() => { throw new Error(this.why()); })]);
  }
  /* 時間切れなどで外から止められると、このテストより先に Windows 版が消える。落ちたのと見分けが付くように、終わり方の番号で言い分ける */
  why() { return this.code === 143 || this.code === null ? 'Windows 版が外から止められた（落ちたのではない）' : `Windows 版が落ちた（終わり方 ${this.code}）：${this.err}`; }
  async nap(ms) { this.do('wait=' + ms); await this.ask('1'); }
  click(s) { return this.do('click=' + s); }
  fill(s, t) { return this.do('click=' + s, `js=document.querySelector(${JSON.stringify(s)}).value=''`, 'type=' + t); }
  js(c) { return this.do('js=' + c); }
  async until(e) { this.do('until=' + e); await this.ask('1'); }
  /* 前に聞いてから出た通知 */
  async notes() { this.do('notes='); return JSON.parse(await new Promise((r) => this.wait.push(r))); }
  /* ほかの端末の変更を取りに行かせる */
  pull() { return this.do('seen=0', 'seen=1', 'wait=500'); }
  async close() { this.p.stdin.end(); await this.end; }
}
class Web {
  static async open(t) {
    const w = new Web();
    w.b = await chromium.launch({ channel: 'msedge' });
    t.after.push(() => w.b.close());
    w.p = await (await w.b.newContext({ bypassCSP: true, viewport: { width: 1280, height: 820 } })).newPage();
    await w.p.goto(t.page);
    await nap(800);
    return w;
  }
  nap(ms) { return nap(ms); }
  async click(s) { await this.p.locator(s).first().click(); await nap(500); }
  fill(s, t) { return this.p.locator(s).first().fill(t); }
  async js(c) { await this.p.evaluate(c); await nap(500); }
  async ask(e) { return String(await this.p.evaluate(e)); }
  until(e) { return this.p.waitForFunction(e, null, { timeout: 30000 }); }
  pull() { return this.js("document.dispatchEvent(new Event('visibilitychange'))"); }
}

/* 端末に置いてある記録の全部。どちらのアプリも同じ形で置くので、丸ごと比べる */
const DB = "JSON.stringify(Object.values(JSON.parse(localStorage.getItem('sk2_db')||'{}').recs||{}).filter(r=>!r.deleted_at).map(r=>[r.id,r.updated_at,JSON.stringify(r.data)]).sort())";
const tools = (t) => ({
  async signup(a) {
    await a.until("document.querySelector('.welcome')");
    await a.click('[data-act=w-signup]');
    await a.fill('#dEp', t.ep); await a.fill('input[name=username]', 'Ｔｅｓｔｅｒ１'); await a.fill('input[name=password]', PW);
    await a.click('form button[type=submit]');
    await a.until("document.querySelector('#toast')&&document.querySelector('#toast').textContent.includes('登録しました')");
  },
  async login(a, pw) {
    await a.until("document.querySelector('.welcome')");
    await a.fill('#dEp', t.ep); await a.fill('input[name=username]', 'tester1'); await a.fill('input[name=password]', pw || PW);
    await a.click('form button[type=submit]');
    if (!pw) await a.until("document.querySelector('#app .row')");
  },
  async add(a, name, url) {
    await a.click('#tabbar [data-act=add]'); await a.nap(500);
    await a.fill('#nC', name);
    if (url) { await a.fill('#nU', url); await a.fill('#nI', 'login-77'); }
    await a.click('[data-act=add-company]'); await a.nap(600);
  },
  async row(a, name) {
    await a.js(`document.querySelectorAll('[data-t]').forEach(e=>e.removeAttribute('data-t'));[...document.querySelectorAll('#app .row')].find(r=>r.textContent.includes('${name}')).setAttribute('data-t','x')`);
    await a.click('[data-t]');
  },
  async account(a) {
    await a.js("document.querySelector('[data-act=data-open]').click()"); await a.nap(900);
    await a.js("[...document.querySelectorAll('.dataView details')].forEach(d=>{d.open=true})");
  },
  /* 「取り消す」を待つ時間が過ぎて送り終わるまで待ち、互いに取りに行く */
  async settle(...l) {
    await Promise.all(l.map((a) => a.nap(7000)));
    for (const a of [...l, ...l]) { await a.pull(); await a.nap(300); }
  },
  async same(what, ...l) {
    const v = [];
    for (const a of l) v.push(await a.ask(DB));
    const n = JSON.parse(v[0]).length;
    t.check(`${what}（${n}件）`, n > 0 && v.every((x) => x === v[0]), v);
  },
  server: async (mode) => (await fetch(t.ep + '/test', mode ? { method: 'POST', body: JSON.stringify({ mode }) } : {})).json(),
  files: (w) => fs.readdirSync(w.dir).filter((f) => f !== 'lock' && f !== 'pictures').map((f) => [f, fs.readFileSync(path.join(w.dir, f))]),
  async pair() {
    const w = new Win(t, 'a'), e = await Web.open(t);
    await this.signup(w); await this.add(w, '元の会社', 'https://example.com/mypage'); await this.settle(w);
    await this.login(e); await this.same('ログインすると同じになる', w, e);
    return [w, e];
  }
});

const GROUPS = {
  async 行き来(t, d) {
    const [w, e] = await d.pair();
    await d.add(e, '株式会社ガギグ𠮷野家👨‍👩‍👧'); await d.settle(e, w); await d.same('今のアプリで足す', w, e);
    await d.row(w, 'ガギグ'); await w.click('[data-act=done]'); await d.settle(w, e); await d.same('Windows 版で完了にする', w, e);
    await d.row(e, '元の会社'); await e.click('[data-act=done]'); await d.settle(e, w); await d.same('今のアプリで完了にする', w, e);
    t.check('サーバーに中身が出ていない', !/ガギグ|元の会社|login-77|tester1|example|aikotoba/i.test(JSON.stringify((await d.server()).tables)));
    await w.close();
  },
  async 鍵とパスワード(t, d) {
    const e = await Web.open(t), w = new Win(t, 'a');
    await d.signup(e); await d.add(e, '先の会社'); await d.settle(e);
    await d.login(w, 'chigau aikotoba 99'); await w.nap(2500);
    t.check('違うパスワードでは入れない', (await w.ask("!!document.querySelector('.welcome')+' '+localStorage.getItem('sk2_sync_key')")) === 'true null');
    await d.login(w); await d.same('入れ直すと入れる', w, e);
    const key = await w.ask("localStorage.getItem('sk2_sync_key')");
    t.check('鍵は包んで置き、パスワードは置かない', key.length > 20 && d.files(w).every(([, b]) => !b.includes(key) && !b.includes('aikotoba')));
    await w.close();
    const again = new Win(t, 'a');
    await again.until("document.querySelector('#app .row')"); await d.same('開き直しても続きから', again, e);
    await again.close();
  },
  async 通信切れ(t, d) {
    const [w, e] = await d.pair();
    await d.server('down'); await d.add(w, '圏外の会社'); await w.nap(7500);
    t.check('圏外でも端末に入る', (await w.ask("document.querySelectorAll('#app .row').length")) === '2');
    await d.server('ok'); await d.settle(w, e); await d.same('つながったら送る', w, e);
    await d.server('lost'); await d.add(w, '返事が消えた会社'); await w.nap(8000);
    await d.server('ok'); await d.settle(w, e); await d.same('返事が届かなくても二重にならない', w, e);
    t.check('3社だけ', (await e.ask("document.querySelectorAll('#app .row').length")) === '3');
    await w.close();
  },
  async ぶつかり(t, d) {
    const [w, e] = await d.pair();
    await d.server('down');
    for (const a of [w, e]) { await d.row(a, '元の会社'); await a.click('[data-act=done]'); await a.nap(300); }
    await w.nap(7000); await d.server('ok'); await d.settle(w, e); await d.settle(w, e); await d.same('圏外で両方が変えたあと', w, e);
    await d.server('busy'); await d.add(w, '断られた会社'); await w.nap(7500);
    await d.server('ok'); await d.settle(w, e); await d.same('サーバーの失敗のあと', w, e);
    await d.add(w, '閉じる直前の会社'); await w.close();
    await e.pull(); await nap(1500);
    t.check('閉じる直前の変更も送ってある', (await e.ask("document.querySelector('#app').textContent.includes('閉じる直前')")) === 'true');
  },
  async リンクと削除(t, d) {
    const w = new Win(t, 'a'), x = new Win(t, 'b');
    await d.signup(w); await d.add(w, '元の会社'); await d.settle(w);
    await x.until("document.querySelector('.welcome')"); await x.click('[data-act=w-skip]'); await x.nap(800);
    await d.add(x, '2台目の会社'); await x.nap(7000);
    await d.account(x);
    await x.fill('#dLink', await w.ask(`location.origin+location.pathname+'#sync='+localStorage.getItem('sk2_sync_key')+'&ep='+encodeURIComponent('${t.ep}')`));
    await x.click('[data-act=d-sync-join]'); await x.nap(900); await x.click('.dlg-ok'); await x.nap(900); await x.click('.dlg-ok'); await x.nap(2500);
    await d.settle(x, w); await d.same('連携リンクでつないで統合', w, x);
    await d.account(w); await w.click('[data-act=d-cloud-delete]'); await w.do('wait=900', 'drag=.slide-knob:400', 'wait=2500'); await w.ask('1');
    const { records, logins } = (await d.server()).tables;
    t.check('クラウドから消える', records.length === 0 && logins.length === 0);
    await x.pull(); await x.nap(1500);
    t.check('ほかの端末も止まり、どちらの端末のデータも残る', (await x.ask("localStorage.getItem('sk2_sync_key')")) === 'null' && JSON.parse(await x.ask(DB)).length === 2 && JSON.parse(await w.ask(DB)).length === 2);
    await w.close(); await x.close();
  },
  async ファイル(t, d) {
    const [w, e] = await d.pair();
    /* 縦横の違う画像。縮めて真ん中に置くところまで、今のアプリと同じになるはず */
    const png = path.join(TMP, 'logo.png'), json = (n) => path.join(TMP, n + '.json');
    fs.writeFileSync(png, Buffer.from((await e.p.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 150; const x = c.getContext('2d'); x.fillStyle = '#c03020'; x.fillRect(0, 0, 150, 150); x.fillStyle = '#2050c0'; x.fillRect(150, 0, 150, 150); return c.toDataURL('image/png'); })).split(',')[1], 'base64'));
    for (const a of [w, e]) { await d.row(a, '元の会社'); await a.nap(600); await a.js("document.getElementById('setwrap').open=true"); }
    await w.do('file=' + png); await w.js("document.querySelector('[data-change=logo-file]').click()"); await w.nap(800);
    await e.p.setInputFiles('[data-change=logo-file]', png); await e.nap(800);
    const dot = "(async(u)=>{const i=new Image();i.src=u;await i.decode();const c=document.createElement('canvas');c.width=c.height=96;const x=c.getContext('2d');x.drawImage(i,0,0);return JSON.stringify([i.naturalWidth,i.naturalHeight,...[[20,48],[76,48],[48,10],[20,30]].map(([a,b])=>[...x.getImageData(a,b,1,1).data])])})";
    const logo = "Object.values(JSON.parse(localStorage.getItem('sk2_file_logos')||'{}'))[0]";
    const [a, b] = [await e.ask(`${dot}(${JSON.stringify(await w.ask(logo))})`), await e.ask(`${dot}(${logo})`)];
    t.check('選んだ画像が、今のアプリと同じロゴになる', a === b, [a, b]);
    await d.account(w); await d.account(e);
    const toast = "document.getElementById('toast').textContent";
    await w.js("document.querySelector('[data-act=d-export]').click()"); await w.nap(500);
    t.check('書き出しをやめたら、そう知らせる', (await w.ask(toast)) === '書き出しをやめました。');
    await w.do('file=' + json('w')); await w.js("document.querySelector('[data-act=d-export]').click()"); await w.nap(500);
    t.check('書き出すと知らせる', (await w.ask(toast)) === '1社を書き出しました。');
    const [file] = await Promise.all([e.p.waitForEvent('download'), e.js("document.querySelector('[data-act=d-export]').click()")]);
    await file.saveAs(json('e'));
    const plain = (n) => { const o = JSON.parse(fs.readFileSync(json(n), 'utf8')); return JSON.stringify(o, (k, v) => (/^(exportedAt|exported_at|date)$/.test(k) ? 0 : v)); };
    t.check('書き出した中身が今のアプリと同じ', plain('w') === plain('e'), [plain('w'), plain('e')]);
    /* まっさらな端末で、相手のファイルを読み込む */
    const w2 = new Win(t, 'c'), e2 = await Web.open(t);
    for (const a of [w2, e2]) { await a.until("document.querySelector('.welcome')"); await a.click('[data-act=w-skip]'); await a.nap(700); await d.account(a); }
    await w2.do('file=' + json('e')); await w2.js("document.querySelector('[data-act=d-import]').click()"); await w2.nap(700);
    await e2.p.setInputFiles('#dFile', json('w')); await e2.nap(700);
    for (const a of [w2, e2]) { if ((await a.ask("!!document.querySelector('.dlg-ok')")) === 'true') await a.click('.dlg-ok'); await a.nap(900); }
    const main = "JSON.stringify(Object.values(JSON.parse(localStorage.getItem('sk2_db')||'{}').recs||{}).map(r=>[r.data.name,r.data.url,r.data.loginId,r.data.stage]).sort())";
    const [x, y, z] = [await w2.ask(main), await e2.ask(main), await w.ask(main)];
    t.check('どちらのファイルも、もう片方で読み込める', x === y && x === z && x.includes('元の会社'), [x, y, z]);
    await w.close(); await w2.close();
  },
  async 通知(t, d) {
    const [w, e] = await d.pair();
    const wall = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 16), HOUR = 3600000;
    /* 次の分の変わり目に、締切の2日前と、予定の1時間前が来るようにする */
    const at = Math.ceil((Date.now() + 20000) / 60000) * 60000;
    const back = (code) => e.js(`(async()=>{const B=await import('/v2/js/local/backend.js'),S=await import('/v2/js/sync/engine.js');const list=()=>B.route('getData',{}).companies,op=(n,op)=>{const c=list().find(x=>x.name===n);const r=B.route('mutate',{id:c.id,op,args:{},updatedAt:c.updatedAt});if(!r.ok)throw new Error(r.error);};${code};await S.syncNow('試し')})()`);
    await back(`for(const name of ['出る会社','見送る会社','終えた会社'])B.route('addCompany',{name,term:'インターン',dueAt:'${wall(at + 48 * HOUR)}',dueHasTime:true});const c=B.route('addCompany',{name:'面接の会社',term:'インターン'}).company;B.route('addEvent',{companyId:c.id,kind:'面接',startAt:'${wall(at + HOUR)}',endAt:'',allDay:false,replaceDue:false})`);
    await w.pull(); await w.nap(1500);
    const early = await w.notes(), seen = await w.ask(DB);
    t.check('決まった時刻の前は出ない', early.length === 0 && ['出る会社', '見送る会社', '終えた会社', '面接の会社'].every((n) => seen.includes(n)), [JSON.stringify(early), seen]);
    /* Windows 版に知らせずに、ほかの端末で見送りと完了にする */
    await back("op('見送る会社','skip');op('終えた会社','done')");
    await nap(Math.max(0, at - Date.now()) - 1500);
    t.check('1分前でも出ない', (await w.notes()).length === 0);
    await nap(5000);
    const got = await w.notes(), names = got.map((n) => n[2] + '｜' + n[3]).sort();
    t.check('時刻になったら、見送りと完了を除いて出る', names.length === 2 && names[0].includes('面接の会社') && names[0].includes('今日') && names[1].includes('出る会社') && names[1].includes('あさって'), names);
    await w.nap(2000);
    const again = await w.notes();
    await w.close();
    const next = new Win(t, 'a');
    await next.until("document.querySelector('#app .row')"); await next.nap(2500);
    t.check('同じものは二度出ない。開き直しても出ない', again.length + (await next.notes()).length === 0);
    await next.do('show=' + got.find((n) => n[2].includes('出る会社'))[1]); await next.nap(300);
    t.check('押すと、その会社の詳細が開く', (await next.ask("document.querySelector('#side').textContent.includes('出る会社')")) === 'true');
    await next.close();
  },
  /* GAS は手元のサーバーの模擬環境。本物のカレンダーには触らない */
  async カレンダー(t, d) {
    const [w, e] = await d.pair();
    const gas = t.page.replace('/v2/', '/api'), st = "localStorage.getItem('sk2_cal_state')||'{}'";
    const rev = async () => (await (await fetch(gas, { method: 'POST', body: JSON.stringify({ key: 'dev-key', action: 'syncCalendar', args: { rev: 1, companies: [{ id: 'x' }] } }) })).json()).stale === true;
    await d.account(w);
    await w.fill('#dCalEp', gas); await w.fill('#dCalKey', 'chigau'); await w.click('[data-act=d-cal-on]'); await w.nap(1500);
    t.check('鍵が違えば始まらない', (await w.ask("document.getElementById('toast').textContent+!!document.querySelector('[data-act=d-cal-off]')")) === '鍵が違います。false');
    await w.fill('#dCalEp', gas); await w.fill('#dCalKey', 'dev-key'); await w.click('[data-act=d-cal-on]');
    await w.until("document.querySelector('[data-act=d-cal-off]')");
    const first = JSON.parse(await w.ask(st));
    t.check('Windows 版で始めると登録される', first.at > 0 && !first.error, [JSON.stringify(first)]);
    await d.settle(w, e);
    const other = JSON.parse(await e.ask(st));
    t.check('今のアプリは、何も入れなくても登録を始める', other.at > 0 && !other.error, [JSON.stringify(other)]);
    t.check('GAS が受け取った所を覚えていて、古い内容を断る', await rev());
    const at = JSON.parse(await w.ask(st)).at;
    await w.click('[data-act=d-close]'); await w.nap(900);
    await d.add(w, 'あとから足した会社'); await d.settle(w, e);
    const s = JSON.parse(await w.ask(st));
    t.check('会社を足すと、何も押さなくても送る', s.at > at && !s.error, [JSON.stringify(s)]);
    await w.until("(localStorage.getItem('sk2_db')||'').includes('drive.google.com')");
    t.check('足した会社に、書類フォルダのリンクが入る', (await w.ask("localStorage.getItem('sk2_folder_todo')||'なし'")) === 'なし');
    await w.close();
  },
  async ログアウト(t, d) {
    const w = new Win(t, 'a');
    await d.signup(w); await d.add(w, '元の会社'); await d.settle(w);
    const before = await w.ask(DB);
    await d.account(w); await w.click('[data-act=d-sync-stop]'); await w.nap(2500); await w.click('.dlg-no');
    await w.do('wait=1000', 'drag=.slide-knob:400', 'wait=4000'); await w.ask('1');
    t.check('消してログアウトすると、最初の画面に戻る', (await w.ask("!!document.querySelector('.welcome')")) === 'true');
    t.check('会社も鍵も端末に残らない', d.files(w).every(([f, b]) => !f.includes('sync_key') && !b.includes('元の会社')));
    await d.login(w); t.check('もう一度ログインすると戻る', (await w.ask(DB)) === before);
    await w.close();
  }
};

let bad = 0;
async function run(name, port) {
  const out = [], t = { name, after: [], ep: 'http://localhost:' + port, page: `http://localhost:${port + 1}/v2/` };
  t.check = (what, ok, more) => { out.push((ok ? '  ○ ' : '  × ') + what + (ok || !more ? '' : '\n' + more.join('\n').slice(0, 2000))); if (!ok) bad++; };
  try {
    const { server } = await serve(port);
    const web = spawn(process.execPath, [path.join(ROOT, 'v2/scripts/dev-server.js')], { env: { ...process.env, PORT: port + 1 } });
    t.after.push(() => server.close(), () => web.kill());
    await new Promise((r) => web.stdout.once('data', r));
    await GROUPS[name](t, tools(t));
  } catch (e) { t.check('途中で止まった：' + e.message, false); }
  for (const f of t.after) await f();
  console.log(name + '\n' + out.join('\n'));
}
const want = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(GROUPS);
await Promise.all(want.map((n, i) => run(n, 8920 + i * 2)));
await nap(300);
fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad ? `× ${bad} 件合わない` : '全部合った');
console.log(tidy());
process.exit(bad ? 1 : 0);
