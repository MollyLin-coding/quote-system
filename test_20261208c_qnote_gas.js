/* 2026-12-08 併入廠務 階段0：報價單備註帶到廠務訂單備註（gas/v5_factory.gs，node vm）
   N) 建單：報價單備註全文＋0 元說明列放進【報價單備註】段，不再截 200 字
   M) 更新：同仁自己寫的保留，只換【報價單備註】段；舊版「｜備註前200字」拿掉不重複
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/gas/v5_factory.gs', 'utf8');
const ctx = { console, JSON, Math, Date, String, Number, Object, Array, isNaN, parseInt, parseFloat, RegExp };
vm.createContext(ctx); vm.runInContext(src, ctx);
ctx.fxCreatorName_ = () => 'Molly';
const results = []; const check = (n, c, info) => results.push([c ? 'PASS' : 'FAIL', n, c ? '' : (info || '')]);
const B = '【報價單備註】', E = '【報價單備註結束】';
const map = [{ kind: 'client', qs_name: '蕭羽仙小姐', factory_name: '換前標-蕭羽仙小姐' }];
// 蕭羽仙 20261202-02（線上實際品項）
const qX = { quoteNo: '20261202-02', quoteType: 'ownlabel', clientName: '蕭羽仙小姐', grandTotal: 65200, taxAmount: 3105, remark: '客戶指定2027/1/27 中午12點左右到',
  items: [
    { itemType: 'bottle', name: '白桃翠玉莫奇朵(客製前標)', volume: '100', qty: 200, unitPrice: 163, subtotal: 32600 },
    { itemType: 'bottle', name: '青花椒烏梅蘭姆酒(客製前標)', volume: '100', qty: 200, unitPrice: 163, subtotal: 32600 },
    { itemType: 'extra', name: '預計2027/1/27 中午12點左右到', qty: 1, unitPrice: 0, subtotal: 0 },
    { itemType: 'extra', name: '酒標含基本四色印刷(特殊印刷費用另計)', qty: 1, unitPrice: 0, subtotal: 0 },
    { itemType: 'extra', name: '附南坡萬提袋+品飲小卡*200', qty: 1, unitPrice: 0, subtotal: 0 },
    { itemType: 'extra', name: '後標製作費', qty: 1, unitPrice: 500, subtotal: 500 },
    { itemType: 'freeship', name: '免運優惠', qty: 1, unitPrice: 0, subtotal: 0 },
    { itemType: 'docopts', name: '文件顯示設定', qty: 1, unitPrice: 0, subtotal: 0 }] };
const sec = ctx.fxQuoteNoteSection_(qX);
const want = B + '客戶指定2027/1/27 中午12點左右到；預計2027/1/27 中午12點左右到；酒標含基本四色印刷(特殊印刷費用另計)；附南坡萬提袋+品飲小卡*200' + E;
check('N1 備註＋三條 0 元說明列；有金額的列、免運、文件設定不帶', sec === want, sec);
const p = ctx.fxBuildOrderPayload_(qX, null, map);
check('N2 建單：開頭仍是「報價單 單號」（同步認單號用）', p.orderNote === '報價單 20261202-02｜' + want, p.orderNote);
check('N3 認單號照舊', ctx.fxPushedQuoteNoOf_({ orderCreator: 'X', orderNote: p.orderNote }) === '20261202-02');
const long = 'A'.repeat(260);
check('N4 不截 200 字', ctx.fxQuoteNoteSection_({ remark: long, items: [] }) === B + long + E);
check('N5 多行備註接成一行', ctx.fxQuoteNoteSection_({ remark: '第一行\n第二行\r\n\n第三行', items: [] }) === B + '第一行；第二行；第三行' + E);
check('N6 沒備註也沒 0 元列 → 沒這一段', ctx.fxQuoteNoteSection_({ remark: '', items: [{ itemType: 'extra', name: '運費', subtotal: 150 }] }) === '');
check('N7 廠務匯入的單（備註「由廠務訂單…」）不回送', ctx.fxQuoteNoteSection_({ remark: '由廠務訂單 261001-001 自動帶入（Kevin）；單價…', items: [] }) === '');
check('N7b 廠務匯入的單：第二行起同仁補的照帶（日光 20261021-01）', ctx.fxQuoteNoteSection_({ remark: '由廠務訂單 261021-001 自動帶入（Molly）；單價已補正為舊牌價 7 折\n寄售第一單', items: [] }) === B + '寄售第一單' + E);
check('N8 享天地：酒水20L*6', ctx.fxQuoteNoteSection_({ remark: '', items: [{ itemType: 'extra', name: '酒水20L*6', unitPrice: 0, subtotal: '' }] }) === B + '酒水20L*6' + E);
check('N9 同字重複只留一條', ctx.fxQuoteNoteSection_({ remark: '附提袋', items: [{ itemType: 'extra', name: '附提袋', subtotal: 0 }] }) === B + '附提袋' + E);

// M 更新
const cur = (note) => ({ orderNo: '261206-003', client: '換前標-蕭羽仙小姐', orderType: '代工訂單(全客製/換前標)', orderNote: note, items: [] });
const m1 = ctx.fxMergeUpdatePayload_(p, cur('報價單 20261202-02｜客戶指定2027/1/27 中午12點左右到'), qX).payload.orderNote;
check('M1 舊版建單的「｜備註」換成新段，不重複', m1 === '報價單 20261202-02｜' + want, m1);
const m2 = ctx.fxMergeUpdatePayload_(p, cur('報價單 20261202-02｜' + B + '舊的' + E + '｜小李：1/26 先備貨'), qX).payload.orderNote;
check('M2 同仁寫在後面的保留，只換段落', m2 === '報價單 20261202-02｜小李：1/26 先備貨｜' + want, m2);
const m3 = ctx.fxMergeUpdatePayload_(p, cur('同仁自己寫的'), qX).payload.orderNote;
check('M3 同仁建的單（沒報價單段）→ 接在後面', m3 === '同仁自己寫的｜' + want, m3);
const m4 = ctx.fxMergeUpdatePayload_(p, cur(''), qX).payload.orderNote;
check('M4 廠務備註空白 → 用報價單的', m4 === p.orderNote, m4);
const pNo = ctx.fxBuildOrderPayload_(Object.assign({}, qX, { remark: '', items: qX.items.filter(i => i.itemType === 'bottle') }), null, map);
const m5 = ctx.fxMergeUpdatePayload_(pNo, cur('報價單 20261202-02｜' + B + '舊的' + E), Object.assign({}, qX, { remark: '' })).payload.orderNote;
check('M5 報價單備註刪光 → 廠務那段也拿掉', m5 === '報價單 20261202-02', m5);
const m6 = ctx.fxMergeUpdatePayload_(p, cur('報價單 20261202-02｜' + want), qX).payload.orderNote;
check('M6 再推一次結果不變', m6 === '報價單 20261202-02｜' + want, m6);

results.forEach(r => console.log(r.join(' ')));
const f = results.filter(r => r[0] === 'FAIL').length;
console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
