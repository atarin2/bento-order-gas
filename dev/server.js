// ローカル確認用サーバー（Apps Script に貼り付ける前に、手元のPCで画面を触ってみるためのもの）
//
//   起動： npm run dev   →   ブラウザで http://localhost:8787 を開く
//
// ・スプレッドシートの代わりに、メモリ上の模擬シート（test/gas-mock.js）を使う。
//   サーバーを止めるとデータは消える。本物のスプレッドシートには一切つながらない。
// ・テストモードを有効にしてあるので、画面上部の赤い帯で利用者を切り替えられる。
// ・時刻を変えて締切の動きを見る：
//     http://localhost:8787/dev/clock?t=09:40   （今日の 9:40 にする）
//     http://localhost:8787/dev/clock           （本当の時刻に戻す）
// ・アクセスしている人を変える（テストモードの安全策を確かめる）：
//     http://localhost:8787/dev/user?email=teacher@example.com   （所有者ではない教員）
//     http://localhost:8787/dev/user?email=                      （メールが取れないアクセス）
//     http://localhost:8787/dev/user?email=owner@example.com     （所有者に戻す）
//
// ・実際の店とメニューで試す（任意）：
//     private/dev-data.json があれば、見本の店の後ろに、その店とメニューを足す。
//     形は { "shops": [{ "name", "phone", "flyers": ["画像ファイル名", …] }], "menus": [{ "shop", "item", "price", "group" }] }
//     チラシの画像は private/チラシ/ から読む。private フォルダは .gitignore の対象で、リポジトリには入らない。
//
// これは本物の Apps Script ではない。最後は必ず実際のスプレッドシートで確認すること。

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createGasEnvironment } = require('../test/gas-mock.js');

const PRIVATE_DIR = path.join(__dirname, '..', 'private');

const PORT = Number(process.env.PORT) || 8787;
const DELAY_MS = 250;   // Apps Script の応答の遅さをまねる

const env = createGasEnvironment({ activeEmail: 'owner@example.com', ownerEmail: 'owner@example.com' });
seed();

