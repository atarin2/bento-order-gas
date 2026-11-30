// サーバー側（src/*.gs）を模擬環境で動かす通しテスト。実行： npm test
// 注文 → 締切 → 集計 → 支払いチェック までの流れと、検証・テストモードの安全策を確かめる。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, jstDate } = require('./gas-mock.js');

const SHOP = 'あおぞら弁当（サンプル）';
const SHOP2 = 'こもれび亭（サンプル）';
const TODAY = '2026-11-27';
const U1 = 'test1@example.com';   // 見本 一郎
const U2 = 'test2@example.com';   // 見本 花子
const U3 = 'test3@example.com';   // 見本 次郎
const U4 = 'test4@example.com';   // 未登録

/** 設定シートの値を書き換える（人が手で書き換えたのと同じ） */
function setSetting(env, key, value) {
  const sheet = env.sheet('設定');
  const index = sheet.rows().findIndex((r) => r['項目'] === key);
  assert.ok(index >= 0, '設定項目がありません: ' + key);
  sheet.put(index + 2, '値', value);
}

/** 初期化済み・テストモード有効・8:30 の環境を作る */
function start(options) {
  const env = createGasEnvironment(Object.assign({ now: TODAY + 'T08:30:00+09:00' }, options));
  env.context.initialize();
  setSetting(env, 'テストモード', 'TRUE');
  return env;
}

/** テスト利用者として呼び出す */
function as(env, email) {
  return (name, req) => env.call(name, Object.assign({}, req, { actAs: email }));
}

/** 今日の店を決めて、注文できる状態にする */
function openShop(env, shop, deadline) {
  return as(env, U1)('apiSetToday', { shop: shop || SHOP, deadline: deadline || '09:35' });
}

function submit(env, email, items, shop) {
  return as(env, email)('apiSubmitMyOrders', { dateKey: TODAY, shop: shop || SHOP, items });
}

const activeOrders = (env) => env.sheet('注文').rows().filter((r) => r['状態'] !== '取消');

// =====================================================================
// 初期化
// =====================================================================

const SHEET_NAMES = ['設定', '利用者', '店', 'メニュー', '追加の選択肢', '献立表', '日別設定', '注文', '支払い', '値段の履歴', '写真'];

/** サンプルの「あおぞら弁当」で、弁当に付く追加の選択肢 */
const OOMORI = [{ name: 'ご飯大盛り', price: 50 }];

test('初期化：11枚のシートとサンプルができる。2回実行しても増えない', () => {
  const env = createGasEnvironment({});
  env.context.initialize();
  const names = env.book.getSheets().map((s) => s.getName());
  assert.deepEqual(names, SHEET_NAMES, '空の「シート1」は消える');
  assert.equal(env.book.getSpreadsheetTimeZone(), 'Asia/Tokyo');
  assert.equal(env.sheet('店').rows().length, 5);
  assert.ok(env.sheet('メニュー').rows().some((r) => r['品名'] === '日替わり弁当'));
  assert.equal(env.sheet('利用者').rows().length, 4);
  const settings = env.sheet('設定').rows();
  assert.equal(String(settings.find((r) => r['項目'] === 'テストモード')['値']).toUpperCase(), 'FALSE', 'テストモードの初期値は無効');
  assert.equal(env.context.showTestModeStatus(), false);

  const before = JSON.stringify(env.book.getSheets().map((s) => s.cells));
  env.context.initialize();
  assert.equal(JSON.stringify(env.book.getSheets().map((s) => s.cells)), before);
});

test('初期化：すでにあるデータは消さない。足りない列だけ足す', () => {
  const env = createGasEnvironment({});
  env.context.initialize();
  const shops = env.sheet('店');
  shops.put(2, '店名', '手で直した店');
  const users = env.sheet('利用者');
  users.cells.forEach((line) => line.splice(2));   // 右の2列を消してしまった想定
  env.context.setupSheets();
  assert.equal(shops.rows()[0]['店名'], '手で直した店');
  assert.deepEqual(users.cells[0], ['メール', '氏名', '登録日時', '更新日時']);
});

test('初期化：前の版で使っていたスプレッドシートにも、データを消さずに新しいシートと設定を足せる', () => {
  const env = start();
  openShop(env);
  submit(env, U1, [{ item: '日替わり弁当' }]);
  // 前の版の状態にする：新しい2枚のシートと、設定の「写真フォルダ」の行が無い
  env.book.deleteSheet(env.sheet('値段の履歴'));
  env.book.deleteSheet(env.sheet('写真'));
  const settings = env.sheet('設定');
  settings.cells = settings.cells.filter((line) => line[0] !== '写真フォルダ');
  assert.throws(() => as(env, U1)('apiBootstrap'), /シート「値段の履歴」がありません。.*初期化/);

  env.context.setupSheets();
  assert.deepEqual(env.book.getSheets().map((s) => s.getName()), SHEET_NAMES);
  assert.ok(settings.rows().some((r) => r['項目'] === '写真フォルダ'));
  assert.equal(String(settings.rows().find((r) => r['項目'] === 'テストモード')['値']).toUpperCase(), 'TRUE', 'すでにある設定の値は変えない');
  assert.equal(as(env, U1)('apiBootstrap').order.myOrders.length, 1, '注文は残っている');
});

test('初期化などの関数は、Webアプリの画面を開いたほかの人からは実行できない', () => {
  const env = start();
  env.sheet('利用者').cells.splice(1);   // 本番の前に、サンプルの利用者を消した想定
  env.state.activeEmail = 'student@example.com';
  ['initialize', 'setupSheets', 'insertSampleData', 'showTestModeStatus'].forEach((name) => {
    assert.throws(() => env.call(name), /スプレッドシートのメニュー/, name);
  });
  assert.equal(env.sheet('利用者').rows().length, 0, 'サンプルの利用者が勝手に戻らない');
  // 設置した人がメニューやエディタから実行するときは、今までどおり動く
  env.state.activeEmail = 'owner@example.com';
  assert.equal(env.call('showTestModeStatus'), true);
  // メールが取れない場面（個人のGmailなど）でも、初期化は止めない
  env.state.activeEmail = '';
  assert.doesNotThrow(() => env.context.initialize());
});

// =====================================================================
// 氏名登録
// =====================================================================

test('未登録の人：店や注文の情報は渡さない。登録するまで操作できない', () => {
  const env = start();
  openShop(env);
  const boot = as(env, U4)('apiBootstrap');
  assert.equal(boot.user.registered, false);
  assert.equal(boot.order, undefined);
  assert.throws(() => submit(env, U4, [{ item: '日替わり弁当' }]), /氏名の登録が必要/);
  assert.throws(() => as(env, U4)('apiStaffView', { dateKey: TODAY }), /氏名の登録が必要/);
  assert.throws(() => as(env, U4)('apiImage', { which: 'flyer' }), /氏名の登録が必要/);
});

test('氏名登録：登録すると次から自動で入る。後から変更できる', () => {
  const env = start();
  openShop(env);
  assert.throws(() => as(env, U4)('apiRegisterName', { name: '  ' }), /氏名を入力/);
  let boot = as(env, U4)('apiRegisterName', { name: ' 見本 五郎 ' });
  assert.equal(boot.user.registered, true);
  assert.equal(boot.user.name, '見本 五郎');
  assert.ok(boot.order, '登録後は注文画面のデータが届く');
  assert.equal(as(env, U4)('apiBootstrap').user.name, '見本 五郎');

  submit(env, U4, [{ item: '日替わり弁当' }]);
  boot = as(env, U4)('apiRegisterName', { name: '見本 五郎（数学）' });
  assert.equal(boot.user.name, '見本 五郎（数学）');
  assert.equal(env.sheet('利用者').rows().filter((r) => r['メール'] === U4).length, 1, '行は増えない');
  assert.equal(activeOrders(env)[0]['氏名'], '見本 五郎（数学）', '今日の注文の氏名も直る');
});

test('氏名登録：同じ氏名の人が別にいるときは断る。代理入力で作られた行は引き継ぐ', () => {
  const env = start();
  assert.throws(() => as(env, U4)('apiRegisterName', { name: '見本 一郎' }), /同じ氏名の人がすでに登録/);
  as(env, U4)('apiRegisterName', { name: '見本 四郎' });   // サンプルの「メール空欄」の人
  const rows = env.sheet('利用者').rows().filter((r) => r['氏名'] === '見本 四郎');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['メール'], U4);
});

test('合言葉：設定されていれば、初回登録で一致が必要', () => {
  const env = start();
  setSetting(env, '合言葉', 'ひるごはん');
  assert.equal(as(env, U4)('apiBootstrap').needPassphrase, true);
  assert.throws(() => as(env, U4)('apiRegisterName', { name: '見本 五郎' }), /合言葉が違います/);
  assert.throws(() => as(env, U4)('apiRegisterName', { name: '見本 五郎', passphrase: 'ちがう' }), /合言葉が違います/);
  assert.equal(as(env, U4)('apiRegisterName', { name: '見本 五郎', passphrase: 'ひるごはん' }).user.registered, true);
  // 登録済みの人の氏名変更には合言葉はいらない
  assert.equal(as(env, U1)('apiRegisterName', { name: '見本 一郎（国語）' }).user.name, '見本 一郎（国語）');
});

// =====================================================================
// 注文 → 締切 → 集計 → 支払い（通し）
// 「書いた文字が勝手に数値や日付に変換される」意地悪な場合でも同じ結果になることを確かめる
// =====================================================================

