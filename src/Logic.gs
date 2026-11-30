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
    optionNameLength: 20,   // 追加の選択肢（大盛りなど）の名前の最大文字数
    maxOptionsPerItem: 5,   // 1品に付けられる追加の数
    optionTextLength: 100,  // 担当者が直すときの「追加」欄の最大文字数
    maxPrice: 100000,       // 1品の値段の上限（円）
    maxReceived: 1000000,   // 受取金額の上限（円）
    maxItemsPerPerson: 10,  // 1人が1日に注文できる品数
    maxImagesPerShop: 6,    // 1つの店のチラシ（または1週分の献立表）として表示する画像の枚数
    priceNoticeDays: 7,     // 値段を変えたことを、メニューに何日間お知らせとして出すか
    photoLongEdge: 1280,    // 写真の長辺（ピクセル）。送る前に端末側でこの大きさまで縮める
    thumbLongEdge: 200,     // 一覧用の小さい画像の長辺（ピクセル）
    photoMaxBytes: 1500000, // 縮めた後の写真1枚の上限（バイト。約1.5MB）
    thumbMaxBytes: 30000,   // 小さい画像の上限（バイト）。文字にしてセルに入れるので、小さくしておく
    photosPerDay: 5,        // 1人が1日に投稿できる写真の枚数
    photosPerItem: 5        // 1つの品について、画面に出す写真の枚数（新しい順）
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

  /** 追加の値段（大盛りなど）：0円以上の整数。空欄は0円 */
  function checkOptionPrice(value) {
    if (value === null || value === undefined || toText(value) === '') return ok(0);
    var n = parseAmount(value);
    if (!isWholeNumber(n)) return ng('追加の値段は数字で入力してください。');
    if (n < 0 || n > LIMITS.maxPrice) return ng('追加の値段は0〜' + formatYen(LIMITS.maxPrice) + 'の範囲で入力してください。');
    return ok(n);
  }

  /** 担当者が直すときの「追加」欄の文字 */
  function checkOptionText(value) {
    var s = oneLine(value);
    if (s.length > LIMITS.optionTextLength) return ng('追加は' + LIMITS.optionTextLength + '文字以内で入力してください。');
    return ok(s);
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

  /** 注文1品の金額＝値段（品そのもの）＋追加の値段（大盛りなど） */
  function amountOf(order) {
    return order.price + (order.extra || 0);
  }

  /** 注文の配列から合計金額を出す */
  function sumPrices(orders) {
    var total = 0;
    for (var i = 0; i < orders.length; i++) total += amountOf(orders[i]);
    return total;
  }

  // ===================================================================
  // 追加の選択肢（ご飯大盛り・おかず増しなど）
  // 店ごとに「追加の選択肢」シートで決める。選ぶと、その品の金額に足される
  // ===================================================================

  /** 注文に書く「追加」の区切り（例 "ご飯大盛り、おかず増し"） */
  var OPTION_SEPARATOR = '、';

  /** 「対象」の欄を、分類名・品名の一覧にする（読点・カンマ・改行で区切る） */
  function splitOptionTargets(text) {
    return toText(text).split(/[、,，\r\n]+/).map(toText).filter(function (s) { return s !== ''; });
  }

  /** 注文の「追加」の文字を、名前の一覧にする */
  function splitOptionNames(text) {
    return toText(text).split(OPTION_SEPARATOR).map(toText).filter(function (s) { return s !== ''; });
  }

  /**
   * その品で選べる追加だけを残す。
   *   options : [{ name, price, targets }]（targets が空なら、その店のすべての品で選べる）
   *   group   : その品の分類（無ければ空文字）
   */
  function optionsForMenu(options, itemName, group) {
    return (options || []).filter(function (o) {
      if (o.targets.length === 0) return true;
      return o.targets.indexOf(itemName) >= 0 || (!!group && o.targets.indexOf(group) >= 0);
    });
  }

  /**
   * 画面から届いた「選んだ追加の名前」を確かめる。
   *   names     : 名前の配列（省略や空なら、追加なし）
   *   available : その品で選べる追加 [{ name, price }]
   * 値段は画面から届いた数字ではなく、シートの値段を使う。
   * → { ok: true, value: { names, text, extra } }  names は available の並び順にそろえる
   */
  function checkOptions(names, available) {
    if (names === null || names === undefined) names = [];
    if (!Array.isArray(names)) return ng('追加の選び方が正しくありません。画面を更新してください。');
    var chosen = {};
    for (var i = 0; i < names.length; i++) {
      var name = toText(names[i]);
      if (!name) continue;
      var found = null;
      for (var j = 0; j < available.length; j++) {
        if (available[j].name === name) found = available[j];
      }
      if (!found) return ng('「' + name + '」は、この品では選べません。画面を更新してから、やり直してください。');
      chosen[name] = true;
    }
    var picked = available.filter(function (o) { return chosen[o.name]; });
    if (picked.length > LIMITS.maxOptionsPerItem) return ng('追加は1品につき' + LIMITS.maxOptionsPerItem + 'つまでです。');
    var extra = 0;
    picked.forEach(function (o) { extra += o.price; });
    var list = picked.map(function (o) { return o.name; });
    return ok({ names: list, text: list.join(OPTION_SEPARATOR), extra: extra });
  }

  /** 品名と追加をまとめた表示（例 "日替わり弁当（ご飯大盛り）"） */
  function itemLabel(itemName, optionText) {
    return optionText ? itemName + '（' + optionText + '）' : itemName;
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
   * 同じ品名でも値段や追加（大盛りなど）がちがえば別の行にする。
   * price は1品あたりの金額（追加の値段も含む）。options は追加があるときだけ付ける。
   */
  function summarizeByItem(orders) {
    var groups = [];
    var index = {};
    orders.forEach(function (o) {
      var amount = amountOf(o);
      var options = o.options || '';
      var key = o.item + '\u0000' + options + '\u0000' + amount;
      var g = index[key];
      if (!g) {
        g = { item: o.item, price: amount, count: 0, subtotal: 0, notes: [] };
        if (options) g.options = options;
        index[key] = g;
        groups.push(g);
      }
      g.count += 1;
      g.subtotal += amount;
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
      var line = itemLabel(g.item, g.options) + ' ×' + g.count;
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
      var line = { id: o.id, item: o.item, price: o.price, note: o.note || '' };
      // 追加（大盛りなど）があるときだけ付ける。price は品そのものの値段、extra は追加の値段
      if (o.options) {
        line.options = o.options;
        line.extra = o.extra || 0;
      }
      person.items.push(line);
      person.total += amountOf(o);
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
      // s.options は、追加（大盛りなど）を選び直したときの { names, text, extra }。省略なら変えない
      var noteChanged = (cur.note || '') !== (s.note || '');
      var optionsChanged = !!s.options && (cur.options || '') !== s.options.text;
      if (noteChanged || optionsChanged) {
        var u = { id: s.id, note: s.note || '' };
        if (optionsChanged) u.options = s.options;
        toUpdate.push(u);
      }
    });
    var toCancel = current
      .filter(function (o) { return !kept[o.id]; })
      .map(function (o) { return o.id; });
    return { toAdd: toAdd, toUpdate: toUpdate, toCancel: toCancel, stale: stale };
  }

  // ===================================================================
  // 値段の変更
  // 履歴は { at: "2026-11-27 12:10:00", shop, item, from, to, by, fixed } の形で受け取る
  // （fixed は、そのとき一緒に直した今日の注文の件数）
  // ===================================================================

  /**
   * 値段を変えてよいか確かめる。
   *   current  : メニューの今の値段
   *   expected : 操作した人の画面に出ていた値段（ほかの人が先に変えていないかを確かめる）
   *   next     : 新しい値段（入力されたまま）
   */
  function checkPriceChange(current, expected, next) {
    var price = checkPrice(next);
    if (!price.ok) return price;
    if (parseAmount(expected) !== current) {
      return ng('この品の値段は、ほかの人がすでに変更しています（今は' + formatYen(current) + '）。画面を更新してから、やり直してください。');
    }
    if (price.value === current) return ng('今の値段（' + formatYen(current) + '）と同じです。');
    return price;
  }

  /**
   * 値段の変更に合わせて直す注文を選ぶ。
   * 同じ店・同じ品名で、古い値段のままの注文だけ（1件ずつ金額を直してある注文は対象にしない）。
   */
  function pickRepriceTargets(orders, shopName, itemName, oldPrice) {
    return orders.filter(function (o) {
      return o.shop === shopName && o.item === itemName && o.price === oldPrice;
    });
  }

  /**
   * 指定した店の履歴から、品ごとの「いちばん新しい変更」を集める → [{ item, entry }]
   * 履歴はシートの上から順（古い順）に並んでいるので、後に出てきたものを新しいとみなす。
   */
  function latestPriceChanges(log, shopName) {
    var list = [];
    log.forEach(function (entry) {
      if (entry.shop !== shopName) return;
      var found = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].item === entry.item) found = list[i];
      }
      if (found) found.entry = entry;
      else list.push({ item: entry.item, entry: entry });
    });
    return list;
  }

  function findLatestChange(latest, itemName) {
    for (var i = 0; i < latest.length; i++) {
      if (latest[i].item === itemName) return latest[i].entry;
    }
    return null;
  }

  /**
   * メニューに出す「値段が変わりました」のお知らせ。
   * 最近 days 日以内の変更で、今の値段が変更後の値段と同じときだけ返す
   * （その後スプレッドシートで直接書き換えられていたら、出さない）。
   * → { from, to, by, label } か null
   */
  function priceNotice(entry, currentPrice, todayKey, days) {
    if (!entry || entry.to !== currentPrice) return null;
    var dateKey = normalizeDateText(toText(entry.at).slice(0, 10));
    if (!dateKey || dateKey > todayKey || dateKey < addDays(todayKey, -(days - 1))) return null;
    return { from: entry.from, to: entry.to, by: entry.by, label: shortDateLabel(dateKey) };
  }

  /**
   * 担当者タブに出す、値段の変更履歴（新しい順に limit 件）。
   * canUndo は「元に戻す」を出してよいか：その品のいちばん新しい変更で、今の値段が変更後のままのとき。
   * menus は [{ item, price }]。
   */
  function buildPriceHistory(log, shopName, menus, limit) {
    var latest = latestPriceChanges(log, shopName);
    var rows = log.filter(function (entry) { return entry.shop === shopName; });
    var out = [];
    for (var i = rows.length - 1; i >= 0 && out.length < limit; i--) {
      var entry = rows[i];
      var menu = null;
      for (var j = 0; j < menus.length; j++) {
        if (menus[j].item === entry.item) menu = menus[j];
      }
      out.push({
        at: entry.at,
        item: entry.item,
        from: entry.from,
        to: entry.to,
        by: entry.by,
        fixed: entry.fixed,
        canUndo: !!menu && menu.price === entry.to && findLatestChange(latest, entry.item) === entry
      });
    }
    return out;
  }

  // ===================================================================
  // 写真の投稿
  // ===================================================================

  /**
   * 画面から届いた写真のデータを確かめる。
   * 写真は「data:image/jpeg;base64,……」の形の文字で届く（端末側で JPEG に作り直してから送る）。
   * → { ok: true, value: { base64, bytes } }
   */
  function checkPhotoData(dataUrl, maxBytes, what) {
    var label = what || '写真';
    var prefix = 'data:image/jpeg;base64,';
    if (typeof dataUrl !== 'string' || dataUrl.slice(0, prefix.length) !== prefix) {
      return ng(label + 'のデータが届きませんでした。もう一度、写真を選び直してください。');
    }
    var base64 = dataUrl.slice(prefix.length);
    // JPEG の画像は、base64 にすると必ず「/9j/」で始まる
    if (base64.length % 4 !== 0 || base64.slice(0, 4) !== '/9j/' || !/^[A-Za-z0-9+\/]+={0,2}$/.test(base64)) {
      return ng(label + 'のデータを読めませんでした。もう一度、写真を選び直してください。');
    }
    var padding = base64.slice(-2) === '==' ? 2 : (base64.slice(-1) === '=' ? 1 : 0);
    var bytes = base64.length / 4 * 3 - padding;
    if (bytes > maxBytes) {
      return ng(label + 'が大きすぎます。別の写真を選ぶか、画面を更新してからやり直してください。');
    }
    return ok({ base64: base64, bytes: bytes });
  }

  /** シートに入っている小さい画像（data URL）が、画像として表示してよい形か。だめなら空文字にする */
  function safeThumb(value) {
    var s = toText(value);
    return /^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/]+={0,2}$/.test(s) ? s : '';
  }

  /** ドライブのフォルダの共有リンクやIDから、フォルダIDだけを取り出す。読めなければ空文字 */
  function extractDriveFolderId(text) {
    var s = toText(text);
    var m = s.match(/\/folders\/([A-Za-z0-9_-]{15,})/);
    if (m) return m[1];
    if (/^[A-Za-z0-9_-]{15,}$/.test(s)) return s;
    return '';
  }

  /** ドライブに置く写真のファイル名（例 2026-11-27_日替わり弁当_3f9a1c2e.jpg）。ファイル名に使えない文字は _ にする */
  function photoFileName(dateKey, itemName, photoId) {
    var item = toText(itemName).replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 40);
    return dateKey + '_' + item + '_' + toText(photoId).slice(-8) + '.jpg';
  }

  /**
   * 写真の一覧を、画面に出す形にまとめる。
   *   photos : [{ id, dateKey, shop, item, email, by, at, active }]（シートの上から順）
   * 指定した店の、消されていない写真を品ごとに分け、品ごとに新しい順で perItem 枚まで残す。
   * 品の並びは、いちばん新しい写真が新しい順。
   * → { items: [{ item, count, photos: [{ id, dateKey, label, by }] }], mineToday: 今日この人が投稿した枚数 }
   */
  function buildPhotoIndex(photos, shopName, todayKey, email, perItem) {
    var mine = toText(email).toLowerCase();
    var mineToday = 0;
    var groups = [];
    photos.forEach(function (p, order) {
      if (!p.active) return;
      if (mine && p.dateKey === todayKey && toText(p.email).toLowerCase() === mine) mineToday += 1;
      if (p.shop !== shopName) return;
      var group = null;
      for (var i = 0; i < groups.length; i++) {
        if (groups[i].item === p.item) group = groups[i];
      }
      if (!group) {
        group = { item: p.item, all: [] };
        groups.push(group);
      }
      group.all.push({ photo: p, order: order });
    });

    // 新しい順：日付 → 投稿日時 → シートで下にあるもの
    var newerFirst = function (a, b) {
      if (a.photo.dateKey !== b.photo.dateKey) return a.photo.dateKey < b.photo.dateKey ? 1 : -1;
      if (a.photo.at !== b.photo.at) return a.photo.at < b.photo.at ? 1 : -1;
      return b.order - a.order;
    };
    groups.forEach(function (g) { g.all.sort(newerFirst); });
    groups.sort(function (a, b) { return newerFirst(a.all[0], b.all[0]); });

    return {
      mineToday: mineToday,
      items: groups.map(function (g) {
        return {
          item: g.item,
          count: g.all.length,
          photos: g.all.slice(0, perItem).map(function (x) {
            return {
              id: x.photo.id,
              dateKey: x.photo.dateKey,
              label: x.photo.dateKey === todayKey ? '今日' : shortDateLabel(x.photo.dateKey),
              by: x.photo.by
            };
          })
        };
      })
    };
  }

  // ===================================================================
  // 画像（Googleドライブ）
  // ===================================================================

  /**
   * 画像の欄に書かれた文字を、1枚ずつのリンクに分ける。
   * チラシが複数枚ある店は、リンクを空白・改行・読点（, や 、）で区切って並べて書く。
   * 多すぎると表示が遅くなるので、max 枚までにする（それより後ろは使わない）。
   */
  function splitImageLinks(text, max) {
    var parts = toText(text).split(/[\s,，、]+/).filter(function (part) { return part !== ''; });
    return parts.slice(0, max);
  }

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
    checkOptionPrice: checkOptionPrice,
    checkOptionText: checkOptionText,
    amountOf: amountOf,
    OPTION_SEPARATOR: OPTION_SEPARATOR,
    splitOptionTargets: splitOptionTargets,
    splitOptionNames: splitOptionNames,
    optionsForMenu: optionsForMenu,
    checkOptions: checkOptions,
    itemLabel: itemLabel,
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
    checkPriceChange: checkPriceChange,
    pickRepriceTargets: pickRepriceTargets,
    latestPriceChanges: latestPriceChanges,
    findLatestChange: findLatestChange,
    priceNotice: priceNotice,
    buildPriceHistory: buildPriceHistory,
    checkPhotoData: checkPhotoData,
    safeThumb: safeThumb,
    extractDriveFolderId: extractDriveFolderId,
    photoFileName: photoFileName,
    buildPhotoIndex: buildPhotoIndex,
    splitImageLinks: splitImageLinks,
    extractDriveFileId: extractDriveFileId,
    classifyFile: classifyFile,
    canSwitchUser: canSwitchUser
  };
})();

// Node.js でテストするときだけ使われる（Apps Script では module が無いので何もしない）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logic;
}
