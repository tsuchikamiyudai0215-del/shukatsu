/*
 * 手元の同期サーバー。Cloudflare にはつながず、テスト用の D1（d1.js）の上で本物の処理（src/index.js）を動かす。
 *
 *   node worker/test/server.mjs   → http://localhost:8790
 *
 * ・使ってよいページは手元（localhost）だけ。データは止めると消える
 * ・POST /test で、通信の失敗をまねる。{ mode: 'ok' / 'down'（つながらない）/ 'lost'（書いたあと返事が届かない）/ 'busy'（500）, delay: ミリ秒 }
 * ・GET /test で、置いてある行と、前に聞いてから来た依頼の一覧を返す。暗号文しか無いことを確かめるため、行はそのまま返す
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeD1, invocation } from './d1.js';
import { handle } from '../src/index.js';

export function serve(port) {
  const env = { DB: makeD1(), ALLOWED_ORIGINS: 'http://localhost:*', OPEN_REGISTRATION: '1', RATE_PER_MIN: '6000', IP_RATE_PER_MIN: '6000', LOGIN_IP_PER_MIN: '600' };
  const now = { mode: 'ok', delay: 0 };
  const log = [];
  const all = (sql) => env.DB.prepare(sql).all().then((r) => r.results);
  const server = http.createServer(async (req, res) => {
    try {
      const parts = [];
      for await (const c of req) parts.push(c);
      const body = Buffer.concat(parts);
      if (req.url === '/test') {
        if (req.method === 'POST') Object.assign(now, JSON.parse(body.toString()));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ now, log: log.splice(0), tables: await tables(all) }));
        return;
      }
      const { mode, delay } = now;
      log.push({ method: req.method, url: req.url, headers: req.headers.origin ? Object.keys(req.headers).concat('origin=' + req.headers.origin) : Object.keys(req.headers), size: body.length, mode });
      if (mode === 'down') { req.socket.destroy(); return; }
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (mode === 'busy') { res.writeHead(500, { 'Access-Control-Allow-Origin': req.headers.origin || '*' }); res.end('{}'); return; }
      const r = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body: body.length ? body : undefined }), invocation(env));
      if (mode === 'lost') { req.socket.destroy(); return; }
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { console.error(e); res.destroy(); }
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, env, now })));
}

async function tables(all) {
  const out = {};
  for (const t of await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) out[t.name] = await all('SELECT * FROM ' + t.name);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { await serve(+process.env.PORT || 8790); console.log('手元の同期サーバーを始めました。'); }