[false, true].forEach((autoConvert) => {
  const label = autoConvert ? '（自動変換あり）' : '（自動変換なし）';

  test('通し：店の決定 → 注文 → 変更 → 締切 → 集計 → 支払いチェック ' + label, () => {
    const env = start({ autoConvert });

    // --- 店が未設定 ---
    let boot = as(env, U1)('apiBootstrap');
    assert.equal(boot.order.shop, undefined); // null の項目は、画面には届かない
    assert.throws(() => submit(env, U1, [{ item: '日替わり弁当' }]), /今日の店がまだ決まっていません/);

    // --- 今日の店と締切を決める（だれでもできる）---
    let res = as(env, U2)('apiSetToday', { shop: SHOP, deadline: '9:35' });
    assert.equal(res.order.shop.name, SHOP);
    assert.equal(res.order.deadline, '09:35');
    assert.equal(res.order.closed, false);
    assert.equal(res.staff.setting.by, '見本 花子');
    assert.deepEqual(res.order.menus[0], { item: '日替わり弁当', price: 500, kind: '通常', options: OOMORI });

    // --- 注文（複数の品・備考・その他）---
    res = submit(env, U1, [
      { item: '日替わり弁当', price: 1, note: 'ご飯大盛り' },   // 画面から届いた値段（1円）は使わない
      { item: 'お茶' },
      { other: true, item: 'コロッケ', price: '８０', note: '' }
    ]);
    assert.deepEqual(res.order.myOrders.map((o) => [o.item, o.price, o.note]), [
      ['日替わり弁当', 500, 'ご飯大盛り'], ['お茶', 120, ''], ['コロッケ', 80, '']
    ]);
    submit(env, U2, [{ item: '日替わり弁当' }, { other: true, item: 'コロッケ', price: 90 }]);
    submit(env, U3, [{ item: 'からあげ弁当', note: '=1+1' }]);

    // その他で入力した品は、次から候補に出る（同じ品名は増やさない）
    const menuRows = env.sheet('メニュー').rows().filter((r) => r['店名'] === SHOP && r['品名'] === 'コロッケ');
    assert.equal(menuRows.length, 1);
    assert.equal(menuRows[0]['種別'], '手入力');
    assert.equal(menuRows[0]['値段'], 80);
    assert.equal(menuRows[0]['追加者'], '見本 一郎');
    assert.ok(as(env, U3)('apiBootstrap').order.menus.some((m) => m.item === 'コロッケ' && m.kind === '手入力'));

    // 「=」で始まる備考は、数式ではなく文字として保存される
    const formula = env.sheet('注文').rows().find((r) => r['氏名'] === '見本 次郎');
    assert.equal(formula['備考'], '=1+1');

    // --- 締切前の変更：備考の変更・1品取消・1品追加 ---
    const mine = res.order.myOrders;
    res = submit(env, U1, [
      { id: mine[0].id, note: 'ご飯少なめ' },
      { id: mine[2].id, note: '' },
      { item: 'のり弁当' }
    ]);
    assert.deepEqual(res.order.myOrders.map((o) => [o.item, o.note]), [
      ['日替わり弁当', 'ご飯少なめ'], ['コロッケ', ''], ['のり弁当', '']
    ]);
    const cancelled = env.sheet('注文').rows().filter((r) => r['状態'] === '取消');
    assert.equal(cancelled.length, 1, '取消した行は消さずに残す');
    assert.equal(cancelled[0]['品名'], 'お茶');
    assert.equal(cancelled[0]['更新者'], '見本 一郎');

    // ほかの人の注文IDを混ぜても、その注文は変更できない
    const othersId = env.sheet('注文').rows().find((r) => r['氏名'] === '見本 花子')['注文ID'];
    assert.throws(() => submit(env, U1, [{ id: othersId, note: 'いたずら' }]), /ほかの画面で変更/);

    // --- 値段を変えても、すでに入った注文の金額は変わらない ---
    const menuSheet = env.sheet('メニュー');
    const dailyIndex = menuSheet.rows().findIndex((r) => r['店名'] === SHOP && r['品名'] === '日替わり弁当');
    menuSheet.put(dailyIndex + 2, '値段', 530);
    assert.equal(as(env, U1)('apiBootstrap').order.menus[0].price, 530, 'メニューは新しい値段');
    assert.equal(as(env, U1)('apiBootstrap').order.myOrders[0].price, 500, '注文は元の値段のまま');

    // --- 締切 ---
    env.setNow('09:34');
    assert.equal(as(env, U1)('apiBootstrap').order.closed, false);
    env.setNow('09:35');
    assert.equal(as(env, U1)('apiBootstrap').order.closed, true);
    assert.throws(() => submit(env, U1, []), /締切（09:35）を過ぎた/);
    assert.equal(activeOrders(env).length, 6, '締切後の送信では何も変わらない');

    // --- 担当者：集計 ---
    let staff = as(env, U2)('apiStaffView', { dateKey: TODAY }).staff;
    assert.equal(staff.closed, true);
    assert.equal(staff.summary.count, 6);
    assert.equal(staff.summary.total, 500 + 80 + 420 + 500 + 90 + 550);
    const daily = staff.summary.items.find((g) => g.item === '日替わり弁当');
    assert.deepEqual(daily, { item: '日替わり弁当', price: 500, count: 2, subtotal: 1000, notes: [{ note: 'ご飯少なめ', count: 1 }] });
    assert.equal(staff.summary.items.filter((g) => g.item === 'コロッケ').length, 2, '同じ品名でも値段がちがえば別の行');
    assert.match(staff.phoneText, /日替わり弁当 ×2（ご飯少なめ×1）/);
    assert.equal(staff.shop.phone, '000-0000-0001');
    assert.deepEqual(staff.people.map((p) => [p.name, p.total, p.status]), [
      ['見本 一郎', 1000, 'unpaid'], ['見本 花子', 590, 'unpaid'], ['見本 次郎', 550, 'unpaid']
    ]);
    assert.deepEqual(staff.totals, { people: 3, total: 2140, unpaidPeople: 3, unpaidTotal: 2140, reviewPeople: 0 });

    // --- 担当者：締切後でも追加・修正・取消ができる ---
    const p1 = staff.people[0];
    res = as(env, U2)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 一郎', item: { item: 'お茶', note: '' } });
    assert.equal(res.staff.people[0].total, 1120);
    assert.equal(res.staff.people[0].email, U1, '登録済みの氏名にはメールが付く');
    assert.equal(as(env, U1)('apiBootstrap').order.myOrders.length, 4, '本人の画面にも出る');
    const teaId = res.staff.people[0].items[3].id;
    res = as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id: teaId, item: 'お茶（大）', price: '150', note: '冷たいもの' });
    assert.deepEqual(res.staff.people[0].items[3], { id: teaId, item: 'お茶（大）', price: 150, note: '冷たいもの' });
    assert.throws(() => as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id: teaId, item: 'お茶', price: 'ただ', note: '' }), /値段は数字で/);
    res = as(env, U2)('apiStaffCancelOrder', { dateKey: TODAY, id: teaId });
    assert.equal(res.staff.people[0].total, 1000);
    assert.throws(() => as(env, U2)('apiStaffCancelOrder', { dateKey: TODAY, id: teaId }), /見つかりませんでした/);

    // --- 担当者：受取金額 → お釣り → 支払い済み ---
    res = as(env, U2)('apiSetPayment', { dateKey: TODAY, key: p1.key, received: '2000' });
    assert.equal(res.staff.people[0].received, 2000);
    assert.equal(res.staff.people[0].change, 1000);
    assert.equal(res.staff.people[0].status, 'unpaid', '受取金額を入れただけでは支払い済みにならない');
    assert.throws(() => as(env, U2)('apiSetPayment', { dateKey: TODAY, key: p1.key, received: '二千円' }), /受取金額は数字で/);

    env.setNow('12:10');
    res = as(env, U3)('apiSetPayment', { dateKey: TODAY, key: p1.key, paid: true });
    const paid = res.staff.people[0];
    assert.equal(paid.status, 'paid');
    assert.equal(paid.paidBy, '見本 次郎', 'だれがチェックしたか');
    assert.equal(paid.paidAt, '2026-11-27 12:10:00', 'いつチェックしたか');
    assert.equal(paid.received, 2000, '受取金額は残る');
    assert.deepEqual(res.staff.totals, { people: 3, total: 2140, unpaidPeople: 2, unpaidTotal: 1140, reviewPeople: 0 });
    const payRows = env.sheet('支払い').rows();
    assert.equal(payRows.length, 1, '1人1日1行');
    assert.equal(payRows[0]['チェック時の合計'], 1000);

    // 支払い済みの後で注文が変わったら「要確認」になる
    res = as(env, U2)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 一郎', item: { item: 'お茶' } });
    assert.equal(res.staff.people[0].status, 'review');
    assert.equal(res.staff.totals.reviewPeople, 1);

    // チェックを外すと、チェックした人と日時も消える
    res = as(env, U2)('apiSetPayment', { dateKey: TODAY, key: p1.key, paid: false });
    assert.equal(res.staff.people[0].status, 'unpaid');
    assert.equal(res.staff.people[0].paidBy, '');
    // 受取金額を空に戻せる
    res = as(env, U2)('apiSetPayment', { dateKey: TODAY, key: p1.key, received: '' });
    assert.equal(res.staff.people[0].received, undefined);
    assert.equal(res.staff.people[0].change, undefined);

    // 受取金額なしで支払い済みにしてもよい
    res = as(env, U2)('apiSetPayment', { dateKey: TODAY, key: staff.people[1].key, paid: true });
    assert.equal(res.staff.people[1].status, 'paid');
    assert.throws(() => as(env, U2)('apiSetPayment', { dateKey: TODAY, key: 'n:いない人', paid: true }), /注文が見つかりません/);

    // --- 翌日：きのうの未払いが分かる。過去の日付を見返せる ---
    env.setNow('2026-11-28T08:00:00+09:00');
    staff = as(env, U1)('apiStaffView', {}).staff;
    assert.equal(staff.dateKey, '2026-11-28');
    assert.equal(staff.setting, undefined);
    assert.deepEqual(staff.unpaidPast, [{ dateKey: TODAY, label: '11/27(金)', people: 2, total: 1120 + 550 }]);
    const past = as(env, U1)('apiStaffView', { dateKey: TODAY }).staff;
    assert.equal(past.isToday, false);
    assert.equal(past.shop.name, SHOP);
    assert.equal(past.people.length, 3);
    assert.deepEqual(past.unpaidPast, [], '表示中の日は一覧から除く');
    // 過去の日の支払いチェックもできる
    res = as(env, U1)('apiSetPayment', { dateKey: TODAY, key: past.people[2].key, paid: true });
    assert.equal(res.staff.people[2].status, 'paid');
    // 新しい日は、店が決まるまで注文できない
    assert.equal(as(env, U1)('apiBootstrap').order.shop, undefined);

    // 書き込みはすべて排他制御の中で行われ、ロックは必ず解放されている
    assert.ok(env.state.lockCount > 10);
    assert.equal(env.state.lockDepth, 0);
  });
});

