/*
 * 同期の試し。Windows 版と今のアプリ（Edge）を、手元の同期サーバー（worker/test/server.mjs）をはさんで行き来させる。
 * 本物のサーバーにも、端末にある本物のデータにも触らない（置き場所は一時フォルダ、会社は作り物）。
 *
 *   cd win && cargo build --release
 *   node test/sync.mjs                 全部の組を同時に回す（1分ほど）
 *   node test/sync.mjs 行き来 通信切れ   名前の組だけ
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const { chromium } = createRequire(import.meta.url)(path.join(ROOT, 'v2/node_modules/playwright'));
const { serve } = await import(pathToFileURL(path.join(ROOT, 'worker/test/server.mjs')).href);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'shukatsu-sync-'));
const PW = 'nagai aikotoba 1234';
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

/* 窓を出さない Windows 版。手順を1行ずつ送る（手順の種類は src/main.rs の act） */
class Win {
  constructor(t, name) {
    this.dir = path.join(TMP, t.name + '-' + name);
    this.err = '';
    this.p = spawn(path.join(ROOT, 'win/target/release/shukatsu-win.exe'), ['--run', '-'], { env: { ...process.env, SHUKATSU_DATA: this.dir, SHUKATSU_DEV: t.page, WIN_SIZE: '1280x820x1' } });
    this.p.stderr.on('data', (d) => { this.err += d; });
    const wait = this.wait = [];
    readline.createInterface({ input: this.p.stdout }).on('line', (l) => { if (l.startsWith('来ない')) this.err += l; else wait.shift()(l); });
    this.end = new Promise((r) => this.p.on('close', r));
    t.after.push(() => this.p.kill());
  }
  async do(...l) { for (const x of l) this.p.stdin.write(x.replace(/\n/g, ' ') + '\n'); }
  async ask(e) {
    this.do('ask=' + e);
    return Promise.race([new Promise((r) => this.wait.push(r)), this.end.then(() => { throw new Error('Windows 版が落ちた：' + this.err); })]);
  }
  async nap(ms) { this.do('wait=' + ms); await this.ask('1'); }
  click(s) { return this.do('click=' + s); }
  fill(s, t) { return this.do('click=' + s, `js=document.querySelector(${JSON.stringify(s)}).value=''`, 'type=' + t); }
  js(c) { return this.do('js=' + c); }
  async until(e) { this.do('until=' + e); await this.ask('1'); }
  /* ほかの端末の変更を取りに行かせる */
  pull() { return this.do('seen=0', 'seen=1', 'wait=500'); }
  async close() { this.p.stdin.end(); await this.end; }
}
class Web {
  static async open(t) {
    const w = new Web();
    w.b = await chromium.launch({ channel: 'msedge' });
    t.after.push(() => w.b.close());
    w.p = await (await w.b.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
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
process.exit(bad ? 1 : 0);