/** 最初のデータを入れる（サンプル＋確認しやすいように少し足す） */
function seed() {
  env.context.initialize();

  // テストモードを有効にする（本物の初期値は無効）
  const settings = env.sheet('設定');
  settings.put(settings.rows().findIndex((r) => r['項目'] === 'テストモード') + 2, '値', 'TRUE');
  // 「意見を送る」のリンクが出るようにする（実在しないURL）
  settings.put(settings.rows().findIndex((r) => r['項目'] === 'フィードバックURL') + 2, '値', 'https://example.com/feedback-form');

  // チラシの代わりの画像・PDF・表示できない形式
  const flyer = env.makePng(600, 800, (x, y) => {
    if (y < 110) return [31, 111, 84];
    if (Math.floor((y - 110) / 115) % 2 === 0) return x < 200 ? [233, 196, 106] : [250, 247, 238];
    return x < 200 ? [231, 111, 81] : [255, 255, 255];
  });
  const weekly = env.makePng(800, 300, (x, y) => (Math.floor(x / 160) % 2 === 0 ? [228, 241, 235] : [255, 255, 255]));
  env.addFile('DEV_FLYER_PNG_00000000000000', 'image/png', flyer);
  env.addFile('DEV_WEEKLY_PNG_0000000000000', 'image/png', weekly);
  env.addFile('DEV_FLYER_PDF_00000000000000', 'application/pdf', Buffer.from('%PDF'));
  env.addFile('DEV_FLYER_HEIC_0000000000000', 'image/heic', Buffer.from('x'));
  // 2枚目のチラシ（1つの店にチラシが複数枚ある場合を確かめるため）
  const flyer2 = env.makePng(800, 560, (x, y) => {
    if (y < 80) return [180, 80, 40];
    return Math.floor(x / 200) % 2 === 0 ? [255, 244, 214] : [255, 255, 255];
  });
  env.addFile('DEV_FLYER2_PNG_0000000000000', 'image/png', flyer2);
  const shops = env.sheet('店');
  // 1枚目と2枚目のリンクを、改行で区切って同じセルに並べる
  shops.put(2, 'チラシ画像', 'https://drive.google.com/file/d/DEV_FLYER_PNG_00000000000000/view\nDEV_FLYER2_PNG_0000000000000');
  shops.put(3, 'チラシ画像', 'DEV_FLYER_PDF_00000000000000');
  shops.put(4, 'チラシ画像', 'DEV_FLYER_HEIC_0000000000000');

  const today = env.context.nowInfo_().dateKey;
  const monday = env.context.Logic.addDays(today, -6);
  env.sheet('献立表').putRow({ '店名': 'あおぞら弁当（サンプル）', '開始日': monday.replace(/-/g, '/'), '終了日': '', '画像': 'DEV_WEEKLY_PNG_0000000000000' });

  // これまでに投稿された写真を入れておく
  // （本物は端末で作った JPEG が入るが、ここでは作りやすい PNG を直接置く。新しく投稿する分は本物と同じ道を通る）
  const photoFolder = 'DEV_PHOTO_FOLDER_000000000000';
  env.addFolder(photoFolder, '弁当注文の写真');
  settings.put(settings.rows().findIndex((r) => r['項目'] === '写真フォルダ') + 2, '値', 'https://drive.google.com/drive/folders/' + photoFolder);
  const addPhoto = (n, daysAgo, shopName, item, user, colors) => {
    const dateKey = env.context.Logic.addDays(today, -daysAgo);
    const fileId = 'DEV_PHOTO_FILE_' + String(n).padStart(4, '0') + '_0000000000';
    env.addFile(fileId, 'image/png', bentoPng(640, 480, colors), [photoFolder]);
    env.sheet('写真').putRow({
      '写真ID': 'P' + dateKey.replace(/-/g, '') + '-dev0000' + n,
      '日付': dateKey, '店名': shopName, '品名': item, 'ファイルID': fileId,
      '投稿者メール': user[0], '投稿者': user[1], '投稿日時': dateKey + ' 12:3' + n + ':00', '状態': '公開',
      '小さい画像': 'data:image/png;base64,' + bentoPng(200, 150, colors).toString('base64')
    });
  };
  const ichiro = ['test1@example.com', '見本 一郎'];
  const hanako = ['test2@example.com', '見本 花子'];
  addPhoto(1, 8, 'あおぞら弁当（サンプル）', '日替わり弁当', ichiro, [[196, 120, 60], [90, 150, 80], [240, 200, 80]]);
  addPhoto(2, 6, 'あおぞら弁当（サンプル）', 'からあげ弁当', hanako, [[170, 100, 40], [170, 100, 40], [110, 160, 90]]);
  addPhoto(3, 3, 'あおぞら弁当（サンプル）', '日替わり弁当', hanako, [[220, 90, 70], [240, 220, 120], [90, 150, 80]]);
  addPhoto(4, 1, 'あおぞら弁当（サンプル）', '日替わり弁当', ichiro, [[150, 90, 60], [230, 150, 60], [120, 170, 100]]);
  addPhoto(5, 2, 'こもれび亭（サンプル）', '焼き魚弁当', hanako, [[150, 160, 170], [240, 220, 120], [90, 150, 80]]);

  // きのうの注文（1人は未払いのまま）を入れておく
  const yesterday = env.context.Logic.addDays(today, -1);
  env.setNow(yesterday + 'T09:00:00+09:00');
  const shop = 'こもれび亭（サンプル）';
  env.call('apiSetToday', { actAs: 'test1@example.com', shop, deadline: '09:35' });
  env.call('apiSubmitMyOrders', { actAs: 'test1@example.com', dateKey: yesterday, shop, items: [{ item: '日替わり弁当' }] });
  env.call('apiSubmitMyOrders', { actAs: 'test2@example.com', dateKey: yesterday, shop, items: [{ item: '焼き魚弁当', note: 'ご飯少なめ' }] });
  env.call('apiSetPayment', { actAs: 'test1@example.com', dateKey: yesterday, key: 'e:test1@example.com', received: 1000, paid: true });
  resetClock();
  loadPrivateData();
}

/** private/dev-data.json があれば、実際の店・メニュー・チラシを足す（無ければ何もしない） */
function loadPrivateData() {
  const file = path.join(PRIVATE_DIR, 'dev-data.json');
  if (!fs.existsSync(file)) return;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const shopSheet = env.sheet('店');
  const menuSheet = env.sheet('メニュー');
  let fileCount = 0;
  (data.shops || []).forEach((shop, i) => {
    // チラシの画像を、模擬のドライブに置く
    const ids = (shop.flyers || []).map((name) => {
      const imagePath = path.join(PRIVATE_DIR, 'チラシ', name);
      if (!fs.existsSync(imagePath)) return '';
      fileCount += 1;
      const id = ('DEV_REAL_FLYER_' + String(fileCount).padStart(3, '0') + '_' + '0'.repeat(33)).slice(0, 33);
      env.addFile(id, /\.png$/i.test(name) ? 'image/png' : 'image/jpeg', fs.readFileSync(imagePath));
      return id;
    }).filter(Boolean);
    shopSheet.putRow({ '店名': shop.name, '電話番号': shop.phone || '', 'チラシ画像': ids.join('\n'), '表示順': 100 + i, '有効': true });
  });
  (data.menus || []).forEach((m, i) => {
    menuSheet.putRow({ '店名': m.shop, '品名': m.item, '値段': m.price, '種別': '通常', '表示順': i + 1, '分類': m.group || '' });
  });
  console.log('private/dev-data.json を読み込みました：' + (data.shops || []).length + '店、' + (data.menus || []).length + '品、チラシ' + fileCount + '枚');
}