// =====================================================================
// 個別の決まり
// =====================================================================

test('注文の検証：メニューにない品・不正な値段・品数の上限・店や日付のずれ', () => {
  const env = start();
  openShop(env);
  assert.throws(() => submit(env, U1, [{ item: 'メニューにない品' }]), /メニューにありません/);
  assert.throws(() => submit(env, U1, [{ other: true, item: 'コロッケ', price: 'abc' }]), /値段は数字で/);
  assert.throws(() => submit(env, U1, [{ other: true, item: 'コロッケ', price: -5 }]), /値段は数字で|範囲/);
  assert.throws(() => submit(env, U1, [{ other: true, item: '', price: 100 }]), /品名を入力/);
  assert.throws(() => submit(env, U1, [{ item: 'お茶', note: 'あ'.repeat(101) }]), /備考は100文字以内/);
  assert.throws(() => submit(env, U1, new Array(11).fill({ item: 'お茶' })), /10品まで/);
  assert.throws(() => as(env, U1)('apiSubmitMyOrders', { dateKey: TODAY, shop: SHOP }), /注文の内容が届きません/);
  assert.throws(() => submit(env, U1, [{ item: 'お茶' }], SHOP2), /今日の店が変更されました/);
  assert.throws(() => as(env, U1)('apiSubmitMyOrders', { dateKey: '2026-11-26', shop: SHOP, items: [] }), /日付が変わりました/);
  // 1つでも不正があれば、ほかの品も書き込まない
  assert.throws(() => submit(env, U1, [{ item: 'お茶' }, { item: 'メニューにない品' }]), /メニューにありません/);
  assert.equal(env.sheet('注文').rows().length, 0);
  assert.equal(env.sheet('メニュー').rows().filter((r) => r['種別'] === '手入力').length, 0);
});

test('店の変更：注文が入っている日に店を変えるときは確認が必要。確認すると既存の注文は取消になる', () => {
  const env = start();
  openShop(env);
  submit(env, U1, [{ item: '日替わり弁当' }]);
  submit(env, U2, [{ item: 'お茶' }]);

  // 締切だけの変更は、そのままできる
  let res = as(env, U3)('apiSetToday', { shop: SHOP, deadline: '10:00' });
  assert.equal(res.order.deadline, '10:00');
  assert.equal(activeOrders(env).length, 2);

  res = as(env, U3)('apiSetToday', { shop: SHOP2, deadline: '10:00' });
  assert.deepEqual(res, { needConfirm: true, orderCount: 2, currentShop: SHOP });
  assert.equal(activeOrders(env).length, 2, '確認前は何も変えない');

  res = as(env, U3)('apiSetToday', { shop: SHOP2, deadline: '10:00', confirmCancel: true });
  assert.equal(res.order.shop.name, SHOP2);
  assert.equal(activeOrders(env).length, 0);
  assert.equal(env.sheet('注文').rows().length, 2, '行は残る');
  assert.equal(env.sheet('日別設定').rows().length, 1, '1日1行');

  assert.throws(() => as(env, U1)('apiSetToday', { shop: '登録のない店', deadline: '09:35' }), /店を選んでください/);
  assert.throws(() => as(env, U1)('apiSetToday', { shop: SHOP, deadline: '25:00' }), /締切時刻は/);
  // 「有効」が FALSE の店は選べない
  env.sheet('店').put(2, '有効', false);
  assert.throws(() => as(env, U1)('apiSetToday', { shop: SHOP, deadline: '09:35' }), /店を選んでください/);
  assert.ok(!as(env, U1)('apiStaffView', {}).staff.shopNames.includes(SHOP));
});

