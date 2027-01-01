/*
 * 後から読む部品。
 *
 * 詳細・追加・検索・記録・アカウント・入力の補助などは、最初の一覧を描く瞬間には使わない。
 * 一覧を出してガラスの初回描画が終わった直後に裏で読み込んでおき、起動時の通信とスクリプト解釈を軽くする。
 * 読み込んだものを何とつなぐかは、main.js と cloud.js が whenLoaded で決める。
 */
import { runId, onStop } from './run.js';

function lazy(load) {
  const hooks = [];
  let loading = null;
  const it = {
    /** 読み込み済みの中身。まだなら null */
    now: null,
    /** 読み込み終わったときに、1回だけ動かすもの */
    whenLoaded(fn) { hooks.push(fn); },
    load() {
      if (it.now) return Promise.resolve(it.now);
      if (!loading) {
        loading = load().then((m) => {
          it.now = m;
          hooks.forEach((fn) => fn(m));
          return m;
        }).catch((e) => {
          /* 失敗したら控えを空に戻し、次に押したときにもう一度読みに行く。
             残したままだと、圏外で一度失敗しただけで再読み込みするまで開けなくなる */
          loading = null;
          throw e;
        });
      }
      return loading;
    },
    /** 読み込んであればその場で、まだなら読み込んでから使う */
    use(fn) { return it.now ? fn(it.now) : it.load().then(fn); }
  };
  return it;
}

export const popover = lazy(() => import('../ui/popover.js'));
export const dialog = lazy(() => import('../ui/dialog.js'));

const inputParts = lazy(() => Promise.all([import('../ui/select.js'), import('../ui/reel.js'), import('../ui/fieldfx.js'), popover.load()])
  .then(([select, reel, fieldfx]) => ({ select, reel, fieldfx })));

let inputRun = 0;
/** 選ぶ欄・日時のリール・入力欄のしずくを、今の起動に1回だけ付ける */
export function installInputs(run = runId()) {
  return inputParts.load().then((p) => {
    if (!run || run !== runId() || inputRun === run) return;
    inputRun = run;
    onStop(p.select.installSelect());
    onStop(p.reel.installReel());
    onStop(p.fieldfx.installFieldFx());
  });
}

/* 選ぶ欄や日時のリールを使う画面は、その部品が付いてから開く。先に開くと、欄を押しても何も出ない */
const withInputs = (loading) => Promise.all([loading, installInputs()]).then(([m]) => m);

/** 同期（sync/engine.js と e2ee.js）。同期を使っていない起動では、初回描画のあとに裏で読み込む */
export const sync = lazy(() => import('../sync/engine.js'));
/** Google カレンダーへの自動登録。使っている端末で、同期が終わったときに読み込む */
export const calendar = lazy(() => import('../calendar.js'));
/** 足した会社の書類フォルダ作り。作る会社があるときだけ読み込む */
export const folder = lazy(() => import('../folder.js'));

export const detail = lazy(() => withInputs(import('../views/detail.js')));
export const add = lazy(() => withInputs(import('../views/add.js')));
export const search = lazy(() => import('../views/search.js'));
export const passport = lazy(() => import('../views/passport.js'));
/** 「アカウント」と最初の画面。めったに開かないので、要るときに読み込む */
export const account = lazy(() => Promise.all([withInputs(import('../views/data.js')), sync.load()]).then(([m]) => m));
