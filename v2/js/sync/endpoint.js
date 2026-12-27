/*
 * つないでよい同期先。
 */
/*
 * 使ってよい同期先。人から送られた連携リンクで、よその Worker につながせないため、自分で置いた1つだけにする。
 * 変えるときは、index.html の CSP の connect-src も同じ URL にする（worker/README.md の手順）。
 * 空にすると https://〜.workers.dev ならどれでも通す。
 */
export const SYNC_ENDPOINTS = ['https://shukatsu-sync.yuinaty.workers.dev'];

/* 決まった同期先。1つだけ決めてあれば、URL を入れなくても始められ、連携リンクにも載せない（QR が小さくなる）。
   手元で開いているときは決めない。手元の試しで本番の同期先へ送らず、wrangler dev の URL を入れられるように */
export function defaultEndpoint() { return SYNC_ENDPOINTS.length === 1 && !isDevPage() ? SYNC_ENDPOINTS[0] : ''; }

/*
 * 新しい人の登録を受け付けるか。サーバーを誰でも使える設定（OPEN_REGISTRATION = "1"）にしたときだけ true にする。
 * 閉じている間に登録の画面を出すと、入れたあとで断られる。サーバーに聞けば分かるが、
 * それだと初めて開いただけで通信してしまうので、ここに書いておく
 */
export const SIGNUP = { open: false };
export function signupOpen() { return SIGNUP.open || isDevPage(); }

const isDevPage = () => typeof window !== 'undefined' && window.location && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);

/* 同期先。パスや問い合わせは付けない。平文の http（手元で試す localhost）は、画面も手元で開いているときだけ */
export function validSyncEndpoint(ep) {
  const s = String(ep || '');
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(s)) return isDevPage();
  if (SYNC_ENDPOINTS.length) return SYNC_ENDPOINTS.includes(s);
  return /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i.test(s);
}
