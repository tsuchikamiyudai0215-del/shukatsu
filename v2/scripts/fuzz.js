/*
 * 同期のでたらめ操作のテストを、毎回違う番号でたくさん回す（npm run fuzz）。同期まわりを直したあとに使う。
 * 番号の始めを今の時刻から決めるので、回すたびに違う順番を試せる。落ちた番号は、テストの出力に出る。
 */
const { spawnSync } = require('node:child_process');
const env = Object.assign({ SYNC_RUNS: '3000', SYNC_FROM: String(Math.floor(Date.now() / 1000)) }, process.env);
process.exit(spawnSync(process.execPath, ['--test', 'test/syncfuzz.test.js'], { cwd: require('node:path').join(__dirname, '..'), env, stdio: 'inherit' }).status);
