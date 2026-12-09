/**
 * ===================================================================
 * v9 階段 1b（2026-12-09 Molly）：客戶／公版酒／代工價目改由廠務主檔供應
 *
 * 資料只留一份：廠務 Supabase 的主檔（廠務系統「客戶與價目」頁修改）。
 * 報價系統這邊的 customers／ownbrand_products／legacy_prices／products／companies／consign_customers
 * 分頁變成「廠務主檔的副本」：每小時跟著 runFactorySync 從廠務讀一次（extGetMasters，經舊 /exec 轉接），
 * 主檔沒變（stamp 相同）就不寫。報價系統這邊不能再改這些欄位（客戶管理頁只能看）。
 *
 * 以廠務為準的欄位（其餘欄位是報價系統自己的，不動）：
 *  - customers：name contact phone email tax_id invoice_title address ship_contact ship_phone ship_address pay_habit active
 *      （tags、note 留報價系統自己的）。廠務沒有的客戶 → active=N（已在廠務合併）。
 *      客戶的舊寫法（廠務 name_alias）寫進 customer_aliases 分頁，客戶管理頁用它把舊單歸到同一個客戶。
 *  - ownbrand_products（公版酒）：abv volume list_price cost bottle_type active；sku_id／name 不動（舊單、寄售帳靠它對）。
 *  - legacy_prices：legacy_price（廠務有值才寫）。
 *  - products（代工價目，以 product_id＝廠務 qs_sku_id 對）：unit_price label_fee moq lead_time tier_json active；
 *      name：廠務對外名稱；報價系統原名稱是「對外名稱＋括號說明」（例：(伏特加瓶)）就保留原名稱。
 *      廠務新增、有單價的品項 → 新增一列（product_id＝廠務品項編號，company_id＝qs_company_id，沒有就用客戶編號）。
 *  - companies：只在代工客戶第一次有價目時新增一列；既有公司資料不動。
 *  - consign_customers：default_discount billing_day active price_basis（以名稱／舊寫法對到廠務客戶）。
 * ===================================================================
 */
var SHEET_CUSTOMER_ALIASES = 'customer_aliases';
var CUSTOMER_ALIASES_HEADERS = ['alias', 'customer_id', 'note', 'synced_at'];
var MASTERS_STAMP_PROP_ = 'FACTORY_MASTERS_STAMP';
// 新增報價公司時的含稅／未稅預設（Molly 12/9：日富一日未稅、KKBar 含稅；其他預設含稅）。建好之後這欄由報價系統自己管，同步不會再動
var MS_NEW_COMPANY_TAX_ = { 'CU-a67cf803': 'exc' };

function msCell_(v) { return (v === null || v === undefined) ? '' : v; }
function msNumStr_(v) { if (v === null || v === undefined || v === '') return ''; var n = Number(v); return isNaN(n) ? String(v) : n; }
function msSame_(a, b) {
  var x = (a === null || a === undefined) ? '' : a, y = (b === null || b === undefined) ? '' : b;
  if (x === '' && y === '') return true;
  var numLike = function (v) { return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(String(v).trim()); };   // 0 開頭的電話／統編不算數字（開頭 0 不能被當成一樣）
  if (typeof x === 'number' || typeof y === 'number' || (numLike(x) && numLike(y))) { if (numLike(x) && numLike(y)) return Number(x) === Number(y); }
  return String(x).trim() === String(y).trim();
}
function msYN_(b) { return b ? 'Y' : 'N'; }
function msStripVer_(s) { return String(s || '').replace(/\s*V\d+$/i, '').trim(); }

// 讀整個分頁成 {rows:[{rn, o}], byKey}
function msRead_(name, headers, keyCol) {
  var rows = v2ReadAll_(name, headers).map(function (o, i) { return { rn: i + 2, o: o }; })
    .filter(function (r) { return String(r.o[keyCol] || '') !== ''; });
  var byKey = {};
  rows.forEach(function (r) { byKey[String(r.o[keyCol])] = r; });
  return { rows: rows, byKey: byKey };
}