test('代理入力：端末を使わない人の分を、氏名を指定して追加できる', () => {
  const env = start();
  assert.throws(() => as(env, U1)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 四郎', item: { item: 'お茶' } }), /先に今日の店を決めて/);
  openShop(env);
  env.setNow('10:00');   // 締切後

  let res = as(env, U1)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 四郎', item: { item: '日替わり弁当', note: 'ご飯大盛り' } });
  assert.deepEqual(res.staff.people.map((p) => [p.key, p.name, p.total]), [['n:見本 四郎', '見本 四郎', 500]]);
  assert.equal(env.sheet('注文').rows()[0]['入力者'], '見本 一郎');

  // 初めての氏名は利用者シートに足され、次から候補に出る
  res = as(env, U1)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 六郎', item: { other: true, item: '特製弁当', price: 800 } });
  assert.ok(res.staff.names.includes('見本 六郎'));
  assert.equal(env.sheet('利用者').rows().filter((r) => r['氏名'] === '見本 六郎').length, 1);
  as(env, U1)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 六郎', item: { item: 'お茶' } });
  assert.equal(env.sheet('利用者').rows().filter((r) => r['氏名'] === '見本 六郎').length, 1, '2回目は増えない');
  assert.ok(res.staff.customMenus.some((m) => m.item === '特製弁当'), '代理入力の「その他」も候補に入る');

  // メールのない人の支払いチェックもできる
  res = as(env, U1)('apiSetPayment', { dateKey: TODAY, key: 'n:見本 四郎', received: 1000, paid: true });
  assert.equal(res.staff.people[0].change, 500);
  assert.equal(res.staff.people[0].status, 'paid');

  assert.throws(() => as(env, U1)('apiStaffAddOrder', { dateKey: TODAY, personName: '', item: { item: 'お茶' } }), /氏名を入力/);
  assert.throws(() => as(env, U1)('apiStaffAddOrder', { dateKey: '2026-11-30', personName: '見本 四郎', item: { item: 'お茶' } }), /未来の日付/);
  assert.throws(() => as(env, U1)('apiStaffAddOrder', { dateKey: '2026-11-20', personName: '見本 四郎', item: { item: 'お茶' } }), /店が設定されていない/);
  assert.throws(() => as(env, U1)('apiStaffAddOrder', { dateKey: 'きょう', personName: '見本 四郎', item: { item: 'お茶' } }), /日付が正しくありません/);
});

test('メニューの分類：書いてあれば画面に渡す。空欄なら付けない。前の版のシートにも列を足せる', () => {
  const env = start();
  openShop(env);
  const menuSheet = env.sheet('メニュー');
  // 手で分類を書く（あおぞら弁当の1行目と5行目）
  menuSheet.put(2, '分類', '弁当');
  menuSheet.put(6, '分類', '　飲み物 ');
  let menus = as(env, U1)('apiBootstrap').order.menus;
  assert.deepEqual(menus[0], { item: '日替わり弁当', price: 500, kind: '通常', group: '弁当', options: OOMORI });
  assert.deepEqual(menus[1].group, undefined, '空欄なら付けない');
  assert.equal(menus[4].group, '飲み物', '前後の空白は取る');
  assert.equal(as(env, U1)('apiStaffView', { dateKey: TODAY }).staff.menus[0].group, '弁当');

  // 「その他」から増えた品には分類が付かない
  submit(env, U1, [{ other: true, item: 'コロッケ', price: 80 }]);
  menus = as(env, U1)('apiBootstrap').order.menus;
  assert.deepEqual(menus[menus.length - 1], { item: 'コロッケ', price: 80, kind: '手入力', ordered: 1 });

  // 前の版のシート（「分類」の列が無い）：分かるエラーを出し、メニューから列を足せば動く
  const col = menuSheet.cells[0].indexOf('分類');
  menuSheet.cells.forEach((line) => line.splice(col, 1));
  assert.throws(() => as(env, U1)('apiBootstrap'), /シート「メニュー」に列「分類」がありません。.*不足しているシート・列を作る/);
  env.context.setupSheets();
  assert.equal(menuSheet.cells[0][menuSheet.cells[0].length - 1], '分類', '右端に足される');
  assert.equal(as(env, U1)('apiBootstrap').order.menus[0].group, undefined);
  assert.equal(as(env, U1)('apiBootstrap').order.myOrders.length, 1, '注文は残っている');
});

test('手入力メニューの修正と削除：通常のメニューは対象外', () => {
  const env = start();
  openShop(env);
  submit(env, U1, [{ other: true, item: 'ころっけ', price: 80 }]);

  let res = as(env, U2)('apiMenuUpdate', { dateKey: TODAY, shop: SHOP, item: 'ころっけ', newItem: 'コロッケ', newPrice: 90 });
  assert.deepEqual(res.staff.customMenus.map((m) => [m.item, m.price]), [['コロッケ', 90]]);
  assert.equal(res.order.myOrders.length, 0, '花子の注文はない');
  assert.equal(as(env, U1)('apiBootstrap').order.myOrders[0].item, 'ころっけ', '入力済みの注文は変わらない');

  assert.throws(() => as(env, U2)('apiMenuUpdate', { dateKey: TODAY, shop: SHOP, item: 'コロッケ', newItem: 'お茶', newPrice: 90 }), /すでにメニューにあります/);
  assert.throws(() => as(env, U2)('apiMenuUpdate', { dateKey: TODAY, shop: SHOP, item: 'お茶', newItem: 'お茶', newPrice: 1 }), /スプレッドシートの「メニュー」シートで直接編集/);
  assert.throws(() => as(env, U2)('apiMenuDelete', { dateKey: TODAY, shop: SHOP, item: 'お茶' }), /直接編集/);
  assert.throws(() => as(env, U2)('apiMenuDelete', { dateKey: TODAY, shop: SHOP, item: 'ないもの' }), /見つかりませんでした/);

  // 値段を変えたときは、値段の履歴にも残る（品名だけの変更では残らない）
  assert.deepEqual(env.sheet('値段の履歴').rows().map((r) => [r['品名'], r['前の値段'], r['新しい値段'], r['変更者'], r['今日の注文の修正']]),
    [['コロッケ', 80, 90, '見本 花子', 0]]);
  as(env, U2)('apiMenuUpdate', { dateKey: TODAY, shop: SHOP, item: 'コロッケ', newItem: 'コロッケ（大）', newPrice: 90 });
  as(env, U2)('apiMenuUpdate', { dateKey: TODAY, shop: SHOP, item: 'コロッケ（大）', newItem: 'コロッケ', newPrice: 90 });
  assert.equal(env.sheet('値段の履歴').rows().length, 1);

  const before = env.sheet('メニュー').rows().length;
  res = as(env, U2)('apiMenuDelete', { dateKey: TODAY, shop: SHOP, item: 'コロッケ' });
  assert.equal(res.staff.customMenus.length, 0);
  assert.equal(env.sheet('メニュー').rows().length, before - 1);
  assert.ok(!res.order.menus.some((m) => m.item === 'コロッケ'));
});

test('テストモード：無効なら切り替えられない。有効でも所有者本人かメール不明のアクセスだけ', () => {
  // 無効（初期値）：actAs を送っても無視される
  let env = createGasEnvironment({ now: TODAY + 'T08:30:00+09:00', activeEmail: 'owner@example.com' });
  env.context.initialize();
  let boot = env.call('apiBootstrap', { actAs: U1 });
  assert.equal(boot.test.enabled, false);
  assert.equal(boot.user.email, 'owner@example.com');
  assert.equal(boot.user.registered, false);

  // 無効で、メールも取れない：使えない
  env.state.activeEmail = '';
  boot = env.call('apiBootstrap', { actAs: U1 });
  assert.equal(boot.error, 'no_email');
  assert.throws(() => env.call('apiStaffView', { actAs: U1 }), /メールアドレスを取得できません/);
  assert.throws(() => env.call('apiRegisterName', { name: '見本 五郎', actAs: U1 }), /メールアドレスを取得できません/);

  // 有効・所有者本人：切り替えられる
  env = start({ activeEmail: 'owner@example.com', ownerEmail: 'owner@example.com' });
  boot = env.call('apiBootstrap', { actAs: U2 });
  assert.equal(boot.test.enabled, true);
  assert.equal(boot.test.current, U2);
  assert.equal(boot.user.name, '見本 花子');
  assert.equal(env.call('apiBootstrap', {}).user.email, 'owner@example.com', '指定しなければ本人');
  // 一覧にないアドレスにはなれない
  assert.equal(env.call('apiBootstrap', { actAs: 'someone@real.example.jp' }).user.email, 'owner@example.com');

  // 有効・ほかの教員（学校で設定を戻し忘れた場合）：切り替えられない
  env.state.activeEmail = 'teacher@example.com';
  boot = env.call('apiBootstrap', { actAs: U2 });
  assert.equal(boot.test.enabled, false);
  assert.equal(boot.user.email, 'teacher@example.com');
  assert.equal(boot.user.registered, false);

  // 有効・メール不明（個人のGmailで自分以外が開いた場合）：テスト利用者として動く
  env.state.activeEmail = '';
  boot = env.call('apiBootstrap', {});
  assert.equal(boot.test.enabled, true);
  assert.equal(boot.user.email, U1);
});

test('手で入力された値：Date型の日付や時刻、文字の値段、列の並べ替えにも耐える', () => {
  const env = start();
  openShop(env);
  // 締切時刻のセルが「時刻」として保存されている（Date型で返る）
  env.sheet('日別設定').put(2, '締切時刻', jstDate(1899, 12, 30, 9, 50, 0));
  env.sheet('日別設定').put(2, '日付', jstDate(2026, 11, 27));
  assert.equal(as(env, U1)('apiBootstrap').order.deadline, '09:50');

  // メニューを手で足す：値段が文字、種別や表示順は空欄
  env.sheet('メニュー').putRow({ '店名': SHOP, '品名': '手で足した弁当', '値段': '６８０円' });
  env.sheet('メニュー').putRow({ '店名': SHOP, '品名': '値段のない品', '値段': '' });
  env.sheet('メニュー').putRow({ '店名': SHOP, '品名': '時価の品', '値段': '時価' });
  const menus = as(env, U1)('apiBootstrap').order.menus;
  assert.deepEqual(menus.find((m) => m.item === '手で足した弁当'), { item: '手で足した弁当', price: 680, kind: '通常' });
  assert.ok(!menus.some((m) => m.item === '値段のない品' || m.item === '時価の品'), '値段が数字でない行は出さない');

  // 列を並べ替えても動く
  env.sheet('注文').swapColumns('注文ID', '備考');
  env.sheet('メニュー').swapColumns('店名', '値段');
  const res = submit(env, U1, [{ item: '手で足した弁当', note: '箸なし' }]);
  assert.deepEqual(res.order.myOrders.map((o) => [o.item, o.price, o.note]), [['手で足した弁当', 680, '箸なし']]);
  assert.equal(env.sheet('注文').cells[0][0], '備考');
  assert.equal(env.sheet('注文').cells[1][0], '箸なし');

  // 献立表：日付が Date型でも、期間内なら表示対象になる
  env.sheet('献立表').putRow({ '店名': SHOP, '開始日': jstDate(2026, 11, 23), '終了日': '', '画像': 'FILE_WEEKLY_IMAGE_000000000000' });
  assert.equal(as(env, U1)('apiBootstrap').order.hasWeekly, true);
  env.sheet('献立表').put(2, '開始日', '2026/11/16');
  assert.equal(as(env, U1)('apiBootstrap').order.hasWeekly, false, '期間外は出さない');

  // 列を消してしまったら、分かるエラーを出す
  env.sheet('注文').cells[0][0] = 'びこう';
  assert.throws(() => as(env, U1)('apiBootstrap'), /シート「注文」に列「備考」がありません/);
});

test('画像：ドライブの画像はデータとして返す。PDFはリンク、HEICや読めないURLは理由を返す', () => {
  const env = start();
  const png = env.makePng(4, 4, () => [200, 100, 50]);
  env.addFile('FILE_PNG_0000000000000000000', 'image/png', png);
  env.addFile('FILE_PDF_0000000000000000000', 'application/pdf', Buffer.from('%PDF'));
  env.addFile('FILE_HEIC_000000000000000000', 'image/heic', Buffer.from('x'));
  env.addFile('FILE_BIG_0000000000000000000', 'image/jpeg', Buffer.alloc(4 * 1024 * 1024 + 1));
  const image = (which) => as(env, U1)('apiImage', { which });

  assert.deepEqual(image('flyer'), { kind: 'none' }, '店が未設定');
  openShop(env);
  assert.deepEqual(image('flyer'), { kind: 'none' }, 'チラシ未登録');
  assert.equal(as(env, U1)('apiBootstrap').order.hasFlyer, false);

  const shops = env.sheet('店');
  shops.put(2, 'チラシ画像', 'https://drive.google.com/file/d/FILE_PNG_0000000000000000000/view?usp=sharing');
  assert.equal(as(env, U1)('apiBootstrap').order.hasFlyer, true);
  const res = image('flyer');
  assert.equal(res.kind, 'image');
  assert.equal(res.dataUrl, 'data:image/png;base64,' + png.toString('base64'));

  shops.put(2, 'チラシ画像', 'FILE_PDF_0000000000000000000');
  assert.deepEqual(image('flyer'), { kind: 'pdf', url: 'https://drive.google.com/file/d/FILE_PDF_0000000000000000000/view' });
  shops.put(2, 'チラシ画像', 'FILE_HEIC_000000000000000000');
  assert.match(image('flyer').message, /HEIC形式の画像は表示できません/);
  shops.put(2, 'チラシ画像', 'FILE_BIG_0000000000000000000');
  assert.equal(image('flyer').kind, 'link');
  shops.put(2, 'チラシ画像', 'FILE_UNKNOWN_000000000000000');
  assert.match(image('flyer').message, /画像ファイルを開けませんでした/);
  shops.put(2, 'チラシ画像', 'チラシ.jpg');
  assert.match(image('flyer').message, /URLを読み取れませんでした/);

  env.sheet('献立表').putRow({ '店名': SHOP, '開始日': '2026/11/23', '終了日': '2026/11/27', '画像': 'FILE_PNG_0000000000000000000' });
  assert.equal(image('weekly').kind, 'image');
});

test('画像：1つの店にチラシが複数枚あるときは、空白・改行・読点で区切って並べ、1枚ずつ読む', () => {
  const env = start();
  const page = (n) => env.makePng(4, 4, () => [n * 40, 100, 50]);
  ['1', '2', '3'].forEach((n) => env.addFile('FILE_PAGE' + n + '_00000000000000000', 'image/png', page(Number(n))));
  env.addFile('FILE_PDF_0000000000000000000', 'application/pdf', Buffer.from('%PDF'));
  const image = (which, index) => as(env, U1)('apiImage', index === undefined ? { which } : { which, index });
  openShop(env);

  const shops = env.sheet('店');
  // 1枚だけ（今までどおり）
  shops.put(2, 'チラシ画像', 'FILE_PAGE1_00000000000000000');
  let view = as(env, U1)('apiBootstrap').order;
  assert.deepEqual([view.hasFlyer, view.flyerCount], [true, 1]);
  assert.equal(image('flyer').dataUrl, 'data:image/png;base64,' + page(1).toString('base64'), '枚数を指定しなければ1枚目');
  assert.deepEqual(image('flyer', 1), { kind: 'none' });

  // 3枚：共有リンク・改行・全角の空白・読点が混ざっていてもよい。PDFが混ざっていれば、その1枚だけリンクになる
  shops.put(2, 'チラシ画像',
    'https://drive.google.com/file/d/FILE_PAGE1_00000000000000000/view?usp=sharing\nFILE_PAGE2_00000000000000000　FILE_PDF_0000000000000000000、FILE_PAGE3_00000000000000000');
  view = as(env, U1)('apiBootstrap').order;
  assert.deepEqual([view.hasFlyer, view.flyerCount], [true, 4]);
  assert.equal(image('flyer', 0).dataUrl, 'data:image/png;base64,' + page(1).toString('base64'));
  assert.equal(image('flyer', 1).dataUrl, 'data:image/png;base64,' + page(2).toString('base64'));
  assert.equal(image('flyer', 2).kind, 'pdf');
  assert.equal(image('flyer', 3).dataUrl, 'data:image/png;base64,' + page(3).toString('base64'));
  assert.deepEqual(image('flyer', 4), { kind: 'none' }, '範囲の外');
  assert.deepEqual(image('flyer', -1), { kind: 'none' });
  assert.equal(image('flyer', 'abc').dataUrl, image('flyer', 0).dataUrl, '読めない番号は1枚目として扱う');

  // 1枚がまちがっていても、ほかの画像は表示できる
  shops.put(2, 'チラシ画像', 'チラシ.jpg FILE_PAGE2_00000000000000000');
  assert.match(image('flyer', 0).message, /URLを読み取れませんでした/);
  assert.equal(image('flyer', 1).kind, 'image');

  // 枚数の上限（6枚まで）
  shops.put(2, 'チラシ画像', new Array(8).fill('FILE_PAGE1_00000000000000000').join(' '));
  assert.equal(as(env, U1)('apiBootstrap').order.flyerCount, 6);
  assert.deepEqual(image('flyer', 6), { kind: 'none' });

  // 献立表も、同じように複数枚を並べられる
  env.sheet('献立表').putRow({ '店名': SHOP, '開始日': '2026/11/23', '終了日': '', '画像': 'FILE_PAGE1_00000000000000000\nFILE_PAGE2_00000000000000000' });
  view = as(env, U1)('apiBootstrap').order;
  assert.deepEqual([view.hasWeekly, view.weeklyCount], [true, 2]);
  assert.equal(image('weekly', 1).dataUrl, 'data:image/png;base64,' + page(2).toString('base64'));
});

// =====================================================================
// 値段の変更
// =====================================================================

[false, true].forEach((autoConvert) => {
  const label = autoConvert ? '（自動変換あり）' : '（自動変換なし）';

  test('値段の変更：すぐ反映されて履歴が残る。直すのは今日の古い値段の注文だけ。元に戻せる ' + label, () => {
    const env = start({ autoConvert });
    const YESTERDAY = '2026-11-26';
    const dailyPrices = (name, dateKey) => as(env, U1)('apiStaffView', { dateKey }).staff.people
      .filter((p) => p.name === name)
      .map((p) => p.items.filter((i) => i.item === '日替わり弁当').map((i) => i.price))[0];
    const person = (res, name) => res.staff.people.find((p) => p.name === name);

    // きのうの注文（値段を変えても、これは変わってはいけない）
    env.setNow(YESTERDAY + 'T08:30:00+09:00');
    openShop(env);
    as(env, U1)('apiSubmitMyOrders', { dateKey: YESTERDAY, shop: SHOP, items: [{ item: '日替わり弁当' }] });

    // 今日の注文
    env.setNow('08:30');
    openShop(env);
    submit(env, U1, [{ item: '日替わり弁当' }, { item: 'お茶' }]);
    submit(env, U2, [{ item: '日替わり弁当', note: 'ご飯大盛り' }]);
    submit(env, U3, [{ item: '日替わり弁当' }]);
    // 次郎の分は、担当者が1件だけ金額を直してある
    let staff = as(env, U1)('apiStaffView', { dateKey: TODAY }).staff;
    const jiroItem = staff.people.find((p) => p.name === '見本 次郎').items[0];
    as(env, U1)('apiStaffUpdateOrder', { dateKey: TODAY, id: jiroItem.id, item: '日替わり弁当', price: 480, note: '' });
    // 一郎は支払い済み（合計 620円）
    as(env, U1)('apiSetPayment', { dateKey: TODAY, key: 'e:' + U1, received: 1000, paid: true });

    // 画面には「今日この値段で入っている注文」の件数が出る（値段を変える画面で使う）
    assert.deepEqual(as(env, U2)('apiBootstrap').order.menus[0], { item: '日替わり弁当', price: 500, kind: '通常', options: OOMORI, ordered: 2 });

    // --- 値段を変える（締切後でも、だれでもできる）---
    env.setNow('12:10');
    let res = as(env, U2)('apiChangePrice', { shop: SHOP, item: '日替わり弁当', expectedPrice: 500, newPrice: '５５０', fixToday: true, dateKey: TODAY });
    assert.equal(res.fixed, 2);
    assert.deepEqual(res.order.menus[0], {
      item: '日替わり弁当', price: 550, kind: '通常', options: OOMORI, ordered: 2,
      changed: { from: 500, to: 550, by: '見本 花子', label: '11/27(金)' }
    });
    assert.deepEqual(dailyPrices('見本 一郎', TODAY), [550]);
    assert.deepEqual(dailyPrices('見本 花子', TODAY), [550]);
    assert.deepEqual(dailyPrices('見本 次郎', TODAY), [480], '1件ずつ金額を直してあった注文は変えない');
    assert.deepEqual(dailyPrices('見本 一郎', YESTERDAY), [500], '過去の日の注文は変えない');
    assert.equal(person(res, '見本 一郎').status, 'review', '支払い済みだった人は「要確認」になる');
    assert.equal(person(res, '見本 一郎').total, 670);
    const fixedRow = env.sheet('注文').rows().find((r) => r['氏名'] === '見本 花子');
    assert.equal(fixedRow['更新者'], '見本 花子', '注文の行にも、だれが直したかが残る');

    // 履歴：だれが・いつ・いくらからいくらへ
    assert.deepEqual(env.sheet('値段の履歴').rows(), [{
      '日時': '2026-11-27 12:10:00', '店名': SHOP, '品名': '日替わり弁当',
      '前の値段': 500, '新しい値段': 550, '変更者': '見本 花子', '今日の注文の修正': 2
    }]);
    assert.deepEqual(res.staff.priceHistory, [
      { at: '2026-11-27 12:10:00', item: '日替わり弁当', from: 500, to: 550, by: '見本 花子', fixed: 2, canUndo: true }
    ]);

    // --- 断る場合：どれも何も書き込まない ---
    const change = (email, req) => as(env, email)('apiChangePrice', Object.assign({ shop: SHOP, item: '日替わり弁当' }, req));
    assert.throws(() => change(U3, { expectedPrice: 500, newPrice: 600 }), /ほかの人がすでに変更しています（今は550円）/, '古い画面からの変更');
    assert.throws(() => change(U3, { expectedPrice: 550, newPrice: 550 }), /今の値段（550円）と同じ/);
    assert.throws(() => change(U3, { expectedPrice: 550, newPrice: 'たかい' }), /値段は数字で/);
    assert.throws(() => change(U3, { expectedPrice: 550, newPrice: 0 }), /範囲/);
    assert.throws(() => change(U3, { item: 'ないもの', expectedPrice: 550, newPrice: 600 }), /見つかりませんでした/);
    assert.throws(() => change(U3, { shop: SHOP2, item: 'お茶', expectedPrice: 120, newPrice: 130 }), /見つかりませんでした/, 'ほかの店には無い品');
    assert.throws(() => change(U4, { expectedPrice: 550, newPrice: 600 }), /氏名の登録が必要/);
    assert.equal(env.sheet('値段の履歴').rows().length, 1);
    assert.equal(as(env, U1)('apiBootstrap').order.menus[0].price, 550);

    // --- 今日の注文は直さない、という選び方もできる ---
    res = change(U3, { item: 'お茶', expectedPrice: 120, newPrice: 130, fixToday: false });
    assert.equal(res.fixed, 0);
    assert.equal(res.staff, undefined, '担当者タブの日付を渡さなければ、注文タブの分だけ返る');
    const tea = res.order.menus.find((m) => m.item === 'お茶');
    assert.deepEqual(tea, { item: 'お茶', price: 130, kind: '通常', changed: { from: 120, to: 130, by: '見本 次郎', label: '11/27(金)' } });
    assert.equal(as(env, U1)('apiBootstrap').order.myOrders.find((o) => o.item === 'お茶').price, 120, '入っている注文は120円のまま');

    // --- 元に戻す（前の値段を指定して、同じ操作をする）---
    res = change(U1, { expectedPrice: 550, newPrice: 500, fixToday: true, dateKey: TODAY });
    assert.equal(res.fixed, 2);
    assert.deepEqual(dailyPrices('見本 一郎', TODAY), [500]);
    assert.deepEqual(dailyPrices('見本 次郎', TODAY), [480]);
    assert.equal(person(res, '見本 一郎').status, 'paid', '合計が支払い済みにしたときと同じに戻れば「要確認」も消える');
    assert.deepEqual(res.staff.priceHistory.map((h) => [h.item, h.from, h.to, h.by, h.canUndo]), [
      ['日替わり弁当', 550, 500, '見本 一郎', true],
      ['お茶', 120, 130, '見本 次郎', true],
      ['日替わり弁当', 500, 550, '見本 花子', false]   // その品のいちばん新しい変更だけ、元に戻せる
    ]);

    // --- スプレッドシートで直接値段を書き換えたら、お知らせと「元に戻す」は出さない ---
    const menuSheet = env.sheet('メニュー');
    const teaRow = menuSheet.rows().findIndex((r) => r['店名'] === SHOP && r['品名'] === 'お茶') + 2;
    menuSheet.put(teaRow, '値段', 140);
    staff = as(env, U1)('apiStaffView', { dateKey: TODAY }).staff;
    assert.equal(staff.menus.find((m) => m.item === 'お茶').changed, undefined);
    assert.equal(staff.priceHistory.find((h) => h.item === 'お茶').canUndo, false);
    menuSheet.put(teaRow, '値段', 130);

    // --- お知らせは7日間だけ出す ---
    const teaNotice = (iso) => {
      env.setNow(iso);
      openShop(env);
      return as(env, U1)('apiBootstrap').order.menus.find((m) => m.item === 'お茶').changed;
    };
    assert.ok(teaNotice('2026-12-03T08:00:00+09:00'), '7日目までは出る');
    assert.equal(teaNotice('2026-12-04T08:00:00+09:00'), undefined, '8日目からは出ない');
    // 過去の日を表示しているときも、メニューの「今日の件数」は今日の注文から数える
    assert.equal(as(env, U1)('apiStaffView', { dateKey: TODAY }).staff.menus[0].ordered, undefined);

    assert.equal(env.state.lockDepth, 0);
  });
});

// =====================================================================
// 写真の投稿
// =====================================================================

/** JPEG の先頭（FF D8 FF）で始まる、指定した大きさのデータ。本物の写真の代わりに使う */
function jpeg(bytes, fill) {
  const data = Buffer.alloc(bytes, fill || 7);
  data[0] = 0xff; data[1] = 0xd8; data[2] = 0xff; data[3] = 0xe0;
  return 'data:image/jpeg;base64,' + data.toString('base64');
}
const PHOTO = jpeg(5000, 1);
const THUMB = jpeg(800, 2);

/** 写真を投稿する（指定しなかった項目は、ふつうの値を使う） */
function upload(env, email, req) {
  return as(env, email)('apiPhotoUpload', Object.assign({ dateKey: TODAY, shop: SHOP, item: '日替わり弁当', image: PHOTO, thumb: THUMB }, req));
}

[false, true].forEach((autoConvert) => {
  const label = autoConvert ? '（自動変換あり）' : '（自動変換なし）';

  test('写真：投稿 → 一覧 → 大きい画像 → 削除 ' + label, () => {
    const env = start({ autoConvert });

    // --- 店が決まる前は投稿できない ---
    assert.deepEqual(as(env, U1)('apiPhotos'), { dateKey: TODAY, shop: '', items: [], remaining: 5, perDay: 5 });
    assert.throws(() => upload(env, U1), /今日の店がまだ決まっていない/);
    openShop(env);
    assert.deepEqual(as(env, U1)('apiPhotos').items, []);

    // --- 投稿（締切の後でもできる）---
    env.setNow('12:30');
    let view = upload(env, U1);
    assert.equal(view.items.length, 1);
    const first = view.items[0].photos[0];
    assert.match(first.id, /^P20261127-[0-9a-f]{8}$/);
    assert.deepEqual(view.items[0], {
      item: '日替わり弁当', count: 1, thumb: THUMB,
      photos: [{ id: first.id, dateKey: TODAY, label: '今日', by: '見本 一郎' }]
    });
    assert.equal(view.remaining, 4);

    // ドライブ：フォルダが自動で1つ作られ、設定シートに書き込まれる。写真はその中に入る
    const folderIds = Object.keys(env.state.folders).filter((id) => id !== 'ROOT');
    assert.equal(folderIds.length, 1);
    assert.equal(env.state.folders[folderIds[0]].name, '弁当注文の写真');
    assert.equal(env.sheet('設定').rows().find((r) => r['項目'] === '写真フォルダ')['値'], 'https://drive.google.com/drive/folders/' + folderIds[0]);
    const row = env.sheet('写真').rows()[0];
    const file = env.state.files[row['ファイルID']];
    assert.deepEqual(file.parents, folderIds);
    assert.equal(file.mime, 'image/jpeg');
    assert.equal(file.name, '2026-11-27_日替わり弁当_' + first.id.slice(-8) + '.jpg');
    assert.ok(Buffer.from(file.bytes).equals(Buffer.from(PHOTO.split(',')[1], 'base64')), '届いた写真がそのまま保存される');
    assert.deepEqual(
      [row['写真ID'], row['店名'], row['品名'], row['投稿者メール'], row['投稿者'], row['投稿日時'], row['状態'], row['小さい画像']],
      [first.id, SHOP, '日替わり弁当', U1, '見本 一郎', '2026-11-27 12:30:00', '公開', THUMB]);

    // --- 2枚目・3枚目（別の人）。フォルダは増えない。品は、新しい写真がある順 ---
    upload(env, U2, { item: 'お茶' });
    view = upload(env, U2);
    // 写真フォルダは1つだけ。スプレッドシートの場所が分からない模擬環境では、マイドライブの直下に作る
    const photoFolders = Object.values(env.state.folders).filter((f) => f.name === '弁当注文の写真');
    assert.equal(photoFolders.length, 1);
    assert.equal(photoFolders[0].parent, 'ROOT');
    assert.deepEqual(view.items.map((g) => [g.item, g.count, g.photos.map((p) => p.by)]), [
      ['日替わり弁当', 2, ['見本 花子', '見本 一郎']],
      ['お茶', 1, ['見本 花子']]
    ]);
    assert.equal(view.remaining, 3, '花子はあと3枚');
    assert.equal(as(env, U1)('apiPhotos').remaining, 4, '一郎はあと4枚');

    // --- 大きい画像は、押したときに1枚ずつ読む ---
    assert.deepEqual(as(env, U3)('apiPhotoImage', { id: first.id }), { id: first.id, dataUrl: PHOTO });
    assert.throws(() => as(env, U3)('apiPhotoImage', { id: 'P20261127-nothing0' }), /見つかりませんでした/);

    // --- 削除（だれでも消せる。だれが・いつ消したかが残る。ファイルはゴミ箱へ）---
    env.setNow('12:45');
    view = as(env, U3)('apiPhotoDelete', { id: first.id });
    assert.deepEqual(view.items.map((g) => [g.item, g.count]), [['日替わり弁当', 1], ['お茶', 1]]);
    const deleted = env.sheet('写真').rows()[0];
    assert.deepEqual([deleted['状態'], deleted['削除者'], deleted['削除日時'], deleted['小さい画像']], ['削除', '見本 次郎', '2026-11-27 12:45:00', '']);
    assert.equal(env.sheet('写真').rows().length, 3, '行は残す');
    assert.equal(file.trashed, true);
    assert.equal(Object.values(env.state.files).filter((f) => f.trashed).length, 1, 'ほかの写真は消えない');
    assert.throws(() => as(env, U3)('apiPhotoImage', { id: first.id }), /見つかりませんでした/);
    assert.throws(() => as(env, U3)('apiPhotoDelete', { id: first.id }), /見つかりませんでした/);
    assert.equal(as(env, U1)('apiPhotos').remaining, 5, '消した写真は、1日の枚数に数えない');

    // --- 翌日：同じ店なら、きのうの写真が日付つきで出る。ほかの店の日には出ない ---
    env.setNow('2026-11-28T08:00:00+09:00');
    assert.equal(as(env, U1)('apiPhotos').shop, '', '店が決まるまでは出さない');
    openShop(env);
    view = as(env, U1)('apiPhotos');
    assert.deepEqual(view.items.map((g) => [g.item, g.photos[0].label, g.thumb]), [
      ['日替わり弁当', '11/27(金)', THUMB], ['お茶', '11/27(金)', THUMB]
    ]);
    assert.equal(view.remaining, 5);
    openShop(env, SHOP2);
    assert.deepEqual(as(env, U1)('apiPhotos').items, []);

    assert.equal(env.state.lockDepth, 0);
  });
});

test('写真：受け付けない場合（未登録・形式・大きさ・品・日付・店・1日の枚数）', () => {
  const env = start();
  openShop(env);

  // 未登録の人は、投稿も閲覧も削除もできない
  assert.throws(() => upload(env, U4), /氏名の登録が必要/);
  assert.throws(() => as(env, U4)('apiPhotos'), /氏名の登録が必要/);
  assert.throws(() => as(env, U4)('apiPhotoImage', { id: 'x' }), /氏名の登録が必要/);
  assert.throws(() => as(env, U4)('apiPhotoDelete', { id: 'x' }), /氏名の登録が必要/);

  // 形式と大きさ
  const png = 'data:image/png;base64,' + env.makePng(2, 2, () => [1, 2, 3]).toString('base64');
  assert.throws(() => upload(env, U1, { image: png }), /写真のデータが届きませんでした/);
  assert.throws(() => upload(env, U1, { image: undefined }), /写真のデータが届きませんでした/);
  assert.throws(() => upload(env, U1, { image: jpeg(1500001) }), /写真が大きすぎます/);
  assert.throws(() => upload(env, U1, { thumb: jpeg(30001) }), /小さい画像が大きすぎます/);
  assert.throws(() => upload(env, U1, { thumb: '' }), /小さい画像のデータが届きませんでした/);
  assert.ok(jpeg(30000).length < 50000, '上限いっぱいの小さい画像も、1つのセル（5万文字まで）に入る');

  // 品・日付・店
  assert.throws(() => upload(env, U1, { item: 'メニューにない品' }), /今日のメニューにも注文にもありません/);
  assert.throws(() => upload(env, U1, { item: '' }), /品名を入力/);
  assert.throws(() => upload(env, U1, { dateKey: '2026-11-26' }), /日付が変わりました/);
  assert.throws(() => upload(env, U1, { shop: SHOP2 }), /今日の店が変更されました/);

  assert.equal(Object.keys(env.state.files).length, 0, 'どの場合も、ドライブには何も置かない');
  assert.equal(Object.keys(env.state.folders).length, 0);
  assert.equal(env.sheet('写真').rows().length, 0);

  // メニューに無くても、今日の注文にある品（担当者が品名を直した注文など）には付けられる
  const res = submit(env, U2, [{ item: 'のり弁当' }]);
  as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id: res.order.myOrders[0].id, item: 'のり弁当（特盛）', price: 520, note: '' });
  assert.equal(upload(env, U2, { item: 'のり弁当（特盛）' }).items[0].item, 'のり弁当（特盛）');

  // 上限いっぱいの大きさは受け付ける
  assert.equal(upload(env, U2, { image: jpeg(1500000), thumb: jpeg(30000) }).remaining, 3);

  // 1人1日5枚まで
  for (let i = 0; i < 5; i++) upload(env, U1);
  assert.equal(as(env, U1)('apiPhotos').remaining, 0);
  assert.throws(() => upload(env, U1), /1人1日5枚まで/);
  assert.equal(upload(env, U3).remaining, 4, 'ほかの人は投稿できる');
  assert.equal(env.sheet('写真').rows().length, 8);
  assert.equal(Object.keys(env.state.files).length, 8);
});

