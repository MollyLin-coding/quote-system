/* 2026-12-01 二次核對：日富一日「已結清，報價單以未稅形式呈現」—— 後端（gas/v5_factory.gs，node vm）
   訂單追蹤「訂單總額」記成未稅（＝報價單總計－稅額，實收未稅；72 LANE 同例）時：
   N) 跟廠務比對：訂金／尾款／貨款照原數字比，不再乘（未稅÷含稅）係數；含稅記法照舊換算
   D) 存報價單後的訂單追蹤重算：不把未稅總額蓋回含稅、不照付款條件重算訂金尾款；報價單金額真的改了才照一般規則
   P) 推給廠務：未稅記法的訂金／尾款照原數字送；含稅記法照舊換算
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/gas/v5_factory.gs', 'utf8');
const ctx = { console, JSON, Math, Date, String, Number, Object, Array, isNaN, parseInt, parseFloat, RegExp };
vm.createContext(ctx); vm.runInContext(src, ctx);
const results = []; const check = (n, c, info) => results.push([c ? 'PASS' : 'FAIL', n, c ? '' : (info || '')]);
const J = v => JSON.stringify(v);

// 日富一日 20260907-01：未稅顯示、含稅總計 262,068、稅 12,479、未稅 249,589；實收 訂金 139,088＋尾款 110,501（未稅）
const conv = ctx.fxConv_(true, 262068, 12479);
const fxRifu = { total: 249589, depositAmount: 139088, finalAmount: 110501, finalAdjusted: false, finalAdjustedAmount: '', shipFee: 4410, shipFeePayer: '南坡萬付運費' };

// ── N 比對 ──
{
  const oc = ctx.fxOsConv_({ grand_total: 249589 }, conv);
  check('N1 訂單總額＝未稅 → 不換算（factor 1、osNet）', oc.factor === 1 && oc.osNet === true && oc.excl === true, J(oc));
  check('N2 訂單總額＝含稅 → 照舊換算', ctx.fxOsConv_({ grand_total: 262068 }, conv) === conv);
  check('N3 含稅顯示的單／沒有訂單追蹤 → 不動', ctx.fxOsConv_({ grand_total: 100 }, ctx.fxConv_(false, 105, 5)).factor === 1 && ctx.fxOsConv_(null, conv) === conv);
  check('N4 未稅總額允許 1 元進位差', ctx.fxOsConv_({ grand_total: 249590 }, conv).osNet === true && ctx.fxOsConv_({ grand_total: 249591 }, conv) === conv);
  const m1 = ctx.fxFinCompare_({ grand_total: 249589, deposit_amt: 139088, final_amt: 110501 }, fxRifu, 0, conv);
  check('N5 日富一日（訂單總額記未稅）→ 跟廠務一致、不再標不符', m1.length === 0, J(m1));
  const m2 = ctx.fxFinCompare_({ grand_total: 262068, deposit_amt: 139088, final_amt: 110501 }, fxRifu, 0, conv);
  check('N6 改之前的記法（總額含稅、訂金尾款未稅）→ 照舊會標（訂金 132465≠139088）', m2.length === 2 && /訂金（未稅）：報價 132465 ≠ 廠務 139088/.test(m2[0]), J(m2));
  const m3 = ctx.fxFinCompare_({ grand_total: 262068, deposit_amt: 146042, final_amt: 116026 }, fxRifu, 0, conv);
  check('N7 原本的含稅記法（總額＋訂金尾款都含稅）→ 換算後一致（舊行為不變）', m3.length === 0, J(m3));
  const m4 = ctx.fxFinCompare_({ grand_total: 249589, deposit_amt: 139088, final_amt: 100000 }, fxRifu, 0, conv);
  check('N8 未稅記法但尾款真的不一樣 → 照樣標出來', m4.length === 1 && /尾款（未稅）：報價 100000 ≠ 廠務 110501/.test(m4[0]), J(m4));
  // 拾山：含稅單、報價單含運費 1,360（客戶付）；廠務總金額改成不含運費後一致
  const shBefore = ctx.fxFinCompare_({ grand_total: 37360, deposit_amt: 36000, final_amt: 1360 }, { total: 37360, depositAmount: 36000, finalAmount: '', shipFee: 1360, shipFeePayer: '客戶付運費' }, 1360, ctx.fxConv_(false, 37360, 1779));
  const shAfter = ctx.fxFinCompare_({ grand_total: 37360, deposit_amt: 36000, final_amt: 1360 }, { total: 36000, depositAmount: 36000, finalAmount: '', shipFee: 1360, shipFeePayer: '客戶付運費' }, 1360, ctx.fxConv_(false, 37360, 1779));
  check('N9 拾山：廠務總金額含運費 → 標貨款不符；改成不含運費 → 一致', shBefore.length === 1 && /貨款（不含運費）：報價 36000 ≠ 廠務 37360/.test(shBefore[0]) && shAfter.length === 0, J(shBefore) + J(shAfter));
  const kk = ctx.fxFinCompare_({ grand_total: 56450, deposit_amt: 0, final_amt: 56450 }, { total: 56450, depositAmount: '', finalAmount: 56450, shipFee: 1000, shipFeePayer: '南坡萬付運費' }, 0, ctx.fxConv_(false, 56450, 2688));
  check('N10 一般含稅單（享天地）照舊一致', kk.length === 0, J(kk));
}

// ── D 存報價單後的訂單追蹤重算 ──
{
  const osRifu = { grand_total: 249589, deposit_amt: 139088, deposit_date: '2026-09-11', final_amt: 110501, final_date: '2026-10-23' };
  const d1 = ctx.fxOrderStatusDiff_(osRifu, { gt: 262068, tax: 12479, pay: null });
  check('D1 日富一日：訂單總額記未稅 → 存報價單不蓋回含稅', d1.changed.length === 0 && Object.keys(d1.fields).length === 0, J(d1));
  const d2 = ctx.fxOrderStatusDiff_(Object.assign({}, osRifu, { final_date: '' }), { gt: 262068, tax: 12479, pay: { dep: 146042, bal: 116026 } });
  check('D2 未稅記法、付款條件讀得出含稅金額 → 訂金尾款也不照條款重算', d2.changed.length === 0, J(d2));
  const d3 = ctx.fxOrderStatusDiff_(osRifu, { gt: 270000, tax: 12857, pay: null });
  check('D3 報價單金額真的改了（未稅對不上）→ 照一般規則更新總額（已收的錢不動）', d3.fields.grand_total === 270000 && d3.fields.deposit_amt === undefined && d3.fields.final_amt === undefined, J(d3));
  const d4 = ctx.fxOrderStatusDiff_({ grand_total: 80476, deposit_amt: '', final_amt: 80476, final_date: '2026-11-20' }, { gt: 84500, tax: 4024, pay: null });
  check('D4 72 LANE（含稅單、訂單總額記未稅）→ 也不蓋回', d4.changed.length === 0, J(d4));
  const d5 = ctx.fxOrderStatusDiff_({ grand_total: 50000, deposit_amt: '', deposit_date: '', final_amt: '', final_date: '' }, { gt: 56450, tax: 2688, pay: { dep: 0, bal: 56450 } });
  check('D5 一般情況照舊：總額跟著報價單、訂金尾款照付款條件', d5.fields.grand_total === 56450 && d5.fields.final_amt === 56450 && d5.fields.deposit_amt === undefined, J(d5));
  const d6 = ctx.fxOrderStatusDiff_({ grand_total: '', deposit_amt: '', final_amt: '' }, { gt: 56450, tax: 2688, pay: null });
  check('D6 訂單總額空白不算未稅記法', d6.fields.grand_total === 56450, J(d6));
}

// ── P 推給廠務 ──
{
  const quote = { quoteNo: '20260907-01', quoteType: 'bottle', clientName: '日富一日 NichiFuji', grandTotal: 262068, taxAmount: 12479, handler: 'Molly', remark: '',
    items: [{ itemType: 'bottle', name: '蘋果威士忌調酒', volume: 500, qty: 250, lot: 'Lot 1' }, { itemType: 'docopts', flavorList: JSON.stringify({ taxDisplay: 'excl' }) }] };
  const p1 = ctx.fxBuildOrderPayload_(quote, { grand_total: 249589, deposit_amt: 139088, final_amt: 110501, deposit_date: '2026-09-11', final_date: '2026-10-23' }, {});
  check('P1 未稅記法：訂金／尾款照原數字送（139088／110501）、總額送未稅 249589、已結清', p1.depositAmount === 139088 && p1.finalAmount === 110501 && p1.total === 249589 && p1.balance === 110501 && p1.depositStatus === '已結清', J({ d: p1.depositAmount, f: p1.finalAmount, t: p1.total, b: p1.balance, s: p1.depositStatus }));
  const p2 = ctx.fxBuildOrderPayload_(quote, { grand_total: 262068, deposit_amt: 146042, final_amt: 116026, deposit_date: '2026-09-11', final_date: '' }, {});
  check('P2 含稅記法照舊換算成未稅（139088／110501，加起來＝未稅總計）', p2.depositAmount === 139088 && p2.finalAmount === 110501 && p2.depositAmount + p2.finalAmount === 249589, J({ d: p2.depositAmount, f: p2.finalAmount }));
}

results.forEach(r => console.log(r[0], r[1], r[2] ? '  ← ' + r[2] : ''));
const fails = results.filter(r => r[0] === 'FAIL').length;
console.log(`\n${results.length - fails}/${results.length} PASS${fails ? ' — ' + fails + ' FAIL' : ''}`);
process.exit(fails ? 1 : 0);