// 純計算：拿廠務主檔＋報價系統現況，算出要改哪些格（不寫）。測試可直接呼叫。
function mastersPlan_(m, cur, nowStr) {
  var plan = { customers: { upd: [], add: [], off: [] }, aliases: [], ownbrand: { upd: [], add: [] }, legacy: { upd: [], add: [] },
    products: { upd: [], add: [] }, companies: { add: [] }, consign: { upd: [], unmatched: [] }, warnings: [] };
  var custById = {}, nameToCid = {};
  (m.customers || []).forEach(function (c) { custById[c.customer_id] = c; nameToCid[custKey_(c.name)] = c.customer_id; });
  (m.aliases || []).forEach(function (a) { if (a.kind === 'customer' && a.customer_id && !nameToCid[custKey_(a.alias)]) nameToCid[custKey_(a.alias)] = a.customer_id; });
  var famById = {}; (m.families || []).forEach(function (f) { famById[f.family_id] = f; });
  var csById = {}; (m.consignSettings || []).forEach(function (s) { csById[s.customer_id] = s; });

  // ── 1. customers ──
  var CF = { name: 'name', contact: 'contact', phone: 'phone', email: 'email', tax_id: 'tax_id', invoice_title: 'invoice_title', address: 'address',
    ship_contact: 'ship_contact', ship_phone: 'ship_phone', ship_address: 'ship_address', pay_habit: 'pay_habit' };
  var seen = {};
  cur.customers.rows.forEach(function (r) {
    var id = String(r.o.customer_id), f = custById[id];
    if (!f) {
      if (String(r.o.active).toUpperCase() !== 'N') plan.customers.off.push({ rn: r.rn, id: id, name: r.o.name, to: nameToCid[custKey_(r.o.name)] || '' });
      return;
    }
    seen[id] = 1;
    var ch = {};
    Object.keys(CF).forEach(function (k) { if (!msSame_(r.o[k], f[CF[k]])) ch[k] = [r.o[k], msCell_(f[CF[k]])]; });
    if (String(r.o.active).toUpperCase() !== msYN_(f.active)) ch.active = [r.o.active, msYN_(f.active)];
    if (Object.keys(ch).length) plan.customers.upd.push({ rn: r.rn, id: id, ch: ch });
  });
  (m.customers || []).forEach(function (f) {
    if (seen[f.customer_id] || !f.active) return;
    var o = { customer_id: f.customer_id, active: 'Y', created_at: nowStr, updated_at: nowStr, tags: f.customer_type || '', note: '' };
    Object.keys(CF).forEach(function (k) { o[k] = msCell_(f[CF[k]]); });
    plan.customers.add.push(o);
  });
  // 舊寫法：廠務 name_alias（客戶）＋報價系統裡被合併掉的客戶名稱
  var al = {};
  (m.aliases || []).forEach(function (a) { if (a.kind === 'customer' && a.customer_id && custById[a.customer_id]) al[custKey_(a.alias)] = [a.alias, a.customer_id, '廠務寫法對照']; });
  plan.customers.off.forEach(function (x) { if (x.to && !al[custKey_(x.name)]) al[custKey_(x.name)] = [x.name, x.to, '報價系統舊客戶（已在廠務合併）']; });
  plan.aliases = Object.keys(al).map(function (k) { return al[k]; })
    .filter(function (a) { return custKey_(a[0]) !== custKey_((custById[a[1]] || {}).name); })
    .sort(function (a, b) { return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : (a[0] < b[0] ? -1 : 1); });

  // ── 2. 公版酒（owner 空白）＋舊價 ──
  var pubProds = (m.products || []).filter(function (p) { var f = famById[p.family_id]; return f && !f.owner_customer_id; });
  pubProds.forEach(function (p) {
    var f = famById[p.family_id];
    var sku = p.qs_sku_id || (msStripVer_(f.internal_name) + '|' + p.volume_ml + 'ml');
    var want = { abv: msNumStr_(p.abv), volume: p.volume_ml + 'ml', list_price: msNumStr_(p.list_price), cost: msNumStr_(p.cost), bottle_type: msCell_(p.bottle_type), active: msYN_(p.active && f.active) };
    var r = cur.ownbrand.byKey[sku];
    if (r) {
      var ch = {};
      Object.keys(want).forEach(function (k) {
        if (k === 'cost' && want.cost !== '' && r.o.cost !== '' && Math.abs(Number(want.cost) - Number(r.o.cost)) < 0.05) return;
        if (!msSame_(r.o[k], want[k])) ch[k] = [r.o[k], want[k]];
      });
      if (Object.keys(ch).length) plan.ownbrand.upd.push({ rn: r.rn, id: sku, ch: ch });
    } else if (p.active) {
      plan.ownbrand.add.push({ sku_id: sku, name: sku.split('|')[0], abv: want.abv, volume: want.volume, list_price: want.list_price, cost: want.cost, bottle_type: want.bottle_type, active: want.active, synced_at: nowStr });
    }
    if (p.legacy_price !== null && p.legacy_price !== undefined && p.legacy_price !== '') {
      var lr = cur.legacy.byKey[sku];
      if (lr) { if (!msSame_(lr.o.legacy_price, p.legacy_price)) plan.legacy.upd.push({ rn: lr.rn, id: sku, ch: { legacy_price: [lr.o.legacy_price, msNumStr_(p.legacy_price)] } }); }
      else plan.legacy.add.push({ sku_id: sku, legacy_price: msNumStr_(p.legacy_price), note: '廠務主檔', created_at: nowStr });
    }
  });

  // ── 3. 代工價目 ──
  var compIds = {}; cur.companies.rows.forEach(function (r) { compIds[String(r.o.company_id)] = r; });
  var newComp = {};
  (m.products || []).forEach(function (p) {
    var f = famById[p.family_id]; if (!f || !f.owner_customer_id) return;
    var c = custById[f.owner_customer_id]; if (!c) return;
    var pubName = String(f.public_name || '').trim();
    var want = { unit_price: msNumStr_(p.list_price), label_fee: msNumStr_(p.label_fee), moq: msCell_(p.moq), lead_time: msCell_(p.lead_time), tier_json: msCell_(p.tier_json), active: msYN_(p.active && f.active) };
    var r = p.qs_sku_id ? cur.products.byKey[p.qs_sku_id] : cur.products.byKey[p.product_id];
    if (r) {
      var ch = {};
      Object.keys(want).forEach(function (k) { if (!msSame_(r.o[k], want[k])) ch[k] = [r.o[k], want[k]]; });
      var nm = String(r.o.name || '').trim();
      if (pubName && nm !== pubName && !(nm.indexOf(pubName) === 0 && /^\s*[（(]/.test(nm.slice(pubName.length)))) ch.name = [nm, pubName];
      if (Object.keys(ch).length) plan.products.upd.push({ rn: r.rn, id: String(r.o.product_id), ch: ch });
      return;
    }
    if (p.list_price === null || p.list_price === undefined || p.list_price === '' || !p.active || !f.active) return;
    var compId = c.qs_company_id || c.customer_id;
    if (!compIds[compId] && !newComp[compId]) {
      newComp[compId] = { company_id: compId, name: c.invoice_title || c.name, tax_id: msCell_(c.tax_id), address: msCell_(c.address), brand: c.name, contact: msCell_(c.contact),
        phone: msCell_(c.phone), default_tax_mode: MS_NEW_COMPANY_TAX_[c.customer_id] || 'inc', default_pay_terms: msCell_(c.pay_habit), note: '廠務主檔新增（' + nowStr.slice(0, 10) + '）', active: 'Y',
        ship_contact: msCell_(c.ship_contact), ship_phone: msCell_(c.ship_phone), ship_address: msCell_(c.ship_address), recipe_sheet_id: '', recipe_tab: '', recipe_col_map: '' };
      plan.warnings.push('新增報價公司 ' + compId + '（' + c.name + '）：預設' + ((MS_NEW_COMPANY_TAX_[c.customer_id] || 'inc') === 'exc' ? '未稅' : '含稅'));
    }
    plan.products.add.push({ product_id: p.product_id, company_id: compId, name: pubName || msStripVer_(f.internal_name), spec: String(p.volume_ml), unit: p.unit || '瓶',
      unit_price: want.unit_price, tier_json: want.tier_json, label_fee: want.label_fee, logo_fee: '', note: msCell_(p.note), active: 'Y',
      bottle_cap: msCell_(p.spec_label || p.bottle_type), moq: want.moq, lead_time: want.lead_time });
  });
  plan.companies.add = Object.keys(newComp).map(function (k) { return newComp[k]; });

  // ── 4. 寄售客戶 ──
  cur.consign.rows.forEach(function (r) {
    var cid = nameToCid[custKey_(r.o.name)];
    var c = cid && custById[cid];
    if (!c) { plan.consign.unmatched.push(String(r.o.name)); return; }
    var s = csById[cid];
    var want = s ? { default_discount: msNumStr_(s.discount), billing_day: msCell_(s.bill_day), active: msYN_(s.active && c.active), price_basis: c.legacy_price ? 'old' : '' }
      : { active: 'N' };
    var ch = {};
    Object.keys(want).forEach(function (k) { if (!msSame_(r.o[k], want[k])) ch[k] = [r.o[k], want[k]]; });
    if (Object.keys(ch).length) plan.consign.upd.push({ rn: r.rn, id: String(r.o.customer_id), name: r.o.name, cid: cid, ch: ch });
  });
  return plan;
}

function mastersPlanSummary_(plan) {
  var n = function (o) { return (o.upd ? o.upd.length : 0) + (o.add ? o.add.length : 0) + (o.off ? o.off.length : 0); };
  return { customers: n(plan.customers), aliases: plan.aliases.length, ownbrand: n(plan.ownbrand), legacy: n(plan.legacy),
    products: n(plan.products), companies: plan.companies.add.length, consign: plan.consign.upd.length };
}

function mastersApply_(plan, nowStr) {
  var setRow = function (name, headers, rn, ch, extra) {
    var sh = v2Sheet_(name, headers);
    Object.keys(ch).forEach(function (k) { var i = headers.indexOf(k); if (i >= 0) sh.getRange(rn, i + 1).setValue(ch[k][1]); });
    Object.keys(extra || {}).forEach(function (k) { var i = headers.indexOf(k); if (i >= 0) sh.getRange(rn, i + 1).setValue(extra[k]); });
  };
  var addRows = function (name, headers, objs) {
    if (!objs.length) return;
    v2Append_(name, headers, objs.map(function (o) { return headers.map(function (h) { return msCell_(o[h]); }); }));
  };
  // 電話、統編要存純文字（開頭 0 不能被吃掉）
  var custSh = v2Sheet_(SHEET_CUSTOMERS, CUSTOMERS_HEADERS);
  ['phone', 'ship_phone', 'tax_id'].forEach(function (k) { custSh.getRange(2, CUSTOMERS_HEADERS.indexOf(k) + 1, Math.max(1, custSh.getMaxRows() - 1), 1).setNumberFormat('@'); });
  plan.customers.upd.forEach(function (u) { setRow(SHEET_CUSTOMERS, CUSTOMERS_HEADERS, u.rn, u.ch, { updated_at: nowStr }); });
  plan.customers.off.forEach(function (u) {
    setRow(SHEET_CUSTOMERS, CUSTOMERS_HEADERS, u.rn, { active: ['', 'N'] }, { updated_at: nowStr });
  });
  addRows(SHEET_CUSTOMERS, CUSTOMERS_HEADERS, plan.customers.add);
  // 舊寫法整份重寫
  var ash = v2Sheet_(SHEET_CUSTOMER_ALIASES, CUSTOMER_ALIASES_HEADERS);
  if (ash.getLastRow() > 1) ash.getRange(2, 1, ash.getLastRow() - 1, CUSTOMER_ALIASES_HEADERS.length).clearContent();
  if (plan.aliases.length) ash.getRange(2, 1, plan.aliases.length, 4).setValues(plan.aliases.map(function (a) { return [a[0], a[1], a[2], nowStr]; }));

  plan.ownbrand.upd.forEach(function (u) { setRow(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS, u.rn, u.ch, { synced_at: nowStr }); });
  addRows(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS, plan.ownbrand.add);
  plan.legacy.upd.forEach(function (u) { setRow(SHEET_LEGACY_PRICES, LEGACY_PRICE_HEADERS, u.rn, u.ch); });
  addRows(SHEET_LEGACY_PRICES, LEGACY_PRICE_HEADERS, plan.legacy.add);
  plan.products.upd.forEach(function (u) { setRow(SHEET_PRODUCTS, PRODUCTS_HEADERS, u.rn, u.ch); });
  addRows(SHEET_COMPANIES, COMPANIES_HEADERS, plan.companies.add);
  addRows(SHEET_PRODUCTS, PRODUCTS_HEADERS, plan.products.add);
  plan.consign.upd.forEach(function (u) { setRow(SHEET_CONSIGN_CUSTOMERS, CONSIGN_CUSTOMERS_HEADERS, u.rn, u.ch); });
}

function mastersCurrent_() {
  return {
    customers: msRead_(SHEET_CUSTOMERS, CUSTOMERS_HEADERS, 'customer_id'),
    ownbrand: msRead_(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS, 'sku_id'),
    legacy: msRead_(SHEET_LEGACY_PRICES, LEGACY_PRICE_HEADERS, 'sku_id'),
    products: msRead_(SHEET_PRODUCTS, PRODUCTS_HEADERS, 'product_id'),
    companies: msRead_(SHEET_COMPANIES, COMPANIES_HEADERS, 'company_id'),
    consign: msRead_(SHEET_CONSIGN_CUSTOMERS, CONSIGN_CUSTOMERS_HEADERS, 'customer_id')
  };
}

// opts：dryRun＝只算不寫（回傳每一格改前改後）；force＝主檔沒變也重跑
function syncFactoryMasters_(opts) {
  opts = opts || {};
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var m = fxCall_('extGetMasters', {});
  if (!m || !m.ok) return { ok: false, error: '讀取廠務主檔失敗：' + ((m && m.error) || '無回應') };
  if (!(m.customers && m.customers.length) || !(m.products && m.products.length)) return { ok: false, error: '廠務主檔是空的，不同步（保護現有資料）' };
  var props = PropertiesService.getScriptProperties();
  var last = String(props.getProperty(MASTERS_STAMP_PROP_) || '');
  if (!opts.dryRun && !opts.force && m.stamp && m.stamp === last) return { ok: true, skipped: true, stamp: m.stamp };
  var nowStr = tpeNow_();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var plan = mastersPlan_(m, mastersCurrent_(), nowStr);
    var sum = mastersPlanSummary_(plan);
    if (opts.dryRun) return { ok: true, dryRun: true, stamp: m.stamp, summary: sum, plan: plan };
    mastersApply_(plan, nowStr);
    props.setProperty(MASTERS_STAMP_PROP_, String(m.stamp || ''));
    try { cdCacheClear_(); } catch (e) {}
    logChange_('syncFactoryMasters', '', { stamp: m.stamp, summary: sum, warnings: plan.warnings, consignUnmatched: plan.consign.unmatched });
    return { ok: true, stamp: m.stamp, summary: sum, warnings: plan.warnings, consignUnmatched: plan.consign.unmatched };
  } finally { lock.releaseLock(); }
}
function handleSyncFactoryMasters_(params) {
  var p = params || {};
  return syncFactoryMasters_({ dryRun: p.dryRun === true || String(p.dryRun) === 'true', force: p.force === true || String(p.force) === 'true' });
}

