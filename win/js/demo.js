/*
 * 試すための作り物の会社。本物のデータは入れない。
 * 入れ方は画面と同じ操作（backend.js の route）なので、今のアプリでもこのアプリでも同じ中身になる。
 */
export function fill(route, more) {
  const pad = (n) => ('0' + n).slice(-2);
  const at = (days, hh, mm) => {
    const d = new Date(Date.now() + 9 * 3600000 + days * 86400000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(hh) + ':' + pad(mm);
  };
  const must = (r) => { if (!r.ok) throw new Error(r.error); return r; };
  const add = (f) => must(route('addCompany', f)).company;
  const op = (x, name, args) => {
    const now = route('getData', {}).companies.find((y) => y.id === x.id);
    must(route('mutate', { id: x.id, op: name, args: args || {}, updatedAt: now.updatedAt }));
  };
  const names = ['サンプル商事', 'テスト銀行', 'ダミー電機', 'モック通信', '架空航空', '仮置きシステムズ', '見本製薬', '例題不動産', '試作自動車', '下書き出版', '練習食品', 'もしも保険'];
  names.forEach((n, i) => add({
    name: n, stage: ['ES', 'テスト', '面接'][i % 3], dueAt: at(1 + i * 2, 10 + i % 9, (i % 2) * 30),
    url: i === 0 ? 'https://example.com/mypage' : '', loginId: i === 0 ? 'demo-0001' : ''
  }));
  op(add({ name: 'ひながた建設', stage: '面接' }), 'pass');
  op(add({ name: 'つくりもの鉄道', stage: 'ES' }), 'done');
  op(add({ name: 'おためし証券', stage: '面接' }), 'fail');
  op(add({ name: 'みおくり物産', stage: 'ES' }), 'skip');
  add({ name: '仮想エネルギー', term: '本選考', stage: 'ES', dueAt: at(20, 23, 59) });
  for (let i = 0; i < (more || 0); i++) {
    const c = add({ name: names[i % 12].slice(0, 2) + ['ホールディングス', '技研', '物流', '総合研究所'][i % 4] + (i + 1), stage: ['ES', 'テスト', '面接'][i % 3], dueAt: i % 3 ? at(3 + i % 40, 9 + i % 12, 0) : '' });
    if (i % 3 === 0) op(c, i % 2 ? 'pass' : 'done');
  }
}
