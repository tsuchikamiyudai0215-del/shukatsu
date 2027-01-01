/*
 * 手元で画面を試すためのサーバー。Google には一切つながない。
 *
 *   node v2/scripts/dev-server.js   → http://localhost:8787/v2/
 *
 * ・リポジトリの一番上を配る（本物の GitHub Pages と同じく、新版の画面を /v2/ で開くため）。点で始まるものと秘密の入りうるファイルは配らない
 * ・POST /api は、GAS のコードを模擬環境（test/gas_mock.js）で動かして答える
 *   （カレンダーの自動登録を試すとき用。URL「http://localhost:8787/api」と鍵「dev-key」を入れる。カレンダーも作り物で、止めると消える）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { mk } = require('../test/gas_mock.js');

const PORT = +process.env.PORT || 8787;
const ROOT = path.join(__dirname, '..', '..');
const T = mk({ API_KEY: 'dev-key' });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

/* 配ってよいファイルか。リポジトリの外（名前が shukatsu で始まる隣のフォルダも含む）と、
   .git や .clasp*.json のような点で始まるもの、パスワードを入れる一時ファイル（*.local.js）、
   旧版のロゴの記録は渡さない */
function servable(file) {
  const rel = path.relative(ROOT, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep);
  if (parts.some((x) => x.startsWith('.') || x === 'node_modules')) return false;
  const base = parts[parts.length - 1];
  /* Windows ではファイル名の大文字と小文字を区別しないので、比べるときもそろえる */
  return !/\.local\.js$/i.test(base) && base.toLowerCase() !== 'legacy-logos.json';
}

/* 手元の同期サーバー（wrangler dev）へ送れるよう、画面の CSP に localhost を足して配る。公開するファイルには入れない */
function forLocal(file, data) {
  if (path.relative(ROOT, file) !== path.join('v2', 'index.html')) return data;
  return data.toString('utf8').replace("connect-src 'self'", "connect-src 'self' http://localhost:* http://127.0.0.1:*");
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      /* 本物の doPost と同じく、GAS の中でかかった時間（gasMs）を付けて返す */
      const t0 = Date.now();
      try { out = T.ctx.withTime_(T.ctx.route_(JSON.parse(body)), t0); } catch (e) { out = JSON.stringify({ ok: false, error: 'bad payload' }); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(out);
    });
    return;
  }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); res.end(); return; }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!servable(file)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(forLocal(file, data));
  });
  /* このパソコンからだけ受ける。ホストを書かないと、同じ Wi-Fi の人からもつながってしまう */
}).listen(PORT, '127.0.0.1', () => console.log('http://localhost:' + PORT + '/v2/'));
