// Apps Script の代わりになる「模擬環境」。
// SpreadsheetApp などをメモリ上の簡単な実装に置き換え、src/*.gs をそのまま読み込んで動かす。
// テスト（test/flow.test.js）と、ローカル確認用サーバー（dev/server.js）の両方で使う。
//
// 本物の Apps Script とまったく同じではない。ここで動いても、最後は実際のスプレッドシートで
// 動作確認チェックリスト（docs/checklist.md）を通すこと。

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const SRC_DIR = path.join(__dirname, '..', 'src');
const GS_FILES = ['Logic.gs', 'Store.gs', 'Setup.gs', 'Code.gs'];

/** 日本時間の年月日時分秒から Date を作る */
function jstDate(y, mo, d, h, mi, s) {
  return new Date(Date.UTC(y, mo - 1, d, (h || 0) - 9, mi || 0, s || 0));
}

/**
 * セルに書き込まれた値を、スプレッドシートがやるように変換する。
 *   ・先頭が ' の文字 → ' を取って、必ず文字として保存
 *   ・autoConvert が true のとき：数字だけの文字は数値に、日付らしい文字は Date に、TRUE/FALSE は真偽値に
 *     （列を「書式なしテキスト」にし忘れた場合を想定した、いちばん意地悪な動き）
 */
function convertCell(value, autoConvert) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return value;
  if (value.startsWith("'")) return value.slice(1);
  if (!autoConvert) return value;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^(TRUE|FALSE)$/i.test(value)) return value.toUpperCase() === 'TRUE';
  let m = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) return jstDate(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return jstDate(1899, 12, 30, +m[1], +m[2], +(m[3] || 0));
  return value;
}

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) line.push(this.sheet._get(this.row + r, this.col + c));
      out.push(line);
    }
    return out;
  }
  getValue() {
    return this.sheet._get(this.row, this.col);
  }
  setValues(values) {
    if (values.length !== this.numRows || values[0].length !== this.numCols) {
      throw new Error('setValues: 範囲と値の大きさが合いません');
    }
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this.sheet._set(this.row + r, this.col + c, values[r][c]);
    }
    return this;
  }
  setValue(value) {
    this.sheet._set(this.row, this.col, value);
    return this;
  }
  // 見た目だけの操作は、記録だけして何もしない
  setNumberFormat(format) { this.sheet.formats.push({ col: this.col, format }); return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
  setNote() { return this; }
  setDataValidation() { return this; }
}

class MockSheet {
  constructor(book, name) {
    this.book = book;
    this.name = name;
    this.cells = [];      // cells[行-1][列-1]
    this.formats = [];
    this.maxRows = 1000;
  }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getLastRow() {
    for (let r = this.cells.length; r >= 1; r--) {
      if ((this.cells[r - 1] || []).some((v) => v !== '' && v !== undefined && v !== null)) return r;
    }
    return 0;
  }
  getLastColumn() {
    let last = 0;
    this.cells.forEach((line) => {
      (line || []).forEach((v, i) => {
        if (v !== '' && v !== undefined && v !== null && i + 1 > last) last = i + 1;
      });
    });
    return last;
  }
  getRange(row, col, numRows, numCols) {
    if (typeof row !== 'number' || typeof col !== 'number' || row < 1 || col < 1) {
      throw new Error('getRange: 行と列は1以上の数字で指定してください（' + row + ', ' + col + '）');
    }
    const nr = numRows === undefined ? 1 : numRows;
    const nc = numCols === undefined ? 1 : numCols;
    if (nr < 1 || nc < 1) throw new Error('getRange: 行数・列数は1以上にしてください');
    return new MockRange(this, row, col, nr, nc);
  }
  appendRow(values) {
    const row = this.getLastRow() + 1;
    values.forEach((v, i) => this._set(row, i + 1, v));
    return this;
  }
  deleteRow(row) {
    this.cells.splice(row - 1, 1);
    return this;
  }
  setFrozenRows() { return this; }
  setColumnWidth() { return this; }
  _get(row, col) {
    const line = this.cells[row - 1];
    const v = line ? line[col - 1] : '';
    return v === undefined || v === null ? '' : v;
  }
  _set(row, col, value) {
    while (this.cells.length < row) this.cells.push([]);
    const line = this.cells[row - 1];
    while (line.length < col) line.push('');
    line[col - 1] = convertCell(value, this.book.autoConvert);
  }

