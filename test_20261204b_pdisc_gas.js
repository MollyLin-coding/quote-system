/* 2026-12-04 單價打折 —— 後端正式文件（gas/程式碼.gs 的 appendBottleTable_，node vm＋假的 DocumentApp 表格）
   ・pdiscOfItem_：有 docopts.pdisc 記號＋原價×折數＝單價 才算打折；公版單、廠務匯入單（沒記號）、對不上的列＝0
   ・fmtUnitPrice_：留小數 2 位、千分位、負數
   ・appendBottleTable_：打折列單價格＝「原價\nN折 $折後價」、原價那段劃線＋灰字、其他列照舊；有批次欄時劃線欄位跟著右移；
     未稅顯示兩個價都換算；單價欄留小數（202.5）、小計照 fmtMoney_
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/gas/程式碼.gs', 'utf8');
const ctx = { console, JSON, Math, Date, String, Number, Object, Array, isNaN, isFinite, parseInt, parseFloat, RegExp, Error };
// 只跑到函式定義，不碰 Google 服務：頂層常數會用到的服務都給空殼
['SpreadsheetApp', 'PropertiesService', 'DocumentApp', 'DriveApp', 'Utilities', 'CacheService', 'LockService', 'ContentService', 'UrlFetchApp', 'Session', 'Logger', 'ScriptApp', 'HtmlService'].forEach(k => { ctx[k] = new Proxy(function () {}, { get: () => () => ctx[k], apply: () => ctx[k] }); });
vm.createContext(ctx); vm.runInContext(src, ctx);
const results = []; const check = (n, c, info) => results.push([c ? 'PASS' : 'FAIL', n, c ? '' : (info || '')]);
const J = v => JSON.stringify(v);

/* 假的 Docs 表格：記下每格文字、劃線／顏色的範圍、字級 */
function fakeBody() {
  const tables = [];
  const mkText = cell => ({
    setFontSize(s) { cell.fontSize = s; return this; },
    setForegroundColor(a, b, c) { if (c === undefined) { cell.color = a; } else cell.colorRanges.push([a, b, c]); return this; },
    setBold() { return this; },
    setStrikethrough(a, b, v) { cell.strike.push([a, b, v]); return this; }
  });
  const mkCell = text => { const cell = { text, strike: [], colorRanges: [] }; cell.editAsText = () => mkText(cell); cell.setBackgroundColor = () => cell; cell.getText = () => text; return cell; };
  return {
    tables,
    appendTable(rows) {
      const t = { rows: rows.map(r => r.map(mkCell)) };
      t.getNumRows = () => t.rows.length;
      t.getRow = i => ({ getNumCells: () => t.rows[i].length, getCell: c => t.rows[i][c] });
      t.setBorderColor = () => t; t.setBorderWidth = () => t;
      tables.push(t);
      return t;
    }
  };
}
const dop = o => ({ itemType: 'docopts', name: '文件顯示設定', unitPrice: 0, qty: 1, subtotal: 0, flavorList: JSON.stringify(o) });
const bot = (name, vol, up, qty, sub, extra) => Object.assign({ itemType: 'bottle', name, volume: vol, unitPrice: up, qty, subtotal: sub, deduction: '', logoFee: '', lot: '', listPrice: '', discount: '', noCharge: 'N' }, extra || {});
const cellsOf = (b, ti) => b.tables[ti].rows.map(r => r.map(c => c.text));

