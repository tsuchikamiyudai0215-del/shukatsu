/*
 * ロゴを決めて保存する。裏で探して埋める・手で決める・画像ファイルから入れる・別の行へ写す。
 */
import * as storage from '../storage.js';
import * as store from '../store.js';
import { externalOn } from '../prefs.js';
import { L, isManual, saveFiles } from './state.js';
import { resolveBest } from './find.js';
import { paint } from './show.js';

export const EXT_OFF_MSG = '外部サービスを使う設定が OFF です。記録タブの下の「アカウント」から ON にできます。';

function pump() {
  while (L.running < 3 && L.queue.length) {
    const task = L.queue.shift();
    L.running++;
    task().catch(() => {}).then(() => { L.running--; pump(); });
  }
}

/* logo 列が空の会社のロゴを、裏で探して保存する */
export function hydrate(list) {
  if (!externalOn()) return;
  list.forEach((c) => {
    if (c.kind === 'mgmt' || c.logo || isManual(c) || L.tried.has(c.id)) return;
    L.tried.add(c.id);
    const gen = L.gen;
    L.queue.push(async () => {
      if (gen !== L.gen) return;
      const url = await resolveBest(c);
      if (gen !== L.gen) return;
      /* 断られて探し切れなかった。この起動の間はもう探さず、次に開いたときにやり直す */
      if (url == null) return;
      const now = store.company(c.id);
      /* 探している間に手動で入れられたら、上書きしない */
      if (!now || isManual(now) || now.logo) return;
      store.setLogoLocal(c.id, url, false);
      /* 見つからなかったときも塗り直す。探す間のつなぎのアイコンを頭文字に替える */
      paint(store.company(c.id));
      await store.saveLogo(c.id, url, false).catch(() => {});
    });
  });
  pump();
}

/* 決め直した回数を進める。取り直しの返事を待つ間に手で決められたことを、番号の違いで見分ける */
function nextTurn(id) {
  const n = (L.turns.get(id) || 0) + 1;
  L.turns.set(id, n);
  return n;
}

/* 設定欄から。手動の URL はシートにも保存する */
export async function setManualUrl(id, url) {
  nextTurn(id);
  delete L.files[id];
  saveFiles();
  L.tried.add(id);
  if (L.dead) L.dead.delete(id);
  store.setLogoLocal(id, url, true);
  if (L.onChange) L.onChange();
  await store.saveLogo(id, url, true);
}

/** 自動で取り直す。返すのは決まった URL（見つからなければ 'none'）。探し切れなければ null、待つ間に別のロゴに決まっていたら undefined */
export async function refetch(id) {
  if (!externalOn()) throw new Error(EXT_OFF_MSG);
  const turn = nextTurn(id);
  delete L.files[id];
  saveFiles();
  L.tried.add(id);
  if (L.dead) L.dead.delete(id);
  const c = store.company(id);
  if (!c) return 'none';
  store.setLogoLocal(id, '', false);
  const url = await resolveBest(Object.assign({}, c, { logo: '' }));
  if (L.turns.get(id) !== turn) return undefined;
  /* 探し切れなかったときは、前のロゴに戻して保存しない */
  if (url == null) {
    store.setLogoLocal(id, c.logo, !!c.logoManual);
    if (L.onChange) L.onChange();
    return null;
  }
  store.setLogoLocal(id, url, false);
  if (L.onChange) L.onChange();
  await store.saveLogo(id, url, false).catch(() => {});
  return url;
}

/* 画像ファイルから。96px の正方形に縮めて、この端末にだけ置く（シートには大きすぎて入らない） */
export function fromFile(file, id) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('画像ファイルを選んでください。'));
    if (!/^image\//.test(file.type)) return reject(new Error('画像ファイルを選んでください。'));
    if (file.size > 8 * 1024 * 1024) return reject(new Error('画像が大きすぎます（8MBまで）。'));
    const fr = new window.FileReader();
    fr.onerror = () => reject(new Error('画像を読み込めませんでした。'));
    fr.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error('画像を読み込めませんでした。'));
      img.onload = () => {
        try {
          const N = 96;
          const cv = document.createElement('canvas');
          cv.width = N; cv.height = N;
          const r = Math.min(N / img.naturalWidth, N / img.naturalHeight);
          const w = Math.round(img.naturalWidth * r), h = Math.round(img.naturalHeight * r);
          cv.getContext('2d').drawImage(img, Math.round((N - w) / 2), Math.round((N - h) / 2), w, h);
          L.files[id] = cv.toDataURL('image/png');
          nextTurn(id);
          saveFiles();
          L.tried.add(id);
          if (L.dead) L.dead.delete(id);
          if (L.onChange) L.onChange();
          resolve();
        } catch (e) {
          reject(new Error('画像を変換できませんでした。'));
        }
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

/**
 * 旧版の画面で手で入れたロゴ（旧版の端末保存 sk_manual_logos。会社名 → 画像）を、一度だけ新版へ写す。
 * 旧版は会社名で、新版は id で覚えるので、会社の一覧が届いてから名前で対応させる（両方の区分に入れる）。
 * 画像ファイル（data URL）はシートに入らない大きさなので、この端末の保存にだけ写す。手動の扱いになる。
 * https の URL はシートにも手動として保存する。旧版の保存は消さない。
 */
export function importLegacyManual(list) {
  if (!list.length || L.legacyChecked) return;
  if (storage.get('legacy_logos_done', '') === '1') {
    /* 写した画像の会社が、今の一覧に1つも無い。シートを移し直して id が変わったので、写し直す */
    const keys = Object.keys(L.files);
    const ids = new Set(list.map((c) => c.id));
    if (!keys.length || keys.some((k) => ids.has(k))) { L.legacyChecked = true; return; }
    L.files = {};
  }
  let src = null;
  try { src = JSON.parse(storage.getLegacy('sk_manual_logos') || 'null'); } catch (e) { src = null; }
  storage.set('legacy_logos_done', '1');
  L.legacyChecked = true;
  if (!src || typeof src !== 'object') return;
  Object.keys(src).forEach((name) => {
    const v = String(src[name] || '');
    list.filter((c) => c.name === name).forEach((c) => {
      if (/^data:image\//i.test(v)) {
        L.files[c.id] = v;
        L.tried.add(c.id);
      } else if (/^https:\/\//i.test(v)) {
        L.tried.add(c.id);
        store.setLogoLocal(c.id, v, true);
        store.saveLogo(c.id, v, true).catch(() => {});
      }
    });
  });
  saveFiles();
}

/** 端末にだけ置いた画像のロゴを、別の行にも写す（本選考に引き継ぐ・別の選考を足すとき） */
export function copyFileLogo(from, to) {
  if (!L.files[from] || !to || L.files[to]) return;
  L.files[to] = L.files[from];
  saveFiles();
  if (L.onChange) L.onChange();
}

/** 端末にだけ置いた画像のロゴを、新しい id にも写す（GAS から端末内へ取り込んだとき。前の id の分も残し、GAS に戻せるようにする） */
export function copyFileLogosById(idMap) {
  let n = 0;
  for (const [from, to] of idMap) if (L.files[from] && !L.files[to]) { L.files[to] = L.files[from]; n++; }
  if (n) saveFiles();
  return n;
}

export function forgetLogo(id) {
  if (L.files[id]) { delete L.files[id]; saveFiles(); }
  if (L.dead) L.dead.delete(id);
}