  // ---- ここから下はテスト用の便利な関数（本物の Apps Script には無い） ----

  /** 見出しをキーにした行の配列で返す */
  rows() {
    const headers = this.cells[0] || [];
    return this.cells.slice(1)
      .filter((line) => (line || []).some((v) => v !== '' && v !== undefined))
      .map((line) => {
        const obj = {};
        headers.forEach((h, i) => { obj[h] = line[i] === undefined ? '' : line[i]; });
        return obj;
      });
  }
  /** 人が手で入力したのと同じように、変換なしで値を置く */
  put(row, header, value) {
    const col = (this.cells[0] || []).indexOf(header) + 1;
    if (col === 0) throw new Error('見出しがありません: ' + header);
    while (this.cells.length < row) this.cells.push([]);
    const line = this.cells[row - 1];
    while (line.length < col) line.push('');
    line[col - 1] = value;
  }
  /** 人が手で1行足したのと同じように追加する（変換なし） */
  putRow(obj) {
    const row = this.getLastRow() + 1;
    Object.keys(obj).forEach((header) => this.put(row, header, obj[header]));
    return row;
  }
  /** 2つの列を入れ替える（列の並べ替えを想定したテスト用） */
  swapColumns(headerA, headerB) {
    const a = this.cells[0].indexOf(headerA);
    const b = this.cells[0].indexOf(headerB);
    this.cells.forEach((line) => {
      while (line.length <= Math.max(a, b)) line.push('');
      const tmp = line[a];
      line[a] = line[b];
      line[b] = tmp;
    });
  }
}

class MockBook {
  constructor(options) {
    this.sheets = [];
    this.timeZone = 'America/Los_Angeles';   // 初期化で Asia/Tokyo に直されることを確かめるため、わざと違う値
    this.autoConvert = !!options.autoConvert;
    this.toasts = [];
    if (options.withDefaultSheet !== false) this.sheets.push(new MockSheet(this, 'シート1'));
  }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  getSheets() { return this.sheets.slice(); }
  // 本物と同じく、位置を省くと「いま開いているシート」の次に入る（ここでは先頭のシートの次とみなす）
  insertSheet(name, index) {
    if (this.getSheetByName(name)) throw new Error('同じ名前のシートがあります: ' + name);
    const sheet = new MockSheet(this, name);
    const at = typeof index === 'number' ? index : Math.min(1, this.sheets.length);
    this.sheets.splice(at, 0, sheet);
    return sheet;
  }
  getNumSheets() { return this.sheets.length; }
  deleteSheet(sheet) { this.sheets = this.sheets.filter((s) => s !== sheet); }
  getSpreadsheetTimeZone() { return this.timeZone; }
  setSpreadsheetTimeZone(tz) { this.timeZone = tz; }
  setSpreadsheetLocale() {}
  toast(message) { this.toasts.push(message); }
}

/** Utilities.formatDate の代わり（使っている書式だけに対応） */
function formatDate(date, timeZone, pattern) {
  const parts = {};
  new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(Number(date))).forEach((p) => { parts[p.type] = p.value; });
  return pattern
    .replace('yyyy', parts.year)
    .replace('MM', parts.month)
    .replace('dd', parts.day)
    .replace('HH', parts.hour)
    .replace('mm', parts.minute)
    .replace('ss', parts.second);
}

/** 圧縮なしでも読める、単純な PNG 画像を作る（チラシの代わりに使う） */
function makePng(width, height, paint) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const offset = y * (width * 3 + 1);
    raw[offset] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      raw[offset + 1 + x * 3] = r;
      raw[offset + 2 + x * 3] = g;
      raw[offset + 3 + x * 3] = b;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;   // 色の深さ
  header[9] = 2;   // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * 模擬環境を作る。
 * options:
 *   activeEmail  … 画面を開いている人のメール（Session.getActiveUser）
 *   ownerEmail   … スクリプトの所有者のメール（Session.getEffectiveUser）
 *   autoConvert  … true にすると、書き込んだ文字を数値や日付に勝手に変換する（意地悪モード）
 *   now          … 現在時刻（例 '2026-11-27T09:00:00+09:00'）
 */
