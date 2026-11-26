/**
 * Code.gs — Webアプリの入口と、画面から呼ばれる関数
 *
 * 画面（index.html）からは、名前が api で始まる関数だけを呼ぶ。
 * 名前の最後に _ が付いた関数は、画面からは呼べない（Apps Script の決まり）。
 *
 * どの api 関数も、次の順で処理する。
 *   1. だれが操作しているかを確かめる（requireUser_）
 *   2. 入力を検証する（画面側の検証は信用せず、ここでもう一度確かめる）
 *   3. 書き込みは withLock_ の中で行う（同時に操作されても壊れないようにする）
 *   4. 最新の画面用データを返す
 */

var APP_TITLE = '弁当注文';

/** テストモードで切り替えられる利用者（example.com は実在しないドメイン） */
var TEST_USERS = ['test1@example.com', 'test2@example.com', 'test3@example.com', 'test4@example.com', 'test5@example.com'];

/** 過去日の未払いを、何日前までさかのぼって表示するか */
var UNPAID_LOOKBACK_DAYS = 31;

/** 画面に直接表示する画像の上限（これより大きい画像はリンクで開く） */
var MAX_IMAGE_BYTES = 4 * 1024 * 1024;

// =====================================================================
// Webアプリの入口
// =====================================================================

/** WebアプリのURLを開いたときに呼ばれる */
function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle(APP_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** index.html の中に、別のHTMLファイル（style, script）を差し込む */
function include_(fileName) {
  return HtmlService.createHtmlOutputFromFile(fileName).getContent();
}

// =====================================================================
// 時刻
// =====================================================================

/** 現在時刻。テストでは、この関数を差し替えて時刻を固定する */
function nowDate_() {
  return new Date();
}

/** 現在の日付・時刻を、日本時間の文字にして返す */
function nowInfo_() {
  var d = nowDate_();
  var time = Utilities.formatDate(d, TZ, 'HH:mm');
  return {
    epochMs: d.getTime(),
    dateKey: Utilities.formatDate(d, TZ, 'yyyy-MM-dd'),
    time: time,
    minutes: Logic.timeToMinutes(time),
    stamp: Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm:ss')
  };
}

// =====================================================================
// だれが操作しているか
// =====================================================================

/**
 * 操作している人の情報を集める。
 * ふつうはログイン中のアカウントのメールアドレスを使う。
 * テストモードが有効で、切り替えが許される場合だけ、req.actAs（テスト用の利用者）を使う。
 */
function getContext_(req) {
  var settings = readSettings_();
  var activeEmail = Logic.toText(Session.getActiveUser().getEmail()).toLowerCase();
  var ownerEmail = Logic.toText(Session.getEffectiveUser().getEmail()).toLowerCase();
  var canSwitch = Logic.canSwitchUser(settings.testMode, activeEmail, ownerEmail);

  var email = activeEmail;
  var acting = false;
  if (canSwitch) {
    var actAs = Logic.toText(req && req.actAs).toLowerCase();
    if (TEST_USERS.indexOf(actAs) >= 0) {
      email = actAs;
      acting = true;
    } else if (!activeEmail) {
      // メールが取れないアクセスは、最初のテスト利用者として扱う
      email = TEST_USERS[0];
      acting = true;
    }
  }

  var users = readUsers_();
  var user = email ? findUserByEmail_(users, email) : null;
  return {
    settings: settings,
    activeEmail: activeEmail,
    email: email,
    canSwitch: canSwitch,
    acting: acting,
    users: users,
    user: user,
    name: user ? user.name : '',
    now: nowInfo_()
  };
}

/** 氏名を登録済みの人だけを通す。そうでなければエラーにする */
function requireUser_(req) {
  var ctx = getContext_(req);
  if (!ctx.email) {
    throw new Error('メールアドレスを取得できませんでした。学校のアカウントでログインしているか確認してください。');
  }
  if (!ctx.user) {
    throw new Error('氏名の登録が必要です。画面を更新してください。');
  }
  return ctx;
}

/** 検証結果 { ok, value, message } から値を取り出す。だめならエラーにする */
function unwrap_(result) {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

// =====================================================================
// 画面用データの組み立て
// =====================================================================

/** 画面を開いたときに渡す、最初のデータ */
function buildBootstrap_(ctx) {
  var out = {
    appTitle: APP_TITLE,
    now: { epochMs: ctx.now.epochMs, dateKey: ctx.now.dateKey, time: ctx.now.time },
    user: { email: ctx.email, name: ctx.name, registered: !!ctx.user },
    test: buildTestInfo_(ctx),
    limits: Logic.LIMITS
  };
  if (!ctx.email) {
    out.error = 'no_email';
    return out;
  }
  if (!ctx.user) {
    // 未登録の人には、店や注文の情報を渡さない
    out.needPassphrase = ctx.settings.passphrase !== '';
    return out;
  }
  out.feedbackUrl = ctx.settings.feedbackUrl;
  out.order = buildOrderView_(ctx);
  return out;
}

/** テストモードの表示用データ */
function buildTestInfo_(ctx) {
  if (!ctx.canSwitch) return { enabled: false };
  return {
    enabled: true,
    hasOwnAccount: ctx.activeEmail !== '',
    current: ctx.acting ? ctx.email : '',
    users: TEST_USERS.map(function (email) {
      var u = findUserByEmail_(ctx.users, email);
      return { email: email, name: u ? u.name : '' };
    })
  };
}

/** 「注文」タブ用のデータ（今日の店・締切・メニュー・自分の注文） */
function buildOrderView_(ctx) {
  var today = ctx.now.dateKey;
  var shops = readShops_();
  var view = {
    dateKey: today,
    label: Logic.shortDateLabel(today),
    shop: null,
    deadline: '',
    closed: false,
    menus: [],
    myOrders: [],
    hasFlyer: false,
    hasWeekly: false
  };
  var daily = readDaily_(today);
  if (!daily) return view;

  var shop = findShop_(shops, daily.shop);
  view.shop = { name: daily.shop, phone: shop ? shop.phone : '' };
  view.deadline = daily.deadline;
  view.closed = Logic.isClosed(ctx.now.minutes, daily.deadline);
  view.menus = readMenus_(daily.shop).map(function (m) {
    return { item: m.item, price: m.price, kind: m.kind };
  });
  view.hasFlyer = !!(shop && shop.flyer);
  view.hasWeekly = !!findWeekly_(daily.shop, today);
  view.myOrders = readOrders_(today, today)
    .filter(function (o) { return isActiveOrder_(o) && o.email === ctx.email; })
    .map(function (o) { return { id: o.id, item: o.item, price: o.price, note: o.note }; });
  return view;
}

/** 「担当者」タブ用のデータ（指定した日の集計・人別一覧など） */
function buildStaffView_(ctx, dateKey) {
  var today = ctx.now.dateKey;
  var isToday = dateKey === today;
  var shops = readShops_();
  var daily = readDaily_(dateKey);

  var orders = readOrders_(dateKey, dateKey).filter(isActiveOrder_);
  var payments = readPayments_(dateKey, dateKey);

  // その日の店。設定が無い日は、注文に残っている店名を使う
  var shopName = daily ? daily.shop : (orders.length > 0 ? orders[0].shop : '');
  var shop = shopName ? findShop_(shops, shopName) : null;
  var menus = shopName ? readMenus_(shopName) : [];

  var summary = Logic.summarizeByItem(orders);
  var people = Logic.summarizeByPerson(orders, payments);

  // 過去日（きのうまで）の未払い
  var from = Logic.addDays(today, -UNPAID_LOOKBACK_DAYS);
  var yesterday = Logic.addDays(today, -1);
  var unpaidPast = Logic.unpaidByDate(
    readOrders_(from, yesterday).filter(isActiveOrder_),
    readPayments_(from, yesterday)
  ).filter(function (d) { return d.dateKey !== dateKey; });

  // 代理入力の氏名の候補（同じ氏名は1つにまとめる）
  var names = [];
  ctx.users.forEach(function (u) {
    if (names.indexOf(u.name) < 0) names.push(u.name);
  });

  return {
    dateKey: dateKey,
    label: Logic.shortDateLabel(dateKey),
    isToday: isToday,
    isFuture: dateKey > today,
    setting: daily ? { shop: daily.shop, deadline: daily.deadline, by: daily.by, at: daily.at } : null,
    shop: shopName ? { name: shopName, phone: shop ? shop.phone : '' } : null,
    closed: isToday && daily ? Logic.isClosed(ctx.now.minutes, daily.deadline) : false,
    shopNames: shops.filter(function (s) { return s.enabled; }).map(function (s) { return s.name; }),
    defaultDeadline: ctx.settings.defaultDeadline,
    summary: summary,
    phoneText: shopName && summary.count > 0 ? Logic.buildPhoneText(shopName, dateKey, summary) : '',
    people: people,
    totals: Logic.totalsOfPeople(people),
    names: names,
    menus: menus.map(function (m) { return { item: m.item, price: m.price, kind: m.kind }; }),
    customMenus: menus
      .filter(function (m) { return m.kind === KIND_CUSTOM; })
      .map(function (m) { return { item: m.item, price: m.price, by: m.by, at: m.at }; }),
    unpaidPast: unpaidPast
  };
}

/** 書き込みの後に返す、最新の画面用データ。staffDateKey を渡すと担当者タブの分も付ける */
function respond_(ctx, staffDateKey) {
  ctx.now = nowInfo_();
  ctx.users = readUsers_();
  var out = {
    now: { epochMs: ctx.now.epochMs, dateKey: ctx.now.dateKey, time: ctx.now.time },
    order: buildOrderView_(ctx)
  };
  if (staffDateKey) out.staff = buildStaffView_(ctx, staffDateKey);
  return out;
}

// =====================================================================
// 注文の書き込み（共通の部品）
// =====================================================================

/** 注文ID（例 20261127-3f9a1c2e）。日付を頭に付けて、シート上でも見分けやすくする */
function newOrderId_(dateKey) {
  return dateKey.replace(/-/g, '') + '-' + Utilities.getUuid().slice(0, 8);
}

/**
 * 画面から届いた「新しく追加する1品」を検証して { item, price, note, other } に整える。
 * ・メニューから選んだ品：値段は画面から届いた数字ではなく、メニューシートの値段を使う
 * ・その他（手入力）：品名と値段を検証する
 */
function checkNewItem_(raw, menus) {
  raw = raw || {};
  var note = unwrap_(Logic.checkNote(raw.note));
  if (raw.other) {
    return {
      item: unwrap_(Logic.checkItemName(raw.item)),
      price: unwrap_(Logic.checkPrice(raw.price)),
      note: note,
      other: true
    };
  }
  var menu = findMenu_(menus, Logic.toText(raw.item));
  if (!menu) {
    throw new Error('「' + Logic.toText(raw.item) + '」はメニューにありません。画面を更新してから、やり直してください。');
  }
  return { item: menu.item, price: menu.price, note: note, other: false };
}

/**
 * 注文を1行追加する。
 * 品名と値段は、この時点のものを注文の行に書き写す（後でメニューを変えても過去の注文は変わらない）。
 * 「その他」で入力された品は、メニューの候補にも足す。
 */
function addOrder_(ctx, dateKey, shopName, person, item, menus) {
  appendObject_(SHEET_DEFS.orders, {
    '注文ID': newOrderId_(dateKey),
    '日付': dateKey,
    '店名': shopName,
    'メール': person.email,
    '氏名': person.name,
    '品名': item.item,
    '値段': item.price,
    '備考': item.note,
    '状態': STATUS_ACTIVE,
    '入力者': ctx.name,
    '入力日時': ctx.now.stamp
  });
  if (item.other && !findMenu_(menus, item.item)) {
    appendObject_(SHEET_DEFS.menus, {
      '店名': shopName,
      '品名': item.item,
      '値段': item.price,
      '種別': KIND_CUSTOM,
      '追加者': ctx.name,
      '追加日時': ctx.now.stamp
    });
    // 同じ操作の中で同じ品を2回足さないように、手元の一覧にも入れておく
    menus.push({ item: item.item, price: item.price, kind: KIND_CUSTOM });
  }
}

/** 注文を取消にする（行は消さず、状態を「取消」にする） */
function cancelOrder_(ctx, order) {
  updateCells_(SHEET_DEFS.orders, order.row, {
    '状態': STATUS_CANCELLED,
    '更新者': ctx.name,
    '更新日時': ctx.now.stamp
  });
}

function findOrderById_(orders, id) {
  for (var i = 0; i < orders.length; i++) {
    if (orders[i].id === id) return orders[i];
  }
  return null;
}

// =====================================================================
// 画面から呼ばれる関数：起動・氏名
// =====================================================================

/** 画面を開いたとき・更新したときに呼ばれる */
function apiBootstrap(req) {
  return buildBootstrap_(getContext_(req || {}));
}

/** 氏名の登録（初回）と変更 */
function apiRegisterName(req) {
  req = req || {};
  var name = unwrap_(Logic.checkPersonName(req.name));
  return withLock_(function () {
    var ctx = getContext_(req);
    if (!ctx.email) {
      throw new Error('メールアドレスを取得できませんでした。学校のアカウントでログインしているか確認してください。');
    }
    var stamp = ctx.now.stamp;

    // 同じ氏名の人が別にいると、代理入力のときに区別できないので断る
    var sameName = ctx.users.filter(function (u) {
      return u.name === name && u.email && u.email !== ctx.email;
    });
    if (sameName.length > 0) {
      throw new Error('同じ氏名の人がすでに登録されています。「' + name + '（数学）」のように、区別できる名前で登録してください。');
    }

    if (ctx.user) {
      // 氏名の変更。今日の注文と支払いの氏名も合わせて直す
      updateCells_(SHEET_DEFS.users, ctx.user.row, { '氏名': name, '更新日時': stamp });
      var today = ctx.now.dateKey;
      readOrders_(today, today).forEach(function (o) {
        if (o.email === ctx.email) updateCells_(SHEET_DEFS.orders, o.row, { '氏名': name });
      });
      readPayments_(today, today).forEach(function (p) {
        if (p.email === ctx.email) updateCells_(SHEET_DEFS.payments, p.row, { '氏名': name });
      });
    } else {
      // 初回の登録
      if (ctx.settings.passphrase !== '' && !Logic.passphraseMatches(ctx.settings.passphrase, req.passphrase)) {
        throw new Error('合言葉が違います。');
      }
      // 代理入力で先に作られた同じ氏名の行（メール空欄）があれば、その行を引き継ぐ
      var slot = ctx.users.filter(function (u) { return !u.email && u.name === name; })[0];
      if (slot) {
        updateCells_(SHEET_DEFS.users, slot.row, { 'メール': ctx.email, '更新日時': stamp });
      } else {
        appendObject_(SHEET_DEFS.users, { 'メール': ctx.email, '氏名': name, '登録日時': stamp, '更新日時': stamp });
      }
    }
    SpreadsheetApp.flush();
    return buildBootstrap_(getContext_(req));
  });
}

// =====================================================================
// 画面から呼ばれる関数：注文する人
// =====================================================================

/**
 * 自分の今日の注文を、画面の内容に合わせる。
 * req.items には「こうしたい」という一覧が丸ごと入っている。
 *   ・id があるもの … すでにある注文（備考だけ変更できる）
 *   ・id がないもの … 新しく追加する品
 *   ・一覧から消えたもの … 取消
 * 締切を過ぎていたら受け付けない。
 */
function apiSubmitMyOrders(req) {
  req = req || {};
  var ctx = requireUser_(req);
  if (!Array.isArray(req.items)) {
    throw new Error('注文の内容が届きませんでした。もう一度お試しください。');
  }
  if (req.items.length > Logic.LIMITS.maxItemsPerPerson) {
    throw new Error('1人が1日に注文できるのは' + Logic.LIMITS.maxItemsPerPerson + '品までです。');
  }

  return withLock_(function () {
    ctx.now = nowInfo_();
    var today = ctx.now.dateKey;
    if (Logic.toText(req.dateKey) !== today) {
      throw new Error('日付が変わりました。画面を更新してください。');
    }
    var daily = readDaily_(today);
    if (!daily) {
      throw new Error('今日の店がまだ決まっていません。');
    }
    if (Logic.toText(req.shop) !== daily.shop) {
      throw new Error('今日の店が変更されました。画面を更新してから、もう一度注文してください。');
    }
    if (Logic.isClosed(ctx.now.minutes, daily.deadline)) {
      throw new Error('締切（' + daily.deadline + '）を過ぎたため、ここからは変更できません。「担当者」タブから変更できます。');
    }

    var menus = readMenus_(daily.shop);
    var mine = readOrders_(today, today).filter(function (o) {
      return isActiveOrder_(o) && o.email === ctx.email;
    });

    // 先に全部を検証する（途中まで書いてからエラーになるのを避ける）
    var cleaned = req.items.map(function (raw) {
      raw = raw || {};
      if (raw.id) return { id: String(raw.id), note: unwrap_(Logic.checkNote(raw.note)) };
      return checkNewItem_(raw, menus);
    });
    var diff = Logic.diffMyOrders(mine, cleaned);
    if (diff.stale) {
      throw new Error('注文の内容がほかの画面で変更されています。画面を更新してから、やり直してください。');
    }

    diff.toCancel.forEach(function (id) {
      cancelOrder_(ctx, findOrderById_(mine, id));
    });
    diff.toUpdate.forEach(function (u) {
      updateCells_(SHEET_DEFS.orders, findOrderById_(mine, u.id).row, {
        '備考': u.note,
        '更新者': ctx.name,
        '更新日時': ctx.now.stamp
      });
    });
    diff.toAdd.forEach(function (item) {
      addOrder_(ctx, today, daily.shop, { email: ctx.email, name: ctx.name }, item, menus);
    });
    SpreadsheetApp.flush();
    return respond_(ctx, null);
  });
}

/**
 * チラシ・献立表の画像を返す。req.which は 'flyer'（チラシ）か 'weekly'（献立表）。
 *
 * ドライブの画像は、サーバー側で読んで base64 の文字にして画面へ渡す。
 * ドライブの直リンクを <img> に書く方法は、Webアプリの画面（別ドメインの枠の中）では
 * ログイン情報が送られず表示されないことがあるため、この方法にしている。
 */
function apiImage(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var today = ctx.now.dateKey;
  var daily = readDaily_(today);
  if (!daily) return { kind: 'none' };

  var source = '';
  if (req.which === 'weekly') {
    var weekly = findWeekly_(daily.shop, today);
    source = weekly ? weekly.image : '';
  } else {
    var shop = findShop_(readShops_(), daily.shop);
    source = shop ? shop.flyer : '';
  }
  if (!source) return { kind: 'none' };
  return loadDriveFile_(source);
}

/** ドライブのファイルを、画面で表示できる形にして返す */
function loadDriveFile_(source) {
  var id = Logic.extractDriveFileId(source);
  if (!id) {
    return { kind: 'error', message: '画像のURLを読み取れませんでした。ドライブの共有リンクを貼ってください。' };
  }
  var file;
  var mime;
  var size;
  try {
    file = DriveApp.getFileById(id);
    mime = String(file.getMimeType());
    size = file.getSize();
  } catch (e) {
    return { kind: 'error', message: '画像ファイルを開けませんでした。URLが正しいか、アプリを設置した人がそのファイルを見られるかを確認してください。' };
  }
  var url = 'https://drive.google.com/file/d/' + id + '/view';
  var type = Logic.classifyFile(mime, size, MAX_IMAGE_BYTES);
  if (type === 'image') {
    return { kind: 'image', dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(file.getBlob().getBytes()) };
  }
  if (type === 'pdf') {
    return { kind: 'pdf', url: url };
  }
  if (type === 'too_large') {
    return { kind: 'link', url: url, message: '画像が大きいため、別の画面で開きます。' };
  }
  if (type === 'heic') {
    return { kind: 'error', message: 'HEIC形式の画像は表示できません。JPGかPNGに変換して、登録し直してください。' };
  }
  return { kind: 'error', message: '表示できない形式のファイルです（JPG・PNG・PDFに対応しています）。' };
}

// =====================================================================
// 画面から呼ばれる関数：担当者
// =====================================================================

/** 担当者タブのデータを読む（日付指定） */
function apiStaffView(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = req.dateKey ? unwrap_(Logic.checkDateKey(req.dateKey)) : ctx.now.dateKey;
  return {
    now: { epochMs: ctx.now.epochMs, dateKey: ctx.now.dateKey, time: ctx.now.time },
    staff: buildStaffView_(ctx, dateKey)
  };
}

/**
 * 今日の店と締切を決める（だれでも操作できる）。
 * すでに注文が入っている日に店を変えるときは、req.confirmCancel が true でなければ
 * 書き込まずに { needConfirm: true } を返す。確認が取れたら、既存の注文を取消にして店を変える。
 */
function apiSetToday(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var deadline = unwrap_(Logic.checkDeadline(req.deadline));
  var shopName = Logic.toText(req.shop);

  return withLock_(function () {
    ctx.now = nowInfo_();
    var today = ctx.now.dateKey;
    var shop = findShop_(readShops_(), shopName);
    if (!shop || !shop.enabled) {
      throw new Error('店を選んでください。（「' + shopName + '」は店シートに登録されていません）');
    }

    var daily = readDaily_(today);
    var active = readOrders_(today, today).filter(isActiveOrder_);
    if (daily && daily.shop !== shopName && active.length > 0) {
      if (!req.confirmCancel) {
        return { needConfirm: true, orderCount: active.length, currentShop: daily.shop };
      }
      active.forEach(function (o) { cancelOrder_(ctx, o); });
    }

    var fields = { '日付': today, '店名': shopName, '締切時刻': deadline, '設定者': ctx.name, '設定日時': ctx.now.stamp };
    if (daily) updateCells_(SHEET_DEFS.daily, daily.row, fields);
    else appendObject_(SHEET_DEFS.daily, fields);
    SpreadsheetApp.flush();
    return respond_(ctx, today);
  });
}

/**
 * 代理入力：氏名を指定して注文を1品追加する。締切後でも追加できる。
 * req = { dateKey, personName, item: { item, price, note, other } }
 */
function apiStaffAddOrder(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));
  var personName = unwrap_(Logic.checkPersonName(req.personName));

  return withLock_(function () {
    ctx.now = nowInfo_();
    if (dateKey > ctx.now.dateKey) {
      throw new Error('未来の日付には注文を追加できません。');
    }
    var daily = readDaily_(dateKey);
    if (!daily) {
      throw new Error(dateKey === ctx.now.dateKey
        ? '先に今日の店を決めてください。'
        : 'この日は店が設定されていないため、注文を追加できません。');
    }
    var menus = readMenus_(daily.shop);
    var item = checkNewItem_(req.item, menus);

    // 氏名から人を特定する。登録済みの人ならメールを付ける（本人の注文画面にも出る）
    var users = readUsers_();
    var sameName = users.filter(function (u) { return u.name === personName; });
    var withEmail = sameName.filter(function (u) { return u.email; })[0];
    var person = { email: withEmail ? withEmail.email : '', name: personName };
    if (sameName.length === 0) {
      // 初めての氏名は利用者シートに足す（次回から候補に出る。メールは空欄）
      appendObject_(SHEET_DEFS.users, { 'メール': '', '氏名': personName, '登録日時': ctx.now.stamp, '更新日時': ctx.now.stamp });
    }

    var key = Logic.personKey(person.email, person.name);
    var count = readOrders_(dateKey, dateKey).filter(function (o) {
      return isActiveOrder_(o) && Logic.personKey(o.email, o.name) === key;
    }).length;
    if (count >= Logic.LIMITS.maxItemsPerPerson) {
      throw new Error('1人が1日に注文できるのは' + Logic.LIMITS.maxItemsPerPerson + '品までです。');
    }

    addOrder_(ctx, dateKey, daily.shop, person, item, menus);
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/**
 * 注文1品の修正（品名・値段・備考）。締切後でも修正できる。
 * req = { dateKey, id, item, price, note }
 */
function apiStaffUpdateOrder(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));
  var itemName = unwrap_(Logic.checkItemName(req.item));
  var price = unwrap_(Logic.checkPrice(req.price));
  var note = unwrap_(Logic.checkNote(req.note));

  return withLock_(function () {
    ctx.now = nowInfo_();
    var order = findOrderById_(readOrders_(dateKey, dateKey).filter(isActiveOrder_), Logic.toText(req.id));
    if (!order) {
      throw new Error('この注文は見つかりませんでした（すでに取消されている可能性があります）。画面を更新してください。');
    }
    updateCells_(SHEET_DEFS.orders, order.row, {
      '品名': itemName,
      '値段': price,
      '備考': note,
      '更新者': ctx.name,
      '更新日時': ctx.now.stamp
    });
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/** 注文1品の取消。締切後でも取消できる。req = { dateKey, id } */
function apiStaffCancelOrder(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));

  return withLock_(function () {
    ctx.now = nowInfo_();
    var order = findOrderById_(readOrders_(dateKey, dateKey).filter(isActiveOrder_), Logic.toText(req.id));
    if (!order) {
      throw new Error('この注文は見つかりませんでした（すでに取消されている可能性があります）。画面を更新してください。');
    }
    cancelOrder_(ctx, order);
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/**
 * 受取金額と支払い済みチェックを記録する。
 * req = { dateKey, key（人を表すキー）, received（省略可）, paid（省略可） }
 *   ・received … 受取金額。null か空文字なら未入力に戻す
 *   ・paid     … true で支払い済み（だれが・いつ・そのときの合計を記録）、false で取り消し
 */
function apiSetPayment(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));
  var key = Logic.toText(req.key);
  var hasReceived = Object.prototype.hasOwnProperty.call(req, 'received');
  var hasPaid = Object.prototype.hasOwnProperty.call(req, 'paid');
  var received = hasReceived ? unwrap_(Logic.checkReceived(req.received)) : null;

  return withLock_(function () {
    ctx.now = nowInfo_();
    var orders = readOrders_(dateKey, dateKey).filter(function (o) {
      return isActiveOrder_(o) && Logic.personKey(o.email, o.name) === key;
    });
    if (orders.length === 0) {
      throw new Error('この人の注文が見つかりませんでした。画面を更新してください。');
    }
    var total = Logic.sumPrices(orders);

    var fields = { '更新者': ctx.name, '更新日時': ctx.now.stamp };
    if (hasReceived) {
      fields['受取金額'] = received === null ? '' : received;
    }
    if (hasPaid) {
      var paid = req.paid === true;
      fields['支払い済み'] = paid;
      fields['チェック者'] = paid ? ctx.name : '';
      fields['チェック日時'] = paid ? ctx.now.stamp : '';
      fields['チェック時の合計'] = paid ? total : '';
    }

    var existing = readPayments_(dateKey, dateKey).filter(function (p) {
      return Logic.personKey(p.email, p.name) === key;
    })[0];
    if (existing) {
      updateCells_(SHEET_DEFS.payments, existing.row, fields);
    } else {
      fields['日付'] = dateKey;
      fields['メール'] = orders[0].email;
      fields['氏名'] = orders[0].name;
      if (!hasPaid) fields['支払い済み'] = false;
      appendObject_(SHEET_DEFS.payments, fields);
    }
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/**
 * 手入力で増えたメニュー候補の修正。
 * req = { dateKey（表示中の日付）, shop, item（今の品名）, newItem, newPrice }
 * 通常のメニューは、スプレッドシートで直接編集する。
 */
function apiMenuUpdate(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));
  var newItem = unwrap_(Logic.checkItemName(req.newItem));
  var newPrice = unwrap_(Logic.checkPrice(req.newPrice));

  return withLock_(function () {
    var menus = readMenus_(Logic.toText(req.shop));
    var menu = findCustomMenu_(menus, req.item);
    var other = findMenu_(menus, newItem);
    if (other && other.row !== menu.row) {
      throw new Error('「' + newItem + '」という品は、すでにメニューにあります。');
    }
    updateCells_(SHEET_DEFS.menus, menu.row, { '品名': newItem, '値段': newPrice });
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/** 手入力で増えたメニュー候補の削除。req = { dateKey, shop, item } */
function apiMenuDelete(req) {
  req = req || {};
  var ctx = requireUser_(req);
  var dateKey = unwrap_(Logic.checkDateKey(req.dateKey));

  return withLock_(function () {
    var menu = findCustomMenu_(readMenus_(Logic.toText(req.shop)), req.item);
    deleteRow_(SHEET_DEFS.menus, menu.row);
    SpreadsheetApp.flush();
    return respond_(ctx, dateKey);
  });
}

/** 手入力のメニュー候補を探す。無い・通常の品ならエラーにする */
function findCustomMenu_(menus, itemName) {
  var menu = findMenu_(menus, Logic.toText(itemName));
  if (!menu) {
    throw new Error('この品は見つかりませんでした。画面を更新してください。');
  }
  if (menu.kind !== KIND_CUSTOM) {
    throw new Error('通常のメニューは、スプレッドシートの「メニュー」シートで直接編集してください。');
  }
  return menu;
}
