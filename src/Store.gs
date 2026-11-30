/**
 * Store.gs — スプレッドシートの読み書き
 *
 * ・このスクリプトは、スプレッドシートに紐づけて使う（拡張機能 → Apps Script から作る）。
 *   そのためスプレッドシートIDをコードに書かなくてよい。
 * ・列は「見出しの文字」で探す。列の順番を入れ替えたり、右に列を足したりしても動く。
 *   （見出しの文字そのものを変えると動かなくなる）
 * ・セルの値は読むときに必ず整える。手で入力した日付や時刻は、文字ではなく
 *   Date 型で返ってくることがあるため。
 */

/** アプリ全体で使うタイムゾーン */
var TZ = 'Asia/Tokyo';

/** 注文シートの「状態」列に入る文字 */
var STATUS_ACTIVE = '注文';
var STATUS_CANCELLED = '取消';

/** メニューシートの「種別」列に入る文字 */
var KIND_NORMAL = '通常';
var KIND_CUSTOM = '手入力';

/** 写真シートの「状態」列に入る文字 */
var PHOTO_ACTIVE = '公開';
var PHOTO_DELETED = '削除';

/** 設定シートの「項目」列に入る文字 */
var SETTING_KEYS = {
  testMode: 'テストモード',
  defaultDeadline: '既定の締切時刻',
  feedbackUrl: 'フィードバックURL',
  passphrase: '合言葉',
  photoFolder: '写真フォルダ'
};

/**
 * シートの定義。
 *   name    : シート名
 *   headers : 1行目の見出し
 *   text    : 「書式なしテキスト」にする列（勝手に日付や数値に変換されないようにする）
 *   widths  : 列の幅（見出しと同じ順）
 *   notes   : 見出しセルに付けるメモ（マウスを乗せると出る説明）
 */
