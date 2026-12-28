/*
 * 会社のサイトのドメインと、そこから作るアイコンの URL。文字だけを扱う。
 */
export function hostOf(url) {
  const m = String(url || '').match(/^https?:\/\/(?:www\.)?([^\/?#:]+)/i);
  return m ? m[1].toLowerCase() : null;
}

/* co.jp のように実質2階層の接尾辞。ここまでを会社のドメインとみなす */
const SLD = ['co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'gr.jp', 'co.uk', 'com.au', 'co.kr', 'com.cn', 'com.tw', 'co.th', 'com.sg'];
function apexOf(host) {
  const p = String(host).split('.');
  if (p.length <= 2) return host;
  return p.slice(SLD.includes(p.slice(-2).join('.')) ? -3 : -2).join('.');
}

const ATS = ['rikunabi', 'mynavi', 'recruit.co.jp', 'en-japan', 'doda', 'wantedly', 'openwork', 'jobcan', 'hrmos',
  'herp', 'talentio', 'sonar', 'i-web', 'axol', 'e-syutsugan', 'entryweb', 'career-tasu', 'onecareer', 'offerbox',
  'unistyle', 'gyakukyujin', 'shukatsu', 'job-', 'saiyo', 'workscircle', 'goodfind', 'type.jp', 'athuman', 'jinzai',
  'recme', 'ats-', 'successfactors', 'taleo', 'workday', 'greenhouse', 'lever.co', 'smartrecruiters'];
const ATS_RE = new RegExp(ATS.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
function looksLikeAts(host) {
  return !host || ATS_RE.test(String(host));
}

export function pushDomain(list, host) {
  if (!host || looksLikeAts(host)) return list;
  [host, apexOf(host)].forEach((d) => { if (d && !list.includes(d)) list.push(d); });
  return list;
}

export function logoDomains(c) {
  const list = [];
  const dom = c.domain ? String(c.domain).replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase() : null;
  pushDomain(list, dom);
  pushDomain(list, hostOf(c.url));
  return list;
}

export const ddgIcon = (d) => 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(d) + '.ico';
export const gIcon = (d) => 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(d) + '&sz=256';
export const siteIcon = (d) => 'https://' + d + '/favicon.ico';