function createGasEnvironment(options) {
  options = options || {};
  const book = new MockBook(options);
  const state = {
    activeEmail: options.activeEmail === undefined ? 'owner@example.com' : options.activeEmail,
    ownerEmail: options.ownerEmail === undefined ? 'owner@example.com' : options.ownerEmail,
    files: {},          // ドライブの模擬ファイル { id: { mime, bytes, name, parents, trashed } }
    folders: {},        // ドライブの模擬フォルダ { id: { name, trashed } }
    driveWritable: options.driveWritable !== false,   // false にすると、権限が「読み取りだけ」のときの動きをまねる
    driveSeq: 0,
    lockDepth: 0,
    lockCount: 0,
    writesOutsideLock: 0
  };

  // ---- ドライブの模擬（写真の投稿で使う部分だけ） ----

  /** 本物のIDと同じくらいの長さ（33文字）の、通し番号つきのIDを作る */
  const newDriveId = (kind) => {
    state.driveSeq += 1;
    return ('MOCK_' + kind + '_' + String(state.driveSeq).padStart(4, '0') + '_' + '0'.repeat(33)).slice(0, 33);
  };
  /** 書き込みの権限がないとき、本物と同じようなエラーを出す */
  const requireDriveWrite = (method) => {
    if (!state.driveWritable) {
      throw new Error('You do not have permission to call ' + method + '. Required permissions: https://www.googleapis.com/auth/drive');
    }
  };
  const iterator = (list) => {
    let i = 0;
    return { hasNext: () => i < list.length, next: () => list[i++] };
  };
  const fileObject = (id) => {
    const file = state.files[id];
    return {
      getId: () => id,
      getName: () => file.name || '',
      getMimeType: () => file.mime,
      getSize: () => file.bytes.length,
      getBlob: () => ({ getBytes: () => file.bytes }),
      isTrashed: () => !!file.trashed,
      setTrashed(value) { requireDriveWrite('File.setTrashed'); file.trashed = value; return this; },
      getParents: () => iterator((file.parents || []).map(folderObject))
    };
  };
  const folderObject = (id) => {
    const folder = state.folders[id];
    return {
      getId: () => id,
      getName: () => folder.name,
      getUrl: () => 'https://drive.google.com/drive/folders/' + id,
      isTrashed: () => !!folder.trashed,
      createFile(blob) {
        requireDriveWrite('Folder.createFile');
        const fileId = newDriveId('FILE');
        state.files[fileId] = { mime: blob.getContentType(), bytes: blob.getBytes(), name: blob.getName(), parents: [id], trashed: false };
        return fileObject(fileId);
      },
      createFolder(name) {
        requireDriveWrite('Folder.createFolder');
        const childId = newDriveId('FOLDER');
        state.folders[childId] = { name, trashed: false, parent: id };
        return folderObject(childId);
      }
    };
  };

  const lock = {
    waitLock() { state.lockDepth += 1; state.lockCount += 1; },
    tryLock() { state.lockDepth += 1; state.lockCount += 1; return true; },
    releaseLock() { state.lockDepth -= 1; },
    hasLock() { return state.lockDepth > 0; }
  };

  const htmlOutput = (content) => ({
    title: '',
    metaTags: {},
    setTitle(t) { this.title = t; return this; },
    addMetaTag(name, value) { this.metaTags[name] = value; return this; },
    getContent() { return content; }
  });

  const context = vm.createContext({
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => book,
      flush() {},
      getUi: () => {
        const menu = { addItem() { return menu; }, addSeparator() { return menu; }, addToUi() {} };
        return { createMenu: () => menu, alert() {}, ButtonSet: { OK: 'OK' } };
      },
      newDataValidation: () => {
        const builder = { requireValueInRange() { return builder; }, setAllowInvalid() { return builder; }, build() { return {}; } };
        return builder;
      }
    },
    LockService: { getScriptLock: () => lock },
    Session: {
      getActiveUser: () => ({ getEmail: () => state.activeEmail }),
      getEffectiveUser: () => ({ getEmail: () => state.ownerEmail })
    },
    Utilities: {
      formatDate,
      getUuid: () => crypto.randomUUID(),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      base64Decode: (text) => Buffer.from(text, 'base64'),
      newBlob: (bytes, mime, name) => ({
        getBytes: () => Buffer.from(bytes),
        getContentType: () => mime,
        getName: () => name
      })
    },
    DriveApp: {
      getFileById(id) {
        if (!state.files[id]) throw new Error('ファイルが見つかりません');
        return fileObject(id);
      },
      getFolderById(id) {
        if (!state.folders[id]) throw new Error('フォルダが見つかりません');
        return folderObject(id);
      },
      getRootFolder() {
        if (!state.folders.ROOT) state.folders.ROOT = { name: 'マイドライブ', trashed: false };
        return folderObject('ROOT');
      },
      createFolder(name) {
        requireDriveWrite('DriveApp.createFolder');
        const id = newDriveId('FOLDER');
        state.folders[id] = { name, trashed: false };
        return folderObject(id);
      }
    },
    HtmlService: {
      createHtmlOutputFromFile: (name) => htmlOutput(fs.readFileSync(path.join(SRC_DIR, name + '.html'), 'utf8')),
      createTemplateFromFile: (name) => ({
        evaluate() {
          const source = fs.readFileSync(path.join(SRC_DIR, name + '.html'), 'utf8');
          // <?!= 式 ?> の部分を、式の結果で置き換える
          return htmlOutput(source.replace(/<\?!=\s*([\s\S]*?)\s*\?>/g, (all, expr) => vm.runInContext(expr, context)));
        }
      })
    },
    Logger: { log() {} }
  });

  GS_FILES.forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'), context, { filename: file });
  });

  const env = {
    context,
    book,
    state,
    sheet: (name) => book.getSheetByName(name),
    /** 現在時刻を固定する（例 '09:00' なら 2026-11-27 の 9:00。ISO形式の文字でもよい） */
    setNow(value) {
      const iso = /^\d{1,2}:\d{2}$/.test(value)
        ? env.baseDate + 'T' + value.padStart(5, '0') + ':00+09:00'
        : value;
      const fixed = new Date(iso);
      if (isNaN(fixed.getTime())) throw new Error('時刻を読めません: ' + value);
      context.nowDate_ = () => new Date(fixed.getTime());
    },
    baseDate: '2026-11-27',
    /** 画面からの呼び出し（google.script.run）と同じように、JSON にできる値だけを受け渡しする */
    call(name, req) {
      if (typeof context[name] !== 'function') throw new Error('関数がありません: ' + name);
      if (name.endsWith('_')) throw new Error('末尾が _ の関数は画面から呼べません: ' + name);
      // 本物の Apps Script では、呼び出しのたびに覚えた内容が消える。それと同じにする
      context.clearSheetCache_();
      const result = context[name](JSON.parse(JSON.stringify(req || {})));
      assertPlain(result, name);
      // 本物の google.script.run では、オブジェクトの中の値が null の項目は消えて届く（2026-11 に実機で確認）
      return JSON.parse(JSON.stringify(result), function (key, value) {
        return value === null && !Array.isArray(this) ? undefined : value;
      });
    },
    /** ドライブに模擬ファイルを置く（人が自分でアップロードしたファイルの想定。parents はフォルダIDの配列） */
    addFile(id, mime, bytes, parents) { state.files[id] = { mime, bytes, name: id, parents: parents || [], trashed: false }; },
    /** ドライブに模擬フォルダを置く */
    addFolder(id, name) { state.folders[id] = { name: name || id, trashed: false }; },
    makePng
  };
  if (options.now) env.setNow(options.now);
  return env;
}

/** 戻り値に Date などの「画面へ渡せない値」が混ざっていないか確かめる */
function assertPlain(value, where) {
  if (value === null || value === undefined) return;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    throw new Error(where + ': 戻り値に Date が含まれています（google.script.run では渡せません）');
  }
  if (typeof value === 'function') throw new Error(where + ': 戻り値に関数が含まれています');
  if (typeof value === 'number' && !isFinite(value)) throw new Error(where + ': 戻り値に NaN/Infinity が含まれています');
  if (typeof value === 'object') Object.keys(value).forEach((k) => assertPlain(value[k], where + '.' + k));
}

module.exports = { createGasEnvironment, jstDate, makePng };