var SHEET_DEFS = {
  settings: {
    name: '設定',
    headers: ['項目', '値', '説明'],
    text: ['項目', '値', '説明'],
    widths: [160, 240, 560],
    notes: { '値': 'この列を書き換えて設定します。' }
  },
  users: {
    name: '利用者',
    headers: ['メール', '氏名', '登録日時', '更新日時'],
    text: ['メール', '氏名', '登録日時', '更新日時'],
    widths: [260, 160, 160, 160],
    notes: { 'メール': '空欄の行は、端末を使わない人（代理入力用）です。' }
  },
  shops: {
    name: '店',
    headers: ['店名', '電話番号', 'チラシ画像', '表示順', '有効'],
    text: ['店名', '電話番号', 'チラシ画像'],
    widths: [220, 140, 420, 70, 70],
    notes: {
      '店名': '店名を変えるときは、メニュー・献立表シートの店名も同じ文字に直してください。',
      'チラシ画像': 'Googleドライブに置いた画像（JPG/PNG）の共有リンクを貼ります。チラシが複数枚ある店は、リンクを空白か改行（Alt+Enter）で区切って、同じセルに並べます（6枚まで）。PDFはリンクで開きます。',
      '表示順': '小さい数字ほど上に出ます。空欄でもかまいません。',
      '有効': 'FALSE と書くと「今日の店」の選択肢に出なくなります。空欄は有効です。'
    }
  },
  menus: {
    name: 'メニュー',
    headers: ['店名', '品名', '値段', '種別', '表示順', '追加者', '追加日時', '分類'],
    text: ['店名', '品名', '種別', '追加者', '追加日時', '分類'],
    widths: [220, 240, 80, 80, 70, 140, 160, 160],
    notes: {
      '店名': '店シートの店名と同じ文字にします。',
      '値段': '数字だけを入れます（円は付けない）。',
      '種別': '「手入力」は、注文画面の「その他」から追加された品です。空欄は通常の品として扱います。',
      '表示順': '小さい数字ほど上に出ます。空欄でもかまいません。',
      '分類': '「弁当」「丼」「単品」などと書くと、注文画面のメニューに見出しとして出ます。同じ分類の品は、続けて並べます。空欄でもかまいません。'
    }
  },
  options: {
    name: '追加の選択肢',
    headers: ['店名', '名前', '値段', '対象', '表示順'],
    text: ['店名', '名前', '対象'],
    widths: [220, 160, 80, 420, 70],
    notes: {
      '店名': '店シートの店名と同じ文字にします。',
      '名前': '「ご飯大盛り」「おかず増し」など。注文するときに、品ごとにチェックを入れて選べます。読点（、）は使えません。',
      '値段': '足される金額です。数字だけを入れます（円は付けない）。無料なら 0 です。',
      '対象': 'この追加を選べる品です。メニューシートの「分類」か「品名」を書きます。複数あるときは、読点（、）か改行（Alt+Enter）で区切ります。空欄なら、その店のすべての品で選べます。',
      '表示順': '小さい数字ほど前に出ます。空欄でもかまいません。'
    }
  },
  weekly: {
    name: '献立表',
    headers: ['店名', '開始日', '終了日', '画像'],
    text: ['店名', '開始日', '終了日', '画像'],
    widths: [220, 120, 120, 420],
    notes: {
      '開始日': '例：2026/11/30。今日がこの期間に入っている行の画像を表示します。',
      '終了日': '空欄なら開始日から7日間とみなします。',
      '画像': 'Googleドライブに置いた画像（JPG/PNG）の共有リンクを貼ります。複数枚あるときは、空白か改行（Alt+Enter）で区切って並べます。'
    }
  },
  daily: {
    name: '日別設定',
    headers: ['日付', '店名', '締切時刻', '設定者', '設定日時', '前の店', '店の変更者', '店の変更日時', '到着時刻', '到着の連絡者'],
    text: ['日付', '店名', '締切時刻', '設定者', '設定日時', '前の店', '店の変更者', '店の変更日時', '到着時刻', '到着の連絡者'],
    widths: [120, 220, 90, 140, 160, 220, 140, 160, 90, 140],
    notes: {
      '日付': 'アプリの「担当者」タブから書き込まれます。ふつうは手で編集しません。',
      '前の店': '注文が入った後で店を変えたとき、変える前の店名が入ります（注文画面に「店が変わりました」と出すため）。',
      '到着時刻': '担当者タブの「弁当が届いた」を押した時刻です。注文画面に「弁当が届きました」と出ます。'
    }
  },
  orders: {
    name: '注文',
    headers: ['注文ID', '日付', '店名', 'メール', '氏名', '品名', '値段', '備考', '状態', '入力者', '入力日時', '更新者', '更新日時', '追加', '追加の値段'],
    text: ['注文ID', '日付', '店名', 'メール', '氏名', '品名', '備考', '状態', '入力者', '入力日時', '更新者', '更新日時', '追加'],
    widths: [170, 110, 180, 220, 140, 200, 70, 200, 60, 140, 160, 140, 160, 180, 90],
    notes: {
      '値段': '注文した時点の、品そのものの値段です（大盛りなどの追加の値段は「追加の値段」の列）。メニューの値段を後から変えても、ここは変わりません。',
      '追加': '選んだ追加（ご飯大盛りなど）。複数あるときは読点（、）で区切ります。',
      '追加の値段': '追加の分として足される金額の合計です。支払う金額は「値段」＋「追加の値段」です。',
      '状態': '「取消」の行は集計に入りません。'
    }
  },
  payments: {
    name: '支払い',
    headers: ['日付', 'メール', '氏名', '受取金額', '支払い済み', 'チェック者', 'チェック日時', 'チェック時の合計', '更新者', '更新日時'],
    text: ['日付', 'メール', '氏名', 'チェック者', 'チェック日時', '更新者', '更新日時'],
    widths: [110, 220, 140, 90, 90, 140, 160, 120, 140, 160],
    notes: { 'チェック時の合計': '支払い済みにした時点の合計金額。後で注文が変わったときに「要確認」を出すために使います。' }
  },
  priceLog: {
    name: '値段の履歴',
    headers: ['日時', '店名', '品名', '前の値段', '新しい値段', '変更者', '今日の注文の修正'],
    text: ['日時', '店名', '品名', '変更者'],
    widths: [160, 220, 240, 90, 90, 140, 130],
    notes: {
      '日時': 'アプリの画面から値段を変えたときの記録です。手で編集する必要はありません。',
      '今日の注文の修正': '値段を変えたときに、一緒に金額を直した「その日の注文」の件数です。'
    }
  },
  photos: {
    name: '写真',
    headers: ['写真ID', '日付', '店名', '品名', 'ファイルID', '投稿者メール', '投稿者', '投稿日時', '状態', '削除者', '削除日時', '小さい画像'],
    text: ['写真ID', '日付', '店名', '品名', 'ファイルID', '投稿者メール', '投稿者', '投稿日時', '状態', '削除者', '削除日時', '小さい画像'],
    widths: [170, 110, 180, 200, 300, 220, 140, 160, 60, 140, 160, 120],
    notes: {
      'ファイルID': '写真の本体は Googleドライブの「写真フォルダ」に入っています。これはそのファイルのIDです。',
      '状態': '「削除」の行は画面に出ません。',
      '小さい画像': '一覧に出す小さい画像を、文字にして入れてあります。アプリが使うので、編集しないでください。'
    }
  }
};

