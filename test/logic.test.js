// 純粋関数（src/Logic.gs）のテスト。実行： npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const Logic = require('../src/Logic.gs');

// テスト用の注文を短く書くための関数
function order(name, item, price, note, extra) {
  return Object.assign({ id: name + '-' + item, dateKey: '2026-11-27', email: '', name, item, price, note: note || '' }, extra || {});
}

test('日付：いろいろな書き方を YYYY-MM-DD にそろえる', () => {
  assert.equal(Logic.normalizeDateText('2026/1/5'), '2026-01-05');
  assert.equal(Logic.normalizeDateText('2026-11-27'), '2026-11-27');
  assert.equal(Logic.normalizeDateText('2026年4月1日'), '2026-04-01');
  assert.equal(Logic.normalizeDateText('２０２６／１１／２７'), '2026-11-27');
  assert.equal(Logic.normalizeDateText('2026-02-30'), '', '存在しない日付は空');
  assert.equal(Logic.normalizeDateText('11/27'), '');
  assert.equal(Logic.normalizeDateText(''), '');
});

test('日付：加算・曜日・期間', () => {
  assert.equal(Logic.addDays('2026-11-27', 1), '2026-11-28');
  assert.equal(Logic.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(Logic.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(Logic.weekdayJa('2026-11-27'), '金');
  assert.equal(Logic.shortDateLabel('2026-11-27'), '11/27(金)');
  assert.equal(Logic.isWithinPeriod('2026-11-27', '2026-11-23', '2026-11-27'), true);
  assert.equal(Logic.isWithinPeriod('2026-11-28', '2026-11-23', '2026-11-27'), false);
  assert.equal(Logic.isWithinPeriod('2026-11-29', '2026-11-23', ''), true, '終了日が空なら7日間');
  assert.equal(Logic.isWithinPeriod('2026-11-30', '2026-11-23', ''), false);
  assert.equal(Logic.isWithinPeriod('2026-11-27', '', ''), false);
});

test('時刻：書き方をそろえる・分に直す', () => {
  assert.equal(Logic.normalizeTimeText('9:35'), '09:35');
  assert.equal(Logic.normalizeTimeText('09:35:00'), '09:35');
  assert.equal(Logic.normalizeTimeText('９：３５'), '09:35');
  assert.equal(Logic.normalizeTimeText('9時35分'), '09:35');
  assert.equal(Logic.normalizeTimeText('24:00'), '');
  assert.equal(Logic.normalizeTimeText('9:60'), '');
  assert.equal(Logic.normalizeTimeText('朝'), '');
  assert.equal(Logic.timeToMinutes('09:35'), 575);
  assert.equal(Logic.timeToMinutes('x'), null);
});

test('締切：9:35 締切なら 9:34 まで受け付け、9:35 で締め切る', () => {
  assert.equal(Logic.isClosed(574, '09:35'), false);
  assert.equal(Logic.isClosed(575, '09:35'), true);
  assert.equal(Logic.isClosed(900, '09:35'), true);
  assert.equal(Logic.isClosed(0, '09:35'), false);
});

test('値段の検証', () => {
  assert.deepEqual(Logic.checkPrice(500), { ok: true, value: 500 });
  assert.deepEqual(Logic.checkPrice('500'), { ok: true, value: 500 });
  assert.deepEqual(Logic.checkPrice('1,200円'), { ok: true, value: 1200 });
  assert.deepEqual(Logic.checkPrice('５００'), { ok: true, value: 500 });
  assert.equal(Logic.checkPrice('').ok, false);
  assert.equal(Logic.checkPrice('abc').ok, false);
  assert.equal(Logic.checkPrice('-100').ok, false);
  assert.equal(Logic.checkPrice(0).ok, false);
  assert.equal(Logic.checkPrice(12.5).ok, false);
  assert.equal(Logic.checkPrice('12.5').ok, false);
  assert.equal(Logic.checkPrice(100001).ok, false);
  assert.equal(Logic.checkPrice(NaN).ok, false);
  assert.equal(Logic.checkPrice(null).ok, false);
});

test('受取金額の検証：空欄は未入力として通す', () => {
  assert.deepEqual(Logic.checkReceived(''), { ok: true, value: null });
  assert.deepEqual(Logic.checkReceived(null), { ok: true, value: null });
  assert.deepEqual(Logic.checkReceived('1000'), { ok: true, value: 1000 });
  assert.deepEqual(Logic.checkReceived(0), { ok: true, value: 0 });
  assert.equal(Logic.checkReceived('千円').ok, false);
  assert.equal(Logic.checkReceived(-1).ok, false);
});

test('氏名・品名・備考の検証', () => {
  assert.deepEqual(Logic.checkPersonName('　見本 一郎 '), { ok: true, value: '見本 一郎' });
  assert.equal(Logic.checkPersonName('   ').ok, false);
  assert.equal(Logic.checkPersonName('あ'.repeat(31)).ok, false);
  assert.deepEqual(Logic.checkItemName('のり弁\n大'), { ok: true, value: 'のり弁 大' });
  assert.equal(Logic.checkItemName('').ok, false);
  assert.deepEqual(Logic.checkNote(''), { ok: true, value: '' });
  assert.equal(Logic.checkNote('あ'.repeat(101)).ok, false);
  assert.deepEqual(Logic.checkDeadline('9:35'), { ok: true, value: '09:35' });
  assert.equal(Logic.checkDeadline('きょう').ok, false);
});

test('合計とお釣り', () => {
  const orders = [order('A', '日替わり弁当', 500), order('A', 'お茶', 120)];
  assert.equal(Logic.sumPrices(orders), 620);
  assert.equal(Logic.sumPrices([]), 0);
  assert.equal(Logic.calcChange(1000, 620), 380);
  assert.equal(Logic.calcChange(620, 620), 0);
  assert.equal(Logic.calcChange(500, 620), -120, '不足はマイナス');
  assert.equal(Logic.calcChange(null, 620), null, '未入力なら計算しない');
  assert.equal(Logic.formatYen(1200), '1,200円');
  assert.equal(Logic.formatYen(1234567), '1,234,567円');
  assert.equal(Logic.formatYen(0), '0円');
});

test('品目別の集計：個数・備考の内訳・合計', () => {
  const s = Logic.summarizeByItem([
    order('A', '日替わり弁当', 500, 'ご飯大盛り'),
    order('B', '日替わり弁当', 500),
    order('C', '日替わり弁当', 500, 'ご飯大盛り'),
    order('C', 'からあげ弁当', 550),
    order('D', '日替わり弁当', 480, '', {}),   // 値段がちがえば別の行
  ]);
  assert.equal(s.count, 5);
  assert.equal(s.total, 2530);
  assert.equal(s.items.length, 3);
  assert.deepEqual(s.items[0], { item: '日替わり弁当', price: 500, count: 3, subtotal: 1500, notes: [{ note: 'ご飯大盛り', count: 2 }] });
  assert.equal(s.items[1].item, 'からあげ弁当');
  assert.equal(s.items[2].price, 480);
  const text = Logic.buildPhoneText('見本の店', '2026-11-27', s);
  assert.match(text, /【見本の店】11\/27\(金\)/);
  assert.match(text, /日替わり弁当 ×3（ご飯大盛り×2）/);
  assert.match(text, /合計 5個 2,530円/);
});

test('人別の集計：メールがあればメールで、なければ氏名でまとめる', () => {
  const orders = [
    order('見本 一郎', '日替わり弁当', 500, '', { email: 'A@example.com' }),
    order('見本 花子', 'のり弁当', 400),
    order('見本 一郎', 'お茶', 120, '', { email: 'a@example.com' }),
  ];
  const payments = [
    { email: 'a@example.com', name: '見本 一郎', received: 1000, paid: true, paidBy: '係', paidAt: '2026-11-27 12:00:00', totalAtCheck: 620 },
  ];
  const people = Logic.summarizeByPerson(orders, payments);
  assert.equal(people.length, 2);
  assert.equal(people[0].key, 'e:a@example.com');
  assert.equal(people[0].items.length, 2);
  assert.equal(people[0].total, 620);
  assert.equal(people[0].change, 380);
  assert.equal(people[0].status, 'paid');
  assert.equal(people[0].paidBy, '係');
  assert.equal(people[1].key, 'n:見本 花子');
  assert.equal(people[1].status, 'unpaid');
  assert.equal(people[1].received, null);
  assert.equal(people[1].change, null);
  assert.deepEqual(Logic.totalsOfPeople(people), { people: 2, total: 1020, unpaidPeople: 1, unpaidTotal: 400, reviewPeople: 0 });
});

test('人別の集計：支払い済みの後で合計が変わったら「要確認」、受取が足りなければ不足', () => {
  const orders = [order('A', '日替わり弁当', 500), order('A', 'お茶', 120)];
  const people = Logic.summarizeByPerson(orders, [
    { email: '', name: 'A', received: 500, paid: true, paidBy: '係', paidAt: 'x', totalAtCheck: 500 },
  ]);
  assert.equal(people[0].status, 'review');
  assert.equal(people[0].shortage, true);
  assert.equal(people[0].change, -120);
});

test('日付ごとの未払い', () => {
  const orders = [
    order('A', '弁当', 500, '', { dateKey: '2026-11-25' }),
    order('B', '弁当', 500, '', { dateKey: '2026-11-25' }),
    order('A', '弁当', 450, '', { dateKey: '2026-11-26' }),
    order('A', '弁当', 500, '', { dateKey: '2026-11-24' }),
  ];
  const payments = [
    { dateKey: '2026-11-25', email: '', name: 'A', received: null, paid: true },
    { dateKey: '2026-11-24', email: '', name: 'A', received: null, paid: true },
  ];
  assert.deepEqual(Logic.unpaidByDate(orders, payments), [
    { dateKey: '2026-11-26', label: '11/26(木)', people: 1, total: 450 },
    { dateKey: '2026-11-25', label: '11/25(水)', people: 1, total: 500 },
  ]);
});

test('自分の注文の差分：追加・備考変更・取消に分ける', () => {
  const current = [
    { id: 'a', note: '' },
    { id: 'b', note: '大盛り' },
    { id: 'c', note: '' },
  ];
  const d = Logic.diffMyOrders(current, [
    { id: 'a', note: '' },             // 変更なし
    { id: 'b', note: '少なめ' },       // 備考を変更
    { item: 'お茶', price: 120, note: '' }, // 追加
  ]);
  assert.equal(d.stale, false);
  assert.equal(d.toAdd.length, 1);
  assert.deepEqual(d.toUpdate, [{ id: 'b', note: '少なめ' }]);
  assert.deepEqual(d.toCancel, ['c']);
  assert.deepEqual(Logic.diffMyOrders(current, []).toCancel, ['a', 'b', 'c'], '空で送れば全部取消');
  assert.equal(Logic.diffMyOrders(current, [{ id: 'zzz', note: '' }]).stale, true, '知らないIDは古い画面');
  assert.equal(Logic.diffMyOrders(current, [{ id: 'a', note: '' }, { id: 'a', note: '' }]).stale, true, '同じIDの重複');
});

test('ドライブのURLからファイルIDを取り出す', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_0123-45';
  assert.equal(Logic.extractDriveFileId('https://drive.google.com/file/d/' + id + '/view?usp=sharing'), id);
  assert.equal(Logic.extractDriveFileId('https://drive.google.com/open?id=' + id), id);
  assert.equal(Logic.extractDriveFileId('https://drive.google.com/uc?export=view&id=' + id), id);
  assert.equal(Logic.extractDriveFileId(id), id);
  assert.equal(Logic.extractDriveFileId('https://drive.google.com/drive/folders/' + id), '', 'フォルダは不可');
  assert.equal(Logic.extractDriveFileId('チラシ.jpg'), '');
  assert.equal(Logic.extractDriveFileId(''), '');
});

test('ファイルの種類の判定', () => {
  const max = 4 * 1024 * 1024;
  assert.equal(Logic.classifyFile('image/jpeg', 1000, max), 'image');
  assert.equal(Logic.classifyFile('image/png', max + 1, max), 'too_large');
  assert.equal(Logic.classifyFile('application/pdf', 1000, max), 'pdf');
  assert.equal(Logic.classifyFile('image/heic', 1000, max), 'heic');
  assert.equal(Logic.classifyFile('application/zip', 1000, max), 'unsupported');
});

test('テストモード：切り替えてよい条件', () => {
  assert.equal(Logic.canSwitchUser(false, 'me@example.com', 'me@example.com'), false, '設定が無効なら常に不可');
  assert.equal(Logic.canSwitchUser(false, '', ''), false);
  assert.equal(Logic.canSwitchUser(true, 'me@example.com', 'ME@example.com'), true, '所有者本人');
  assert.equal(Logic.canSwitchUser(true, '', 'me@example.com'), true, 'メールが取れないアクセス');
  assert.equal(Logic.canSwitchUser(true, 'other@example.com', 'me@example.com'), false, 'ほかの教員は不可');
  assert.equal(Logic.canSwitchUser(true, 'other@example.com', ''), false);
});

test('その他：真偽・URL・合言葉', () => {
  assert.equal(Logic.isTrue(true), true);
  assert.equal(Logic.isTrue('true'), true);
  assert.equal(Logic.isTrue('TRUE '), true);
  assert.equal(Logic.isTrue(''), false);
  assert.equal(Logic.isTrue('はい'), false);
  assert.equal(Logic.isFalse('FALSE'), true);
  assert.equal(Logic.isFalse(''), false);
  assert.equal(Logic.safeUrl('https://forms.gle/abc'), 'https://forms.gle/abc');
  assert.equal(Logic.safeUrl('javascript:alert(1)'), '');
  assert.equal(Logic.safeUrl('http://example.com'), '');
  assert.equal(Logic.passphraseMatches('ｂｅｎｔｏ', 'bento'), true);
  assert.equal(Logic.passphraseMatches('bento', 'Bento'), false);
  assert.equal(Logic.passphraseMatches('', ''), false);
  assert.equal(Logic.personKey('A@Example.com', 'x'), 'e:a@example.com');
  assert.equal(Logic.personKey('', ' 見本 '), 'n:見本');
});
