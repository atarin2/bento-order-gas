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

test('画像：複数枚のリンクを1枚ずつに分ける', () => {
  assert.deepEqual(Logic.splitImageLinks('', 6), []);
  assert.deepEqual(Logic.splitImageLinks(null, 6), []);
  assert.deepEqual(Logic.splitImageLinks('  AAA  ', 6), ['AAA']);
  assert.deepEqual(Logic.splitImageLinks('AAA BBB', 6), ['AAA', 'BBB']);
  assert.deepEqual(Logic.splitImageLinks('AAA\nBBB\r\n\r\nCCC', 6), ['AAA', 'BBB', 'CCC'], '改行（空の行があってもよい）');
  assert.deepEqual(Logic.splitImageLinks('AAA,BBB、CCC，DDD　EEE', 6), ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'], '読点・全角の空白');
  assert.deepEqual(Logic.splitImageLinks('A B C D E F G H', 6), ['A', 'B', 'C', 'D', 'E', 'F'], '上限まで');
  const link = 'https://drive.google.com/file/d/FILE_ID_00000000000000000/view?usp=sharing';
  assert.deepEqual(Logic.splitImageLinks(link + '\n' + link, 6).map(Logic.extractDriveFileId),
    ['FILE_ID_00000000000000000', 'FILE_ID_00000000000000000'], '共有リンクは途中で切れない');
});

// =====================================================================
// 値段の変更
// =====================================================================

test('値段の変更：変えてよいかの判定', () => {
  assert.deepEqual(Logic.checkPriceChange(500, 500, '５５０'), { ok: true, value: 550 });
  assert.deepEqual(Logic.checkPriceChange(500, '500', 480), { ok: true, value: 480 });
  assert.match(Logic.checkPriceChange(550, 500, 600).message, /ほかの人がすでに変更しています（今は550円）/);
  assert.match(Logic.checkPriceChange(550, undefined, 600).message, /ほかの人がすでに変更/, '画面の値段が届かないときも断る');
  assert.match(Logic.checkPriceChange(500, 500, 500).message, /今の値段（500円）と同じ/);
  assert.match(Logic.checkPriceChange(500, 500, 'abc').message, /値段は数字で/);
  assert.match(Logic.checkPriceChange(500, 500, 0).message, /範囲/);
  assert.match(Logic.checkPriceChange(500, 500, 100001).message, /範囲/);
});

test('値段の変更：直す注文は、同じ店・同じ品名・古い値段のものだけ', () => {
  const orders = [
    { id: 'a', shop: 'A店', item: '日替わり弁当', price: 500 },
    { id: 'b', shop: 'A店', item: '日替わり弁当', price: 480 },   // 1件だけ金額を直してある
    { id: 'c', shop: 'A店', item: 'お茶', price: 500 },
    { id: 'd', shop: 'B店', item: '日替わり弁当', price: 500 },
    { id: 'e', shop: 'A店', item: '日替わり弁当', price: 500 }
  ];
  assert.deepEqual(Logic.pickRepriceTargets(orders, 'A店', '日替わり弁当', 500).map((o) => o.id), ['a', 'e']);
  assert.deepEqual(Logic.pickRepriceTargets(orders, 'A店', '日替わり弁当', 550), []);
});

test('値段の変更：お知らせと履歴', () => {
  const log = [
    { at: '2026-11-20 12:00:00', shop: 'A店', item: '日替わり弁当', from: 480, to: 500, by: '一郎', fixed: 0 },
    { at: '2026-11-27 12:10:00', shop: 'A店', item: '日替わり弁当', from: 500, to: 550, by: '花子', fixed: 2 },
    { at: '2026-11-27 12:11:00', shop: 'B店', item: '日替わり弁当', from: 520, to: 530, by: '次郎', fixed: 0 },
    { at: '2026-11-27 12:12:00', shop: 'A店', item: 'お茶', from: 120, to: 130, by: '次郎', fixed: 0 }
  ];
  const latest = Logic.latestPriceChanges(log, 'A店');
  assert.deepEqual(latest.map((x) => [x.item, x.entry.to]), [['日替わり弁当', 550], ['お茶', 130]]);
  const daily = Logic.findLatestChange(latest, '日替わり弁当');
  assert.equal(Logic.findLatestChange(latest, 'のり弁当'), null);

  // お知らせ：7日以内で、今の値段が変更後のままのときだけ
  assert.deepEqual(Logic.priceNotice(daily, 550, '2026-11-27', 7), { from: 500, to: 550, by: '花子', label: '11/27(金)' });
  assert.ok(Logic.priceNotice(daily, 550, '2026-12-03', 7), '7日目');
  assert.equal(Logic.priceNotice(daily, 550, '2026-12-04', 7), null, '8日目');
  assert.equal(Logic.priceNotice(daily, 560, '2026-11-27', 7), null, 'その後、シートで書き換えられた');
  assert.equal(Logic.priceNotice(null, 550, '2026-11-27', 7), null);
  assert.equal(Logic.priceNotice({ at: 'こわれた日時', from: 1, to: 550, by: '' }, 550, '2026-11-27', 7), null);

  // 履歴：新しい順。元に戻せるのは、その品のいちばん新しい変更で、今の値段が変更後のままのとき
  const menus = [{ item: '日替わり弁当', price: 550 }, { item: 'お茶', price: 140 }];
  assert.deepEqual(Logic.buildPriceHistory(log, 'A店', menus, 10).map((h) => [h.item, h.from, h.to, h.canUndo]), [
    ['お茶', 120, 130, false],          // 今の値段が 140 なので戻せない
    ['日替わり弁当', 500, 550, true],
    ['日替わり弁当', 480, 500, false]   // 古い変更
  ]);
  assert.equal(Logic.buildPriceHistory(log, 'A店', menus, 1).length, 1, '件数の上限');
  assert.deepEqual(Logic.buildPriceHistory(log, 'A店', [], 10).map((h) => h.canUndo), [false, false, false], 'メニューから消えた品');
  assert.deepEqual(Logic.buildPriceHistory([], 'A店', menus, 10), []);
});

// =====================================================================
// 写真の投稿
// =====================================================================

/** JPEG の先頭（FF D8 FF）で始まる、指定した大きさのデータを作る */
function jpegDataUrl(bytes) {
  const data = Buffer.alloc(bytes, 7);
  data[0] = 0xff; data[1] = 0xd8; data[2] = 0xff; data[3] = 0xe0;
  return 'data:image/jpeg;base64,' + data.toString('base64');
}

test('写真：届いたデータの確認（JPEGだけ・大きさの上限）', () => {
  [300, 301, 302].forEach((size) => {
    const res = Logic.checkPhotoData(jpegDataUrl(size), 1000);
    assert.equal(res.ok, true);
    assert.equal(res.value.bytes, size, '大きさを正しく数える（' + size + '）');
    assert.equal(Buffer.from(res.value.base64, 'base64').length, size);
  });
  assert.equal(Logic.checkPhotoData(jpegDataUrl(1000), 1000).ok, true, '上限ちょうど');
  assert.match(Logic.checkPhotoData(jpegDataUrl(1001), 1000).message, /写真が大きすぎます/);
  assert.match(Logic.checkPhotoData(jpegDataUrl(1001), 1000, '小さい画像').message, /小さい画像が大きすぎます/);
  assert.match(Logic.checkPhotoData('', 1000).message, /届きませんでした/);
  assert.match(Logic.checkPhotoData(null, 1000).message, /届きませんでした/);
  assert.match(Logic.checkPhotoData({ length: 5 }, 1000).message, /届きませんでした/);
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString('base64');
  assert.match(Logic.checkPhotoData(png, 1000).message, /届きませんでした/, 'PNG は受け付けない');
  const notJpeg = 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
  assert.match(Logic.checkPhotoData(notJpeg, 1000).message, /読めませんでした/, '中身が JPEG でない');
  assert.match(Logic.checkPhotoData(jpegDataUrl(300) + '"><img src=x>', 1000).message, /読めませんでした/, '余分な文字');
  assert.match(Logic.checkPhotoData(jpegDataUrl(300).slice(0, -1), 1000).message, /読めませんでした/, '途中で切れている');
});

test('写真：小さい画像の文字・フォルダID・ファイル名', () => {
  assert.equal(Logic.safeThumb(jpegDataUrl(30)), jpegDataUrl(30));
  assert.equal(Logic.safeThumb('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(Logic.safeThumb('data:image/svg+xml;base64,AAAA'), '', 'SVG は出さない');
  assert.equal(Logic.safeThumb('https://example.com/a.jpg'), '');
  assert.equal(Logic.safeThumb('javascript:alert(1)'), '');
  assert.equal(Logic.safeThumb(''), '');
  assert.equal(Logic.safeThumb(12345), '');

  assert.equal(Logic.extractDriveFolderId('https://drive.google.com/drive/folders/FOLDER_ID_000000000000?usp=sharing'), 'FOLDER_ID_000000000000');
  assert.equal(Logic.extractDriveFolderId('https://drive.google.com/drive/u/0/folders/FOLDER_ID_000000000000'), 'FOLDER_ID_000000000000');
  assert.equal(Logic.extractDriveFolderId(' FOLDER_ID_000000000000 '), 'FOLDER_ID_000000000000');
  assert.equal(Logic.extractDriveFolderId('写真フォルダ'), '');
  assert.equal(Logic.extractDriveFolderId(''), '');

  assert.equal(Logic.photoFileName('2026-11-27', '日替わり弁当', 'P20261127-3f9a1c2e'), '2026-11-27_日替わり弁当_3f9a1c2e.jpg');
  assert.equal(Logic.photoFileName('2026-11-27', 'A/B:C*D', 'P20261127-3f9a1c2e'), '2026-11-27_A_B_C_D_3f9a1c2e.jpg');
  assert.equal(Logic.photoFileName('2026-11-27', 'あ'.repeat(60), 'P1-12345678').length, '2026-11-27_'.length + 40 + '_12345678.jpg'.length);
});

test('写真：品ごとに新しい順でまとめる', () => {
  const photo = (id, dateKey, item, extra) => Object.assign(
    { id, dateKey, shop: 'A店', item, email: 'a@example.com', by: '一郎', at: dateKey + ' 12:30:00', active: true }, extra || {});
  const photos = [
    photo('p1', '2026-11-20', '日替わり弁当'),
    photo('p2', '2026-11-25', 'のり弁当', { email: 'b@example.com', by: '花子' }),
    photo('p3', '2026-11-26', '日替わり弁当'),
    photo('p4', '2026-11-27', '日替わり弁当', { at: '2026-11-27 12:31:00' }),
    photo('p5', '2026-11-27', '日替わり弁当', { at: '2026-11-27 12:40:00', email: 'B@example.com', by: '花子' }),
    photo('p6', '2026-11-27', '日替わり弁当', { active: false }),             // 消された写真
    photo('p7', '2026-11-27', '日替わり弁当', { shop: 'B店' }),               // ほかの店
    photo('p8', '2026-11-27', 'からあげ弁当', { at: '2026-11-27 12:31:00' }),
    photo('p9', '2026-11-27', 'からあげ弁当', { at: '2026-11-27 12:31:00' })  // 同じ時刻なら、下の行が新しい
  ];
  const index = Logic.buildPhotoIndex(photos, 'A店', '2026-11-27', 'A@example.com', 3);
  assert.deepEqual(index.items.map((g) => [g.item, g.count, g.photos.map((p) => p.id)]), [
    ['日替わり弁当', 4, ['p5', 'p4', 'p3']],   // 4枚あるが、出すのは新しい3枚
    ['からあげ弁当', 2, ['p9', 'p8']],
    ['のり弁当', 1, ['p2']]
  ]);
  assert.deepEqual(index.items[0].photos[0], { id: 'p5', dateKey: '2026-11-27', label: '今日', by: '花子' });
  assert.equal(index.items[0].photos[2].label, '11/26(木)');
  assert.equal(index.mineToday, 4, '今日この人が投稿した枚数（ほかの店の分も数える。消した分は数えない）');
  assert.equal(Logic.buildPhotoIndex(photos, 'A店', '2026-11-27', 'b@example.com', 3).mineToday, 1);
  assert.deepEqual(Logic.buildPhotoIndex([], 'A店', '2026-11-27', 'a@example.com', 3), { mineToday: 0, items: [] });
  assert.deepEqual(Logic.buildPhotoIndex(photos, 'C店', '2026-11-27', '', 3), { mineToday: 0, items: [] });
});

test('追加の選択肢：対象の読み取り・選べるものの絞り込み・選んだものの検証', () => {
  assert.deepEqual(Logic.splitOptionTargets('弁当、 丼,カレー\n単品 '), ['弁当', '丼', 'カレー', '単品']);
  assert.deepEqual(Logic.splitOptionTargets(''), []);
  assert.deepEqual(Logic.splitOptionNames('ご飯大盛り、おかず増し'), ['ご飯大盛り', 'おかず増し']);

  const options = [
    { name: '大盛り', price: 50, targets: ['弁当'] },
    { name: '温め', price: 0, targets: [] },
    { name: 'からあげ追加', price: 80, targets: ['からあげ弁当'] }
  ];
  assert.deepEqual(Logic.optionsForMenu(options, 'からあげ弁当', '弁当').map((o) => o.name), ['大盛り', '温め', 'からあげ追加']);
  assert.deepEqual(Logic.optionsForMenu(options, 'お茶', '').map((o) => o.name), ['温め']);
  assert.deepEqual(Logic.optionsForMenu(undefined, 'お茶', ''), []);

  assert.deepEqual(Logic.checkOptions(['温め', '大盛り', '大盛り', ''], options).value, { names: ['大盛り', '温め'], text: '大盛り、温め', extra: 50 });
  assert.deepEqual(Logic.checkOptions(undefined, options).value, { names: [], text: '', extra: 0 });
  assert.equal(Logic.checkOptions('大盛り', options).ok, false, '配列でなければ断る');
  assert.match(Logic.checkOptions(['特盛'], options).message, /「特盛」は、この品では選べません/);
  const many = [1, 2, 3, 4, 5, 6].map((n) => ({ name: 'o' + n, price: n, targets: [] }));
  assert.match(Logic.checkOptions(many.map((o) => o.name), many).message, /5つまで/);

  assert.deepEqual(Logic.checkOptionPrice('').value, 0);
  assert.equal(Logic.checkOptionPrice('０').value, 0);
  assert.equal(Logic.checkOptionPrice('-10').ok, false);
  assert.equal(Logic.itemLabel('日替わり弁当', '大盛り'), '日替わり弁当（大盛り）');
  assert.equal(Logic.itemLabel('お茶', ''), 'お茶');
});

test('追加の選択肢：金額・集計・自分の注文の差分に追加の値段が入る', () => {
  const orders = [
    order('A', '日替わり弁当', 500, '', { options: '大盛り', extra: 50 }),
    order('B', '日替わり弁当', 500, ''),
    order('C', '日替わり弁当', 500, '少なめ', { options: '大盛り', extra: 50 })
  ];
  assert.equal(Logic.amountOf(orders[0]), 550);
  assert.equal(Logic.sumPrices(orders), 1600);
  const s = Logic.summarizeByItem(orders);
  assert.deepEqual(s.items.map((g) => [g.item, g.options, g.price, g.count, g.subtotal]), [
    ['日替わり弁当', '大盛り', 550, 2, 1100],
    ['日替わり弁当', undefined, 500, 1, 500]
  ]);
  assert.match(Logic.buildPhoneText('A店', '2026-11-27', s), /日替わり弁当（大盛り） ×2（少なめ×1）\n日替わり弁当 ×1\n合計 3個 1,600円/);
  assert.equal(Logic.summarizeByPerson(orders, [])[0].total, 550);

  // 選び直したときだけ更新に入れる。options を省けば変えない
  const current = [{ id: 'x', note: '', options: '大盛り' }];
  assert.deepEqual(Logic.diffMyOrders(current, [{ id: 'x', note: '' }]).toUpdate, []);
  assert.deepEqual(Logic.diffMyOrders(current, [{ id: 'x', note: '', options: { names: ['大盛り'], text: '大盛り', extra: 50 } }]).toUpdate, []);
  const none = { names: [], text: '', extra: 0 };
  assert.deepEqual(Logic.diffMyOrders(current, [{ id: 'x', note: '', options: none }]).toUpdate, [{ id: 'x', note: '', options: none }]);
});
