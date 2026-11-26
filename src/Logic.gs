/**
 * Logic.gs — 計算・検証・集計などの「純粋な関数」
 *
 * ここにある関数は、スプレッドシートにも時計にも触らない。
 * 引数だけで結果が決まるので、Node.js でそのままテストできる（test/logic.test.js）。
 * 金額や締切の決まりを変えたいときは、まずこのファイルを見る。
 */
var Logic = (function () {
  'use strict';

  /** 入力の上限。変えたいときはここだけ直す。 */
  var LIMITS = {
    personNameLength: 30,   // 氏名の最大文字数
    itemNameLength: 50,     // 品名の最大文字数
    noteLength: 100,        // 備考の最大文字数
    maxPrice: 100000,       // 1品の値段の上限（円）
    maxReceived: 1000000,   // 受取金額の上限（円）
    maxItemsPerPerson: 10   // 1人が1日に注文できる品数
  };

  var WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  // ===================================================================
  // 文字列の整形
  // ===================================================================

  /** null や数値も含めて文字列にし、前後の空白（全角も）を取る */
  function toText(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
  }

  /** 全角の数字と「：／－」を半角にする */
  function toHalfWidth(text) {
    return String(text).replace(/[０-９：／－]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
  }

  /** 改行やタブを空白にして1行にする（氏名・品名・備考用） */
  function oneLine(value) {
    return toText(toText(value).replace(/[\r\n\t]+/g, ' '));
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** 1200 → "1,200円" */
  function formatYen(amount) {
    return String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '円';
  }

  /** TRUE と書かれているか（真偽値でも文字でもよい） */
  function isTrue(value) {
    return value === true || toText(value).toUpperCase() === 'TRUE';
  }

  /** FALSE と書かれているか */
  function isFalse(value) {
    return value === false || toText(value).toUpperCase() === 'FALSE';
  }

  /** https:// で始まるURLだけを通す。それ以外は空文字にする */
  function safeUrl(value) {
    var s = toText(value);
    return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : '';
  }

  // ===================================================================
  // 日付と時刻
  // 日付は "2026-11-27"、時刻は "09:35" の形の文字列で扱う
  // ===================================================================

  /** "2026/1/5" "2026-01-05" "2026年1月5日" などを "2026-01-05" にそろえる。読めなければ空文字 */
  function normalizeDateText(value) {
    var s = toHalfWidth(toText(value));
    var m = s.match(/^(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})日?$/);
    if (!m) return '';
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var date = new Date(Date.UTC(y, mo - 1, d));
    // 2月30日のような存在しない日付をはじく
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return '';
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }

  /** "2026-11-27" の n 日後（マイナスなら前）を返す */
  function addDays(dateKey, days) {
    var p = dateKey.split('-');
    var date = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days));
    return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
  }

  /** "2026-11-27" → "金" */
  function weekdayJa(dateKey) {
    var p = dateKey.split('-');
    var date = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    return WEEKDAYS[date.getUTCDay()];
  }

  /** "2026-11-27" → "11/27(金)" */
  function shortDateLabel(dateKey) {
    var p = dateKey.split('-');
    return Number(p[1]) + '/' + Number(p[2]) + '(' + weekdayJa(dateKey) + ')';
  }

  /** "9:35" "09:35:00" "9時35分" などを "09:35" にそろえる。読めなければ空文字 */
  function normalizeTimeText(value) {
    var s = toHalfWidth(toText(value));
    var m = s.match(/^(\d{1,2})[:時](\d{1,2})(?::\d{1,2}|分)?$/);
    if (!m) return '';
    var hh = Number(m[1]);
    var mm = Number(m[2]);
    if (hh > 23 || mm > 59) return '';
    return pad2(hh) + ':' + pad2(mm);
  }

  /** "09:35" → 575（0時からの分）。読めなければ null */
  function timeToMinutes(timeText) {
    var t = normalizeTimeText(timeText);
    if (!t) return null;
    return Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  }

  /**
   * 締切を過ぎているか。
   * 締切 09:35 なら、09:34 までは受け付け、09:35 になった時点で締め切る。
   */
  function isClosed(nowMinutes, deadlineText) {
    var deadline = timeToMinutes(deadlineText);
    if (deadline === null) return false;
    return nowMinutes >= deadline;
  }

  /** 日付が期間内か。終了日が空なら開始日から7日間とみなす */
  function isWithinPeriod(dateKey, startKey, endKey) {
    if (!dateKey || !startKey) return false;
    var end = endKey || addDays(startKey, 6);
    return dateKey >= startKey && dateKey <= end;
  }

  // ===================================================================
  // 入力の検証
  // 戻り値は { ok: true, value: 整えた値 } か { ok: false, message: 理由 }
  // ===================================================================

  function ok(value) {
    return { ok: true, value: value };
  }

  function ng(message) {
    return { ok: false, message: message };
  }

  /** 金額らしい入力を整数にする。"1,200円" や全角数字も読む。読めなければ NaN */
  function parseAmount(value) {
    if (typeof value === 'number') return value;
    var s = toHalfWidth(toText(value)).replace(/[,，円¥￥\s]/g, '');
    if (!/^\d+$/.test(s)) return NaN;
    return Number(s);
  }

  function isWholeNumber(n) {
    return typeof n === 'number' && isFinite(n) && Math.floor(n) === n;
  }

  function checkPersonName(value) {
    var s = oneLine(value);
    if (!s) return ng('氏名を入力してください。');
    if (s.length > LIMITS.personNameLength) return ng('氏名は' + LIMITS.personNameLength + '文字以内で入力してください。');
    return ok(s);
  }

  function checkItemName(value) {
    var s = oneLine(value);
    if (!s) return ng('品名を入力してください。');
    if (s.length > LIMITS.itemNameLength) return ng('品名は' + LIMITS.itemNameLength + '文字以内で入力してください。');
    return ok(s);
  }

  function checkNote(value) {
    var s = oneLine(value);
    if (s.length > LIMITS.noteLength) return ng('備考は' + LIMITS.noteLength + '文字以内で入力してください。');
    return ok(s);
  }

  /** 値段：1円以上の整数 */
  function checkPrice(value) {
    var n = parseAmount(value);
    if (!isWholeNumber(n)) return ng('値段は数字で入力してください。');
    if (n < 1 || n > LIMITS.maxPrice) return ng('値段は1〜' + formatYen(LIMITS.maxPrice) + 'の範囲で入力してください。');
    return ok(n);
  }

  /** 受取金額：空欄なら null（未入力）。入力するなら0円以上の整数 */
  function checkReceived(value) {
    if (value === null || value === undefined || toText(value) === '') return ok(null);
    var n = parseAmount(value);
    if (!isWholeNumber(n)) return ng('受取金額は数字で入力してください。');
    if (n < 0 || n > LIMITS.maxReceived) return ng('受取金額は0〜' + formatYen(LIMITS.maxReceived) + 'の範囲で入力してください。');
    return ok(n);
  }

  function checkDeadline(value) {
    var t = normalizeTimeText(value);
    if (!t) return ng('締切時刻は 9:35 のように入力してください。');
    return ok(t);
  }

  function checkDateKey(value) {
    var d = normalizeDateText(value);
    if (!d) return ng('日付が正しくありません。');
    return ok(d);
  }

  /** 合言葉が合っているか（全角・半角のちがいは無視する） */
  function passphraseMatches(expected, input) {
    var a = toText(expected).normalize('NFKC');
    var b = toText(input).normalize('NFKC');
    return a !== '' && a === b;
  }

  // ===================================================================
  // 金額の計算
  // ===================================================================

  /** 注文の配列から合計金額を出す */
  function sumPrices(orders) {
    var total = 0;
    for (var i = 0; i < orders.length; i++) total += orders[i].price;
    return total;
  }

  /** お釣り＝受取金額−合計。受取金額が未入力（null）なら null。不足のときはマイナスになる */
  function calcChange(received, total) {
    if (received === null || received === undefined) return null;
    return received - total;
  }

  // ===================================================================
  // 人の識別
  // メールがある人はメールで、ない人（代理入力だけの人）は氏名で区別する
  // ===================================================================

  function personKey(email, name) {
    var e = toText(email).toLowerCase();
    return e ? 'e:' + e : 'n:' + toText(name);
  }

  // ===================================================================
  // 集計
  // 注文は { id, dateKey, email, name, item, price, note } の形で受け取る
  // ===================================================================

  /**
   * 電話注文用：品目ごとの個数と備考の内訳。
   * 同じ品名でも値段がちがえば別の行にする。
   */
  function summarizeByItem(orders) {
    var groups = [];
    var index = {};
    orders.forEach(function (o) {
      var key = o.item + '\u0000' + o.price;
      var g = index[key];
      if (!g) {
        g = { item: o.item, price: o.price, count: 0, subtotal: 0, notes: [] };
        index[key] = g;
        groups.push(g);
      }
      g.count += 1;
      g.subtotal += o.price;
      if (o.note) {
        var found = null;
        for (var i = 0; i < g.notes.length; i++) {
          if (g.notes[i].note === o.note) found = g.notes[i];
        }
        if (found) found.count += 1;
        else g.notes.push({ note: o.note, count: 1 });
      }
    });
    return { items: groups, count: orders.length, total: sumPrices(orders) };
  }

  /** 電話で読み上げる・貼り付けるための文章を作る */
  function buildPhoneText(shopName, dateKey, summary) {
    var lines = ['【' + shopName + '】' + shortDateLabel(dateKey)];
    summary.items.forEach(function (g) {
      var line = g.item + ' ×' + g.count;
      if (g.notes.length > 0) {
        line += '（' + g.notes.map(function (n) { return n.note + '×' + n.count; }).join('、') + '）';
      }
      lines.push(line);
    });
    lines.push('合計 ' + summary.count + '個 ' + formatYen(summary.total));
    return lines.join('\n');
  }

  /**
   * 人別の一覧。
   * payments は { email, name, received, paid, paidBy, paidAt, totalAtCheck } の配列。
   * status は 'unpaid'（未払い）／'paid'（支払い済み）／'review'（支払い済みの後で合計が変わった）
   */
  function summarizeByPerson(orders, payments) {
    var payIndex = {};
    (payments || []).forEach(function (p) {
      payIndex[personKey(p.email, p.name)] = p;
    });

    var people = [];
    var index = {};
    orders.forEach(function (o) {
      var key = personKey(o.email, o.name);
      var person = index[key];
      if (!person) {
        person = { key: key, email: toText(o.email).toLowerCase(), name: o.name, items: [], total: 0 };
        index[key] = person;
        people.push(person);
      }
      person.items.push({ id: o.id, item: o.item, price: o.price, note: o.note || '' });
      person.total += o.price;
    });

    people.forEach(function (person) {
      var pay = payIndex[person.key] || null;
      var received = pay && typeof pay.received === 'number' ? pay.received : null;
      person.received = received;
      person.change = calcChange(received, person.total);
      person.shortage = received !== null && received < person.total;
      person.paid = !!(pay && pay.paid);
      person.paidBy = pay && person.paid ? pay.paidBy || '' : '';
      person.paidAt = pay && person.paid ? pay.paidAt || '' : '';
      var changedAfterCheck = person.paid && typeof pay.totalAtCheck === 'number' && pay.totalAtCheck !== person.total;
      person.status = !person.paid ? 'unpaid' : (changedAfterCheck ? 'review' : 'paid');
    });
    return people;
  }

  /** 人別一覧の合計（人数・金額・未払い） */
  function totalsOfPeople(people) {
    var t = { people: people.length, total: 0, unpaidPeople: 0, unpaidTotal: 0, reviewPeople: 0 };
    people.forEach(function (p) {
      t.total += p.total;
      if (p.status === 'unpaid') {
        t.unpaidPeople += 1;
        t.unpaidTotal += p.total;
      }
      if (p.status === 'review') t.reviewPeople += 1;
    });
    return t;
  }

  /**
   * 日付ごとの未払い（何人・いくら）。未払いがある日だけ、新しい日付順で返す。
   * orders と payments には dateKey が入っていること。
   */
  function unpaidByDate(orders, payments) {
    var ordersByDate = {};
    orders.forEach(function (o) {
      (ordersByDate[o.dateKey] = ordersByDate[o.dateKey] || []).push(o);
    });
    var paymentsByDate = {};
    (payments || []).forEach(function (p) {
      (paymentsByDate[p.dateKey] = paymentsByDate[p.dateKey] || []).push(p);
    });
    var result = [];
    Object.keys(ordersByDate).forEach(function (dateKey) {
      var people = summarizeByPerson(ordersByDate[dateKey], paymentsByDate[dateKey] || []);
      var t = totalsOfPeople(people);
      if (t.unpaidPeople > 0) {
        result.push({ dateKey: dateKey, label: shortDateLabel(dateKey), people: t.unpaidPeople, total: t.unpaidTotal });
      }
    });
    result.sort(function (a, b) { return a.dateKey < b.dateKey ? 1 : -1; });
    return result;
  }

  // ===================================================================
  // 自分の注文の差分
  // 画面からは「こうしたい」という一覧が丸ごと届くので、
  // いまの注文と比べて 追加／備考の変更／取消 に分ける
  // ===================================================================

  /**
   * current   : いま有効な自分の注文 [{ id, note, ... }]
   * submitted : 画面から届いた一覧 [{ id（既存のものだけ）, note, ... }]
   * stale が true のときは、画面が古い（知らない注文IDが含まれている）
   */
  function diffMyOrders(current, submitted) {
    var byId = {};
    current.forEach(function (o) { byId[o.id] = o; });

    var kept = {};
    var toAdd = [];
    var toUpdate = [];
    var stale = false;
    submitted.forEach(function (s) {
      if (!s.id) {
        toAdd.push(s);
        return;
      }
      var cur = byId[s.id];
      if (!cur || kept[s.id]) {
        stale = true;
        return;
      }
      kept[s.id] = true;
      if ((cur.note || '') !== (s.note || '')) toUpdate.push({ id: s.id, note: s.note || '' });
    });
    var toCancel = current
      .filter(function (o) { return !kept[o.id]; })
      .map(function (o) { return o.id; });
    return { toAdd: toAdd, toUpdate: toUpdate, toCancel: toCancel, stale: stale };
  }

  // ===================================================================
  // 画像（Googleドライブ）
  // ===================================================================

  /** ドライブの共有リンクやファイルIDから、ファイルIDだけを取り出す。読めなければ空文字 */
  function extractDriveFileId(text) {
    var s = toText(text);
    if (!s) return '';
    if (/\/folders\//.test(s)) return '';   // フォルダのリンクは使えない
    var m = s.match(/\/d\/([A-Za-z0-9_-]{20,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
    if (m) return m[1];
    if (/^[A-Za-z0-9_-]{20,}$/.test(s)) return s;
    return '';
  }

  /**
   * ファイルの種類から表示方法を決める。
   * 'image'（画面に表示）／'pdf'（リンクで開く）／'heic'（表示できない）／
   * 'too_large'（大きすぎるのでリンク）／'unsupported'（対応外）
   */
  function classifyFile(mimeType, sizeBytes, maxBytes) {
    var mime = toText(mimeType).toLowerCase();
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'image/heic' || mime === 'image/heif') return 'heic';
    if (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/gif' || mime === 'image/webp') {
      return sizeBytes > maxBytes ? 'too_large' : 'image';
    }
    return 'unsupported';
  }

  // ===================================================================
  // テストモード（利用者の切り替え）
  // ===================================================================

  /**
   * 利用者を切り替えてよいか。
   * 設定でテストモードが有効で、しかも
   *   ・メールアドレスが取得できないアクセス（個人のGmailで自分以外が開いた場合）か
   *   ・スクリプトの所有者本人
   * のときだけ許可する。学校では、ほかの教員はどちらにも当たらないので切り替えられない。
   */
  function canSwitchUser(testModeOn, activeEmail, ownerEmail) {
    if (!testModeOn) return false;
    var active = toText(activeEmail).toLowerCase();
    var owner = toText(ownerEmail).toLowerCase();
    if (!active) return true;
    return owner !== '' && active === owner;
  }

  return {
    LIMITS: LIMITS,
    toText: toText,
    toHalfWidth: toHalfWidth,
    oneLine: oneLine,
    formatYen: formatYen,
    isTrue: isTrue,
    isFalse: isFalse,
    safeUrl: safeUrl,
    normalizeDateText: normalizeDateText,
    addDays: addDays,
    weekdayJa: weekdayJa,
    shortDateLabel: shortDateLabel,
    normalizeTimeText: normalizeTimeText,
    timeToMinutes: timeToMinutes,
    isClosed: isClosed,
    isWithinPeriod: isWithinPeriod,
    parseAmount: parseAmount,
    checkPersonName: checkPersonName,
    checkItemName: checkItemName,
    checkNote: checkNote,
    checkPrice: checkPrice,
    checkReceived: checkReceived,
    checkDeadline: checkDeadline,
    checkDateKey: checkDateKey,
    passphraseMatches: passphraseMatches,
    sumPrices: sumPrices,
    calcChange: calcChange,
    personKey: personKey,
    summarizeByItem: summarizeByItem,
    buildPhoneText: buildPhoneText,
    summarizeByPerson: summarizeByPerson,
    totalsOfPeople: totalsOfPeople,
    unpaidByDate: unpaidByDate,
    diffMyOrders: diffMyOrders,
    extractDriveFileId: extractDriveFileId,
    classifyFile: classifyFile,
    canSwitchUser: canSwitchUser
  };
})();

// Node.js でテストするときだけ使われる（Apps Script では module が無いので何もしない）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logic;
}
