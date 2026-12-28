/*
 * ロゴを探す。Wikidata・Wikipedia・会社のサイトへの問い合わせは、ここからだけ出す。
 */
import { externalOn } from '../prefs.js';
import { hostOf, logoDomains, pushDomain, siteIcon } from './domain.js';

/* 画像が読めたら true。1×1 の透明な画像を返すサービスがあるので、小さすぎるものは失敗とみなす */
function probe(url, ms) {
  return new Promise((resolve) => {
    if (!url || !externalOn()) return resolve(false);
    const img = new window.Image();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; clearTimeout(t); resolve(ok); };
    const t = setTimeout(() => { img.src = ''; finish(false); }, ms || 3500);
    img.onload = () => finish(img.naturalWidth > 2 && img.naturalHeight > 2);
    img.onerror = () => finish(false);
    img.referrerPolicy = 'no-referrer';
    img.src = url;
  });
}

/* Wikidata・Wikipedia に断られた（多すぎる・落ちている・圏外）ときの印。
   「見つからなかった」とは分けて、見つからなかったと保存しないようにする */
const FAIL = { failed: true };
/* 続けて問い合わせるときの間。一度に投げると「多すぎる」と断られ、そのあとの会社が全部見つからなくなる */
const WM_GAP_MS = 600;
/* 断られたら、しばらく問い合わせを止める */
const WM_PAUSE_MS = 60000;
let wmNext = 0;
let wmPause = 0;

export function resetFind() { wmNext = 0; wmPause = 0; }

/* soon は、追加の画面の候補のように人が待っているもの。間を空けずに送る（止めている間は送らない） */
async function getJson(url, soon) {
  /* OFF のときは、どこにも問い合わせない（会社名が外へ出ないように） */
  if (!externalOn()) return FAIL;
  const now = Date.now();
  if (wmPause > now) return FAIL;
  if (!soon) {
    const at = Math.max(now, wmNext);
    wmNext = at + WM_GAP_MS;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
    if (wmPause > Date.now()) return FAIL;
  }
  try {
    const res = await window.fetch(url);
    if (res.status === 429 || res.status >= 500) { wmPause = Date.now() + WM_PAUSE_MS; return FAIL; }
    if (res.ok === false) return FAIL;
    return await res.json();
  } catch (e) { return FAIL; }
}

/* ロゴを探すときの社名。カッコ書き（「（One to One Career）」のようなコース名や「(株)」）は外す。
   付いたままだと Wikidata でも Wikipedia でも見つからず、同じ会社の別コースだけロゴが出なくなる */
export function cleanName(name) {
  return String(name || '')
    .replace(/[\(（][^\(\)（）]*[\)）]/g, '')
    .replace(/株式会社|有限会社|合同会社|合資会社|合名会社/g, '')
    .replace(/グループ|ホールディングス|HD/ig, '')
    .trim();
}

/* 会社名の候補。追加フォームで使う。人が待っているので、間を空けずに引く */
export async function wdSuggest(q) {
  const j = await getJson('https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' +
    encodeURIComponent(q) + '&language=ja&uselang=ja&type=item&limit=6&format=json&origin=*', true);
  return ((j && j.search) || []).map((x) => ({ id: x.id, label: x.label || '', desc: x.description || '' }))
    .filter((x) => x.label);
}

/* 何件かの項目の公式ロゴ（P154）と公式サイト（P856）を、1回の問い合わせでまとめて引く。断られたら FAIL。
   wbgetclaims は1回に1つの性質しか引けず、2つ並べると何も返らないので使わない */
async function wdEntities(ids, soon) {
  const j = await getJson('https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' +
    ids.map(encodeURIComponent).join('|') + '&props=claims&format=json&origin=*', soon);
  if (j === FAIL) return FAIL;
  const ents = (j && j.entities) || {};
  return ids.map((id) => {
    const claims = (ents[id] && ents[id].claims) || {};
    const val = (p) => {
      const c = claims[p] && claims[p][0];
      return c && c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
    };
    const file = val('P154');
    return {
      logoUrl: file ? 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(file) + '?width=240' : null,
      domain: hostOf(val('P856'))
    };
  });
}

/* 追加の画面で選んだ項目の公式ロゴと公式サイト */
export async function wdClaims(id, soon) {
  const list = await wdEntities([id], soon);
  return list === FAIL ? FAIL : list[0];
}

/* 社名で Wikidata を引き、公式ロゴを持つ項目を優先する。
   「NTT」で最初にインドネシアの州が出るように、会社でない項目が先に来ることがあるため。
   ロゴがどれにも無ければ、公式サイトを持つ最初の項目のドメインを使う */
export async function wdLogoAndSite(name) {
  const queries = [cleanName(name)];
  if (queries[0] !== name) queries.push(name);
  const out = { logoUrl: null, domain: null, failed: false };
  for (const q of queries) {
    const j = await getJson('https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' +
      encodeURIComponent(q) + '&language=ja&uselang=ja&type=item&limit=3&format=json&origin=*');
    if (j === FAIL) { out.failed = true; return out; }
    const ids = ((j && j.search) || []).map((x) => x.id).filter(Boolean);
    if (!ids.length) continue;
    const list = await wdEntities(ids);
    if (list === FAIL) { out.failed = true; return out; }
    const withLogo = list.find((x) => x.logoUrl);
    if (withLogo) return Object.assign(out, { logoUrl: withLogo.logoUrl, domain: withLogo.domain });
    const withSite = list.find((x) => x.domain);
    if (withSite) return Object.assign(out, { domain: withSite.domain });
  }
  return out;
}

/* Wikipedia の記事の画像。ロゴらしいファイル名のものだけ（建物の写真などは使わない） */
async function wpThumb(name) {
  const j = await getJson('https://ja.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
    encodeURIComponent(cleanName(name)) + '&gsrlimit=1&prop=pageimages&piprop=thumbnail&pithumbsize=200&format=json&origin=*');
  if (j === FAIL) return FAIL;
  const pages = j && j.query && j.query.pages;
  if (pages) {
    for (const k in pages) {
      const src = pages[k].thumbnail && pages[k].thumbnail.source;
      if (src && !Domain.isWikipediaPhoto(src)) return src;
    }
  }
  return null;
}

/**
 * いちばん良さそうなロゴの URL を探す。何も無ければ 'none'。
 * 途中で断られて探し切れなかったときは null（見つからなかったと保存せず、次に開いたときに探し直す）
 */
export async function resolveBest(c) {
  let doms = logoDomains(c);
  const wd = await wdLogoAndSite(c.name);
  if (wd.logoUrl && await probe(wd.logoUrl, 3000)) return wd.logoUrl;
  if (wd.domain) doms = pushDomain(doms, wd.domain);
  /* サイト直下の favicon.ico は、無ければ読み込みに失敗するので、あるかどうかを確かめられる */
  for (const d of doms) if (await probe(siteIcon(d), 2500)) return siteIcon(d);
  const wt = wd.failed ? FAIL : await wpThumb(c.name);
  if (wt && wt !== FAIL && await probe(wt, 3000)) return wt;
  if (wd.failed || wt === FAIL) return null;
  return 'none';
}