test('写真：フォルダの指定、ドライブのエラー、ほかのファイルを消さない歯止め', () => {
  const env = start();
  openShop(env);
  const MY_FOLDER = 'MY_FOLDER_ID_000000000000';

  // 設定シートでフォルダを指定してあれば、そこに入れる（新しいフォルダは作らない）
  env.addFolder(MY_FOLDER, '自分で作ったフォルダ');
  setSetting(env, '写真フォルダ', 'https://drive.google.com/drive/folders/' + MY_FOLDER + '?usp=sharing');
  let view = upload(env, U1);
  const id = view.items[0].photos[0].id;
  const fileId = env.sheet('写真').rows()[0]['ファイルID'];
  assert.deepEqual(env.state.files[fileId].parents, [MY_FOLDER]);
  assert.deepEqual(Object.keys(env.state.folders), [MY_FOLDER]);

  // フォルダの指定がまちがっている・ゴミ箱に入っている
  setSetting(env, '写真フォルダ', 'ここに入れる');
  assert.throws(() => upload(env, U1), /^Error: 写真フォルダを開けませんでした/);
  setSetting(env, '写真フォルダ', 'NO_SUCH_FOLDER_00000000000');
  assert.throws(() => upload(env, U1), /^Error: 写真フォルダを開けませんでした/);
  setSetting(env, '写真フォルダ', MY_FOLDER);
  env.state.folders[MY_FOLDER].trashed = true;
  assert.throws(() => upload(env, U1), /^Error: 写真フォルダが、ドライブのゴミ箱に入っています/);
  env.state.folders[MY_FOLDER].trashed = false;

  // 権限が「読み取りだけ」のまま（appsscript.json を貼り替えていない）のとき：分かるエラーを出し、一覧には足さない
  env.state.driveWritable = false;
  assert.throws(() => upload(env, U1), /写真をドライブに保存できませんでした。アプリを設置した人に知らせてください。（You do not have permission/);
  env.state.driveWritable = true;
  assert.equal(env.sheet('写真').rows().length, 1);
  assert.equal(Object.keys(env.state.files).length, 1);

  // ドライブで直接ゴミ箱に入れられた写真は、開けない
  env.state.files[fileId].trashed = true;
  assert.throws(() => as(env, U2)('apiPhotoImage', { id }), /ゴミ箱に入っています/);
  env.state.files[fileId].trashed = false;

  // 歯止め：一覧のファイルIDが、写真フォルダの外のファイルを指していても、そのファイルは消さない
  const OWN_FILE = 'TEACHERS_OWN_FILE_000000000000';
  env.addFile(OWN_FILE, 'image/jpeg', Buffer.from('大事なファイル'));
  env.sheet('写真').put(2, 'ファイルID', OWN_FILE);
  view = as(env, U2)('apiPhotoDelete', { id });
  assert.deepEqual(view.items, []);
  assert.equal(env.state.files[OWN_FILE].trashed, false);
  assert.equal(env.sheet('写真').rows()[0]['状態'], '削除', '一覧からは消える');

  // 列を並べ替えても動く。手で書き換えられた「小さい画像」は、画像の形でなければ出さない
  view = upload(env, U1, { item: 'お茶' });
  env.sheet('写真').swapColumns('写真ID', '小さい画像');
  env.sheet('写真').swapColumns('品名', '状態');
  assert.deepEqual(as(env, U1)('apiPhotos').items.map((g) => [g.item, g.thumb]), [['お茶', THUMB]]);
  assert.equal(as(env, U1)('apiPhotoImage', { id: view.items[0].photos[0].id }).dataUrl, PHOTO);
  env.sheet('写真').put(3, '小さい画像', 'javascript:alert(1)');
  assert.deepEqual(as(env, U1)('apiPhotos').items.map((g) => [g.item, g.thumb]), [['お茶', '']]);
});