// =====================================================================
// 基本の道具
// =====================================================================

/** このスクリプトが紐づいているスプレッドシート */
function getBook_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) {
    throw new Error('スプレッドシートが見つかりません。スプレッドシートの「拡張機能 → Apps Script」から作ったスクリプトに貼り付けてください。');
  }
  return book;
}

function getSheet_(def) {
  var sheet = getBook_().getSheetByName(def.name);
  if (!sheet) {
    throw new Error('シート「' + def.name + '」がありません。スプレッドシートのメニュー「弁当注文 → 初期化」を実行してください。');
  }
  return sheet;
}

/** 1行目の見出しを読み、{ 見出しの文字: 列番号（1始まり） } を返す */
function headerMap_(sheet) {
  var map = {};
  var width = sheet.getLastColumn();
  if (width === 0) return map;
  var headers = sheet.getRange(1, 1, 1, width).getValues()[0];
  for (var i = 0; i < headers.length; i++) {
    var title = String(headers[i]).trim();
    if (title && !map[title]) map[title] = i + 1;
  }
  return map;
}

/**
 * 1回の処理の中で読んだシートの情報（シート・見出し・最終行・中身）を覚えておく。
 * スプレッドシートを読む回数が減り、画面の反応が速くなる。
 * Apps Script は呼び出しのたびに新しく始まるので、覚えた内容が次の呼び出しに残ることはない。
 * 書き込みの前後や、ロックを取った直後には忘れて、必ず最新の内容を読み直す。
 */
var sheetCache_ = {};

function clearSheetCache_() {
  sheetCache_ = {};
}

/** シートの情報を返す（覚えていなければ読む） */
function sheetInfo_(def) {
  var info = sheetCache_[def.name];
  if (!info) {
    var sheet = getSheet_(def);
    var map = headerMap_(sheet);
    requireHeaders_(def, map);
    info = { sheet: sheet, map: map, width: sheet.getLastColumn(), last: sheet.getLastRow(), rows: null };
    sheetCache_[def.name] = info;
  }
  return info;
}

/** 行の中身を書き換えたときは、覚えていた中身を忘れる */
function forgetRows_(def) {
  var info = sheetCache_[def.name];
  if (info) {
    info.rows = null;
    info.dates = null;
    info.skipped = null;
  }
}

