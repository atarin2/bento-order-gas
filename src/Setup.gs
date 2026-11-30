/**
 * Setup.gs — シートの自動作成とサンプルデータ
 *
 * スプレッドシートを開くと、メニューバーに「弁当注文」が出る。
 * そこから「初期化」を選ぶと、必要なシートが作られ、サンプル（架空の店と氏名）が入る。
 * すでにあるシートやデータは消さない。何度実行しても安全。
 */

/** スプレッドシートを開いたときに、メニューを追加する */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('弁当注文')
    .addItem('初期化（シート作成とサンプル投入）', 'initialize')
    .addItem('不足しているシート・列を作る', 'setupSheets')
    .addSeparator()
    .addItem('テストモードの状態を確認', 'showTestModeStatus')
    .addToUi();
}

/**
 * スプレッドシートのメニューかエディタから実行されたことを確かめる。
 *
 * initialize などの関数は名前の最後に _ が付いていないので、Webアプリの画面を開いた人なら
 * だれでも呼び出せてしまう（スプレッドシートのメニューに出すために、_ を付けられない）。
 * Webアプリ経由のときは「画面を開いた人」と「実行している人（設置した人）」がちがうので、
 * そのときは断る。メニューやエディタから実行したときは、この2つは同じ人になる。
 */
