/* 2026-12-07 轉廠務訂單四個錯（gas/v5_factory.gs，node vm）
   L) Lot「36-2」不能被截成 36；L 也要讀批次標籤（taglabel）
   D) 報價單沒填預計出貨日 → 用實際出貨日
   F) 訂單追蹤沒填訂金／尾款 → 尾款＝總額
   T) 公版酒客製標（ownlabel）→ 代工訂單(全客製/換前標)、客戶名加「換前標-」
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/gas/v5_factory.gs', 'utf8');
const ctx = { console, JSON, Math, Date, String, Number, Object, Array, isNaN, parseInt, parseFloat, RegExp };
vm.createContext(ctx); vm.runInContext(src, ctx);
ctx.fxCreatorName_ = () => 'Molly';
const results = []; const check = (n, c, info) => results.push([c ? 'PASS' : 'FAIL', n, c ? '' : (info || '')]);
const J = v => JSON.stringify(v);
const it = (o) => Object.assign({ itemType: 'bottle', name: '老鷹教父', volume: '500', qty: 1, lot: '' }, o);

// L
check('L1 Lot 36-2', ctx.fxLotOf_('Lot 36-2') === '36-2');
check('L2 lot2／Lot13／Lot 1／18', ctx.fxLotOf_('lot2') === '2' && ctx.fxLotOf_('Lot13') === '13' && ctx.fxLotOf_('Lot 1') === '1' && ctx.fxLotOf_('18') === '18');
check('L3 Lot 2(調整風味後重新出貨)／Lot 1/公版採購', ctx.fxLotOf_('Lot 2(調整風味後重新出貨)') === '2' && ctx.fxLotOf_('Lot 1/公版採購') === '1');
check('L4 非批號文字回空', ctx.fxLotOf_('2026-11 寄售月結') === '' && ctx.fxLotOf_('A版・含稅') === '' && ctx.fxLotOf_('兩款客製酒代工報價') === '' && ctx.fxLotOf_('') === '');
const qHaoye = { quoteNo: '20261204-01', quoteType: 'bottle', clientName: '好野吧', grandTotal: 6299, taxAmount: 300, expectedShipDate: '2026-12-04',
  items: [it({ lot: '' }), { itemType: 'taglabel', name: '批次標籤', lot: 'Lot 36-2' }] };
const p1 = ctx.fxBuildOrderPayload_(qHaoye, { deposit_amt: 0, final_amt: 6299, ship_date_actual: '2026-12-04' }, [{ kind: 'client', qs_name: '好野吧', factory_name: 'OEM-好野吧' }]);
check('L5 好野吧 20261204-01：批次標籤 Lot 36-2 → 廠務 Lot 36-2', p1.lot === '36-2', p1.lot);
check('L6 品項批號優先於批次標籤', ctx.fxQuoteLot_({ items: [it({ lot: 'Lot 7' }), { itemType: 'taglabel', lot: 'Lot 9' }] }) === '7');
check('L7 都沒有 → 空', ctx.fxQuoteLot_({ items: [it({})] }) === '');

// D + F（Babyface 20261202-01）
const qBf = { quoteNo: '20261202-01', quoteType: 'bottle', clientName: 'Babyface', grandTotal: 2025, taxAmount: 96, expectedShipDate: '',
  items: [it({ name: '泰奶烏龍蘭姆酒' }), { itemType: 'taglabel', name: '批次標籤', lot: 'Lot 20' }] };
const p2 = ctx.fxBuildOrderPayload_(qBf, { deposit_amt: '', final_amt: '', ship_date_est: '', ship_date_actual: '2026-12-03' }, [{ kind: 'client', qs_name: 'Babyface', factory_name: 'OEM-Babyface' }]);
check('D1 Babyface：沒預計出貨日 → 用實際出貨日 12-03', p2.deliveryDate === '2026-12-03', p2.deliveryDate);
check('F1 Babyface：沒訂金沒尾款 → 尾款＝總額 2025', p2.finalAmount === 2025 && p2.balance === 2025 && p2.depositAmount === '', J([p2.depositAmount, p2.finalAmount, p2.balance]));
check('L8 Babyface：Lot 20', p2.lot === '20', p2.lot);
const p3 = ctx.fxBuildOrderPayload_(qBf, { deposit_amt: 1000, final_amt: '', ship_date_est: '2026-12-10' }, []);
check('F2 有訂金 → 尾款不亂填（維持舊行為）', p3.finalAmount === '' && p3.balance === 1025 && p3.deliveryDate === '2026-12-10', J([p3.finalAmount, p3.balance, p3.deliveryDate]));
const p3b = ctx.fxBuildOrderPayload_(Object.assign({}, qBf, { expectedShipDate: '2026-12-20' }), { ship_date_actual: '2026-12-03' }, []);
check('D2 報價單有預計出貨日 → 用報價單的', p3b.deliveryDate === '2026-12-20', p3b.deliveryDate);

// T
const qXiao = { quoteNo: '20261202-02', quoteType: 'ownlabel', clientName: '蕭羽仙小姐', grandTotal: 65200, taxAmount: 3105, expectedShipDate: '2027-01-27',
  items: [it({ name: '白桃翠玉莫奇朵(客製前標)', volume: '100', qty: 200 })] };
const p4 = ctx.fxBuildOrderPayload_(qXiao, { deposit_amt: 32600, final_amt: 32600 }, []);
check('T1 客製標 → 代工訂單(全客製/換前標)', p4.orderType === '代工訂單(全客製/換前標)', p4.orderType);
check('T2 客製標沒對照 → 客戶名加換前標-', p4.client === '換前標-蕭羽仙小姐', p4.client);
const p5 = ctx.fxBuildOrderPayload_(Object.assign({}, qXiao, { clientName: '聯發科技股份有限公司' }), null, [{ kind: 'client', qs_name: '聯發科技股份有限公司', factory_name: '換前標-聯發科_Carol' }]);
check('T3 有對照表 → 照對照表', p5.client === '換前標-聯發科_Carol', p5.client);
const p6 = ctx.fxBuildOrderPayload_(Object.assign({}, qXiao, { quoteType: 'ownbrand' }), null, []);
check('T4 公版買斷（ownbrand）照舊：自有酒款出貨訂單、不加前綴', p6.orderType === '自有酒款出貨訂單(有金流)' && p6.client === '蕭羽仙小姐', J([p6.orderType, p6.client]));
const p7 = ctx.fxBuildOrderPayload_(Object.assign({}, qXiao, { clientName: '換前標-已經有' }), null, []);
check('T5 已有前綴不重複加', p7.client === '換前標-已經有', p7.client);
const p8 = ctx.fxBuildOrderPayload_(Object.assign({}, qXiao, { quoteType: 'bottle', clientName: '好野吧' }), null, []);
check('T6 瓶裝代工照舊：不加前綴', p8.client === '好野吧' && p8.orderType === '代工訂單(全客製/換前標)', J([p8.client, p8.orderType]));

const fail = results.filter(r => r[0] === 'FAIL');
results.forEach(r => console.log(r.join(' ')));
console.log(`\n${results.length - fail.length}/${results.length} passed`);
process.exit(fail.length ? 1 : 0);
