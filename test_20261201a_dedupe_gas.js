/* 2026-12-01 報價系統複檢（重複單／金額不正確）—— 後端（gas/v5_factory.gs，node vm＋stub）
   R) replaceQuote：預覽不寫、訂單追蹤只補空白欄、廠務連結搬家＋replaced_from、[FX]/[VF] 出貨列、驗收單、發票、純報價轉正式單、舊單作廢、各種擋下
   S) 同步：廠務 AI 還是舊單 → 改認新單；提醒清單（不自動開單）
   P) 推單：廠務 AI 是被取代的舊單 → 用舊單號更新同一張（不另建）
   V) replaceVerifyForm：存新刪舊一次做完、寄售單號找不到舊 ID 改取代同單號最新那筆、報價單號不猜、刪舊失敗撤回
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/gas/v5_factory.gs', 'utf8');
const results = []; const check = (n, c) => results.push([c ? 'PASS' : 'FAIL', n]);
const OS_H = ['quote_no','status','deposit_amt','deposit_date','ship_date_est','ship_date_actual','invoice_no','invoice_date','final_amt','final_date','track_note','updated_at','grand_total','invoice_last5','invoice_detail','invoice_photos','final_date_est','closed_at','cust_lot'];
const SHIP_H = ['id','quote_no','seq','ship_date_est','ship_date_actual','amount','invoice_no','invoice_last5','note','created_at','updated_at'];
const INV_H = ['id','quote_no','seq','invoice_no','invoice_date','invoice_last5','invoice_detail','photos','note','created_at','updated_at'];
const MAIN_H = ['quoteNo', 'clientName', 'status', 'grandTotal', 'taxAmount', 'paymentDetail', 'updatedAt', 'createdBy', 'expectedShipDate'];
const ITEM_H = ['quoteNo', 'itemType', 'name', 'unitPrice', 'subtotal', 'deduction', 'flavorList'];
const VF_H = ['紀錄ID', '建立時間', '單號', 'Lot', '配送日期', '專案經理', '箱數', '品項明細JSON', '客戶'];
const LINK_H = ['quote_no', 'factory_order_no', 'factory_status', 'factory_lot', 'factory_ship_est', 'factory_ship_actual', 'factory_fin_json', 'fin_mismatch', 'ship_json', 'source', 'last_sync', 'note', 'created_at', 'updated_at', 'replaced_from'];
const colsOf = h => { const o = {}; h.forEach((k, i) => { o[k] = i + 1; }); return o; };
const KEY = 'k'.repeat(24);

function mkCtx(opts) {
  opts = opts || {};
  const props = Object.assign({ FACTORY_API_URL: 'https://script.google.com/macros/s/x/exec', FACTORY_KEY: KEY, FACTORY_IMPORT_SINCE: '2026-09-10 00:00' }, opts.props || {});
  const sheets = {};
  const seed = opts.seed || {};
  const sheetObj = (name, headers) => {
    if (!sheets[name]) sheets[name] = { headers, rows: (seed[name] ? seed[name].map(r => r.slice()) : []), writes: 0 };
    const S = sheets[name];
    return {
      getLastRow: () => S.rows.length + 1,
      getRange: (r, c, nr, nc) => ({
        setValue: (v) => { while (S.rows[r - 2].length < c) S.rows[r - 2].push(''); S.rows[r - 2][c - 1] = v; S.writes++; },
        setValues: (vals) => { for (let i = 0; i < vals.length; i++) S.rows[r - 2 + i] = vals[i].slice(); S.writes++; },
        getValues: () => S.rows.slice(r - 2, r - 2 + (nr || 1)).map(row => { const x = row.slice(c - 1, c - 1 + (nc || row.length)); while (x.length < (nc || 0)) x.push(''); return x; }),
      }),
      appendRow: (row) => { S.rows.push(row.slice()); S.writes++; },
      deleteRow: (r) => { S.rows.splice(r - 2, 1); S.writes++; },
    };
  };
  const readAll = (name, headers) => { sheetObj(name, headers); return sheets[name].rows.map(row => { const o = {}; headers.forEach((h, i) => { o[h] = row[i] == null ? '' : row[i]; }); return o; }); };
  const cache = {};
  let vfSeq = 0;
  const ctx = {
    console, JSON, Math, Date, String, Number, Object, Array, isNaN, parseInt, parseFloat, RegExp, unescape, encodeURIComponent,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] == null ? null : props[k], setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] == null ? null : cache[k], put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    UrlFetchApp: { fetch: (url, o) => { const body = JSON.parse(o.payload); ctx.__calls.push(body); const r = opts.factory(body, ctx); return { getContentText: () => JSON.stringify(r), getResponseCode: () => 200 }; } },
    Utilities: { formatDate: (d, tz, fmt) => { const p = n => String(n).padStart(2, '0'); const t = new Date(d.getTime() + 8 * 3600e3); const s = t.getUTCFullYear() + '-' + p(t.getUTCMonth() + 1) + '-' + p(t.getUTCDate()); return fmt.indexOf('HH') >= 0 ? s + ' ' + p(t.getUTCHours()) + ':' + p(t.getUTCMinutes()) : s; } },
    SHEET_ORDER_STATUS: 'order_status', ORDER_STATUS_HEADERS: OS_H, SHEET_ORDER_SHIPMENTS: 'order_shipments', ORDER_SHIP_HEADERS: SHIP_H,
    SHEET_ORDER_INVOICES: 'order_invoices', ORDER_INV_HEADERS: INV_H,
    SHEET_CUSTOMERS: 'customers', CUSTOMERS_HEADERS: ['customer_id', 'name', 'contact', 'phone', 'tax_id', 'pay_habit'],
    SHEET_OWNBRAND_PRODUCTS: 'ownbrand_products', OWNBRAND_PRODUCTS_HEADERS: ['sku_id', 'name', 'abv', 'volume', 'list_price', 'cost', 'bottle_type', 'active', 'synced_at'],
    SHEET_MAIN: 'main', MAIN_HEADERS: MAIN_H, MAIN_COLS: colsOf(MAIN_H), SHEET_ITEMS: 'items', ITEM_HEADERS: ITEM_H, ITEM_COLS: colsOf(ITEM_H),
    VERIFY_FORM_HEADERS: VF_H, VERIFY_FORM_COLS: { id: 1, created_at: 2, no: 3, lot: 4, ship_date: 5, pm: 6, boxes: 7, items_json: 8, client: 9 },
    getOrCreateVerifyFormSheet_: () => sheetObj('vf', VF_H),
    handleSaveVerifyForm_: (p) => { if (opts.saveFail) return { ok: false, error: 'save fail' }; const rec = p.record || {}; const id = 'VFN-' + (++vfSeq); sheetObj('vf', VF_H); sheets.vf.rows.push([id, '2026-12-01T10:00:00+08:00', String(rec.no || '').trim(), rec.lot || '', rec.shipDate || '', rec.pm || '', 0, JSON.stringify(rec.items || []), rec.client || '']); return { ok: true, id }; },
    handleDeleteVerifyForm_: ({ id }) => { if (opts.delFail && opts.delFail(id)) throw new Error('刪除失敗(測試)'); const i = sheets.vf.rows.findIndex(r => r[0] === id); if (i < 0) throw new Error('找不到驗收單紀錄：' + id); sheets.vf.rows.splice(i, 1); ctx.__vfDel.push(id); return { ok: true, id }; },
    getQuoteWithItems_: (no) => ({ quoteNo: no, snap: true }),
    effW_: (sh, headers) => headers.length,
    ssApp_: () => ({ getSheetByName: n => (n === 'main' ? sheetObj('main', MAIN_H) : n === 'items' ? sheetObj('items', ITEM_H) : null) }),
    v2Sheet_: (name, headers) => sheetObj(name, headers),
    v2ReadAll_: readAll,
    v2FindRow_: (name, headers, keyCol, keyVal) => { sheetObj(name, headers); const i = headers.indexOf(keyCol); const k = sheets[name].rows.findIndex(r => String(r[i]) === String(keyVal)); return k < 0 ? -1 : k + 2; },
    v2AsCell_: v => (v === null || v === undefined) ? '' : (typeof v === 'object' ? JSON.stringify(v) : v),
    tpeNow_: () => ctx.__now,
    logChange_: (a, r, p) => { ctx.__log.push([a, r, p]); },
    handleGetQuoteById_: ({ quoteNo }) => { const q = (opts.quotes || {})[quoteNo]; return q ? { ok: true, quote: q } : { ok: false, error: '找不到' }; },
    handleCreateQuote_: ({ quote }) => { const no = 'QI-' + (ctx.__created.length + 1); ctx.__created.push(Object.assign({ quoteNo: no }, quote)); sheetObj('main', MAIN_H); sheets.main.rows.push([no, quote.clientName, '草稿', quote.grandTotal, 0, '', '', '', '']); return { ok: true, quoteNo: no }; },
    handleUpdateOrderStatus_: ({ quote_no, fields }) => {
      ctx.__osUpd.push([quote_no, JSON.parse(JSON.stringify(fields))]); sheetObj('order_status', OS_H);
      let row = sheets.order_status.rows.find(r => String(r[0]) === String(quote_no));
      if (!row) { row = OS_H.map(() => ''); row[0] = quote_no; sheets.order_status.rows.push(row); }
      Object.keys(fields).forEach(k => { const i = OS_H.indexOf(k); if (i >= 0) row[i] = fields[k]; });
      return { ok: true };
    },
    handleAddShipment_: ({ quote_no, fields }) => { sheetObj('order_shipments', SHIP_H); const id = 'SH-' + (++ctx.__shipSeq); const row = SHIP_H.map(h => h === 'id' ? id : h === 'quote_no' ? quote_no : (fields[h] == null ? '' : fields[h])); sheets.order_shipments.rows.push(row); ctx.__shipOps.push(['add', id]); return { ok: true, id }; },
    handleUpdateShipment_: ({ id, fields }) => { const row = sheets.order_shipments.rows.find(r => r[0] === id); if (!row) throw new Error('找不到出貨批次：' + id); Object.keys(fields).forEach(k => { row[SHIP_H.indexOf(k)] = fields[k]; }); ctx.__shipOps.push(['upd', id]); return { ok: true, id }; },
    handleDeleteShipment_: ({ id }) => { const i = sheets.order_shipments.rows.findIndex(r => r[0] === id); if (i < 0) throw new Error('x'); sheets.order_shipments.rows.splice(i, 1); ctx.__shipOps.push(['del', id]); return { ok: true, id }; },
    upsertShipCalendar_: (no, cli, d) => { ctx.__cal.push([no, cli, d]); },
    handleGetCompanyData_: () => ({ products: [], companies: [] }),
    __calls: [], __log: [], __created: [], __osUpd: [], __shipOps: [], __shipSeq: 0, __vfDel: [], __cal: [], __sheets: sheets, __props: props, __cache: cache, __now: '2026-12-01T15:00:00+08:00',
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}
const row = (H, o) => H.map(h => (o[h] == null ? '' : o[h]));
const linkOf = (ctx, q) => { const r = (ctx.__sheets.factory_links || { rows: [] }).rows.find(x => String(x[0]) === q); if (!r) return null; const o = {}; LINK_H.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; }); return o; };
const osOf = (ctx, q) => { const r = (ctx.__sheets.order_status || { rows: [] }).rows.find(x => String(x[0]) === q); if (!r) return null; const o = {}; OS_H.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; }); return o; };
const mainOf = (ctx, q) => { const r = ctx.__sheets.main.rows.find(x => x[0] === q); const o = {}; MAIN_H.forEach((h, i) => { o[h] = r[i]; }); return o; };
const calls = (ctx, a) => ctx.__calls.filter(c => c.action === a);
const writes = ctx => Object.keys(ctx.__sheets).reduce((a, k) => a + ctx.__sheets[k].writes, 0);

// 日富一日的情境：0909-01 廠務匯入（在訂單追蹤、連廠務 260909-001、有 10/19 驗收單與 [FX] 出貨列），0907-01 Molly 的純報價（成交版）
function nfSeed(extra) {
  return Object.assign({
    main: [['20260909-01', '日富一日', '草稿', 266175, 0, '', '2026-09-09', '廠務APP', '2026-10-21'],
           ['20260907-01', '日富一日 NichiFuji', '純報價', 262068, 12479, '', '2026-10-21', 'Molly', '2026-10-21'],
           ['20260829-01', '日富一日 NichiFuji', '純報價', 517913, 24663, '', '2026-09-11', 'Molly', '']],
    items: [['20260907-01', 'bottle', '蘋果威士忌調酒', 500, 124750, -1, ''], ['20260907-01', 'docopts', '文件顯示設定', 0, 0, 0, JSON.stringify({ quoteOnly: 1, taxDisplay: 'excl' })],
            ['20260829-01', 'docopts', '文件顯示設定', 0, 0, 0, JSON.stringify({ quoteOnly: 1 })]],
    order_status: [row(OS_H, { quote_no: '20260909-01', status: 'production', deposit_amt: 139088, deposit_date: '2026-09-11', ship_date_est: '2026-10-21', final_amt: 110501, track_note: '廠務訂單 260909-001', grand_total: 266175, final_date_est: '2026-11-05' })],
    factory_links: [row(LINK_H, { quote_no: '20260909-01', factory_order_no: '260909-001', factory_status: '待製作', source: 'push', note: '已更新廠務訂單 260909-001' })],
    order_shipments: [row(SHIP_H, { id: 'SHP-d83e', quote_no: '20260909-01', seq: 1, ship_date_est: '2026-10-19', ship_date_actual: '2026-10-19', note: '[FX:260909-001:1] Lot 1 · 廠務出貨 蘋果×120、芭樂×120 [VF:20260909-01:1] Lot 1', created_at: '2026-10-19T15:00:00+08:00' }),
                      row(SHIP_H, { id: 'SHP-other', quote_no: '20260801-01', seq: 1, ship_date_actual: '2026-08-02', note: '[VF:20260801-01:1]' })],
    vf: [['VF1792392099994-8473', '2026-10-19T14:41:00+08:00', '20260909-01', 'Lot 1', '2026-10-19', 'Kevin', 4, JSON.stringify([{ name: '日富一日-蘋果威士忌', thisShip: 120, ordered: 250 }, { name: '日富一日-芭樂琴酒', thisShip: 120, ordered: 250 }]), ''],
         ['VF-other', '2026-08-02T10:00:00+08:00', '20260801-01', '', '2026-08-02', '', 1, '[]', '']],
  }, extra || {});
}
const refuse = (b) => b.action === 'extMarkImported' ? { ok: false, error: '此訂單已對應報價單 20260909-01' } : { ok: true };

// ── R1 預覽 ──
{
  const c = mkCtx({ factory: refuse, seed: nfSeed() });
  const w0 = writes(c);
  const p = c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260907-01', move_vf: '1', dry: '1' });
  const carried = (p.os && p.os.carry || []).map(x => x.field).sort().join(',');
  check('R1a 預覽：回舊／新單、純報價要轉正式單、搬哪些欄位、廠務連結、出貨 1 筆、驗收單 1 張 240 瓶', p.ok && p.dry && p.old.no === '20260909-01' && p['new'].no === '20260907-01' && p.to_order === true
    && carried === 'deposit_amt,deposit_date,final_amt,final_date_est,ship_date_est,status,track_note' && p.os.create === true && p.os.grand_total === 262068
    && p.link && p.link.factory_order_no === '260909-001' && p.link.factory_ai === '20260909-01' && p.ship_move === 1 && p.vf.count === 1 && p.vf.qty === 240 && p.vf.move === true);
  check('R1b 預覽：訂金＋尾款 249,589 ≠ 新單總計 262,068 → 提醒', p.warn.some(x => /249589/.test(x) && /262068/.test(x)));
  check('R1c 預覽不寫任何東西、不打廠務、內部欄位不外流', writes(c) === w0 && c.__osUpd.length === 0 && c.__calls.length === 0 && !('_fields' in p) && !('_nq' in p));
}
// ── R2 實際執行（日富一日）──
{
  const c = mkCtx({ factory: refuse, seed: nfSeed() });
  const r = c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260907-01', move_vf: '1' });
  check('R2a 執行成功、每一步都有做', r.ok && ['新單由純報價轉成正式單', '訂單追蹤', '廠務連結 260909-001', '出貨紀錄 1 筆', '驗收單留底 1 張', '舊單作廢'].every(x => r.done.indexOf(x) >= 0));
  check('R2b 新單狀態 純報價→草稿、舊單→已刪除（其他單不動）', mainOf(c, '20260907-01').status === '草稿' && mainOf(c, '20260909-01').status === '已刪除' && mainOf(c, '20260829-01').status === '純報價');
  const doc = JSON.parse(c.__sheets.items.rows.find(x => x[0] === '20260907-01' && x[1] === 'docopts')[6]);
  const doc29 = JSON.parse(c.__sheets.items.rows.find(x => x[0] === '20260829-01' && x[1] === 'docopts')[6]);
  check('R2c docopts 的 quoteOnly 拿掉（其他設定留著）；別張單的不動', doc.quoteOnly === undefined && doc.taxDisplay === 'excl' && doc29.quoteOnly === 1);
  const os = osOf(c, '20260907-01');
  check('R2d 訂單追蹤：新單接手 生產中／訂金 139,088（9/11 收）／尾款 110,501／總額 262,068／追蹤備註；舊單那列不動', os && os.status === 'production' && os.deposit_amt === 139088 && os.deposit_date === '2026-09-11' && os.final_amt === 110501 && os.grand_total === 262068 && os.track_note === '廠務訂單 260909-001' && osOf(c, '20260909-01').grand_total === 266175);
  const l = linkOf(c, '20260907-01');
  check('R2e 廠務連結改掛新單、source＝replace、replaced_from＝舊單（廠務不給改）；舊單不再有連結列', l && l.factory_order_no === '260909-001' && l.source === 'replace' && l.replaced_from === '20260909-01' && !linkOf(c, '20260909-01') && /取代舊單 20260909-01/.test(l.note));
  check('R2f 有試著改廠務的對應報價單號（失敗是預期的）、結果帶提醒', calls(c, 'extMarkImported').length === 1 && calls(c, 'extMarkImported')[0].quoteNo === '20260907-01' && r.link_result.factory_updated === false && r.warn.some(x => /對應報價單號」還是 20260909-01/.test(x)));
  const sh = c.__sheets.order_shipments.rows.find(x => x[0] === 'SHP-d83e');
  check('R2g [FX] 出貨列搬到新單、[VF:舊單] 改成 [VF:新單]；別張單的不動', sh[1] === '20260907-01' && sh[8].indexOf('[FX:260909-001:1]') === 0 && sh[8].indexOf('[VF:20260907-01:1]') > 0 && sh[8].indexOf('20260909-01') < 0 && c.__sheets.order_shipments.rows.find(x => x[0] === 'SHP-other')[1] === '20260801-01');
  const vf = c.__sheets.vf.rows.find(x => x[0] === 'VF1792392099994-8473');
  check('R2h 驗收單留底改掛新單（紀錄ID 不變）；別張的不動', vf[2] === '20260907-01' && c.__sheets.vf.rows.find(x => x[0] === 'VF-other')[2] === '20260801-01');
  check('R2i 行事曆：舊單清掉、新單補上；change_log 記 deleteQuote（舊單快照）＋replaceQuote', c.__cal.some(x => x[0] === '20260909-01' && x[1] === '' && x[2] === '') && c.__cal.some(x => x[0] === '20260907-01' && x[2] === '2026-10-21')
    && c.__log.some(x => x[0] === 'deleteQuote' && x[1] === '20260909-01' && x[2].snap) && c.__log.some(x => x[0] === 'replaceQuote' && x[1] === '20260907-01' && x[2].old_no === '20260909-01'));
  // R3 之後的同步：廠務 AI 還是 20260909-01 → 改認 20260907-01，寫新單、不暫停、不重複長出貨列
  const orders = [{ orderNo: '260909-001', client: 'OEM-日富一日', orderType: '代工訂單(全客製/換前標)', qsQuoteNo: '20260909-01', status: '已出貨', total: 253500, items: [{ product: '蘋果', qty: 250, remainStock: 0, shipped: 250 }, { product: '芭樂', qty: 250, remainStock: 0, shipped: 250 }], shipBatches: 2, lastShipDate: '2026-11-20' }];
  const shipments = [{ orderNo: '260909-001', seq: 1, date: '2026-10-19', product: '蘋果', qty: 120 }, { orderNo: '260909-001', seq: 1, date: '2026-10-19', product: '芭樂', qty: 120 }, { orderNo: '260909-001', seq: 2, date: '2026-11-20', product: '蘋果', qty: 130 }];
  c.__opts = null;
  const c2 = mkCtx({ factory: (b) => b.action === 'extGetOrders' ? { ok: true, orders, shipments } : refuse(b), seed: { main: c.__sheets.main.rows, items: c.__sheets.items.rows, order_status: c.__sheets.order_status.rows, factory_links: c.__sheets.factory_links.rows, order_shipments: c.__sheets.order_shipments.rows, vf: c.__sheets.vf.rows } });
  const s = c2.handleFactorySync_({});
  const ships7 = c2.__sheets.order_shipments.rows.filter(x => x[1] === '20260907-01');
  check('S1a 同步：廠務 AI 還是舊單 → 改認新單（redirected）、不列 paused、實際出貨日寫到新單', s.ok && s.redirected.length === 1 && /20260909-01→20260907-01/.test(s.redirected[0]) && s.paused.length === 0 && osOf(c2, '20260907-01').ship_date_actual === '2026-11-20' && !c2.__osUpd.some(x => x[0] === '20260909-01'));
  check('S1b 第 1 趟（搬過來的 [FX] 列）不重複長、第 2 趟新增在新單', ships7.length === 2 && ships7.filter(x => String(x[8]).indexOf('[FX:260909-001:1]') === 0).length === 1 && ships7.some(x => String(x[8]).indexOf('[FX:260909-001:2]') === 0));
  check('S1c 連結列狀態更新在新單那列、replaced_from 保留', linkOf(c2, '20260907-01').factory_status === '已出貨' && linkOf(c2, '20260907-01').replaced_from === '20260909-01' && !linkOf(c2, '20260909-01'));
  // P1 從新單「更新廠務訂單」：廠務 AI 是被取代的舊單 → 用舊單號找到同一張更新，不另建
  const c3 = mkCtx({ quotes: { '20260907-01': { quoteNo: '20260907-01', quoteType: 'bottle', clientName: '日富一日 NichiFuji', status: '草稿', grandTotal: 262068, taxAmount: 12479, items: [{ itemType: 'bottle', name: '蘋果威士忌調酒', volume: '500', qty: 250 }] } },
    factory: (b) => { if (b.action === 'extGetOrders') return { ok: true, orders: [{ orderNo: '260909-001', client: 'OEM-日富一日', orderType: '代工訂單(全客製/換前標)', qsQuoteNo: '20260909-01', orderCreator: 'Kevin', items: [{ product: '蘋果威士忌調酒', volume: '500ml', qty: 250, status: '待製作' }] }] }; if (b.action === 'extCreateOrder') return { ok: true, orderNo: '260909-001', updated: true }; return refuse(b); },
    seed: { factory_links: c.__sheets.factory_links.rows, order_status: c.__sheets.order_status.rows } });
  const pr = c3.handleFactoryPushOrder_({ quote_no: '20260907-01' });
  const cr = calls(c3, 'extCreateOrder')[0] || {};
  check('P1 新單推廠務：用舊單號 20260909-01 讓廠務找到同一張更新（不另建），提示裡講明', pr.ok && pr.updated === true && cr.quoteNo === '20260909-01' && pr.notes.some(x => /還是舊單 20260909-01/.test(x)));
}
// ── P2 廠務 AI 是別張（不是被取代的舊單）→ 照舊擋 ──
{
  const c = mkCtx({ quotes: { Q2: { quoteNo: 'Q2', quoteType: 'bottle', clientName: 'X', status: '草稿', grandTotal: 1000, taxAmount: 0, items: [{ itemType: 'bottle', name: 'A', volume: '500', qty: 1 }] } },
    factory: (b) => b.action === 'extGetOrders' ? { ok: true, orders: [{ orderNo: '261201-001', client: 'X', orderType: '代工訂單(全客製/換前標)', qsQuoteNo: 'Q9', items: [] }] } : { ok: true },
    seed: { factory_links: [row(LINK_H, { quote_no: 'Q2', factory_order_no: '261201-001', source: 'replace', replaced_from: 'Q1' })] } });
  const r = c.handleFactoryPushOrder_({ quote_no: 'Q2' });
  check('P2 廠務 AI 是 Q9（不是 replaced_from 的 Q1）→ 擋下、不推', !r.ok && /另一張報價單 Q9/.test(r.error) && calls(c, 'extCreateOrder').length === 0);
}
// ── R3 擋下的情況 ──
{
  const base = () => mkCtx({ factory: refuse, seed: nfSeed({ main: nfSeed().main.concat([['20261201-01', 'X', '已刪除', 100, 0, '', '', '', ''], ['20261201-02', 'Y', '草稿', 100, 0, '', '', '', '']]),
    factory_links: nfSeed().factory_links.concat([row(LINK_H, { quote_no: '20261201-02', factory_order_no: '261130-009', source: 'link' })]) }) });
  let c = base(); let w0 = writes(c);
  const e1 = c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260909-01' });
  const e2 = c.handleReplaceQuote_({ old_no: '29990101-01', new_no: '20260907-01' });
  const e3 = c.handleReplaceQuote_({ old_no: '20261201-01', new_no: '20260907-01' });
  const e4 = c.handleReplaceQuote_({ old_no: '20260907-01', new_no: '20261201-01' });
  const e5 = c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20261201-02' });
  check('R3a 同一張／找不到／舊單已刪／新單已刪 → 擋下', !e1.ok && !e2.ok && /找不到舊單/.test(e2.error) && !e3.ok && /已經是「已刪除」/.test(e3.error) && !e4.ok && /不能拿來取代/.test(e4.error));
  check('R3b 新單已連另一張廠務單 → 擋下、什麼都沒寫', !e5.ok && /一張報價單只能連一張廠務訂單/.test(e5.error) && writes(c) === w0 && c.__calls.length === 0);
}
// ── R4 廠務那邊改得了 → replaced_from 清空；連鎖取代 A→B→C 時 replaced_from 一直是廠務掛的 A ──
{
  const ok = (b) => b.action === 'extMarkImported' ? { ok: true } : { ok: true };
  const c = mkCtx({ factory: ok, seed: nfSeed() });
  c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260907-01' });
  const l = linkOf(c, '20260907-01');
  check('R4a 廠務接受改號 → replaced_from 清空、備註寫已改', l.replaced_from === '' && /已改成 20260907-01/.test(l.note));
  const c2 = mkCtx({ factory: refuse, seed: nfSeed({ main: nfSeed().main.concat([['20261201-05', '日富一日', '草稿', 262068, 0, '', '', 'Molly', '']]) }) });
  c2.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260907-01' });
  const r2 = c2.handleReplaceQuote_({ old_no: '20260907-01', new_no: '20261201-05', dry: '1' });
  c2.handleReplaceQuote_({ old_no: '20260907-01', new_no: '20261201-05' });
  const l2 = linkOf(c2, '20261201-05');
  check('R4b 連鎖取代：預覽的 factory_ai 與搬完的 replaced_from 都是廠務一直掛著的 20260909-01', r2.link.factory_ai === '20260909-01' && l2 && l2.replaced_from === '20260909-01' && !linkOf(c2, '20260907-01'));
}
// ── R5 訂單追蹤欄位規則／skip／沒有追蹤列／驗收單沒勾就不搬 ──
{
  const seed = {
    main: [['A', '甲', '草稿', 10000, 0, '', '', '', ''], ['B', '甲', '草稿', 12000, 0, '', '', '', ''], ['C', '乙', '草稿', 500, 0, '', '', '', ''], ['D', '乙', '草稿', 600, 0, '', '', '', '']],
    order_status: [row(OS_H, { quote_no: 'A', status: 'cancelled', deposit_amt: 5000, deposit_date: '2026-11-01', final_amt: 5000, cust_lot: 'L7', grand_total: 10000 }),
                   row(OS_H, { quote_no: 'B', status: 'shipped', deposit_amt: 6000, grand_total: 11000 })],
    vf: [['VF-A1', 't', 'A', '', '2026-11-20', '', 1, JSON.stringify([{ thisShip: 30, ordered: 100 }]), '']],
    order_shipments: [row(SHIP_H, { id: 'S-A1', quote_no: 'A', seq: 1, ship_date_actual: '2026-11-20', note: '[VF:A:1] Lot 7' })],
    order_invoices: [row(INV_H, { id: 'I-1', quote_no: 'A', invoice_no: 'AB111' }), row(INV_H, { id: 'I-2', quote_no: 'A', invoice_no: 'AB222' }), row(INV_H, { id: 'I-3', quote_no: 'B', invoice_no: 'AB222' })],
  };
  const c = mkCtx({ factory: refuse, seed });
  const r = c.handleReplaceQuote_({ old_no: 'A', new_no: 'B', skip: 'deposit_date' });
  const os = osOf(c, 'B');
  check('R5a 取消不帶、新單進度比較後面不蓋；新單有值的訂金不蓋；skip 的不帶；空白的（尾款、客戶批號）補上；總額用新單 12,000', r.ok && os.status === 'shipped' && os.deposit_amt === 6000 && os.deposit_date === '' && os.final_amt === 5000 && os.cust_lot === 'L7' && os.grand_total === 12000);
  check('R5b 新單訂金 6,000＋帶過來的尾款 5,000 ≠ 12,000 → 提醒', r.warn.some(x => /11000/.test(x) && /12000/.test(x)));
  check('R5c 驗收單沒勾 → 不搬、提醒「新單的已出貨不會算到」、[VF] 出貨列也不搬', c.__sheets.vf.rows[0][2] === 'A' && c.__sheets.order_shipments.rows[0][1] === 'A' && r.warn.some(x => /1 張驗收單留底（共 30 瓶）沒有搬/.test(x)));
  check('R5d 發票：新單已有同號碼的不搬、其他搬過去', c.__sheets.order_invoices.rows.find(x => x[0] === 'I-1')[1] === 'B' && c.__sheets.order_invoices.rows.find(x => x[0] === 'I-2')[1] === 'A' && r.inv_move === 1);
  const r2 = c.handleReplaceQuote_({ old_no: 'C', new_no: 'D' });
  check('R5e 兩張都沒有訂單追蹤列 → 不建追蹤列、只作廢舊單、沒連廠務就不打廠務', r2.ok && !osOf(c, 'D') && mainOf(c, 'C').status === '已刪除' && r2.done.join() === '舊單作廢' && calls(c, 'extMarkImported').length === 0);
}
// ── R6 舊單連的廠務單已被刪 → 不搬、提醒；出貨列重排序號 ──
{
  const seed = {
    main: [['A', '甲', '草稿', 100, 0, '', '', '', ''], ['B', '甲', '草稿', 100, 0, '', '', '', '']],
    factory_links: [row(LINK_H, { quote_no: 'A', factory_order_no: '261001-001', factory_status: '廠務已刪除', source: 'push' })],
  };
  const c = mkCtx({ factory: refuse, seed });
  const r = c.handleReplaceQuote_({ old_no: 'A', new_no: 'B' });
  check('R6a 舊單的廠務單已刪 → 連結不搬、提醒', r.ok && !r.link && linkOf(c, 'A') && !linkOf(c, 'B') && r.warn.some(x => /已經被刪掉了，連結不搬/.test(x)));
  const seed2 = {
    main: [['A', '甲', '草稿', 100, 0, '', '', '', ''], ['B', '甲', '草稿', 100, 0, '', '', '', '']],
    factory_links: [row(LINK_H, { quote_no: 'A', factory_order_no: '261001-002', factory_status: '製作中', source: 'import' })],
    order_shipments: [row(SHIP_H, { id: 'S1', quote_no: 'B', seq: 1, ship_date_actual: '2026-11-10', note: '[VF:B:1]', created_at: '2026-11-10' }),
                      row(SHIP_H, { id: 'S2', quote_no: 'A', seq: 1, ship_date_actual: '2026-11-03', note: '[FX:261001-002:1] Lot 3', created_at: '2026-11-03' }),
                      row(SHIP_H, { id: 'S3', quote_no: 'B', seq: 2, ship_date_actual: '2026-11-20', note: '[VF:B:2]', created_at: '2026-11-20' })],
  };
  const c2 = mkCtx({ factory: refuse, seed: seed2 });
  c2.handleReplaceQuote_({ old_no: 'A', new_no: 'B' });
  const seqOf = id => c2.__sheets.order_shipments.rows.find(x => x[0] === id)[2];
  check('R6b 搬過來的出貨列依日期重排批次序號（11/3＝1、11/10＝2、11/20＝3）', seqOf('S2') === 1 && seqOf('S1') === 2 && seqOf('S3') === 3 && c2.__sheets.order_shipments.rows.find(x => x[0] === 'S2')[1] === 'B');
}
// ── R7 做到一半失敗 → 舊單不作廢、回已完成的步驟 ──
{
  const c = mkCtx({ factory: refuse, seed: nfSeed() });
  c.handleUpdateOrderStatus_ = () => { throw new Error('鎖逾時'); };
  const r = c.handleReplaceQuote_({ old_no: '20260909-01', new_no: '20260907-01' });
  check('R7 訂單追蹤寫入失敗 → 回錯誤（說做到哪、舊單還沒作廢）、舊單狀態不變、連結沒搬', !r.ok && /鎖逾時/.test(r.error) && /舊單還沒作廢/.test(r.error) && r.done.join() === '新單由純報價轉成正式單' && mainOf(c, '20260909-01').status === '草稿' && linkOf(c, '20260909-01') && c.__log.some(x => x[0] === 'replaceQuoteFailed'));
}
// ── U 提醒清單 ──
{
  const orders = [
    { orderNo: '261201-001', client: 'OEM-好野吧', orderType: '代工訂單(全客製/換前標)', qsQuoteNo: '', status: '待製作', total: 30000, createdAt: '2026/12/1 上午10:00:00', orderCreator: 'Kevin', items: [{ product: '桂花烏龍', volume: '500ml', qty: 60 }], deliveryDate: '2026-12-20' },
    { orderNo: '261201-002', client: '經銷商－島羽', orderType: '自有酒款出貨訂單(有金流)', qsQuoteNo: '', status: '待製作', total: 0, depositStatus: '寄售', createdAt: '2026/12/1 上午11:00:00', orderCreator: 'Kevin', items: [{ product: 'A', qty: 5 }] },
    { orderNo: '260801-001', client: '舊客', orderType: '代工訂單(全客製/換前標)', qsQuoteNo: '', status: '已出貨', total: 1000, createdAt: '2026/8/1 上午10:00:00', orderCreator: 'Kevin', items: [{ product: 'A', qty: 5 }] },
    { orderNo: '261201-003', client: '樂', orderType: '自有酒款出貨訂單(有金流)', qsQuoteNo: '', status: '待製作', total: 5000, createdAt: '2026/12/1 下午1:00:00', orderCreator: 'Molly(20261201-07)', items: [{ product: 'A', qty: 5 }] },
  ];
  let fetchEmpty = false;
  const c = mkCtx({ factory: (b) => b.action === 'extGetOrders' ? { ok: true, orders: fetchEmpty ? [] : orders, shipments: [] } : (b.action === 'extMarkImported' ? { ok: true } : { ok: true }),
    seed: { main: [['20261201-05', '好野吧', '草稿', 30000, 0, '', '', '', '']] } });
  const s = c.handleFactorySync_({});
  const u = c.handleGetFactoryLinks_({}).unlinked;
  check('U1 同步只列「上線後、有金流、不是寄售、不是報價系統推過去」的單、不建報價單', s.ok && s.unlinked === 1 && u.list.length === 1 && u.list[0].orderNo === '261201-001' && u.list[0].items === '桂花烏龍 500ml×60' && u.list[0].total === 30000 && u.list[0].createdAt === '2026-12-01 10:00' && c.__created.length === 0);
  fetchEmpty = true;
  c.handleFactorySync_({});
  check('U2 廠務這輪讀回空清單 → 提醒清單不洗掉', c.handleGetFactoryLinks_({}).unlinked.list.length === 1);
  const lk = c.handleFactoryLinkExisting_({ quote_no: '20261201-05', factory_order_no: '261201-001' });
  check('U3 連到既有報價單 → 提醒清單當場拿掉', lk.ok && c.handleGetFactoryLinks_({}).unlinked.list.length === 0 && c.handleGetFactoryLinks_({}).unlinked.total === 0);
  const big = []; for (let i = 0; i < 45; i++) big.push({ orderNo: '2612' + String(10 + i).padStart(2, '0') + '-001', client: '很長的客戶名稱'.repeat(3), items: '某某某酒款 500ml×100、'.repeat(6), total: 1, createdAt: '2026-12-01 10:00' });
  const d = c.fxUnlinkedSave_(big, 45, 'x');
  check('U4 存進 Script Property 的清單：最多 30 筆、UTF-8 不超過 8KB、總數照實回', d.list.length <= 30 && d.total === 45 && c.fxUtf8Len_(c.__props.FACTORY_UNLINKED) <= 8000 && JSON.parse(c.__props.FACTORY_UNLINKED).list[0].orderNo === '261254-001');
  const c4 = mkCtx({ factory: (b) => b.action === 'extGetOrders' ? { ok: true, orders: [Object.assign({}, orders[0], { qsQuoteNo: '20261201-05' })] } : { ok: true } });
  const e1 = c4.handleFactoryImportOne_({ factory_order_no: '261201-001' });
  const c5 = mkCtx({ factory: (b) => b.action === 'extGetOrders' ? { ok: true, orders: [orders[3]] } : { ok: true } });
  const e2 = c5.handleFactoryImportOne_({ factory_order_no: '261201-003' });
  const e3 = c5.handleFactoryImportOne_({ factory_order_no: '261299-001' });
  check('U5 建立報價單擋下：廠務已對到報價單／報價系統推過去的單／找不到', !e1.ok && /已經對到報價單 20261201-05/.test(e1.error) && !e2.ok && /推過去的/.test(e2.error) && !e3.ok && /找不到訂單/.test(e3.error) && c4.__created.length === 0 && c5.__created.length === 0);
}
// ── V 驗收單取代 ──
{
  const vfSeed = () => ({ vf: [['VF-1', 't1', '20261031-01', '', '2026-11-12', '', 1, '[]', ''], ['VF-2', 't2', 'CS-6-20261123900101', '', '2026-11-26', '', 0, '[]', '誠品'], ['VF-3', 't3', 'CS-6-20261123900101', '', '2026-11-26', '', 0, '[]', '誠品']] });
  let c = mkCtx({ factory: refuse, seed: vfSeed() });
  let r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01', items: [{ name: 'A', thisShip: 5 }] }, replace_id: 'VF-1' });
  check('V1 一般取代：新的存好、舊的刪掉、回 replaced', r.ok && r.replaced && r.old_id === 'VF-1' && !c.__sheets.vf.rows.some(x => x[0] === 'VF-1') && c.__sheets.vf.rows.filter(x => x[2] === '20261031-01').length === 1);
  c = mkCtx({ factory: refuse, seed: vfSeed() });
  r = c.handleReplaceVerifyForm_({ record: { no: 'CS-6-20261123900101', client: '誠品' }, replace_id: 'VF-OLD-STALE' });
  check('V2 寄售單號、前端拿的是舊 ID（已被取代）→ 改取代同單號最新那筆（VF-3），不再多一筆', r.ok && r.replaced && r.fell_back && r.old_id === 'VF-3' && c.__sheets.vf.rows.filter(x => x[2] === 'CS-6-20261123900101').length === 2);
  c = mkCtx({ factory: refuse, seed: vfSeed() });
  r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01' }, replace_id: 'VF-GONE' });
  check('V3 報價單的單號（一張單好幾趟）找不到舊 ID → 不猜，存成新的一筆、回 warn', r.ok && r.replaced === false && /找不到要取代/.test(r.warn) && c.__sheets.vf.rows.filter(x => x[2] === '20261031-01').length === 2 && c.__vfDel.length === 0);
  c = mkCtx({ factory: refuse, seed: vfSeed() });
  r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01' }, replace_id: 'VF-2' });
  check('V4 拿別張單號的留底來取代 → 擋下、什麼都沒存', !r.ok && /跟這張 20261031-01 不同/.test(r.error) && c.__sheets.vf.rows.length === 3);
  c = mkCtx({ factory: refuse, seed: vfSeed(), delFail: id => id === 'VF-1' });
  r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01' }, replace_id: 'VF-1' });
  check('V5 刪舊失敗 → 剛存的新筆撤掉、回錯誤（維持原狀）', !r.ok && /舊留底刪除失敗/.test(r.error) && c.__sheets.vf.rows.length === 3 && c.__sheets.vf.rows.some(x => x[0] === 'VF-1'));
  c = mkCtx({ factory: refuse, seed: vfSeed() });
  r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01' } });
  check('V6 沒帶 replace_id → 就是一般存檔', r.ok && !('replaced' in r) && c.__sheets.vf.rows.length === 4);
  c = mkCtx({ factory: refuse, seed: vfSeed(), saveFail: true });
  r = c.handleReplaceVerifyForm_({ record: { no: '20261031-01' }, replace_id: 'VF-1' });
  check('V7 新的存不進去 → 舊的不動、回錯誤', !r.ok && c.__sheets.vf.rows.some(x => x[0] === 'VF-1') && c.__vfDel.length === 0);
}

let fail = 0;
results.forEach(([s, n]) => { if (s === 'FAIL') fail++; console.log(s, n); });
console.log('\n' + (results.length - fail) + '/' + results.length + ' PASS');
process.exit(fail ? 1 : 0);