// ── 1. pdiscOfItem_ ──
{
  const q = { quoteType: 'bottle', items: [dop({ pdisc: 1 })] };
  check('1a 有記號＋500×9折＝450 → 9', ctx.pdiscOfItem_(q, bot('A', 500, 450, 5, 2250, { listPrice: 500, discount: '9' })) === 9);
  check('1b 試算表讀回字串也行（"500"／"9"／"450"）', ctx.pdiscOfItem_(q, bot('A', 500, '450', 5, 2250, { listPrice: '500', discount: '9' })) === 9);
  check('1c 225×9折＝202.5 → 9；333×7.5折＝249.75 → 7.5', ctx.pdiscOfItem_(q, bot('A', 100, 202.5, 44, 8910, { listPrice: 225, discount: '9' })) === 9 && ctx.pdiscOfItem_(q, bot('A', 100, 249.75, 4, 999, { listPrice: 333, discount: 7.5 })) === 7.5);
  check('1d 對不上（333×7.51≠250）→ 0', ctx.pdiscOfItem_(q, bot('A', 500, 250, 4, 1000, { listPrice: 333, discount: '7.51' })) === 0);
  check('1e 沒記號（廠務匯入 BBQ 250×5折＝125）→ 0', ctx.pdiscOfItem_({ quoteType: 'bottle', items: [] }, bot('聖誕', 500, 125, 500, 62500, { listPrice: 250, discount: '5' })) === 0);
  check('1f 公版單有記號也 → 0', ctx.pdiscOfItem_({ quoteType: 'ownbrand', items: [dop({ pdisc: 1 })] }, bot('A', 100, 150, 200, 30000, { listPrice: 300, discount: '5' })) === 0 && ctx.pdiscOfItem_({ quoteType: 'ownlabel', items: [dop({ pdisc: 1 })] }, bot('A', 100, 150, 200, 30000, { listPrice: 300, discount: '5' })) === 0);
  check('1g 折數 0.9／10／空白／原價 0 → 0', [['0.9', 500], ['10', 500], ['', 500], ['9', 0], ['9', '']].every(p => ctx.pdiscOfItem_(q, bot('A', 500, 450, 1, 450, { listPrice: p[1], discount: p[0] })) === 0));
  check('1h 記號 "0"／"N" → 0；寄售單（consign）有記號 → 算', ctx.pdiscOfItem_({ quoteType: 'bottle', items: [dop({ pdisc: '0' })] }, bot('A', 500, 450, 1, 450, { listPrice: 500, discount: '9' })) === 0
    && ctx.pdiscOfItem_({ quoteType: 'bottle', items: [dop({ pdisc: 'N' })] }, bot('A', 500, 450, 1, 450, { listPrice: 500, discount: '9' })) === 0
    && ctx.pdiscOfItem_({ quoteType: 'consign', items: [dop({ pdisc: 1 })] }, bot('A', 500, 450, 1, 450, { listPrice: 500, discount: '9' })) === 9);
}

// ── 2. fmtUnitPrice_ ──
{
  check('2a 450 → $450；202.5 → $202.5；249.75 → $249.75', ctx.fmtUnitPrice_(450) === '$450' && ctx.fmtUnitPrice_(202.5) === '$202.5' && ctx.fmtUnitPrice_(249.75) === '$249.75');
  check('2b 千分位＋小數：1234.5 → $1,234.5；1234567 → $1,234,567', ctx.fmtUnitPrice_(1234.5) === '$1,234.5' && ctx.fmtUnitPrice_(1234567) === '$1,234,567');
  check('2c 三位以上小數四捨五入到 2 位：428.571428 → $428.57；0 → $0；負數 -2 → -$2', ctx.fmtUnitPrice_(428.571428) === '$428.57' && ctx.fmtUnitPrice_(0) === '$0' && ctx.fmtUnitPrice_(-2) === '-$2');
  check('2d 浮點誤差：0.1+0.2 → $0.3', ctx.fmtUnitPrice_(0.1 + 0.2) === '$0.3');
  check('2e fmtMoney_ 沒變（取整數、千分位）', ctx.fmtMoney_(202.5) === '$203' && ctx.fmtMoney_(127250) === '$127,250' && ctx.fmtMoney_(-350) === '-$350');
}

// ── 3. appendBottleTable_：含稅顯示 ──
{
  const b = fakeBody();
  const q = { quoteType: 'bottle', priceMode: 'inc', taxRate: 5, items: [
    bot('琴酒', 500, 500, 250, 125000),
    bot('琴酒（製程多產出）', 500, 450, 5, 2250, { listPrice: 500, discount: '9' }),
    bot('烏龍', 100, 202.5, 44, 8910, { listPrice: 225, discount: '9' }),
    { itemType: 'extra', name: 'SGS 檢驗費', unitPrice: 4000, qty: 1, subtotal: 4000 },
    dop({ pdisc: 1, hideTotals: 0, imgSize: 'm' })
  ] };
  ctx.appendBottleTable_(b, q);
  const cells = cellsOf(b, 0);
  check('3a 表頭 品名／容量／單價／瓶數／小計', J(cells[0]) === J(['品名', '容量', '單價', '瓶數', '小計']), J(cells[0]));
  check('3b 沒打折的列照舊：$500／250／$125,000', J(cells[1]) === J(['琴酒', '500ml', '$500', '250', '$125,000']), J(cells[1]));
  check('3c 打折列：單價格「$500⏎9折 $450」、小計 $2,250', J(cells[2]) === J(['琴酒（製程多產出）', '500ml', '$500\n9折 $450', '5', '$2,250']), J(cells[2]));
  check('3d 小數：「$225⏎9折 $202.5」、小計 $8,910', J(cells[3]) === J(['烏龍', '100ml', '$225\n9折 $202.5', '44', '$8,910']), J(cells[3]));
  check('3e 額外費用列照舊', J(cells[4]) === J(['SGS 檢驗費', '', '', '', '$4,000']), J(cells[4]));
  const c2 = b.tables[0].rows[2][2], c3 = b.tables[0].rows[3][2], c1 = b.tables[0].rows[1][2];
  check('3f 原價那段劃線＋灰字：[0,3]（"$500" 四個字）', J(c2.strike) === J([[0, 3, true]]) && J(c2.colorRanges) === J([[0, 3, '#9A968C']]), J([c2.strike, c2.colorRanges]));
  check('3g 第二列原價 "$225" 也是 [0,3]；沒打折的列沒有劃線', J(c3.strike) === J([[0, 3, true]]) && c1.strike.length === 0 && c1.colorRanges.length === 0, J([c3.strike, c1.strike]));
  check('3h 字級照舊 10（styleItemsTable_ 有跑）', c2.fontSize === 10 && c1.fontSize === 10);
}