// 客戶管理頁讀客戶：多帶舊寫法（把舊單歸到同一個客戶）
function handleGetCustomersWithAliases_(params) {
  var r = handleGetCustomers_(params);
  try {
    r.aliases = v2ReadAll_(SHEET_CUSTOMER_ALIASES, CUSTOMER_ALIASES_HEADERS).filter(function (a) { return a.alias && a.customer_id; })
      .map(function (a) { return { alias: String(a.alias), customer_id: String(a.customer_id) }; });
  } catch (e) { r.aliases = []; }
  r.readOnly = true;
  r.editUrl = 'https://mollylin-coding.github.io/recipe/';
  return r;
}

// 寄售客戶：折扣、請款日、啟用、舊價以廠務為準——對得到廠務客戶的就不收這四欄（其他欄位照存）
function handleSaveConsignCustomerQs_(params) {
  var c = (params && (params.customer || params)) || {};
  var owned = ['default_discount', 'billing_day', 'active', 'price_basis'];
  var dropped = [];
  if (c.customer_id) {
    var row = v2ReadAll_(SHEET_CONSIGN_CUSTOMERS, CONSIGN_CUSTOMERS_HEADERS).filter(function (r) { return String(r.customer_id) === String(c.customer_id); })[0];
    if (row) {
      var names = {};
      v2ReadAll_(SHEET_CUSTOMERS, CUSTOMERS_HEADERS).forEach(function (x) { names[custKey_(x.name)] = 1; });
      v2ReadAll_(SHEET_CUSTOMER_ALIASES, CUSTOMER_ALIASES_HEADERS).forEach(function (x) { names[custKey_(x.alias)] = 1; });
      if (names[custKey_(row.name)]) owned.forEach(function (k) { if (c[k] !== undefined && !msSame_(c[k], row[k])) dropped.push(k); delete c[k]; });
    }
  }
  var r = handleSaveConsignCustomer_({ customer: c });
  if (dropped.length) r.notice = '折扣、請款日、啟用、舊價以廠務「客戶與價目」為準，這次沒有改到：' + dropped.join('、');
  return r;
}

var MASTERS_READONLY_MSG_ = '客戶資料已改由廠務系統「客戶與價目」頁修改（報價系統這邊只能看），每小時自動同步過來。';