function resetClock() {
  env.context.nowDate_ = () => new Date();
}

/** 弁当の写真の代わりになる絵を作る（お盆の上に、ご飯と3つのおかず。colors はおかずの色） */
function bentoPng(width, height, colors) {
  return env.makePng(width, height, (x, y) => {
    const u = x / width;
    const v = y / height;
    if (u < 0.06 || u > 0.94 || v < 0.08 || v > 0.92) return [222, 210, 190];   // 机
    if (u < 0.09 || u > 0.91 || v < 0.12 || v > 0.88) return [60, 45, 40];      // 弁当箱のふち
    if (u < 0.5) {
      // ご飯と梅干し
      const dx = (u - 0.3) * width;
      const dy = (v - 0.5) * height;
      return dx * dx + dy * dy < (width * 0.035) * (width * 0.035) ? [200, 40, 50] : [250, 250, 244];
    }
    if (u < 0.515 || (v > 0.49 && v < 0.51)) return [60, 45, 40];               // 仕切り
    if (v < 0.5) return colors[0];
    return u < 0.7 ? colors[1] : colors[2];
  });
}

/** 画面に差し込む google.script.run の代用品。サーバーの /api/関数名 を呼ぶ */
const SHIM = `<script>
(function () {
  function runner(onSuccess, onFailure) {
    return new Proxy({}, {
      get: function (target, name) {
        if (name === 'withSuccessHandler') return function (fn) { return runner(fn, onFailure); };
        if (name === 'withFailureHandler') return function (fn) { return runner(onSuccess, fn); };
        return function (arg) {
          fetch('/api/' + String(name), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(arg === undefined ? null : arg)
          }).then(function (r) { return r.json(); }).then(function (res) {
            if (res.ok) { if (onSuccess) onSuccess(res.result); }
            else if (onFailure) onFailure(new Error(res.message));
          }, function (error) { if (onFailure) onFailure(error); });
        };
      }
    });
  }
  window.google = { script: { run: runner(null, null) } };
})();
</script>`;

function renderPage() {
  const output = env.context.doGet();
  const meta = Object.keys(output.metaTags)
    .map((name) => '<meta name="' + name + '" content="' + output.metaTags[name] + '">')
    .join('');
  return output.getContent()
    .replace('<head>', '<head><title>' + output.title + '（ローカル確認）</title>' + meta)
    .replace('<body>', '<body>' + SHIM);
}

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      return send(res, 200, 'text/html', renderPage());
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice('/api/'.length);
      const arg = JSON.parse((await readBody(req)) || 'null');
      await new Promise((r) => setTimeout(r, DELAY_MS));
      let payload;
      try {
        if (!/^api[A-Za-z]+$/.test(name)) throw new Error('呼べない関数です: ' + name);
        payload = { ok: true, result: env.call(name, arg) };
      } catch (error) {
        payload = { ok: false, message: error.message };
      }
      return send(res, 200, 'application/json', JSON.stringify(payload));
    }
    if (url.pathname === '/dev/clock') {
      const t = url.searchParams.get('t');
      if (t) {
        env.baseDate = (() => { resetClock(); return env.context.nowInfo_().dateKey; })();
        env.setNow(t);
      } else {
        resetClock();
      }
      return send(res, 200, 'text/plain', '現在の時刻（模擬）: ' + env.context.nowInfo_().stamp + '\n画面を更新してください。');
    }
    if (url.pathname === '/dev/user') {
      env.state.activeEmail = url.searchParams.get('email') || '';
      return send(res, 200, 'text/plain', 'アクセスしている人: ' + (env.state.activeEmail || '（メールなし）') + '\n画面を更新してください。');
    }
    if (url.pathname === '/dev/sheets') {
      // 模擬シートの中身を確認する
      const dump = {};
      env.book.getSheets().forEach((s) => { dump[s.getName()] = s.rows(); });
      return send(res, 200, 'application/json', JSON.stringify(dump, null, 2));
    }
    send(res, 404, 'text/plain', 'not found');
  } catch (error) {
    send(res, 500, 'text/plain', String(error && error.stack ? error.stack : error));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('ローカル確認用サーバーを起動しました: http://localhost:' + PORT);
});
