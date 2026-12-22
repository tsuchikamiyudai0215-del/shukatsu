/*
 * 同期キーから user_id（サーバーが行を分けるのに使う値）を出す。ALLOWED_USER_IDS に自分を入れるときに使う。
 *
 *   node worker/scripts/user-id.mjs
 *
 * 同期キーは引数で渡さない（シェルの履歴に残るため）。標準入力から読み、端末なら打った文字を画面に出さない
 * （スクロールの履歴に残さないため）。
 * 出すのは「トークンの SHA-256」だけで、ここから同期キーや暗号化鍵には戻せない。
 */
import { deriveKeys, parseSyncKey } from '../../v2/js/e2ee.js';
import { sha256Hex } from '../src/index.js';

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    process.stderr.write(prompt);
    let buf = '';
    const tty = input.isTTY && typeof input.setRawMode === 'function';
    if (tty) input.setRawMode(true);
    input.setEncoding('utf8');
    const done = (err) => {
      input.removeListener('data', onData);
      if (tty) input.setRawMode(false);
      input.pause();
      process.stderr.write('\n');
      if (err) reject(err); else resolve(buf);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\u0003') return done(new Error('やめました。'));   // Ctrl+C
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done();
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    input.on('data', onData);
    input.on('end', () => done());
    input.resume();
  });
}

try {
  const key = (await readSecret('同期キーを貼り付けて Enter（画面には出ません）：')).trim();
  parseSyncKey(key);
  const { token } = await deriveKeys(key);
  process.stdout.write(await sha256Hex(token) + '\n');
} catch (e) {
  process.stderr.write(e.message + '\n');
  process.exitCode = 1;
}