function requireOperator_() {
  var active = Logic.toText(Session.getActiveUser().getEmail()).toLowerCase();
  var effective = Logic.toText(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (active && effective && active !== effective) {
    throw new Error('この操作は、スプレッドシートのメニュー「弁当注文」から行ってください。');
  }
}

/** 初期化：シートを作り、空のシートにサンプルを入れる */
function initialize() {
  requireOperator_();
  setupSheets();
  insertSampleData();
  notify_('初期化が終わりました。「店」「メニュー」シートを実際の内容に書き換えてください。');
}

/** 必要なシートと列を用意する（足りないものだけ作る） */
function setupSheets() {
  requireOperator_();
  var book = getBook_();
  book.setSpreadsheetTimeZone(TZ);
  bookTimeZoneCache_ = TZ;
  try {
    book.setSpreadsheetLocale('ja_JP');
  } catch (e) {
    // ロケールを変えられなくても動作には影響しない
  }
  Object.keys(SHEET_DEFS).forEach(function (key) {
    ensureSheet_(book, SHEET_DEFS[key]);
  });
  // 見出しを足したので、それまでに覚えたシートの情報は使わない
  clearSheetCache_();
  ensureSettings_();
  addShopDropdown_();
  removeEmptyDefaultSheet_(book);
}

/** シートが無ければ作る。あれば、足りない見出しを右端に足す */
function ensureSheet_(book, def) {
  var sheet = book.getSheetByName(def.name);
  var created = false;
  if (!sheet) {
    // 位置を指定しないと「いま開いているシート」の次に入るので、いちばん右に足す
    sheet = book.insertSheet(def.name, book.getNumSheets());
    sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
    created = true;
  } else {
    var map = headerMap_(sheet);
    def.headers.forEach(function (title) {
      if (!map[title]) {
        var col = sheet.getLastColumn() + 1;
        sheet.getRange(1, col).setValue(title);
        map[title] = col;
      }
    });
  }

  var headerMap = headerMap_(sheet);
  var maxRows = sheet.getMaxRows();

  // 見出し行の見た目
  sheet.getRange(1, 1, 1, sheet.getLastColumn())
    .setFontWeight('bold')
    .setBackground('#e3f1eb');
  sheet.setFrozenRows(1);

  // 文字の列は「書式なしテキスト」にする
  def.text.forEach(function (title) {
    sheet.getRange(1, headerMap[title], maxRows, 1).setNumberFormat('@');
  });

  // 見出しの説明メモ
  Object.keys(def.notes || {}).forEach(function (title) {
    sheet.getRange(1, headerMap[title]).setNote(def.notes[title]);
  });

  // 列の幅は、新しく作ったときだけ整える（手で調整した幅を壊さない）
  if (created) {
    def.widths.forEach(function (width, i) {
      sheet.setColumnWidth(i + 1, width);
    });
  }
}

/** 設定シートに、足りない項目を初期値で足す（すでにある値は変えない） */
function ensureSettings_() {
  var defaults = [
    [SETTING_KEYS.testMode, 'FALSE', '自宅での動作確認用。TRUE にすると利用者を切り替えて試せます。学校で使うときは必ず FALSE にします。'],
    [SETTING_KEYS.defaultDeadline, '09:35', '今日の店を決めるときの、締切時刻の初期値です（例 09:35）。'],
    [SETTING_KEYS.feedbackUrl, '', 'Googleフォームなどの URL（https://〜）を書くと、画面の下に「意見を送る」が出ます。'],
    [SETTING_KEYS.passphrase, '', '書いておくと、初回の氏名登録のときに入力を求めます（関係者以外に使わせないため）。空欄ならチェックしません。'],
    [SETTING_KEYS.photoFolder, '', '投稿された写真を入れる Googleドライブのフォルダ。空欄のままでかまいません（最初の投稿のときに自動で作り、ここに書き込みます）。']
  ];
  var existing = {};
  readRows_(SHEET_DEFS.settings).forEach(function (r) {
    existing[asText_(r['項目'])] = true;
  });
  defaults.forEach(function (d) {
    if (!existing[d[0]]) {
      appendObject_(SHEET_DEFS.settings, { '項目': d[0], '値': d[1], '説明': d[2] });
    }
  });
}

/** メニュー・追加の選択肢・献立表シートの「店名」を、店シートから選べるプルダウンにする */
function addShopDropdown_() {
  var book = getBook_();
  var shopSheet = book.getSheetByName(SHEET_DEFS.shops.name);
  var shopCol = headerMap_(shopSheet)['店名'];
  var source = shopSheet.getRange(2, shopCol, shopSheet.getMaxRows() - 1, 1);
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInRange(source, true)
    .setAllowInvalid(true)   // 一覧にない店名を入れてもエラーにはしない（警告だけ）
    .build();
  [SHEET_DEFS.menus, SHEET_DEFS.options, SHEET_DEFS.weekly].forEach(function (def) {
    var sheet = book.getSheetByName(def.name);
    var col = headerMap_(sheet)['店名'];
    sheet.getRange(2, col, sheet.getMaxRows() - 1, 1).setDataValidation(rule);
  });
}

/** 最初からある空のシート（「シート1」など）を消す。中身があれば消さない */
function removeEmptyDefaultSheet_(book) {
  var ours = {};
  Object.keys(SHEET_DEFS).forEach(function (key) {
    ours[SHEET_DEFS[key].name] = true;
  });
  book.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    var looksDefault = name === 'シート1' || name === 'Sheet1';
    if (!ours[name] && looksDefault && sheet.getLastRow() === 0) {
      book.deleteSheet(sheet);
    }
  });
}

/**
 * サンプルデータを入れる。データが1行も無いシートにだけ入れる。
 * 店名・氏名・電話番号・メールはすべて架空のもの。
 */