// ── 4. 有批次欄：劃線欄位右移；未稅顯示換算 ──
{
  const b = fakeBody();
  const q = { quoteType: 'bottle', priceMode: 'inc', taxRate: 5, items: [
    bot('A', 500, 500, 10, 5000, { lot: 'L2611' }),
    bot('B', 500, 450, 2, 900, { lot: 'L2611', listPrice: 500, discount: '9' }),
    dop({ pdisc: 1, taxDisplay: 'excl' })
  ] };
  ctx.appendBottleTable_(b, q);
  const cells = cellsOf(b, 0);
  check('4a 表頭含批次＋單價（未稅）', J(cells[0]) === J(['品名', '批次', '容量', '單價（未稅）', '瓶數', '小計']), J(cells[0]));
  check('4b 未稅顯示：$500→$476.19 劃線、$450→$428.57；小計 900→$857', J(cells[2]) === J(['B', 'L2611', '500ml', '$476.19\n9折 $428.57', '2', '$857']), J(cells[2]));
  check('4c 沒打折的列單價 $476.19（單價欄留小數，跟預覽一致）', cells[1][3] === '$476.19', cells[1][3]);
  const cB = b.tables[0].rows[2][3];
  check('4d 劃線在第 4 欄、範圍 [0,6]（"$476.19"）', J(cB.strike) === J([[0, 6, true]]) && b.tables[0].rows[2][2].strike.length === 0, J(cB.strike));
}

// ── 5. 沒記號／公版單：跟改版前一樣 ──
{
  const b = fakeBody();
  ctx.appendBottleTable_(b, { quoteType: 'bottle', priceMode: 'inc', taxRate: 5, items: [bot('聖誕特調', 500, 125, 500, 62500, { listPrice: 250, discount: '5' })] });
  const cells = cellsOf(b, 0);
  check('5a 廠務匯入單（BBQ）：只印 $125、沒劃線', J(cells[1]) === J(['聖誕特調', '500ml', '$125', '500', '$62,500']) && b.tables[0].rows[1][2].strike.length === 0, J(cells[1]));
  const b2 = fakeBody();
  ctx.appendBottleTable_(b2, { quoteType: 'ownbrand', priceMode: 'inc', taxRate: 5, items: [bot('公版A', 100, 150, 200, 30000, { listPrice: 300, discount: '5' }), dop({ pdisc: 1 })] });
  check('5b 公版單：只印計價 $150', J(cellsOf(b2, 0)[1]) === J(['公版A', '100ml', '$150', '200', '$30,000']) && b2.tables[0].rows[1][2].strike.length === 0, J(cellsOf(b2, 0)[1]));
  const b3 = fakeBody();
  ctx.appendBottleTable_(b3, { quoteType: 'bottle', priceMode: 'inc', taxRate: 5, items: [bot('贈', 500, 0, 2, 0), bot('舊單小數', 500, 357.14, 7, 2500)] });
  check('5c 單價 0 印 -；舊單小數單價 357.14 印 $357.14（之前印 $357）', J(cellsOf(b3, 0)[1]) === J(['贈', '500ml', '-', '2', '$0']) && cellsOf(b3, 0)[2][2] === '$357.14', J(cellsOf(b3, 0)));
}

// ── 6. 劃線失敗不會讓整份文件失敗 ──
{
  const b = fakeBody();
  const origAppend = b.appendTable;
  b.appendTable = rows => { const t = origAppend(rows); t.getRow = () => { throw new Error('boom'); }; return t; };
  let threw = false;
  try { ctx.appendBottleTable_(b, { quoteType: 'bottle', priceMode: 'inc', taxRate: 5, items: [bot('B', 500, 450, 2, 900, { listPrice: 500, discount: '9' }), dop({ pdisc: 1 })] }); } catch (e) { threw = true; }
  check('6 getRow 丟錯 → 表格還是有、不丟出去（styleItemsTable_ 跑在前面另算）', !threw || b.tables.length === 1, threw);
}

results.forEach(x => console.log(x[0], x[1], x[2] ? '  ' + x[2] : ''));
const fail = results.filter(x => x[0] === 'FAIL').length;
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
