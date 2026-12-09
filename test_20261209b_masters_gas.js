/* 2026-12-09 階段 1b：報價系統從廠務主檔同步（gas/v9_masters.gs）— 用假資料測 mastersPlan_／mastersApply_ */
const fs = require('fs'), vm = require('vm'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const ctx = { console };
vm.createContext(ctx);
vm.runInContext("function custKey_(n){return String(n==null?'':n).replace(/[\\s　]+/g,'').toLowerCase();}", ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'gas/v9_masters.gs'), 'utf8'), ctx);
const T = (rows, key) => { const r = rows.map((o, i) => ({ rn: i + 2, o })); const by = {}; r.forEach(x => by[x.o[key]] = x); return { rows: r, byKey: by }; };
const m = {
  customers: [
    { customer_id: 'CU-a', name: 'KKBar', customer_type: '代工', invoice_title: '享天地有限公司', tax_id: '90495806', contact: '小六', phone: '0927315077', email: '', address: '', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '', legacy_price: false, qs_company_id: '', active: true },
    { customer_id: 'CU-b', name: '島羽 Wing Islands', customer_type: '寄售', invoice_title: '', tax_id: '', contact: 'Fay', phone: '', email: '', address: 'A', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '', legacy_price: true, qs_company_id: '', active: true },
    { customer_id: 'CU-c', name: '72 LANE', customer_type: '代工', invoice_title: '福祿順有限公司', tax_id: '', contact: '薛', phone: '02', email: '', address: '', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '訂金50%', legacy_price: false, qs_company_id: '72lane', active: true },
    { customer_id: 'CU-n1', name: '紅骨頭', customer_type: '代工', invoice_title: '', tax_id: '', contact: '', phone: '', email: '', address: '', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '', legacy_price: false, qs_company_id: '', active: true },
    { customer_id: 'CU-off', name: '停用客', active: false },
    { customer_id: 'CU-d', name: '有趣市集', customer_type: '買斷', active: true, legacy_price: false },
  ],
  consignSettings: [{ customer_id: 'CU-b', discount: 0.7, settle_day: '30', bill_day: '30', active: true }],
  families: [
    { family_id: 'PUB01', owner_customer_id: null, internal_name: '蜜香紅茶荔枝琴酒V2', public_name: '蜜香紅茶荔枝琴酒', active: true },
    { family_id: 'L7201', owner_customer_id: 'CU-c', internal_name: '七薰茉莉香片琴酒', public_name: '七薰茉莉香片琴酒', active: true },
    { family_id: 'L7203', owner_customer_id: 'CU-c', internal_name: '桂花烏龍威士忌', public_name: '桂花烏龍威士忌', active: true },
    { family_id: 'KK01', owner_customer_id: 'CU-a', internal_name: 'Taiwan Vibes 2.0', public_name: 'Taiwan Vibes 2.0', active: true },
    { family_id: 'FB01', owner_customer_id: 'CU-a', internal_name: '沒價錢', public_name: '沒價錢', active: true },
  ],
  products: [
    { product_id: 'PUB01-100', family_id: 'PUB01', volume_ml: 100, abv: 0.08, cost: 45.9, list_price: 250, legacy_price: 200, bottle_type: '山形瓶', qs_sku_id: '蜜香紅茶荔枝琴酒|100ml', active: true },
    { product_id: 'PUB01-500', family_id: 'PUB01', volume_ml: 500, abv: 0.08, cost: 140, list_price: 1000, legacy_price: 850, bottle_type: '雷神瓶', qs_sku_id: '蜜香紅茶荔枝琴酒|500ml', active: true },
    { product_id: 'PUB01-1000', family_id: 'PUB01', volume_ml: 1000, abv: 0.08, cost: 190, list_price: 1800, legacy_price: null, bottle_type: '1000ml黑色塑料瓶', qs_sku_id: '', active: true },
    { product_id: 'L7201-500', family_id: 'L7201', volume_ml: 500, list_price: 380, moq: '100', label_fee: null, tier_json: '', lead_time: '', qs_sku_id: '72lane-jsm gin500', active: true },
    { product_id: 'L7203-1000', family_id: 'L7203', volume_ml: 1000, list_price: 345, moq: '', qs_sku_id: '72lane-gwol wsk1000', active: true },
    { product_id: 'KK01-40000', family_id: 'KK01', volume_ml: 40000, unit: '桶', list_price: 16000, moq: '', qs_sku_id: '', active: true },
    { product_id: 'FB01-2000', family_id: 'FB01', volume_ml: 2000, list_price: null, qs_sku_id: '', active: true },
  ],
  aliases: [{ kind: 'customer', alias: '享天地有限公司', customer_id: 'CU-a' }, { kind: 'customer', alias: '經銷商－島羽', customer_id: 'CU-b' }, { kind: 'customer', alias: '福祿順有限公司', customer_id: 'CU-c' }, { kind: 'product', alias: 'x', family_id: 'PUB01' }],
};
const cur = {
  customers: T([
    { customer_id: 'CU-a', name: '享天地有限公司', contact: '小六', phone: '927315077', email: '', tax_id: '90495806', invoice_title: '享天地有限公司', address: '', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '', tags: 'x', note: 'n', active: 'Y' },
    { customer_id: 'CU-b', name: '島羽Wing Islands', contact: 'Fay', phone: '', email: '', tax_id: '', invoice_title: '', address: 'A', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '', active: 'Y' },
    { customer_id: 'CU-c', name: '72 LANE', contact: '薛', phone: '02', email: '', tax_id: '', invoice_title: '福祿順有限公司', address: '', ship_contact: '', ship_phone: '', ship_address: '', pay_habit: '訂金50%', active: 'Y' },
    { customer_id: 'CU-old', name: '福祿順有限公司', active: 'Y' },
    { customer_id: 'CU-gone', name: '不知道是誰', active: 'Y' },
    { customer_id: 'CU-already-off', name: '舊', active: 'N' },
  ], 'customer_id'),
  ownbrand: T([
    { sku_id: '蜜香紅茶荔枝琴酒|100ml', name: '蜜香紅茶荔枝琴酒', abv: '0.08', volume: '100ml', list_price: '250', cost: '45.86329703', bottle_type: '山形瓶', active: 'Y' },
    { sku_id: '蜜香紅茶荔枝琴酒|500ml', name: '蜜香紅茶荔枝琴酒', abv: '0.08', volume: '500ml', list_price: '850', cost: '140', bottle_type: '雷神瓶', active: 'Y' },
  ], 'sku_id'),
  legacy: T([{ sku_id: '蜜香紅茶荔枝琴酒|100ml', legacy_price: '200' }, { sku_id: '蜜香紅茶荔枝琴酒|500ml', legacy_price: '800' }], 'sku_id'),
  products: T([
    { product_id: '72lane-jsm gin500', company_id: '72lane', name: '七薰茉莉香片琴酒 (伏特加瓶)', spec: '500', unit_price: '380', label_fee: '', moq: '', lead_time: '', tier_json: '', active: 'Y' },
    { product_id: '72lane-gwol wsk1000', company_id: '72lane', name: '桂花威士忌', spec: '1000', unit_price: '345', label_fee: '', moq: '100', lead_time: '', tier_json: '', active: 'Y' },
  ], 'product_id'),
  companies: T([{ company_id: '72lane', name: '福祿順有限公司' }], 'company_id'),
  consign: T([
    { customer_id: '4', name: '島羽Wing Islands', default_discount: '0.75', billing_day: '30', active: 'Y', price_basis: '' },
    { customer_id: '3', name: '有趣市集', default_discount: '0.75', billing_day: '30', active: 'Y', price_basis: '' },
    { customer_id: '9', name: '沒對到', default_discount: '0.75', active: 'Y' },
  ], 'customer_id'),
};
const P = ctx.mastersPlan_(m, cur, '2026-12-09T18:00:00+08:00');
const byId = (arr, id) => arr.find(x => x.id === id);
// 客戶
ok(JSON.stringify(byId(P.customers.upd, 'CU-a').ch.name) === JSON.stringify(['享天地有限公司', 'KKBar']), '客戶改名');
ok(byId(P.customers.upd, 'CU-a').ch.phone && byId(P.customers.upd, 'CU-a').ch.phone[1] === '0927315077', '電話以廠務為準');
ok(!('tags' in byId(P.customers.upd, 'CU-a').ch) && !('note' in byId(P.customers.upd, 'CU-a').ch), 'tags／note 不動');
ok(!byId(P.customers.upd, 'CU-c'), '72 LANE 沒變就不寫');
ok(P.customers.add.length === 2 && P.customers.add.some(o => o.customer_id === 'CU-n1') && P.customers.add.some(o => o.customer_id === 'CU-d'), '廠務新客戶新增（停用的不加）');
ok(P.customers.off.length === 2 && byId(P.customers.off, 'CU-old').to === 'CU-c' && byId(P.customers.off, 'CU-gone').to === '', '廠務沒有的客戶停用、能對到的記下去向');
ok(!byId(P.customers.off, 'CU-already-off'), '本來就停用的不重寫');
// 舊寫法
const al = P.aliases.map(a => a[0] + '>' + a[1]);
ok(al.includes('享天地有限公司>CU-a') && al.includes('經銷商－島羽>CU-b'), '廠務寫法對照帶過來');
ok(al.includes('福祿順有限公司>CU-c'), '合併掉的報價系統客戶名稱也記成舊寫法');
ok(ctx.msSame_('0927', '927') === false && ctx.msSame_('250', 250) === true && ctx.msSame_('0.7', 0.7) === true && ctx.msSame_('', null) === true, '比對：開頭 0 不同、數字字串相同');
ok(!al.some(a => a.startsWith('x>')), '酒款對照不進客戶舊寫法');
// 公版酒
ok(!byId(P.ownbrand.upd, '蜜香紅茶荔枝琴酒|100ml'), '成本小數差不到 0.05 不改');
ok(byId(P.ownbrand.upd, '蜜香紅茶荔枝琴酒|500ml').ch.list_price[1] === 1000, '牌價以廠務為準');
ok(P.ownbrand.add.length === 1 && P.ownbrand.add[0].sku_id === '蜜香紅茶荔枝琴酒|1000ml' && P.ownbrand.add[0].name === '蜜香紅茶荔枝琴酒', '新容量用內部名稱去掉 V2 當 sku');
ok(byId(P.legacy.upd, '蜜香紅茶荔枝琴酒|500ml').ch.legacy_price[1] === 850 && !byId(P.legacy.upd, '蜜香紅茶荔枝琴酒|100ml'), '舊價只改不同的');
ok(P.legacy.add.length === 0, '廠務沒有舊價不新增');
// 代工價目
const pj = byId(P.products.upd, '72lane-jsm gin500');
ok(pj && pj.ch.moq[1] === '100' && !pj.ch.name, '名稱是「對外名稱＋括號」就保留原名稱');
const pg = byId(P.products.upd, '72lane-gwol wsk1000');
ok(pg && pg.ch.name[1] === '桂花烏龍威士忌' && pg.ch.moq[1] === '', '名稱不同就換成廠務對外名稱');
ok(P.products.add.length === 1 && P.products.add[0].product_id === 'KK01-40000' && P.products.add[0].company_id === 'CU-a' && P.products.add[0].unit === '桶' && P.products.add[0].unit_price === 16000, '廠務新品項（有單價）新增');
ok(!P.products.add.some(p => p.product_id === 'FB01-2000'), '沒單價的品項不加');
ok(P.companies.add.length === 1 && P.companies.add[0].company_id === 'CU-a' && P.companies.add[0].name === '享天地有限公司' && P.companies.add[0].brand === 'KKBar', '新報價公司');
ok(P.warnings.length === 1 && P.companies.add[0].default_tax_mode === 'inc', '新公司預設含稅');
// 寄售
const c4 = byId(P.consign.upd, '4');
ok(c4 && c4.ch.default_discount[1] === 0.7 && c4.ch.price_basis[1] === 'old' && !c4.ch.billing_day, '寄售折扣、舊價以廠務為準（用舊寫法對到）');
ok(byId(P.consign.upd, '3').ch.active[1] === 'N', '廠務沒有寄售設定的 → 停用');
ok(P.consign.unmatched.length === 1 && P.consign.unmatched[0] === '沒對到', '對不到的列出來、不動');
// apply：用假試算表看寫到哪裡
const writes = [], appends = {};
const fakeSheet = (name) => ({
  getRange: (r, c, nr, nc) => ({ setValue: v => writes.push([name, r, c, v]), setValues: v => writes.push([name, r, c, v]), setNumberFormat: () => {}, clearContent: () => writes.push([name, 'clear']) }),
  getLastRow: () => 3, getMaxRows: () => 100,
});
Object.assign(ctx, {
  v2Sheet_: (name) => fakeSheet(name),
  v2Append_: (name, headers, rows) => { appends[name] = (appends[name] || []).concat(rows); },
  SHEET_CUSTOMERS: 'customers', CUSTOMERS_HEADERS: ['customer_id', 'name', 'contact', 'phone', 'email', 'tax_id', 'invoice_title', 'address', 'ship_contact', 'ship_phone', 'ship_address', 'pay_habit', 'tags', 'note', 'active', 'created_at', 'updated_at'],
  SHEET_OWNBRAND_PRODUCTS: 'ownbrand_products', OWNBRAND_PRODUCTS_HEADERS: ['sku_id', 'name', 'abv', 'volume', 'list_price', 'cost', 'bottle_type', 'active', 'synced_at'],
  SHEET_LEGACY_PRICES: 'legacy_prices', LEGACY_PRICE_HEADERS: ['sku_id', 'legacy_price', 'note', 'created_at'],
  SHEET_PRODUCTS: 'products', PRODUCTS_HEADERS: ['product_id', 'company_id', 'name', 'spec', 'unit', 'unit_price', 'tier_json', 'label_fee', 'logo_fee', 'note', 'active', 'bottle_cap', 'moq', 'lead_time'],
  SHEET_COMPANIES: 'companies', COMPANIES_HEADERS: ['company_id', 'name', 'tax_id', 'address', 'brand', 'contact', 'phone', 'default_tax_mode', 'default_pay_terms', 'note', 'active', 'ship_contact', 'ship_phone', 'ship_address', 'recipe_sheet_id', 'recipe_tab', 'recipe_col_map'],
  SHEET_CONSIGN_CUSTOMERS: 'consign_customers', CONSIGN_CUSTOMERS_HEADERS: ['customer_id', 'company_id', 'name', 'default_discount', 'billing_day', 'contact', 'phone', 'ship_address', 'active', 'note', 'deposit_required', 'price_basis'],
});
ctx.mastersApply_(P, '2026-12-09T18:00:00+08:00');
const w = (n, r, c) => writes.find(x => x[0] === n && x[1] === r && x[2] === c);
ok(w('customers', 2, 2) && w('customers', 2, 2)[3] === 'KKBar', '寫客戶名稱到第 2 欄');
ok(w('customers', 5, 15) && w('customers', 5, 15)[3] === 'N', '停用寫到 active 欄');
ok(w('products', 3, 3) && w('products', 3, 3)[3] === '桂花烏龍威士忌', '寫品名');
ok(w('consign_customers', 2, 4)[3] === 0.7 && w('consign_customers', 2, 12)[3] === 'old', '寫寄售折扣／舊價');
ok(appends.products && appends.products[0][0] === 'KK01-40000' && appends.products[0].length === 14, '新品項整列 14 欄');
ok(appends.companies && appends.companies[0][4] === 'KKBar', '新公司 brand 欄');
ok(writes.some(x => x[0] === 'customer_aliases' && Array.isArray(x[3]) && x[3].length === P.aliases.length), '舊寫法整份重寫');
console.log(`test_20261209b_masters_gas: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