/** 覚えていた行を、呼び出し側で書き換えても困らないように写して返す */
function copyRows_(rows) {
  return rows.map(function (r) {
    var copy = {};
    for (var k in r) copy[k] = r[k];
    return copy;
  });
}

/** 必要な見出しがそろっているか確かめる */
function requireHeaders_(def, map) {
  def.headers.forEach(function (title) {
    if (!map[title]) {
      throw new Error('シート「' + def.name + '」に列「' + title + '」がありません。メニュー「弁当注文 → 不足しているシート・列を作る」を実行してください。');
    }
  });
}

/**
 * 書き込みをまとめて排他制御する。
 * 同時に複数人が操作しても、1人ずつ順番に処理される。
 * 「読んでから書く」処理は、読むところからこの中で行うこと。
 */
function withLock_(work) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    throw new Error('ほかの人の操作と重なりました。少し待ってから、もう一度お試しください。');
  }
  // ロックを待つ間に、ほかの人が書き込んでいるかもしれない。覚えていた内容は使わない
  clearSheetCache_();
  try {
    var result = work();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// セルの値を整える
// =====================================================================

var bookTimeZoneCache_ = '';

/** スプレッドシート側のタイムゾーン（Date 型のセルを文字に直すときに使う） */
function bookTimeZone_() {
  if (!bookTimeZoneCache_) bookTimeZoneCache_ = getBook_().getSpreadsheetTimeZone() || TZ;
  return bookTimeZoneCache_;
}

function isDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]';
}

/** 文字として読む */
function asText_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, bookTimeZone_(), 'yyyy-MM-dd HH:mm:ss');
  return Logic.toText(value);
}

/** 日付として読む → "2026-11-27"（読めなければ空文字） */
function asDateKey_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, bookTimeZone_(), 'yyyy-MM-dd');
  return Logic.normalizeDateText(value);
}

/** 時刻として読む → "09:35"（読めなければ空文字） */
function asTime_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, bookTimeZone_(), 'HH:mm');
  return Logic.normalizeTimeText(value);
}

/** 数値として読む（空欄や読めないものは null） */
function asNumber_(value) {
  if (value === '' || value === null || value === undefined) return null;
  var n = Logic.parseAmount(value);
  return typeof n === 'number' && isFinite(n) ? n : null;
}

/**
 * 書き込む値を安全にする。
 * 文字が「=」などで始まると数式として実行されてしまい、数字で始まると日付や数値に
 * 変換されてしまうことがある。先頭に ' を付けると、スプレッドシートは必ず文字として扱う
 * （' はセルには表示されない）。
 */