test('その他の設定：フィードバックURLは https のものだけ画面に渡す', () => {
  const env = start();
  assert.equal(as(env, U1)('apiBootstrap').feedbackUrl, '');
  setSetting(env, 'フィードバックURL', 'https://forms.gle/example');
  assert.equal(as(env, U1)('apiBootstrap').feedbackUrl, 'https://forms.gle/example');
  setSetting(env, 'フィードバックURL', 'javascript:alert(1)');
  assert.equal(as(env, U1)('apiBootstrap').feedbackUrl, '');
  setSetting(env, '既定の締切時刻', jstDate(1899, 12, 30, 10, 15, 0));
  assert.equal(as(env, U1)('apiStaffView', {}).staff.defaultDeadline, '10:15');
});

test('画面のHTML：index に style と script が差し込まれ、テンプレートの記号が残らない', () => {
  const env = createGasEnvironment({});
  // シートが無いときは、埋め込みのデータは null（画面の側から読み直す）
  assert.match(env.context.doGet().getContent(), /window\.INITIAL_BOOT = null;/);
  env.context.initialize();
  const output = env.context.doGet();
  const html = output.getContent();
  assert.equal(output.title, '弁当注文');
  assert.equal(output.metaTags.viewport, 'width=device-width, initial-scale=1');
  assert.match(html, /<style>/);
  assert.match(html, /google\.script\.run/);
  assert.ok(!html.includes('<?'), 'テンプレートの記号 <? が残っている');
  // 画面側のプログラムに、文法のまちがいがないこと
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
  scripts.forEach((s) => assert.doesNotThrow(() => new Function(s)));
  const script = scripts.reduce((a, b) => (b.length > a.length ? b : a));
  // 最初の画面のデータが、ページと一緒に埋め込まれている（開いた人の分）
  const sandbox = {};
  new Function('window', scripts[0])(sandbox);
  assert.equal(typeof sandbox.INITIAL_BOOT, 'object');
  assert.equal(sandbox.INITIAL_BOOT.appTitle, '弁当注文');
  // 画面側から呼んでいる関数が、サーバー側にすべてあること
  const called = new Set(Array.from(script.matchAll(/call\('(api[A-Za-z]+)'/g), (m) => m[1]));
  assert.ok(called.size >= 10);
  called.forEach((name) => assert.equal(typeof env.context[name], 'function', 'サーバー側に関数がありません: ' + name));
});

test('公開するファイルに、実在のものを指す情報が入っていない', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = ['README.md', 'docs/checklist.md', '.gitignore', 'package.json']
    .concat(fs.readdirSync(path.join(root, 'src')).map((f) => 'src/' + f))
    .concat(fs.readdirSync(path.join(root, 'test')).map((f) => 'test/' + f))
    .concat(fs.readdirSync(path.join(root, 'dev')).map((f) => 'dev/' + f));
  files.forEach((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    // メールアドレスは example.com（実在しないドメイン）だけ
    (text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g) || []).forEach((address) => {
      assert.match(address, /@(example\.com|real\.example\.jp)$/i, file + ' に実在しそうなアドレス: ' + address);
    });
    // スプレッドシートやスクリプトのURL・IDが書かれていない
    assert.ok(!/docs\.google\.com\/spreadsheets\/d\//.test(text), file + ' にスプレッドシートのURL');
    assert.ok(!/script\.google\.com\/macros\/s\//.test(text), file + ' にWebアプリのURL');
  });
});

test('画面から呼べる関数は api で始まるものと doGet だけ（内部の関数は末尾が _）', () => {
  const env = createGasEnvironment({});
  const allowed = ['doGet', 'onOpen', 'initialize', 'setupSheets', 'insertSampleData', 'showTestModeStatus'];
  const exposed = Object.keys(env.context).filter((name) => {
    return typeof env.context[name] === 'function' && !name.endsWith('_');
  });
  exposed.forEach((name) => {
    assert.ok(name.startsWith('api') || allowed.includes(name), '画面から呼べてしまう関数: ' + name);
  });
  assert.ok(exposed.includes('apiBootstrap'));
});

// =====================================================================
// お知らせ（店の変更・弁当の到着）
// =====================================================================

test('お知らせ：注文の後で店が変わると、取り消された人にだけ「注文し直して」と出る', () => {
  const env = start();
  openShop(env);
  submit(env, U1, [{ item: '日替わり弁当' }, { item: 'お茶' }]);
  submit(env, U2, [{ item: 'のり弁当' }]);
  // 一郎は、店が変わる前に自分で1品取り消している（これは「店の変更で取り消された」には入らない）
  submit(env, U1, [{ item: '日替わり弁当' }]);

  env.setNow('08:40');
  let status = as(env, U3)('apiDayStatus');
  const keyBefore = status.key;
  as(env, U3)('apiSetToday', { shop: SHOP2, deadline: '10:00', confirmCancel: true });
  status = as(env, U3)('apiDayStatus');
  assert.notEqual(status.key, keyBefore, '店が変わると、状態の文字も変わる');

  const o1 = as(env, U1)('apiBootstrap').order;
  assert.equal(o1.shopChange.from, SHOP);
  assert.equal(o1.shopChange.to, SHOP2);
  assert.equal(o1.shopChange.by, '見本 次郎');
  assert.equal(o1.shopChange.time, '08:40');
  assert.deepEqual(o1.shopChange.myCancelled, ['日替わり弁当']);
  assert.equal(o1.statusKey, status.key);
  assert.deepEqual(as(env, U2)('apiBootstrap').order.shopChange.myCancelled, ['のり弁当']);
  // 注文していなかった人にも「店が変わった」は出るが、取り消された品は無い
  assert.deepEqual(as(env, U3)('apiBootstrap').order.shopChange.myCancelled, []);

  // 注文が無いときに店を変えても、前の記録はそのまま（新しい「店の変更」は記録しない）
  const env2 = start();
  openShop(env2);
  as(env2, U1)('apiSetToday', { shop: SHOP2, deadline: '10:00' });
  assert.equal(as(env2, U1)('apiBootstrap').order.shopChange, undefined);
});

test('お知らせ：「弁当が届いた」を押すと、注文した人の画面に出る。取り消せる', () => {
  const env = start();
  assert.throws(() => as(env, U1)('apiSetArrived', { arrived: true }), /今日の店がまだ決まっていません/);
  openShop(env);
  submit(env, U1, [{ item: '日替わり弁当' }]);
  env.setNow('12:10');

  const keyBefore = as(env, U2)('apiDayStatus').key;
  const res = as(env, U2)('apiSetArrived', { arrived: true });
  assert.deepEqual(res.order.arrival, { time: '12:10', by: '見本 花子' });
  assert.equal(res.staff.setting.arrivedAt, '12:10');
  assert.equal(res.staff.setting.arrivedBy, '見本 花子');
  assert.notEqual(as(env, U1)('apiDayStatus').key, keyBefore);
  assert.deepEqual(as(env, U1)('apiBootstrap').order.arrival, { time: '12:10', by: '見本 花子' });
  const daily = env.sheet('日別設定').rows()[0];
  assert.equal(daily['到着時刻'], '12:10');
  assert.equal(daily['到着の連絡者'], '見本 花子');

  // 取り消す
  const undo = as(env, U2)('apiSetArrived', { arrived: false });
  assert.equal(undo.order.arrival, undefined);
  assert.equal(as(env, U1)('apiDayStatus').key, keyBefore);

  // 店を変えると「届いた」は消える
  as(env, U2)('apiSetArrived', { arrived: true });
  as(env, U2)('apiSetToday', { shop: SHOP2, deadline: '13:00', confirmCancel: true });
  assert.equal(as(env, U1)('apiBootstrap').order.arrival, undefined);
});

// =====================================================================
// 追加の選択肢（ご飯大盛りなど）
// =====================================================================

test('追加の選択肢：品ごとに選べる追加だけを渡す。選ぶと金額に足され、集計・支払いにも入る', () => {
  const env = start();
  openShop(env);
  const menus = as(env, U1)('apiBootstrap').order.menus;
  assert.deepEqual(menus.find((m) => m.item === 'からあげ弁当').options,
    [{ name: 'ご飯大盛り', price: 50 }, { name: 'からあげ1個追加', price: 80 }], '対象の品名に当てはまるものだけ');
  assert.equal(menus.find((m) => m.item === 'お茶').options, undefined, '対象外の品には付けない');

  // 画面から届いた値段は使わず、シートの値段で足す。並びは選択肢の順にそろえる
  let res = submit(env, U1, [
    { item: 'からあげ弁当', options: ['からあげ1個追加', 'ご飯大盛り'], price: 1 },
    { item: 'お茶' }
  ]);
  assert.deepEqual(res.order.myOrders.map((o) => [o.item, o.price, o.options, o.extra]), [
    ['からあげ弁当', 550, ['ご飯大盛り', 'からあげ1個追加'], 130],
    ['お茶', 120, undefined, undefined]
  ]);
  const row = activeOrders(env).find((r) => r['品名'] === 'からあげ弁当');
  assert.equal(row['値段'], 550, '値段の列は品そのものの値段');
  assert.equal(row['追加'], 'ご飯大盛り、からあげ1個追加');
  assert.equal(row['追加の値段'], 130);

  // 選べない追加は断る（ほかの品の追加・存在しない追加）
  assert.throws(() => submit(env, U2, [{ item: 'お茶', options: ['ご飯大盛り'] }]), /「ご飯大盛り」は、この品では選べません/);
  assert.throws(() => submit(env, U2, [{ item: '日替わり弁当', options: ['特盛'] }]), /「特盛」は、この品では選べません/);
  assert.equal(activeOrders(env).length, 2, '断ったときは何も書かない');

  // 花子は大盛りなしの日替わり、次郎は大盛りの日替わり
  submit(env, U2, [{ item: '日替わり弁当' }]);
  submit(env, U3, [{ item: '日替わり弁当', options: ['ご飯大盛り'], note: 'ソース別' }]);

  const staff = as(env, U1)('apiStaffView', { dateKey: TODAY }).staff;
  // 電話注文用の集計：追加がちがえば別の行。price は1品あたりの金額
  assert.deepEqual(staff.summary.items.map((g) => [g.item, g.options, g.price, g.count]), [
    ['からあげ弁当', 'ご飯大盛り、からあげ1個追加', 680, 1],
    ['お茶', undefined, 120, 1],
    ['日替わり弁当', undefined, 500, 1],
    ['日替わり弁当', 'ご飯大盛り', 550, 1]
  ]);
  assert.equal(staff.summary.total, 680 + 120 + 500 + 550);
  assert.match(staff.phoneText, /からあげ弁当（ご飯大盛り、からあげ1個追加） ×1/);
  assert.match(staff.phoneText, /日替わり弁当（ご飯大盛り） ×1（ソース別×1）/);
  // 人別：合計に追加の値段が入る
  const ichiro = staff.people.find((p) => p.name === '見本 一郎');
  assert.equal(ichiro.total, 800);
  assert.deepEqual(ichiro.items[0], { id: ichiro.items[0].id, item: 'からあげ弁当', price: 550, note: '', options: 'ご飯大盛り、からあげ1個追加', extra: 130 });
  res = as(env, U1)('apiSetPayment', { dateKey: TODAY, key: 'e:' + U1, received: 1000, paid: true });
  assert.equal(res.staff.people.find((p) => p.name === '見本 一郎').change, 200, 'お釣りも追加込みの合計で出す');
});

test('追加の選択肢：注文した後で選び直せる。送らなければ今のまま。シートの値段が後で変わっても、注文済みの分は変えない', () => {
  const env = start();
  openShop(env);
  let res = submit(env, U1, [{ item: '日替わり弁当', options: ['ご飯大盛り'] }]);
  const id = res.order.myOrders[0].id;

  // 追加の値段を後から上げる
  const optionSheet = env.sheet('追加の選択肢');
  const index = optionSheet.rows().findIndex((r) => r['店名'] === SHOP && r['名前'] === 'ご飯大盛り');
  optionSheet.put(index + 2, '値段', 70);

  // 備考だけ変えた（options を送らない古い画面・同じ選び方）→ 追加はそのまま
  submit(env, U1, [{ id, note: '少なめ' }]);
  submit(env, U1, [{ id, note: '少なめ', options: ['ご飯大盛り'] }]);
  let row = activeOrders(env)[0];
  assert.equal(row['追加'], 'ご飯大盛り');
  assert.equal(row['追加の値段'], 50, '注文したときの値段のまま');

  // 外す
  res = submit(env, U1, [{ id, note: '少なめ', options: [] }]);
  row = activeOrders(env)[0];
  assert.equal(row['追加'], '');
  assert.equal(row['追加の値段'], '');
  assert.equal(res.order.myOrders[0].options, undefined);

  // 付け直すと、今の値段になる
  res = submit(env, U1, [{ id, note: '少なめ', options: ['ご飯大盛り'] }]);
  assert.equal(res.order.myOrders[0].extra, 70);
  assert.equal(activeOrders(env).length, 1, '取り消して足すのではなく、同じ注文を直す');
});

test('追加の選択肢：分類で対象を決められる。空欄なら全品。値段の変更は品そのものの値段だけを直す', () => {
  const env = start();
  openShop(env);
  const menuSheet = env.sheet('メニュー');
  menuSheet.put(2, '分類', '弁当');   // 日替わり弁当
  const optionSheet = env.sheet('追加の選択肢');
  optionSheet.putRow({ '店名': SHOP, '名前': '温め', '値段': 0, '対象': '' });
  optionSheet.putRow({ '店名': SHOP, '名前': 'おかず増し', '値段': '１００円', '対象': '弁当' });
  optionSheet.putRow({ '店名': SHOP, '名前': '読点、入り', '値段': 10, '対象': '' });
  optionSheet.putRow({ '店名': SHOP, '名前': '値段なし', '値段': '時価', '対象': '' });
  const menus = as(env, U1)('apiBootstrap').order.menus;
  assert.deepEqual(menus.find((m) => m.item === '日替わり弁当').options.map((o) => o.name), ['ご飯大盛り', '温め', 'おかず増し']);
  assert.deepEqual(menus.find((m) => m.item === 'お茶').options, [{ name: '温め', price: 0 }], '空欄は全品。読めない行は使わない');

  submit(env, U1, [{ item: '日替わり弁当', options: ['おかず増し'] }]);
  submit(env, U2, [{ item: '日替わり弁当' }]);
  // 日替わりを 500 → 520 にして、今日の注文も直す（追加の値段はそのまま）
  const res = as(env, U2)('apiChangePrice', { shop: SHOP, item: '日替わり弁当', expectedPrice: 500, newPrice: 520, fixToday: true });
  assert.equal(res.fixed, 2, '追加のある注文も、品そのものの値段が古ければ直す');
  const rows = activeOrders(env);
  assert.deepEqual(rows.map((r) => [r['値段'], r['追加の値段']]), [[520, 100], [520, '']]);
});

test('追加の選択肢：担当者は追加と追加の値段を直せる。代理入力でも選べる', () => {
  const env = start();
  openShop(env);
  let res = as(env, U2)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 四郎', item: { item: '日替わり弁当', options: ['ご飯大盛り'] } });
  let shiro = res.staff.people.find((p) => p.name === '見本 四郎');
  assert.equal(shiro.total, 550);
  assert.throws(() => as(env, U2)('apiStaffAddOrder', { dateKey: TODAY, personName: '見本 四郎', item: { item: 'お茶', options: ['ご飯大盛り'] } }), /選べません/);

  const id = shiro.items[0].id;
  res = as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id, item: '日替わり弁当', price: 500, note: '', options: '特盛', extra: '１５０' });
  shiro = res.staff.people.find((p) => p.name === '見本 四郎');
  assert.equal(shiro.total, 650, '担当者は、シートにない追加でも書ける');
  assert.throws(() => as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id, item: '日替わり弁当', price: 500, note: '', options: '特盛', extra: '-1' }), /追加の値段は数字/);

  // 追加を空にすると、追加の値段も消える
  res = as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id, item: '日替わり弁当', price: 500, note: '', options: '', extra: 150 });
  assert.equal(res.staff.people.find((p) => p.name === '見本 四郎').total, 500);
  // options を送らない古い画面からの修正では、追加を変えない
  as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id, item: '日替わり弁当', price: 500, note: '', options: 'ご飯大盛り', extra: 50 });
  res = as(env, U2)('apiStaffUpdateOrder', { dateKey: TODAY, id, item: '日替わり弁当', price: 500, note: 'メモ' });
  assert.equal(res.staff.people.find((p) => p.name === '見本 四郎').total, 550);
});
