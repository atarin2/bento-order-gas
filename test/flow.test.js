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

test('初期化：8枚のシートとサンプルができる。2回実行しても増えない', () => {
  const env = createGasEnvironment({});
  env.context.initialize();
  const names = env.book.getSheets().map((s) => s.getName());
  assert.deepEqual(names, ['設定', '利用者', '店', 'メニュー', '献立表', '日別設定', '注文', '支払い'], '空の「シート1」は消える');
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
    assert.equal(boot.order.shop, null);
    assert.throws(() => submit(env, U1, [{ item: '日替わり弁当' }]), /今日の店がまだ決まっていません/);

    // --- 今日の店と締切を決める（だれでもできる）---
    let res = as(env, U2)('apiSetToday', { shop: SHOP, deadline: '9:35' });
    assert.equal(res.order.shop.name, SHOP);
    assert.equal(res.order.deadline, '09:35');
    assert.equal(res.order.closed, false);
    assert.equal(res.staff.setting.by, '見本 花子');
    assert.deepEqual(res.order.menus[0], { item: '日替わり弁当', price: 500, kind: '通常' });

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
    assert.equal(res.staff.people[0].received, null);
    assert.equal(res.staff.people[0].change, null);

    // 受取金額なしで支払い済みにしてもよい
    res = as(env, U2)('apiSetPayment', { dateKey: TODAY, key: staff.people[1].key, paid: true });
    assert.equal(res.staff.people[1].status, 'paid');
    assert.throws(() => as(env, U2)('apiSetPayment', { dateKey: TODAY, key: 'n:いない人', paid: true }), /注文が見つかりません/);

    // --- 翌日：きのうの未払いが分かる。過去の日付を見返せる ---
    env.setNow('2026-11-28T08:00:00+09:00');
    staff = as(env, U1)('apiStaffView', {}).staff;
    assert.equal(staff.dateKey, '2026-11-28');
    assert.equal(staff.setting, null);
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
    assert.equal(as(env, U1)('apiBootstrap').order.shop, null);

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
  const output = env.context.doGet();
  const html = output.getContent();
  assert.equal(output.title, '弁当注文');
  assert.equal(output.metaTags.viewport, 'width=device-width, initial-scale=1');
  assert.match(html, /<style>/);
  assert.match(html, /google\.script\.run/);
  assert.ok(!html.includes('<?'), 'テンプレートの記号 <? が残っている');
  // 画面側のプログラムに、文法のまちがいがないこと
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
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