function safeCell_(value) {
  if (typeof value === 'string' && /^[=+\-@'0-9０-９]/.test(value)) return "'" + value;
  return value;
}

// =====================================================================
// 行の読み書き
// =====================================================================

/**
 * シートを [{ _row: 行番号, 見出し: 値, … }] の形で読む。空行は飛ばす。
 * firstRow, lastRow を省くと、データ全体（2行目〜最終行）を読む。
 */
function readRows_(def, firstRow, lastRow) {
  var info = sheetInfo_(def);
  var whole = !firstRow && !lastRow;
  if (whole && info.rows) return copyRows_(info.rows);
  var map = info.map;
  var from = firstRow || 2;
  var to = lastRow || info.last;
  if (to < from) {
    if (whole) info.rows = [];
    return [];
  }
  var values = info.sheet.getRange(from, 1, to - from + 1, info.width).getValues();
  var titles = Object.keys(map);
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var row = { _row: from + i };
    var empty = true;
    for (var j = 0; j < titles.length; j++) {
      var v = values[i][map[titles[j]] - 1];
      row[titles[j]] = v;
      if (v !== '' && v !== null) empty = false;
    }
    if (!empty) rows.push(row);
  }
  if (whole) {
    info.rows = rows;
    return copyRows_(rows);
  }
  return rows;
}

/**
 * 「日付」列が fromKey〜toKey の行だけを読む（注文・支払いシート用）。
 * 行が増えても遅くならないように、まず日付の列だけを読んで範囲をしぼる。
 */
function readRowsByDate_(def, fromKey, toKey) {
  var info = sheetInfo_(def);
  var last = info.last;
  if (last < 2) return [];
  if (!info.dates) info.dates = info.sheet.getRange(2, info.map['日付'], last - 1, 1).getValues();
  var dates = info.dates;
  var first = 0;
  var end = 0;
  for (var i = 0; i < dates.length; i++) {
    var key = asDateKey_(dates[i][0]);
    if (key && key >= fromKey && key <= toKey) {
      if (!first) first = i + 2;
      end = i + 2;
    }
  }
  if (!first) return [];
  return readRows_(def, first, end).filter(function (row) {
    var key = asDateKey_(row['日付']);
    return key >= fromKey && key <= toKey;
  });
}

/** 1行追加する。obj は { 見出し: 値 }。追加した行番号を返す */
function appendObject_(def, obj) {
  var info = sheetInfo_(def);
  var map = info.map;
  var row = [];
  for (var i = 0; i < info.width; i++) row.push('');
  Object.keys(obj).forEach(function (title) {
    if (map[title]) row[map[title] - 1] = safeCell_(obj[title]);
  });
  info.sheet.appendRow(row);
  forgetRows_(def);
  info.last = info.sheet.getLastRow();
  return info.last;
}

/** 指定した行の、指定した列だけを書き換える。obj は { 見出し: 値 } */
function updateCells_(def, rowNumber, obj) {
  var info = sheetInfo_(def);
  var map = info.map;
  var cols = Object.keys(obj).filter(function (title) { return map[title]; })
    .map(function (title) { return { col: map[title], value: safeCell_(obj[title]) }; })
    .sort(function (a, b) { return a.col - b.col; });
  // 隣り合う列は、まとめて1回で書く
  for (var i = 0; i < cols.length; ) {
    var j = i;
    while (j + 1 < cols.length && cols[j + 1].col === cols[j].col + 1) j++;
    var values = cols.slice(i, j + 1).map(function (c) { return c.value; });
    info.sheet.getRange(rowNumber, cols[i].col, 1, values.length).setValues([values]);
    i = j + 1;
  }
  forgetRows_(def);
}

function deleteRow_(def, rowNumber) {
  getSheet_(def).deleteRow(rowNumber);
  delete sheetCache_[def.name];
}

/**
 * readRows_ と同じ形で読むが、指定した1列だけは読まない。
 * 写真シートの「小さい画像」のように、中身が大きい列を毎回読むと遅くなるため。
 * 読まない列の左側と右側を別々に読んで、つなぎ合わせる。
 */
function readRowsSkipping_(def, skipTitle) {
  var info = sheetInfo_(def);
  if (info.skipped && info.skipped.title === skipTitle) return copyRows_(info.skipped.rows);
  var sheet = info.sheet;
  var map = info.map;
  var last = info.last;
  if (last < 2) return [];
  var count = last - 1;
  var width = info.width;
  var skip = map[skipTitle];
  var left = skip > 1 ? sheet.getRange(2, 1, count, skip - 1).getValues() : null;
  var right = skip < width ? sheet.getRange(2, skip + 1, count, width - skip).getValues() : null;
  var titles = Object.keys(map).filter(function (title) { return title !== skipTitle; });
  var rows = [];
  for (var i = 0; i < count; i++) {
    var row = { _row: i + 2 };
    var empty = true;
    for (var j = 0; j < titles.length; j++) {
      var col = map[titles[j]];
      var v = col < skip ? left[i][col - 1] : right[i][col - skip - 1];
      row[titles[j]] = v;
      if (v !== '' && v !== null) empty = false;
    }
    if (!empty) rows.push(row);
  }
  info.skipped = { title: skipTitle, rows: rows };
  return copyRows_(rows);
}

/**
 * 指定した列の、指定した行だけを読む → { 行番号: 値 }
 * 行が近くにまとまっているときは1回で読み、離れているときは1つずつ読む。
 */
function readCells_(def, title, rowNumbers) {
  var out = {};
  if (rowNumbers.length === 0) return out;
  var info = sheetInfo_(def);
  var sheet = info.sheet;
  var col = info.map[title];
  var min = Math.min.apply(null, rowNumbers);
  var max = Math.max.apply(null, rowNumbers);
  if (max - min < 200) {
    var values = sheet.getRange(min, col, max - min + 1, 1).getValues();
    rowNumbers.forEach(function (r) { out[r] = values[r - min][0]; });
  } else {
    rowNumbers.forEach(function (r) { out[r] = sheet.getRange(r, col).getValue(); });
  }
  return out;
}

// =====================================================================
// 各シートの読み取り（シートの行 → プログラムで扱いやすい形）
// =====================================================================

/** 設定シート */
function readSettings_() {
  var raw = {};
  readRows_(SHEET_DEFS.settings).forEach(function (r) {
    var key = asText_(r['項目']);
    if (key) raw[key] = r['値'];
  });
  return {
    testMode: Logic.isTrue(raw[SETTING_KEYS.testMode]),
    defaultDeadline: asTime_(raw[SETTING_KEYS.defaultDeadline]) || '09:35',
    feedbackUrl: Logic.safeUrl(asText_(raw[SETTING_KEYS.feedbackUrl])),
    passphrase: asText_(raw[SETTING_KEYS.passphrase]),
    photoFolder: asText_(raw[SETTING_KEYS.photoFolder])
  };
}

/** 設定シートの値を書き換える（項目の行が無ければ足す） */
function writeSetting_(key, value) {
  var row = readRows_(SHEET_DEFS.settings).filter(function (r) { return asText_(r['項目']) === key; })[0];
  if (row) updateCells_(SHEET_DEFS.settings, row._row, { '値': value });
  else appendObject_(SHEET_DEFS.settings, { '項目': key, '値': value });
}

/** 利用者シート → [{ row, email, name }] */
function readUsers_() {
  return readRows_(SHEET_DEFS.users)
    .map(function (r) {
      return { row: r._row, email: asText_(r['メール']).toLowerCase(), name: asText_(r['氏名']) };
    })
    .filter(function (u) { return u.name !== ''; });
}

function findUserByEmail_(users, email) {
  for (var i = 0; i < users.length; i++) {
    if (users[i].email && users[i].email === email) return users[i];
  }
  return null;
}

/** 表示順（数字。空欄は最後）→ シートの行順 で並べる */
function sortByOrder_(list) {
  return list.sort(function (a, b) {
    var x = a.order === null ? 99999 : a.order;
    var y = b.order === null ? 99999 : b.order;
    return x !== y ? x - y : a.row - b.row;
  });
}

/** 店シート → [{ row, name, phone, flyer, order, enabled }]（同じ店名は最初の行だけ使う） */
function readShops_() {
  var seen = {};
  var shops = [];
  readRows_(SHEET_DEFS.shops).forEach(function (r) {
    var name = asText_(r['店名']);
    if (!name || seen[name]) return;
    seen[name] = true;
    shops.push({
      row: r._row,
      name: name,
      phone: asText_(r['電話番号']),
      flyer: asText_(r['チラシ画像']),
      order: asNumber_(r['表示順']),
      enabled: !Logic.isFalse(r['有効'])
    });
  });
  return sortByOrder_(shops);
}

function findShop_(shops, name) {
  for (var i = 0; i < shops.length; i++) {
    if (shops[i].name === name) return shops[i];
  }
  return null;
}

/**
 * メニューシートから、指定した店の品だけを読む。
 * → [{ row, shop, item, price, kind, group, order, by, at }]
 * 値段が数字でない行は使わない。同じ品名は最初の行だけ使う。
 */
function readMenus_(shopName) {
  var seen = {};
  var menus = [];
  readRows_(SHEET_DEFS.menus).forEach(function (r) {
    if (asText_(r['店名']) !== shopName) return;
    var item = asText_(r['品名']);
    var price = Logic.checkPrice(r['値段']);
    if (!item || !price.ok || seen[item]) return;
    seen[item] = true;
    menus.push({
      row: r._row,
      shop: shopName,
      item: item,
      price: price.value,
      kind: asText_(r['種別']) === KIND_CUSTOM ? KIND_CUSTOM : KIND_NORMAL,
      group: asText_(r['分類']),
      order: asNumber_(r['表示順']),
      by: asText_(r['追加者']),
      at: asText_(r['追加日時'])
    });
  });
  return sortByOrder_(menus);
}

function findMenu_(menus, item) {
  for (var i = 0; i < menus.length; i++) {
    if (menus[i].item === item) return menus[i];
  }
  return null;
}

/**
 * 追加の選択肢シートから、指定した店の分だけを読む。
 * → [{ row, name, price, targets, order }]（targets は分類名・品名の一覧。空なら全品）
 * 名前が空・長すぎる・読点を含む行や、値段が読めない行は使わない。同じ名前は最初の行だけ使う。
 */
function readOptions_(shopName) {
  var seen = {};
  var list = [];
  readRows_(SHEET_DEFS.options).forEach(function (r) {
    if (asText_(r['店名']) !== shopName) return;
    var name = Logic.oneLine(asText_(r['名前']));
    var price = Logic.checkOptionPrice(r['値段']);
    if (!name || seen[name] || !price.ok) return;
    if (name.length > Logic.LIMITS.optionNameLength || name.indexOf(Logic.OPTION_SEPARATOR) >= 0) return;
    seen[name] = true;
    list.push({
      row: r._row,
      name: name,
      price: price.value,
      targets: Logic.splitOptionTargets(asText_(r['対象'])),
      order: asNumber_(r['表示順'])
    });
  });
  return sortByOrder_(list);
}

/** 献立表シートから、その店・その日に当てはまる行を探す（複数あれば開始日が新しいもの） */
function findWeekly_(shopName, dateKey) {
  var best = null;
  readRows_(SHEET_DEFS.weekly).forEach(function (r) {
    if (asText_(r['店名']) !== shopName) return;
    var start = asDateKey_(r['開始日']);
    var end = asDateKey_(r['終了日']);
    var image = asText_(r['画像']);
    if (!image || !Logic.isWithinPeriod(dateKey, start, end)) return;
    if (!best || start > best.start) best = { start: start, end: end, image: image };
  });
  return best;
}

/** 日別設定シートから、その日の設定を読む（同じ日付が複数あれば最後の行） */
function readDaily_(dateKey) {
  var found = null;
  readRows_(SHEET_DEFS.daily).forEach(function (r) {
    if (asDateKey_(r['日付']) !== dateKey) return;
    var shop = asText_(r['店名']);
    if (!shop) return;
    found = {
      row: r._row,
      dateKey: dateKey,
      shop: shop,
      deadline: asTime_(r['締切時刻']) || '09:35',
      by: asText_(r['設定者']),
      at: asText_(r['設定日時']),
      previousShop: asText_(r['前の店']),
      shopChangedBy: asText_(r['店の変更者']),
      shopChangedAt: asText_(r['店の変更日時']),
      arrivedAt: asTime_(r['到着時刻']),
      arrivedBy: asText_(r['到着の連絡者'])
    };
  });
  return found;
}

/**
 * 注文シート（期間指定）→ [{ row, id, dateKey, shop, email, name, item, price, note, options, extra, status }]
 *   price   : 品そのものの値段
 *   options : 追加（例 "ご飯大盛り"）。無ければ空文字
 *   extra   : 追加の値段（無ければ 0）。支払う金額は price + extra
 */
function readOrders_(fromKey, toKey) {
  return readRowsByDate_(SHEET_DEFS.orders, fromKey, toKey)
    .map(function (r) {
      return {
        row: r._row,
        id: asText_(r['注文ID']),
        dateKey: asDateKey_(r['日付']),
        shop: asText_(r['店名']),
        email: asText_(r['メール']).toLowerCase(),
        name: asText_(r['氏名']),
        item: asText_(r['品名']),
        price: asNumber_(r['値段']) || 0,
        note: asText_(r['備考']),
        options: asText_(r['追加']),
        extra: asNumber_(r['追加の値段']) || 0,
        status: asText_(r['状態']),
        updatedAt: asText_(r['更新日時'])
      };
    })
    .filter(function (o) { return o.id !== '' && o.item !== ''; });
}

/** 取消されていない注文か */
function isActiveOrder_(order) {
  return order.status !== STATUS_CANCELLED;
}

/** 支払いシート（期間指定）→ [{ row, dateKey, email, name, received, paid, paidBy, paidAt, totalAtCheck }] */
function readPayments_(fromKey, toKey) {
  return readRowsByDate_(SHEET_DEFS.payments, fromKey, toKey).map(function (r) {
    return {
      row: r._row,
      dateKey: asDateKey_(r['日付']),
      email: asText_(r['メール']).toLowerCase(),
      name: asText_(r['氏名']),
      received: asNumber_(r['受取金額']),
      paid: Logic.isTrue(r['支払い済み']),
      paidBy: asText_(r['チェック者']),
      paidAt: asText_(r['チェック日時']),
      totalAtCheck: asNumber_(r['チェック時の合計'])
    };
  });
}

/** 値段の履歴シート（古い順）→ [{ row, at, shop, item, from, to, by, fixed }] */
function readPriceLog_() {
  return readRows_(SHEET_DEFS.priceLog)
    .map(function (r) {
      return {
        row: r._row,
        at: asText_(r['日時']),
        shop: asText_(r['店名']),
        item: asText_(r['品名']),
        from: asNumber_(r['前の値段']),
        to: asNumber_(r['新しい値段']),
        by: asText_(r['変更者']),
        fixed: asNumber_(r['今日の注文の修正']) || 0
      };
    })
    .filter(function (e) { return e.item !== '' && e.from !== null && e.to !== null; });
}

/**
 * 写真シート → [{ row, id, dateKey, shop, item, fileId, email, by, at, active }]
 * 「小さい画像」の列は中身が大きいので、ここでは読まない（必要な行だけ readPhotoThumbs_ で読む）。
 */
function readPhotos_() {
  return readRowsSkipping_(SHEET_DEFS.photos, '小さい画像')
    .map(function (r) {
      return {
        row: r._row,
        id: asText_(r['写真ID']),
        dateKey: asDateKey_(r['日付']),
        shop: asText_(r['店名']),
        item: asText_(r['品名']),
        fileId: asText_(r['ファイルID']),
        email: asText_(r['投稿者メール']).toLowerCase(),
        by: asText_(r['投稿者']),
        at: asText_(r['投稿日時']),
        active: asText_(r['状態']) !== PHOTO_DELETED
      };
    })
    .filter(function (p) { return p.id !== '' && p.item !== ''; });
}

/** 指定した行の「小さい画像」を読む → { 行番号: 画像の文字（表示できない形なら空文字） } */
function readPhotoThumbs_(rowNumbers) {
  var raw = readCells_(SHEET_DEFS.photos, '小さい画像', rowNumbers);
  var out = {};
  Object.keys(raw).forEach(function (row) { out[row] = Logic.safeThumb(raw[row]); });
  return out;
}

function findPhotoById_(photos, id) {
  for (var i = 0; i < photos.length; i++) {
    if (photos[i].id === id) return photos[i];
  }
  return null;
}