function insertSampleData() {
  requireOperator_();
  if (readRows_(SHEET_DEFS.shops).length === 0) {
    SAMPLE_SHOPS.forEach(function (s, i) {
      appendObject_(SHEET_DEFS.shops, { '店名': s.name, '電話番号': s.phone, 'チラシ画像': '', '表示順': i + 1, '有効': true });
    });
  }
  if (readRows_(SHEET_DEFS.menus).length === 0) {
    SAMPLE_SHOPS.forEach(function (s) {
      s.menus.forEach(function (m, i) {
        appendObject_(SHEET_DEFS.menus, { '店名': s.name, '品名': m[0], '値段': m[1], '種別': KIND_NORMAL, '表示順': i + 1 });
      });
    });
  }
  if (readRows_(SHEET_DEFS.options).length === 0) {
    SAMPLE_SHOPS.forEach(function (s) {
      (s.options || []).forEach(function (o, i) {
        appendObject_(SHEET_DEFS.options, { '店名': s.name, '名前': o[0], '値段': o[1], '対象': o[2], '表示順': i + 1 });
      });
    });
  }
  if (readRows_(SHEET_DEFS.users).length === 0) {
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    SAMPLE_USERS.forEach(function (u) {
      appendObject_(SHEET_DEFS.users, { 'メール': u[0], '氏名': u[1], '登録日時': stamp, '更新日時': stamp });
    });
  }
}

/**
 * サンプルの店とメニュー（すべて架空）。
 * options は追加の選択肢 [名前, 値段, 対象（品名を読点で区切る。空なら全品）]
 */
var SAMPLE_SHOPS = [
  {
    name: 'あおぞら弁当（サンプル）', phone: '000-0000-0001',
    menus: [['日替わり弁当', 500], ['からあげ弁当', 550], ['のり弁当', 420], ['幕の内弁当', 650], ['お茶', 120]],
    options: [['ご飯大盛り', 50, '日替わり弁当、からあげ弁当、のり弁当、幕の内弁当'], ['からあげ1個追加', 80, 'からあげ弁当']]
  },
  {
    name: 'こもれび亭（サンプル）', phone: '000-0000-0002',
    menus: [['日替わり弁当', 520], ['焼き魚弁当', 600], ['ハンバーグ弁当', 620], ['おにぎり2個セット', 300]],
    options: [['ご飯大盛り', 60, '日替わり弁当、焼き魚弁当、ハンバーグ弁当'], ['ご飯少なめ', 0, '日替わり弁当、焼き魚弁当、ハンバーグ弁当']]
  },
  {
    name: 'キッチンひだまり（サンプル）', phone: '000-0000-0003',
    menus: [['日替わり弁当', 480], ['オムライス', 580], ['カレーライス', 500], ['サラダ', 200]]
  },
  {
    name: 'まんぷく食堂（サンプル）', phone: '000-0000-0004',
    menus: [['日替わり弁当', 550], ['とんかつ弁当', 700], ['しょうが焼き弁当', 650], ['みそ汁', 100]]
  },
  {
    name: 'つばめ屋（サンプル）', phone: '000-0000-0005',
    menus: [['日替わり弁当', 500], ['サンドイッチ', 380], ['パスタ弁当', 560]]
  }
];

/**
 * サンプルの利用者（すべて架空）。
 * test1〜3 はテストモードで切り替えられる利用者。test4・test5 は未登録のままにしてあり、
 * 「初回の氏名登録」を試すのに使う。最後の1人は、端末を使わない人（メール空欄）の例。
 */
var SAMPLE_USERS = [
  ['test1@example.com', '見本 一郎'],
  ['test2@example.com', '見本 花子'],
  ['test3@example.com', '見本 次郎'],
  ['', '見本 四郎']
];

/** テストモードが有効か無効かを、ダイアログで表示する */
function showTestModeStatus() {
  requireOperator_();
  var on = readSettings_().testMode;
  var message = on
    ? 'テストモードは【有効】です。\n\n学校で使う前に、設定シートの「テストモード」を FALSE にしてください。'
    : 'テストモードは【無効】です。\n\nこのまま学校で使えます。';
  try {
    SpreadsheetApp.getUi().alert('テストモードの状態', message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) {
    Logger.log(message);
  }
  return on;
}

/** 画面の右下に短いお知らせを出す（エディタから実行したときなど、出せない場合は記録だけ） */
function notify_(message) {
  try {
    getBook_().toast(message, '弁当注文', 8);
  } catch (e) {
    Logger.log(message);
  }
}
