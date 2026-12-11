// ===================================================================
// v5_factory.gs —— 廠務／酒譜 APP（repo MollyLin-coding/recipe）連結（2026-09-08）
// ===================================================================
// 設計（Molly 2026-09-08 決議）：
//   • 廠務系統＝公司同仁共用；報價系統＝只有 Molly 用 → 廠務端零回呼，全部由這裡主動打廠務 API（key 認證）。
//   • 轉單：訂單追蹤頁「轉廠務訂單」鈕 → factoryPushOrder（同一張報價單再推＝更新，冪等）。
//   • 同步：factorySync（每小時觸發＋開訂單追蹤頁時）→ 廠務製作狀態／Lot／實際出貨日／出貨紀錄→order_shipments／
//           金流比對（只提示不覆蓋）／廠務同仁新建的「有金流」訂單 → 原本自動建草稿報價單（反向匯入），
//           2026-12-01 起改成列進「還沒對到報價單」提醒清單，由人連到既有報價單或按「建立報價單」（factoryImportOne）。
//   • 出貨以廠務為主；驗收單可從廠務出貨紀錄一鍵帶入（前端讀 factory_links.ship_json）。
//   • 寄售：2026-09-23 起以廠務「經銷商寄售」為主，consign_ledger 自動跟（見檔尾「寄售 × 廠務」一節）。
//   • 2026-09-23 晚 深度複檢修正（見各處「複檢 0923」註解）：
//       ①「更新廠務訂單」先讀廠務現況再合併，只覆蓋報價系統負責的欄位（原本會把瓶型／Lot／配送／運費支付方／備註／客戶鍵洗掉）
//       ② 經銷商寄售單（訂金狀態＝寄售／叫貨放行單／月結認列單）不匯入、不列入手動連結、不從報價系統推
//       ③ 報價單已刪除／純報價 → 停止同步寫入；廠務已刪除的單 → 連結標「廠務已刪除」；回收的訂單號不再亂接
//       ④ 廠務刪掉的出貨批次 → 對應的 [FX:] 出貨列一併移除；廠務改出貨日 → 報價系統跟著改（只改同步自己寫的）
//       ⑤ 同步改成「先抓資料、不佔鎖」＋同步中旗標防重疊；factory_links 一列一次寫、沒變就不寫
//       ⑥ 付款條件讀不出來時尾款跟著總額調（訂金不動）；已收的訂金／尾款不再被改；認得「無訂金」「訂金 N%」
//       ⑦ 反向匯入：酒名去掉 V2 再查牌價、帶廠務運費、客戶名對照自動記下來
// Script Properties：FACTORY_API_URL（廠務 /exec）、FACTORY_KEY（＝廠務 QS_LINK_KEY）。
// 資料表（本檔自建）：factory_links、factory_map。不動既有表的欄位定義。
// ===================================================================

var SHEET_FACTORY_LINKS = 'factory_links';
// 2026-12-01：多一欄 replaced_from＝「廠務那張單的對應報價單號（AI 欄）現在掛的舊單號」——取代舊單後廠務 API 不給改已對應的單號，
//   同步／推單看到廠務掛的是這個舊單號、連結表記的是新單，就改認新單（見 handleReplaceQuote_）。空白＝廠務掛的就是 quote_no 本身。
var FACTORY_LINK_HEADERS = ['quote_no', 'factory_order_no', 'factory_status', 'factory_lot', 'factory_ship_est', 'factory_ship_actual',
  'factory_fin_json', 'fin_mismatch', 'ship_json', 'source', 'last_sync', 'note', 'created_at', 'updated_at', 'replaced_from'];
var SHEET_FACTORY_MAP = 'factory_map';
var FACTORY_MAP_HEADERS = ['kind', 'qs_name', 'factory_name', 'note', 'updated_at'];

// 廠務訂單類型（字串要跟廠務 index.html 完全一致）
var FX_TYPE_OEM = '代工訂單(全客製/換前標)';
var FX_TYPE_SHIP = '自有酒款出貨訂單(有金流)';
var FX_IMPORT_TYPES = [FX_TYPE_OEM, FX_TYPE_SHIP, '自有酒款庫存出貨訂單'];   // 反向匯入只收「有金流」兩型（舊字串相容）
// 2026-12-07 Molly：公版酒／客製標（ownlabel）轉到廠務要統一成「換前標」——類型＝代工訂單、客戶名加「換前標-」（見 fxPushClientName_）
var FX_PUSH_QUOTE_TYPES = { bottle: FX_TYPE_OEM, ownbrand: FX_TYPE_SHIP, ownlabel: FX_TYPE_OEM };
var FX_OWNLABEL_PREFIX = '換前標-';
// 廠務客戶名前綴（反向匯入時剝掉來對報價系統客戶主檔）
var FX_CLIENT_PREFIX_RE = /^(OEM-|全客製-|換前標-|經銷商[－-]|經銷商)/;
// 廠務「運費支付方」選項（字串要跟廠務 index.html dlv_feepayer 完全一致）
var FX_PAYER_CO = '南坡萬付運費';
var FX_PAYER_CLIENT = '客戶付運費';
var FX_TYPE_CONSIGN_SETTLE = '經銷商寄售月結認列單';
// 複檢 0923：經銷商寄售相關的廠務訂單——叫貨放行單／同仁建的「經銷商寄售訂單」（兩者都存成有金流出貨單、訂金狀態＝寄售、金額 0）、
//   月結認列單。這些走寄售帳（factoryConsignSync），不能當一般銷售匯成草稿報價單、也不從報價系統推單覆蓋。
//   ⚠ 不能只看客戶名開頭「經銷商」：廠務也用「經銷商－」前綴記買斷的批發客戶（例：經銷商-滿枝枒(華山) 12,750）。
function fxIsConsignOrder_(o) {
  if (!o) return false;
  if (String(o.orderType || '') === FX_TYPE_CONSIGN_SETTLE) return true;
  if (String(o.depositStatus || '').trim() === '寄售') return true;
  if (/^經銷商叫貨/.test(String(o.orderCreator || '').trim())) return true;
  if ((Number(o.total) || 0) === 0 && /^經銷商/.test(String(o.client || '').trim()) && String(o.orderType || '') === FX_TYPE_SHIP) return true;
  return false;
}
// 報價系統推過去的單：建單人員「Molly(20260909-01)」、備註「報價單 20260909-01」→ 認回報價單號（AI 欄還沒寫到／回填失敗時用）
// 同一位客戶：名字鍵（去 OEM-／全客製-／經銷商－ 前綴、空白、符號，參＝叁）完全相同才算。
//   ⚠ 刻意不用「互相包含」：「日富一日台中店」會被當成「日富一日」，回收號碼的新單就會被當成舊單蓋掉
function fxSameClient_(a, b) {
  var ka = fxcNameKey_(a), kb = fxcNameKey_(b);
  return !!ka && ka === kb;
}
function fxPushedQuoteNoOf_(o) {
  var m = String((o && o.orderCreator) || '').match(/\((\d{8}-\d{2,3})\)\s*$/);
  if (m) return m[1];
  m = String((o && o.orderNote) || '').match(/^報價單\s+(\d{8}-\d{2,3})/);
  return m ? m[1] : '';
}
// 公司自付的運費＝成本：回數字；不是公司付／沒填運費 → ''
function fxShipCostOf_(o) {
  if (String(o.shipFeePayer || '').trim() !== FX_PAYER_CO) return '';
  var v = fxNum_(o.shipFee); return (v === '' || v <= 0) ? '' : Math.round(v);
}

function fxCfg_() {
  var pr = PropertiesService.getScriptProperties();
  return { url: String(pr.getProperty('FACTORY_API_URL') || '').trim(), key: String(pr.getProperty('FACTORY_KEY') || '').trim() };
}
function fxConfigured_() { var c = fxCfg_(); return !!(c.url && c.key); }
// 一次性設定（只在兩個屬性都還沒設時可寫；之後改請到 GAS 編輯器）
function handleFactorySetup_(params) {
  var pr = PropertiesService.getScriptProperties();
  if (pr.getProperty('FACTORY_API_URL') && pr.getProperty('FACTORY_KEY')) return { ok: false, error: '廠務連結已設定，拒絕覆寫' };
  var url = String(params.url || '').trim(), key = String(params.key || '').trim();
  if (url.indexOf('https://script.google.com/macros/s/') !== 0) return { ok: false, error: 'url 格式不對' };
  if (key.length < 20) return { ok: false, error: 'key 長度不足' };
  pr.setProperty('FACTORY_API_URL', url); pr.setProperty('FACTORY_KEY', key);
  // 上線時間：只有「這之後」廠務同仁新建的訂單才自動匯入；之前的舊單用「連結廠務已有訂單」手動對上（避免跟既有報價單重複）
  if (!pr.getProperty('FACTORY_IMPORT_SINCE')) pr.setProperty('FACTORY_IMPORT_SINCE', Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm'));
  return { ok: true, set: true };
}
// 打廠務 API（POST text/plain JSON；廠務 doPost 會解析後走 doGet 流程）。失敗回 {ok:false,error}
function fxCall_(action, payload) {
  var c = fxCfg_();
  if (!c.url || !c.key) return { ok: false, error: '廠務連結尚未設定（FACTORY_API_URL／FACTORY_KEY）' };
  var body = {}; Object.keys(payload || {}).forEach(function (k) { body[k] = payload[k]; });
  body.action = action; body.key = c.key;
  var res;
  try {
    res = UrlFetchApp.fetch(c.url, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify(body),
      muteHttpExceptions: true, followRedirects: true });
  } catch (e) { return { ok: false, error: '廠務連線失敗：' + (e && e.message || e) }; }
  var txt = res.getContentText() || '';
  try { return JSON.parse(txt); }
  catch (e) { return { ok: false, error: '廠務回應不是 JSON（HTTP ' + res.getResponseCode() + '）：' + txt.slice(0, 120) }; }
}
function handleFactoryPing_() {
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var r = fxCall_('extPing', {});
  return r;
}

// ── 對照表（客戶／酒款名稱）──────────────────────────────
function fxKey_(s) { return String(s || '').replace(/[\s　]+/g, '').toLowerCase(); }
function fxMapAll_() { return v2ReadAll_(SHEET_FACTORY_MAP, FACTORY_MAP_HEADERS); }
function handleGetFactoryMap_() { return { ok: true, map: fxMapAll_() }; }
// rows: [{kind:'client'|'product', qs_name, factory_name, note}]；以 kind+qs_name upsert；factory_name 空＝刪除
function handleSaveFactoryMap_(params) {
  var rows = params.rows || (params.row ? [params.row] : []);
  if (typeof rows === 'string') { try { rows = JSON.parse(rows); } catch (e) { rows = []; } }
  var sh = v2Sheet_(SHEET_FACTORY_MAP, FACTORY_MAP_HEADERS);
  var all = fxMapAll_();
  var now = tpeNow_();
  var saved = 0, removed = 0;
  rows.forEach(function (r) {
    var kind = String(r.kind || 'client'), qs = String(r.qs_name || '').trim(), fx = String(r.factory_name || '').trim();
    if (!qs) return;
    // 2026-11-26 Molly：誠品在廠務拆成 6 個門市經銷商，報價系統維持一個客戶 → 寄售客戶可對多家廠務經銷商。
    //   帶 factory_names（陣列）＝把這位客戶的 consign_client 對照整組換掉：[]＝清掉（回到名字自動配）、['-']＝不連結、['鍵1','鍵2',…]＝多家都對到這位客戶
    if (kind === 'consign_client' && r.factory_names !== undefined) {
      var names = r.factory_names;
      if (typeof names === 'string') { try { names = JSON.parse(names); } catch (e) { names = String(names).split(/[\n,，、]/); } }
      var seen = {}, list = [];
      (names || []).forEach(function (n) { n = String(n || '').trim(); if (n && !seen[n]) { seen[n] = 1; list.push(n); } });
      if (list.indexOf(FXC_NO_LINK) >= 0) list = [FXC_NO_LINK];
      for (var j = all.length - 1; j >= 0; j--) {
        if (String(all[j].kind) === 'consign_client' && fxKey_(all[j].qs_name) === fxKey_(qs)) { sh.deleteRow(j + 2); all.splice(j, 1); removed++; }
      }
      list.forEach(function (n) { sh.appendRow([kind, qs, n, String(r.note || ''), now]); all.push({ kind: kind, qs_name: qs, factory_name: n }); saved++; });
      return;
    }
    var idx = -1;
    for (var i = 0; i < all.length; i++) { if (String(all[i].kind) === kind && fxKey_(all[i].qs_name) === fxKey_(qs)) { idx = i; break; } }
    if (!fx) { if (idx >= 0) { sh.deleteRow(idx + 2); all.splice(idx, 1); removed++; } return; }
    if (idx >= 0) {
      sh.getRange(idx + 2, 1, 1, FACTORY_MAP_HEADERS.length).setValues([[kind, qs, fx, String(r.note || ''), now]]);
      all[idx].factory_name = fx;
    } else {
      sh.appendRow([kind, qs, fx, String(r.note || ''), now]);
      all.push({ kind: kind, qs_name: qs, factory_name: fx });
    }
    saved++;
  });
  return { ok: true, saved: saved, removed: removed };
}
function fxMapLookup_(map, kind, fromField, toField, name) {
  var k = fxKey_(name);
  for (var i = 0; i < map.length; i++) {
    if (String(map[i].kind) === kind && fxKey_(map[i][fromField]) === k) return String(map[i][toField]);
  }
  return '';
}
function fxClientToFactory_(map, name) { return fxMapLookup_(map, 'client', 'qs_name', 'factory_name', name) || String(name || '').trim(); }
function fxProductToFactory_(map, name) { return fxMapLookup_(map, 'product', 'qs_name', 'factory_name', name) || String(name || '').trim(); }
// 反向：先查對照表，再拿剝掉前綴的名字比對客戶主檔（customers.name），都沒有就回剝掉前綴的名字
function fxClientToQs_(map, factoryName, customers) {
  var m = fxMapLookup_(map, 'client', 'factory_name', 'qs_name', factoryName);
  if (m) return m;
  var bare = String(factoryName || '').trim().replace(FX_CLIENT_PREFIX_RE, '').trim();
  var k = fxKey_(bare);
  for (var i = 0; i < (customers || []).length; i++) {
    if (fxKey_(customers[i].name) === k) return String(customers[i].name);
  }
  return bare || String(factoryName || '');
}
function fxProductToQs_(map, factoryName) {
  var m = fxMapLookup_(map, 'product', 'factory_name', 'qs_name', factoryName);
  // 複檢 0923：廠務系統酒名帶「V2」＝配方微調版（客戶不需知道），報價單與牌價都用不帶 V2 的名字
  return m || String(factoryName || '').trim().replace(/\s*V\d+$/i, '').trim();
}

// ── factory_links 讀寫 ─────────────────────────────────
function fxLinksAll_() { return v2ReadAll_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS); }
function handleGetFactoryLinks_(params) {
  var all = fxLinksAll_();
  var q = params && (params.quote_no || params.quoteNo);
  if (q) all = all.filter(function (l) { return String(l.quote_no) === String(q); });
  var lastSync = '';
  try { lastSync = String(PropertiesService.getScriptProperties().getProperty('FACTORY_LAST_SYNC') || ''); } catch (e) {}
  // 2026-12-01：廠務有單、報價系統還沒對到的提醒清單（最近一次同步算好的，見 fxUnlinkedSave_）
  return { ok: true, links: all, configured: fxConfigured_(), lastSync: lastSync, unlinked: fxUnlinkedList_() };
}
// 複檢 0923：原本每張單每次同步逐格 setValue ~12 次（連 updated_at 無條件改）→ 改成讀一列、比對、有變才一次 setValues。
//   last_sync 單獨變不算「有變動」（全體最近同步時間另存 FACTORY_LAST_SYNC，getFactoryLinks 會回 lastSync）。回 {row, changed}
function fxCellStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Taipei', 'yyyy-MM-dd');
  return String(v == null ? '' : v);
}
function fxCellEq_(cur, v) {
  var a = fxCellStr_(cur), b = String(v == null ? '' : v);
  if (a === b) return true;
  var at = a.trim(), bt = b.trim();
  return /^\d+(\.\d+)?$/.test(at) && /^\d+(\.\d+)?$/.test(bt) && Number(at) === Number(bt);   // Lot「018」寫進去會變 18
}
function fxLinkUpsert_(quoteNo, fields) {
  var sh = v2Sheet_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS);
  var now = tpeNow_();
  var rowNum = v2FindRow_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS, 'quote_no', quoteNo);
  if (rowNum === -1) {
    var row = FACTORY_LINK_HEADERS.map(function (h) {
      if (h === 'quote_no') return quoteNo;
      if (h === 'created_at' || h === 'updated_at') return now;
      return v2AsCell_(fields[h]);
    });
    sh.appendRow(row);
    return { row: sh.getLastRow(), changed: true };
  }
  var cur = sh.getRange(rowNum, 1, 1, FACTORY_LINK_HEADERS.length).getValues()[0];
  var next = cur.slice(), changed = false;
  FACTORY_LINK_HEADERS.forEach(function (h, i) {
    if (h === 'quote_no' || h === 'created_at' || h === 'updated_at') return;
    if (fields[h] === undefined) return;
    var v = v2AsCell_(fields[h]);
    if (h === 'last_sync') { next[i] = v; return; }
    if (!fxCellEq_(cur[i], v)) { next[i] = v; changed = true; }
  });
  if (!changed) return { row: rowNum, changed: false };
  next[FACTORY_LINK_HEADERS.indexOf('updated_at')] = now;
  sh.getRange(rowNum, 1, 1, FACTORY_LINK_HEADERS.length).setValues([next]);
  return { row: rowNum, changed: true };
}

// ── 工具 ──────────────────────────────────────────────
// 廠務 createdAt 是 zh-TW toLocaleString（例「2026/9/8 下午3:20:11」）→ 正規化成 'yyyy-MM-dd HH:mm'；解析不了回 ''
function fxParseTw_(s) {
  var str = String(s || '').trim();
  if (!str) return '';
  var m = str.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s*(上午|下午)?\s*(\d{1,2}):(\d{2}))?/);
  if (!m) {
    // ⚠ 實測 extGetOrders 回來的 createdAt 是 Sheets 已轉成 Date 的 toString（「Wed Sep 09 2026 09:07:51 GMT+0800 (...)」）
    var t = Date.parse(str);
    if (isNaN(t)) return '';
    return Utilities.formatDate(new Date(t), 'Asia/Taipei', 'yyyy-MM-dd HH:mm');
  }
  var h = Number(m[5] || 0);
  if (m[4] === '下午' && h < 12) h += 12;
  if (m[4] === '上午' && h === 12) h = 0;
  var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
  return m[1] + '-' + p2(Number(m[2])) + '-' + p2(Number(m[3])) + ' ' + p2(h) + ':' + (m[6] || '00');
}
function fxImportSince_() { try { return String(PropertiesService.getScriptProperties().getProperty('FACTORY_IMPORT_SINCE') || ''); } catch (e) { return ''; } }
// 這張廠務訂單要不要自動匯入：類型是「有金流」＋建立時間在上線之後（解析不了建立時間＝當舊單，不匯）
function fxShouldImport_(o) {
  if (FX_IMPORT_TYPES.indexOf(String(o.orderType)) < 0) return false;
  if (fxIsConsignOrder_(o)) return false;          // 複檢 0923：寄售單走寄售帳，不匯成銷售草稿
  if (fxPushedQuoteNoOf_(o)) return false;         // 報價系統自己推過去的單，不再匯回來（AI 欄晚一步寫到時會撞）
  var since = fxImportSince_(); if (!since) return false;
  var c = fxParseTw_(o.createdAt); if (!c) return false;
  return c >= since;
}
function fxLotDigits_(lot) { var m = String(lot == null ? '' : lot).match(/\d+/); return m ? m[0] : ''; }
// 2026-12-07：推給廠務的 Lot 要保留「36-2」這種子批號（fxLotDigits_ 只取第一組數字，36-2 會變 36）。
// 認得：「Lot 36-2」「lot2」「Lot13」「36-2」「18」；文字裡沒有 Lot 字樣又不是純批號的（例「2026-11 寄售月結」「A版・含稅」）回 ''。
function fxLotOf_(lot) {
  var s = String(lot == null ? '' : lot).trim(); if (!s) return '';
  var m = s.match(/lot\s*[:：#]?\s*(\d+(?:-\d+)*)/i) || s.match(/^(\d+(?:-\d+)*)$/);
  return m ? m[1] : '';
}
// 報價單的 Lot：先看瓶裝品項的批號欄，沒有再看「批次標籤」（itemType＝taglabel 的批號欄；Babyface 20261202-01 的 Lot 20 只寫在這裡）
function fxQuoteLot_(quote) {
  var lot = '';
  (quote.items || []).some(function (it) { if (String(it.itemType) === 'bottle' && fxLotOf_(it.lot)) { lot = fxLotOf_(it.lot); return true; } return false; });
  if (!lot) (quote.items || []).some(function (it) { if (String(it.itemType) === 'taglabel' && fxLotOf_(it.lot)) { lot = fxLotOf_(it.lot); return true; } return false; });
  if (!lot && quote.tagLot) lot = fxLotOf_(quote.tagLot);
  return lot;
}
// 推給廠務的客戶名：對照表有就用對照表；客製標（ownlabel）沒有對照時加「換前標-」
function fxPushClientName_(map, quote) {
  var mapped = fxMapLookup_(map, 'client', 'qs_name', 'factory_name', quote.clientName);
  if (mapped) return mapped;
  var name = String(quote.clientName || '').trim();
  if (String(quote.quoteType) === 'ownlabel' && name && !FX_CLIENT_PREFIX_RE.test(name)) return FX_OWNLABEL_PREFIX + name;
  return name;
}
function fxVolMl_(v) { var m = String(v == null ? '' : v).match(/\d+(\.\d+)?/); return m ? m[0] : ''; }
function fxNum_(v) { if (v === '' || v == null) return ''; var n = Number(v); return isNaN(n) ? '' : n; }
// 報價單裡「運費」：extra 品項名稱含「運費」的列正負相抵（複檢 0923：「運費折抵」−300 要抵掉自動加的運費 300），最少 0。
//   ⚠ freeship（免運優惠）特殊列是「顯示給客戶看、不計入總計」，不能拿來扣（扣了貨款會多算）。
function fxShipNet_(sum) { return Math.max(0, Math.round(Number(sum) || 0)); }
function fxShippingOfItems_(items) {
  var sum = 0;
  (items || []).forEach(function (it) {
    if (String(it.itemType) !== 'extra') return;
    if (String(it.name || '').indexOf('運費') < 0) return;
    sum += Number(it.subtotal != null && it.subtotal !== '' ? it.subtotal : it.unitPrice) || 0;
  });
  return fxShipNet_(sum);
}
// 報價單是否「未稅顯示」（docopts 特殊列 flavorList JSON 的 taxDisplay==='excl'）
function fxExclOfItems_(items) {
  var ex = false;
  (items || []).forEach(function (it) {
    if (String(it.itemType) !== 'docopts') return;
    try { var o = JSON.parse(it.flavorList || '{}'); if (o && o.taxDisplay === 'excl') ex = true; } catch (e) {}
  });
  return ex;
}
// 2026-09-10 Molly 選 A：廠務一律看「報價單上印的數字」——未稅顯示的單就送未稅。
//   回 { excl, factor }：factor＝未稅總計／含稅總計（含稅單或稅額 0 就是 1），總額／訂金／尾款／運費一律乘這個係數
function fxConv_(excl, grandTotal, taxAmount) {
  var gt = Number(grandTotal) || 0, tax = Number(taxAmount) || 0;
  if (!excl || gt <= 0 || tax <= 0) return { excl: !!excl, factor: 1, net: Math.round(gt), gt: Math.round(gt), tax: Math.round(tax) };
  return { excl: true, factor: (gt - tax) / gt, net: Math.round(gt - tax), gt: Math.round(gt), tax: Math.round(tax) };
}
function fxConvAmt_(v, conv) { v = fxNum_(v); return v === '' ? '' : Math.round(v * conv.factor); }
// 2026-12-01 Molly（日富一日「已結清，報價單以未稅形式呈現」）：未稅顯示的單，訂單追蹤「訂單總額」記成未稅金額
//   （＝報價單總計－稅額，實收未稅；72 LANE 同例）→ 這張的訂金／尾款也是未稅金額，跟廠務比、推給廠務都照原數字，不再乘係數
function fxOsConv_(os, conv) {
  if (!conv || !conv.excl || conv.factor === 1 || !os) return conv;
  var g = fxNum_(os.grand_total);
  if (g === '' || Math.abs(Math.round(g) - conv.net) > 1) return conv;
  return { excl: true, factor: 1, net: conv.net, gt: conv.gt, tax: conv.tax, osNet: true };
}
// 一次讀整張品項表，回 { quote_no: 運費 }；另附 __excl:{quote_no:true}（未稅顯示的單）
function fxShippingMap_() {
  var m = { __excl: {} }, sum = {};
  try {
    var sh = ssApp_().getSheetByName(SHEET_ITEMS);
    if (!sh || sh.getLastRow() < 2) return m;
    var data = sh.getRange(2, 1, sh.getLastRow() - 1, effW_(sh, ITEM_HEADERS)).getValues();
    data.forEach(function (r) {
      var q = String(r[ITEM_COLS.quoteNo - 1]), t = String(r[ITEM_COLS.itemType - 1]);
      if (t === 'docopts') {
        try { var o = JSON.parse(r[ITEM_COLS.flavorList - 1] || '{}'); if (o && o.taxDisplay === 'excl') m.__excl[q] = true; } catch (e) {}
        return;
      }
      if (t !== 'extra') return;
      if (String(r[ITEM_COLS.name - 1] || '').indexOf('運費') < 0) return;
      sum[q] = (sum[q] || 0) + (Number(r[ITEM_COLS.subtotal - 1] !== '' ? r[ITEM_COLS.subtotal - 1] : r[ITEM_COLS.unitPrice - 1]) || 0);
    });
    Object.keys(sum).forEach(function (q) { var v = fxShipNet_(sum[q]); if (v > 0) m[q] = v; });
  } catch (e) {}
  return m;
}
function fxOrderStatusOf_(quoteNo) {
  var all = v2ReadAll_(SHEET_ORDER_STATUS, ORDER_STATUS_HEADERS);
  for (var i = 0; i < all.length; i++) if (String(all[i].quote_no) === String(quoteNo)) return all[i];
  return null;
}

// ═══ 轉單：報價單 → 廠務訂單 ═══════════════════════════
// 建單人員＝目前登入者名稱（例：Molly），後面帶報價單號；排程同步無登入者時退回「報價系統」
function fxCreatorName_() {
  try {
    if (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) {
      var n = String(CURRENT_USER_.name).trim();
      if (n && n !== '廠務APP') return n;   // 廠務APP 是反向匯入時的暫代身分，不算登入者
    }
  } catch (e) {}
  return '報價系統';
}

// 2026-12-08 併入廠務 階段0：報價單備註整段帶到廠務「訂單備註」（原本只在建單時帶、截 200 字、0 元說明列不帶，更新時也不帶）
//   廠務訂單備註＝同仁自己寫的＋【報價單備註】…【報價單備註結束】這一段；每次推單只換這一段，同仁寫的不動。
//   這一段＝報價單備註（全文）＋金額 0 元的說明列（例：附南坡萬提袋+品飲小卡*200）。廠務匯入的報價單，備註第一行「由廠務訂單…」是系統自動寫的，不回送。
var FX_QNOTE_BEGIN = '【報價單備註】', FX_QNOTE_END = '【報價單備註結束】';
function fxQuoteNoteSection_(quote) {
  var parts = [], one = function (s) { return String(s == null ? '' : s).replace(/\s*[\r\n]+\s*/g, '；').replace(/；+/g, '；').replace(/^；|；$/g, '').trim(); };
  // 廠務匯入的單：第一行是系統自動寫的「由廠務訂單…自動帶入…」，不回送；第二行起是同仁自己補的，照帶（例：日光 20261021-01「寄售第一單」）
  var raw = String((quote && quote.remark) || '');
  if (raw.replace(/^\s+/, '').indexOf('由廠務訂單') === 0) raw = raw.replace(/^\s+/, '').split(/\r?\n/).slice(1).join('\n');
  var rm = one(raw);
  if (rm) parts.push(rm);
  ((quote && quote.items) || []).forEach(function (it) {
    if (String(it.itemType) !== 'extra') return;
    var nm = one(it.name); if (!nm) return;
    var amt = Number(it.subtotal !== '' && it.subtotal != null ? it.subtotal : it.unitPrice) || 0;
    if (amt !== 0 || parts.indexOf(nm) >= 0) return;
    parts.push(nm);
  });
  return parts.length ? FX_QNOTE_BEGIN + parts.join('；') + FX_QNOTE_END : '';
}
// 2026-12-09 階段 1（Molly 選「付款條件＋備註列」）：自訂報價單的【報價單備註】＝沒有金額的說明列（付款條件、交期、配送…），
//   每列寫成「項目：說明」；有金額的品項列不帶。找不到這張自訂單回 null（不送 noteSection、不動廠務備註）。
function fxCustomNoteSection_(quoteNo) {
  var r = null;
  v2ReadAll_(SHEET_CUSTOM_QUOTES, CUSTOM_QUOTES_HEADERS).forEach(function (x) { if (String(x.quote_no) === String(quoteNo)) r = x; });
  if (!r) return null;
  var items = []; try { items = JSON.parse(String(r.items_json || '[]')) || []; } catch (e) { items = []; }
  var one = function (s) { return String(s == null ? '' : s).replace(/\s*[\r\n]+\s*/g, '；').replace(/；+/g, '；').replace(/^；|；$/g, '').trim(); };
  var parts = [];
  items.forEach(function (it) {
    var amt = Number(String(it.subval == null ? '' : it.subval).replace(/[,\s]/g, '')) || 0;
    if (amt !== 0 || !rqBlank_(it.price) && Number(it.price) !== 0) return;
    var nm = one(it.name), nt = one(it.note);
    if (!nm && !nt) return;
    parts.push(nm && nt ? nm + '：' + nt : (nm || nt));
  });
  return parts.length ? FX_QNOTE_BEGIN + parts.join('；') + FX_QNOTE_END : '';
}
function fxNoteSectionOf_(note) {
  var s = String(note || ''), a = s.indexOf(FX_QNOTE_BEGIN); if (a < 0) return '';
  var b = s.indexOf(FX_QNOTE_END, a); return b < 0 ? s.slice(a) + FX_QNOTE_END : s.slice(a, b + FX_QNOTE_END.length);
}
// 換掉備註裡的【報價單備註】段（沒有就接在最後）；section 空＝拿掉這一段
function fxNoteWithQuote_(note, section) {
  var s = String(note || ''), a = s.indexOf(FX_QNOTE_BEGIN);
  if (a >= 0) { var b = s.indexOf(FX_QNOTE_END, a); s = s.slice(0, a) + (b < 0 ? '' : s.slice(b + FX_QNOTE_END.length)); }
  s = s.replace(/｜{2,}/g, '｜').replace(/^[｜\s]+|[｜\s]+$/g, '');
  if (!section) return s;
  return s ? s + '｜' + section : section;
}

function fxBuildOrderPayload_(quote, os, map) {
  var items = (quote.items || []).filter(function (it) { return String(it.itemType) === 'bottle' && String(it.name || '').trim(); })
    .map(function (it) {
      return { product: fxProductToFactory_(map, it.name), sheet: '', volume: (fxVolMl_(it.volume) ? fxVolMl_(it.volume) + 'ml' : ''),
        bottleType: '', qty: Math.floor(Number(it.qty)) || 0, status: '待製作' };
    }).filter(function (it) { return it.qty > 0; });
  var lot = fxQuoteLot_(quote);
  var conv = fxConv_(fxExclOfItems_(quote.items), quote.grandTotal, quote.taxAmount);
  var gt = conv.excl ? conv.net : (Number(quote.grandTotal) || 0);           // 未稅顯示的單＝送未稅總計（Molly 2026-09-10 選 A）
  var ship = fxConvAmt_(fxShippingOfItems_(quote.items), conv) || 0;        // 廠務「總金額」不含運費、運費另有「運費金額」欄
  var oc = fxOsConv_(os, conv);                                              // 2026-12-01：訂單總額記成未稅的單，訂金／尾款不再換算
  var dep = os ? fxConvAmt_(os.deposit_amt, oc) : '';
  var fin = os ? fxConvAmt_(os.final_amt, oc) : '';
  if (conv.excl && dep !== '' && fin !== '' && (dep + fin) !== gt && Math.round((fxNum_(os.deposit_amt) + fxNum_(os.final_amt))) === conv.gt) fin = gt - dep;   // 換算後進位差，讓訂金＋尾款＝總計
  // 2026-12-07：訂單追蹤沒填訂金也沒填尾款（Babyface 20261202-01）→ 尾款＝總額，廠務那邊才不會整欄空白
  if (dep === '' && fin === '') fin = gt;
  var balance = (fin !== '') ? fin : (dep !== '' ? Math.max(0, gt - dep) : gt);
  var taxNote = conv.excl ? '｜報價單未稅顯示：未稅 ' + conv.net + '（含稅 ' + conv.gt + '，稅 ' + conv.tax + '）' : '';
  var depositStatus = (os && os.final_date) ? '已結清' : ((os && os.deposit_date) ? '已收訂' : '未收');
  return {
    quoteNo: quote.quoteNo,
    client: fxPushClientName_(map, quote),
    orderType: FX_PUSH_QUOTE_TYPES[String(quote.quoteType)] || FX_TYPE_OEM,
    // 2026-12-07：報價單沒填預計出貨日、訂單追蹤也沒有時，用實際出貨日（已出貨才建單的情況），不再送空白
    deliveryDate: (os && os.ship_date_est) || quote.expectedShipDate || (os && os.ship_date_actual) || '',
    actualDeliveryDate: (os && os.ship_date_actual) || '',
    items: JSON.stringify(items),
    total: Math.max(0, gt - ship), balance: balance, depositStatus: depositStatus,
    pm: quote.handler || '', lot: lot,
    orderCreator: fxCreatorName_() + '(' + quote.quoteNo + ')',
    orderNote: fxNoteWithQuote_('報價單 ' + quote.quoteNo + taxNote, fxQuoteNoteSection_(quote)),
    // 金流九欄（報價系統為主）
    depositAmount: dep, depositDueDate: '', depositPaidDate: (os && os.deposit_date) || '',
    finalAmount: fin, finalDueDate: (os && os.final_date_est) || '', finalPaidDate: (os && os.final_date) || '',
    finalAdjusted: 'false', finalAdjustedAmount: '', finalAdjustNote: '',
    // 配送八欄
    shipMethod: '', shipFee: (ship > 0 ? ship : ''), shipFeePayer: (ship > 0 ? FX_PAYER_CLIENT : ''), recvName: quote.shipContact || quote.contactName || '', recvPhone: quote.shipPhone || quote.contactPhone || '',
    recvAddr: quote.shipAddress || quote.clientAddress || '', taxId: quote.clientTaxId || '',
    invoiceSent: 'false', invoiceLast5: (os && os.invoice_last5) || ''
  };
}
// 讀廠務某一張訂單的現況（full view，含每款 shipped、shipBatches、配送／金流欄）；找不到 order＝null
// 複檢 0923：整包 extGetOrders（全部訂單＋出貨紀錄、fresh）實測 15～20 秒，推單再加建單會超過前端 25 秒 → 只查一張（findOrderNo／findQuoteNo），
//   走廠務的讀取快取（廠務任何改訂單／出貨的動作都會立刻清快取，所以不會讀到舊的）
function fxFetchFactoryOrder_(orderNo, quoteNo) {
  var q = orderNo ? { findOrderNo: String(orderNo) } : { findQuoteNo: String(quoteNo) };
  var r = fxCall_('extGetOrders', q);
  if (!r || !r.ok) return { ok: false, error: '讀取廠務訂單失敗：' + ((r && r.error) || '無回應') };
  var o = (r.orders || []).filter(function (x) { return orderNo ? String(x.orderNo) === String(orderNo) : String(x.qsQuoteNo || '').trim() === String(quoteNo); })[0] || null;
  return { ok: true, order: o };
}
// 複檢 0923（P0）：「更新廠務訂單」原本用報價單重建整張廠務訂單，廠務 updateOrder 是整列覆寫
//   → 瓶型／酒譜綁定／試飲／Lot／配送方式／運費支付方／發票已隨貨／備註／客戶鍵全被清空或蓋回，實際出貨日變回表訂日。
//   線上實證：日富一日 260909-001 9/10 更新後客戶鍵與酒譜綁定被清掉（同仁 9/14～15 重補）；babyface 260915-001 更新後 Lot 18 被清空。
//   現在：先讀廠務現況，報價系統只負責「數量、表訂出貨日、金流（總額／訂金／尾款／收款日）、客戶付的運費」，
//   其餘以廠務為準、廠務空白才用報價單的；廠務有進度的款被拿掉或數量低於已出貨 → 不推，列出衝突請同仁確認。
function fxNameKey_(s) { return String(s || '').replace(/[\s　]+/g, '').toLowerCase().replace(/v\d+$/, ''); }
function fxMl_(v) {
  var s = String(v == null ? '' : v).trim(); if (!s) return '';
  var n = parseFloat(s.replace(/[^\d.]/g, '')); if (!(n > 0)) return '';
  if (/(ml|cc|毫升|c\.c)/i.test(s)) return String(Math.round(n));
  if (/(公升|公斤|升|l\b|l$|ℓ)/i.test(s)) return String(Math.round(n * 1000));
  return String(Math.round(n));
}
function fxMergeUpdatePayload_(p, cur, quote) {
  var out = {}; Object.keys(p).forEach(function (k) { out[k] = p[k]; });
  var notes = [], conflicts = [];
  var blank = function (v) { return v === '' || v == null; };
  var keep = function (k) { if (!blank(cur[k])) out[k] = cur[k]; };   // 廠務有值就用廠務的
  out.client = cur.client || p.client;
  out.orderType = cur.orderType || p.orderType;
  keep('pm'); keep('lot');
  // 2026-12-08 階段0：訂單備註＝廠務現有的（同仁寫的）＋換上這次的【報價單備註】段；舊版建單時接在後面的「｜備註前 200 字」一併拿掉，免得重複
  if (blank(cur.orderNote)) out.orderNote = p.orderNote;
  else {
    var curNote = String(cur.orderNote);
    if (quote && String(quote.remark || '').trim()) curNote = curNote.split('｜' + String(quote.remark).slice(0, 200)).join('');
    out.orderNote = fxNoteWithQuote_(curNote, fxNoteSectionOf_(p.orderNote));
  } keep('shipMethod'); keep('recvName'); keep('recvPhone'); keep('recvAddr'); keep('taxId');
  if (!blank(cur.orderCreator)) out.orderCreator = cur.orderCreator;
  out.invoiceSent = cur.invoiceSent ? 'true' : 'false';
  out.invoiceLast5 = !blank(p.invoiceLast5) ? p.invoiceLast5 : (cur.invoiceLast5 || '');
  // 表訂出貨日：報價系統沒填（例：廠務匯入的單）＝廠務的留著（原本會被清空，連帶實際出貨日也變空）
  if (blank(p.deliveryDate) && !blank(cur.deliveryDate)) out.deliveryDate = cur.deliveryDate;
  // 運費：廠務標「南坡萬付運費」＝公司成本，報價系統不動（兩邊講法不同時 fxFinCompare_ 會提示）；
  //   其餘（客戶付）以報價單為準：報價單有運費列＝那個數字；報價單拿掉了、廠務原本是客戶付 → 一起拿掉；沒標支付方又沒運費列 → 不確定是誰的，照廠務的留著
  var qsShip = fxNum_(p.shipFee), curFee = fxNum_(cur.shipFee), curPayer = String(cur.shipFeePayer || '').trim();
  if (curPayer === FX_PAYER_CO) { out.shipFee = curFee; out.shipFeePayer = curPayer; }
  else if (qsShip !== '' && qsShip > 0) { out.shipFee = qsShip; out.shipFeePayer = FX_PAYER_CLIENT; }
  else if (curPayer === FX_PAYER_CLIENT) { out.shipFee = ''; out.shipFeePayer = ''; }
  else { out.shipFee = curFee; out.shipFeePayer = curPayer; }
  // 金流：報價系統為主；報價系統這邊沒有的（''）不要把廠務填的清掉；訂金預計日／尾款特殊調整是廠務專用欄
  ['depositAmount', 'depositPaidDate', 'finalAmount', 'finalDueDate', 'finalPaidDate'].forEach(function (k) { if (blank(p[k]) && !blank(cur[k])) out[k] = cur[k]; });
  out.depositDueDate = cur.depositDueDate || '';
  out.finalAdjusted = cur.finalAdjusted ? 'true' : 'false';
  out.finalAdjustedAmount = cur.finalAdjusted ? cur.finalAdjustedAmount : '';
  out.finalAdjustNote = cur.finalAdjustNote || '';
  // 訂金狀態跟著合併後的收款日走（原本收款日留廠務的、狀態卻用報價系統的「未收」，兩個對不起來）
  if (!blank(out.finalPaidDate)) out.depositStatus = '已結清';
  else if (!blank(out.depositPaidDate)) out.depositStatus = (!blank(cur.depositStatus) && String(cur.depositStatus) !== '未收' && String(cur.depositStatus) !== '已結清') ? cur.depositStatus : '已收訂';
  // 實際出貨日（L 欄）：已經有出貨紀錄或已確認 → 原封不動；還沒出貨才用報價系統的（空＝updateOrder 用表訂出貨日）
  if ((Number(cur.shipBatches) || 0) > 0 || cur.shipDateConfirmed) out.actualDeliveryDate = cur.actualDeliveryDate || '';
  // 品項配對：①全部先配「同酒款＋同容量」②剩下的配「同酒款」（容量改了）。酒款名不同就是不同款（新增＋拿掉），
  //   不再用「同位置」硬配——原本報價單把桂花換成蜜香，會被當成同一款、廠務照做桂花。帶回廠務的酒名／瓶型／酒譜／試飲／製作狀態
  var pushed = []; try { pushed = JSON.parse(p.items || '[]'); } catch (e) { pushed = []; }
  var curItems = (cur.items || []).map(function (it) { return { it: it, used: false }; });
  var vk = function (v) { return fxMl_(v); };
  var matchOf = pushed.map(function () { return null; });
  pushed.forEach(function (pi, idx) {
    var k = fxNameKey_(pi.product);
    for (var a = 0; a < curItems.length; a++) if (!curItems[a].used && fxNameKey_(curItems[a].it.product) === k && vk(curItems[a].it.volume) === vk(pi.volume)) { curItems[a].used = true; matchOf[idx] = curItems[a]; return; }
  });
  pushed.forEach(function (pi, idx) {
    if (matchOf[idx]) return;
    var k = fxNameKey_(pi.product);
    for (var b = 0; b < curItems.length; b++) if (!curItems[b].used && fxNameKey_(curItems[b].it.product) === k) { curItems[b].used = true; matchOf[idx] = curItems[b]; return; }
  });
  var merged = [], newCount = matchOf.filter(function (x) { return !x; }).length;
  pushed.forEach(function (pi, idx) {
    var m = matchOf[idx];
    if (!m) { merged.push(pi); notes.push('新增酒款「' + pi.product + '」' + (pi.volume ? pi.volume : '') + ' ×' + pi.qty); return; }
    var c = m.it;
    var shipped = Number(c.shipped) || 0;
    var volChanged = vk(pi.volume) !== '' && vk(c.volume) !== '' && vk(c.volume) !== vk(pi.volume);   // 廠務沒填容量＝不算改
    if (volChanged && (shipped > 0 || c.status === '完成' || c.batchId)) {
      conflicts.push('「' + c.product + '」廠務已' + (shipped > 0 ? '出貨 ' + shipped : '完成製作') + '（' + (c.volume || '原容量') + '），報價單卻改成 ' + pi.volume);
      merged.push(c); return;
    }
    var item = { product: c.product || pi.product, sheet: c.sheet || '', volume: volChanged ? pi.volume : (c.volume || pi.volume || ''),
      bottleType: volChanged ? '' : (c.bottleType || ''), qty: pi.qty, status: c.status || '待製作' };
    if (c.batchId) item.batchId = c.batchId;
    if (c.srcClient) item.srcClient = c.srcClient;
    if (c.sample) item.sample = c.sample;
    if (volChanged) notes.push('「' + item.product + '」容量 ' + (c.volume || '—') + '→' + pi.volume + '（瓶型請同仁重選）');
    if (pi.qty < shipped) conflicts.push('「' + item.product + '」廠務已出貨 ' + shipped + '，報價單卻改成 ' + pi.qty);
    else if ((Number(c.qty) || 0) !== pi.qty) notes.push('「' + item.product + '」數量 ' + c.qty + '→' + pi.qty + (c.status === '完成' ? '（這款廠務已完成製作，請同仁確認要不要補做）' : ''));
    merged.push(item);
  });
  curItems.forEach(function (c) {
    if (c.used) return;
    var it = c.it, sh = Number(it.shipped) || 0;
    if (sh > 0 || it.status === '完成' || it.batchId) conflicts.push('「' + it.product + '」廠務已' + (sh > 0 ? '出貨 ' + sh : '完成製作') + '，報價單卻沒有這款');
    else if (newCount > 0 && (String(it.sheet || '').trim() || it.srcClient || String(it.bottleType || '').trim() || it.sample))
      // 一款沒配到＋報價單又多一款新的＝多半是同仁在廠務改過酒名（補綁酒譜會改名），也可能是換酒款 → 不猜，先擋下
      conflicts.push('「' + it.product + '」廠務已經設定好（酒譜／瓶型），報價單卻換成別的酒名：如果報價單上那款就是它（同仁在廠務改過名字），請到「🏭 廠務對照」把報價單的酒名對到「' + it.product + '」再推；如果是真的換酒款，請同仁先在廠務把這款拿掉');
    else notes.push('「' + it.product + '」報價單沒有這款，廠務這款會一併拿掉');
  });
  out.items = JSON.stringify(merged);
  return { payload: out, notes: notes, conflicts: conflicts };
}
// action: factoryPushOrder {quote_no, force_new?:'1'}
function handleFactoryPushOrder_(params) {
  var quoteNo = params.quote_no || params.quoteNo;
  if (!quoteNo) throw new Error('缺少 quote_no');
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var q = handleGetQuoteById_({ quoteNo: quoteNo });
  if (!q || !q.ok) return { ok: false, error: (q && q.error) || '找不到報價單' };
  var quote = q.quote;
  var st = String(quote.status || '');
  if (st === '純報價') return { ok: false, error: '純報價單不轉廠務訂單' };
  if (st === '已刪除') return { ok: false, error: '已刪除的報價單不能轉' };
  if (!FX_PUSH_QUOTE_TYPES[String(quote.quoteType)]) return { ok: false, error: '這種單型（' + quote.quoteType + '）不轉廠務：只有瓶裝代工／公版買斷／客製標會轉' };
  var map = fxMapAll_();
  var os = fxOrderStatusOf_(quoteNo);
  if (os && String(os.status) === 'cancelled') return { ok: false, error: '這張單在訂單追蹤是「取消」，不轉廠務（要恢復請先改回訂單追蹤的狀態）' };
  var payload = fxBuildOrderPayload_(quote, os, map);
  var itemsArr = JSON.parse(payload.items);
  if (!itemsArr.length) return { ok: false, error: '報價單沒有可轉的瓶裝品項（數量要大於 0）' };
  var link = fxLinksAll_().filter(function (l) { return String(l.quote_no) === String(quoteNo) && String(l.factory_order_no || '').trim(); })[0] || null;
  var forceNew = String(params.force_new || '') === '1';
  var notes = [];
  // 先找廠務現在那張單：連著的 → 用連結的單號找（不見了＝GONE，交給前端問要不要重建）；
  //   沒連結／重建（force_new）→ 找「對應報價單號」＝這張的（連結表漏記或誤標刪除時，extCreateOrder 會更新那張，一樣要走合併、不能整張蓋掉）
  var curOrder = null;
  if (link && !forceNew && String(link.factory_status || '') === '廠務已刪除') return { ok: false, code: 'FACTORY_ORDER_GONE', factory_order_no: String(link.factory_order_no),
    error: '廠務訂單 ' + link.factory_order_no + ' 已經不在廠務系統（同仁刪掉了）。' };
  if (link && !forceNew) {
    var cur = fxFetchFactoryOrder_(link.factory_order_no, '');
    if (!cur.ok) return { ok: false, error: cur.error };
    if (!cur.order) return { ok: false, code: 'FACTORY_ORDER_GONE', factory_order_no: String(link.factory_order_no),
      error: '廠務訂單 ' + link.factory_order_no + ' 已經不在廠務系統（可能被同仁刪除了）。' };
    // 訂單編號會被回收（當天最後一張刪掉、又建新單＝拿到同一個號碼）：AI 欄空白時要確認是同一張，不然會把別位客戶的單蓋掉
    if (!String(cur.order.qsQuoteNo || '').trim()) {
      var lf = {}; try { lf = JSON.parse(link.factory_fin_json || '{}') || {}; } catch (e) { lf = {}; }
      var same = fxPushedQuoteNoOf_(cur.order) === String(quoteNo) || fxSameClient_(cur.order.client, lf.client) || fxSameClient_(cur.order.client, payload.client) || fxSameClient_(cur.order.client, quote.clientName);
      if (!same) return { ok: false, code: 'FACTORY_ORDER_GONE', factory_order_no: String(link.factory_order_no),
        error: '廠務訂單 ' + link.factory_order_no + ' 這個號碼現在是另一張單（客戶「' + (cur.order.client || '') + '」）：原本那張應該被刪了、號碼被新單用走。' };
    }
    curOrder = cur.order;
  } else {
    var fq = fxFetchFactoryOrder_('', quoteNo);
    if (!fq.ok) return { ok: false, error: fq.error };
    curOrder = fq.order;
    if (!curOrder && link) {
      fxLinkUpsert_(quoteNo, { factory_order_no: '', factory_status: '', fin_mismatch: '', ship_json: '', note: '廠務訂單 ' + link.factory_order_no + ' 已刪除，重新建單' });
    }
  }
  if (curOrder) {
    if (fxIsConsignOrder_(curOrder)) return { ok: false, error: '廠務訂單 ' + curOrder.orderNo + ' 是經銷商寄售單，不從報價系統更新' };
    var curQ = String(curOrder.qsQuoteNo || '').trim();
    // 2026-12-01 取代舊單：廠務那張的對應報價單號還是被取代的舊單（連結表 replaced_from 記著）→ 是同一張，用舊單號讓廠務找到它來更新
    //   （extCreateOrder 是用對應報價單號找單的；拿新單號去推會找不到、另建一張重複的）
    var viaOld = (curQ && curQ !== String(quoteNo) && link && String(link.replaced_from || '').trim() === curQ) ? curQ : '';
    if (curQ && curQ !== String(quoteNo) && !viaOld) return { ok: false, error: '廠務訂單 ' + curOrder.orderNo + ' 已對應到另一張報價單 ' + curQ };
    var mg = fxMergeUpdatePayload_(payload, curOrder, quote);
    if (mg.conflicts.length) return { ok: false, code: 'CONFLICT', conflicts: mg.conflicts, factory_order_no: String(curOrder.orderNo),
      error: '廠務那邊已經有進度，這次更新會對不上：\n' + mg.conflicts.join('\n') + '\n請先跟同仁確認，到廠務系統手動調整。' };
    payload = mg.payload; notes = mg.notes;
    if (viaOld) { payload.quoteNo = viaOld; notes.push('廠務這張單的「對應報價單號」還是舊單 ' + viaOld + '（已由 ' + quoteNo + ' 取代，廠務那邊改不了），照舊單號更新同一張'); }
    // 廠務 AI 欄（對應報價單號）空白＝當初回填失敗 → 先補上，extCreateOrder 才找得到這張、不會另建一張
    if (!curQ) {
      var mk = fxCall_('extMarkImported', { orderNo: curOrder.orderNo, quoteNo: quoteNo });
      if (!mk || !mk.ok) return { ok: false, error: '補回廠務「對應報價單號」失敗：' + ((mk && mk.error) || '無回應') };
    }
    if (!link || String(link.factory_order_no) !== String(curOrder.orderNo)) notes.push('連結改成廠務訂單 ' + curOrder.orderNo + '（廠務那邊本來就有這張報價單的單）');
  }
  var r = fxCall_('extCreateOrder', payload);
  if (!r || !r.ok) return { ok: false, error: '廠務建單失敗：' + ((r && r.error) || '無回應') };
  if (curOrder && !r.updated) notes.push('⚠ 廠務沒找到原本那張 ' + curOrder.orderNo + '，另建了一張 ' + r.orderNo);
  fxLinkUpsert_(quoteNo, { factory_order_no: r.orderNo, source: (curOrder && link) ? (link.source || 'push') : 'push', last_sync: tpeNow_(),
    note: (r.updated ? '已更新廠務訂單' : '已建立廠務訂單') + ' ' + r.orderNo });
  try { logChange_('factoryPushOrder', quoteNo, { factory_order_no: r.orderNo, updated: !!r.updated, client: payload.client, items: itemsArr.length, notes: notes }); } catch (e) {}
  return { ok: true, quote_no: quoteNo, factory_order_no: r.orderNo, updated: !!r.updated, client: payload.client, items: itemsArr.length, notes: notes };
}

// ═══ 同步：廠務 → 報價系統 ═══════════════════════════════
// 金流比對：兩邊都有值且不同才算不符（'' 視為未填不比）
function fxFinCompare_(os, o, quoteShip, conv) {
  var out = [];
  conv = conv || { excl: false, factor: 1 };
  var ship = fxConvAmt_(Number(quoteShip) || 0, conv) || 0;
  var fxShipFee = fxNum_(o.shipFee);
  var payer = String(o.shipFeePayer || '').trim();
  var coPays = (payer === FX_PAYER_CO);   // 2026-09-10 Molly：南坡萬自付的運費＝成本，不進營收、不跟報價單比
  var tag = conv.excl ? '（未稅）' : '';
  function cmp(label, a, b) {
    a = fxNum_(a); b = fxNum_(b);
    if (a === '' || b === '') return;
    if (Math.abs(Math.round(a) - Math.round(b)) <= (conv.excl ? 1 : 0)) return;   // 未稅換算允許 1 元進位差
    // 2026-09-09 Molly：報價單含運費、廠務「總金額」不含（運費另填在「運費金額」欄，同仁常留空）→ 差額剛好＝運費就算一致
    if (ship > 0 && fxShipFee === '' && Math.round(a) === Math.round(b) + ship) return;
    out.push(label + '：報價 ' + a + ' ≠ 廠務 ' + b);
  }
  if (!os) return out;
  var oc = fxOsConv_(os, conv);   // 2026-12-01：訂單總額記成未稅（實收未稅）的單，訂單追蹤的金額本來就是未稅，不再換算
  // 總額拆成「貨款」與「運費」各比各的：報價單總計含運費、廠務「總金額」不含（運費另一欄）
  var fxGoods = (Number(o.total) || 0) > 0 ? Number(o.total) : '';   // 廠務 total 預設 0＝未填
  var qsGoods = (fxNum_(os.grand_total) === '') ? '' : (fxConvAmt_(os.grand_total, oc) - ship);
  if (fxGoods !== '' && qsGoods !== '' && Math.abs(Math.round(fxGoods) - Math.round(qsGoods)) > (conv.excl ? 1 : 0)) out.push('貨款（不含運費）' + tag + '：報價 ' + qsGoods + ' ≠ 廠務 ' + fxGoods);
  if (coPays) {
    // 廠務標「南坡萬付運費」：這筆是成本（記在 factory_fin_json.shipCost 給月報表用）。報價單若還向客戶收運費就是兩邊講法不同，提示一下
    if (ship > 0) out.push('運費支付方：報價單向客戶收運費 ' + ship + '，廠務卻標「' + FX_PAYER_CO + '」');
  } else if (fxGoods !== '' && fxShipFee !== '' && Math.round(fxShipFee) !== ship) {
    out.push('運費' + tag + '：報價 ' + ship + ' ≠ 廠務 ' + fxShipFee + (ship === 0 && !payer ? '（若是南坡萬自付，請在廠務把「運費支付方」改成「' + FX_PAYER_CO + '」就不會再提示）' : ''));
  }
  cmp('訂金' + tag, fxConvAmt_(os.deposit_amt, oc), o.depositAmount);
  var fxFinal = (o.finalAdjusted && o.finalAdjustedAmount !== '') ? o.finalAdjustedAmount : o.finalAmount;
  cmp('尾款' + tag, fxConvAmt_(os.final_amt, oc), fxFinal);
  return out;
}
function fxShipTag_(orderNo, seq) { return '[FX:' + orderNo + ':' + seq + ']'; }
function fxShipTagSeq_(note, orderNo) {
  var s = String(note || ''), pre = '[FX:' + orderNo + ':';
  if (s.indexOf(pre) !== 0) return null;
  var m = s.slice(pre.length).match(/^(\d+)\]/);
  return m ? Number(m[1]) : null;
}
// 把廠務出貨紀錄（同 orderNo 依 seq 分組）upsert 進 order_shipments；回 {batches:[{seq,date,lines:[{product,bottleType,qty}]}], changed:n}
function fxSyncShipments_(quoteNo, o, shipRows, existingShips, opts) {
  opts = opts || {};
  var bySeq = {};
  (shipRows || []).forEach(function (s) {
    if (String(s.orderNo) !== String(o.orderNo)) return;
    var k = String(s.seq || 0);
    if (!bySeq[k]) bySeq[k] = { seq: Number(s.seq) || 0, date: s.date || '', lines: [], operator: s.operator || '' };
    bySeq[k].lines.push({ product: s.product, bottleType: s.bottleType, qty: s.qty });
  });
  var batches = Object.keys(bySeq).map(function (k) { return bySeq[k]; }).sort(function (a, b) { return a.seq - b.seq; });
  var changed = 0;
  var lotTxt = fxLotOf_(o.lot) ? ' Lot ' + fxLotOf_(o.lot) : '';
  batches.forEach(function (b) {
    var tag = fxShipTag_(o.orderNo, b.seq);
    var summary = b.lines.map(function (l) { return l.product + '×' + l.qty; }).join('、');
    var note = tag + lotTxt + ' · 廠務出貨 ' + summary + (b.operator ? '，' + b.operator : '');
    var hit = null;
    for (var i = 0; i < existingShips.length; i++) {
      if (String(existingShips[i].quote_no) === String(quoteNo) && String(existingShips[i].note || '').indexOf(tag) === 0) { hit = existingShips[i]; break; }
    }
    if (hit) {
      // 接管過驗收單那筆的 note 會是「FX 段 + 原 VF 段」，比對只看 FX 段，才不會每次同步都改一次
      var curNote = String(hit.note || ''), vfPos = curNote.indexOf(' [VF:');
      var curBase = vfPos > 0 ? curNote.slice(0, vfPos) : curNote, tail = vfPos > 0 ? curNote.slice(vfPos) : '';
      if (String(hit.ship_date_actual || '') !== String(b.date || '') || curBase !== note) {
        handleUpdateShipment_({ id: hit.id, fields: { ship_date_actual: b.date, note: note + tail } }); hit.note = note + tail; hit.ship_date_actual = b.date; changed++;
      }
    } else {
      // 驗收單那條路徑（[VF:...]）若已為同一天寫過一筆，就把那筆接管（避免月曆同一天兩筆）
      var vf = null;
      for (var j = 0; j < existingShips.length; j++) {
        var e = existingShips[j];
        if (String(e.quote_no) === String(quoteNo) && String(e.ship_date_actual || '') === String(b.date || '') && String(e.note || '').indexOf('[VF:') === 0) { vf = e; break; }
      }
      if (vf) { handleUpdateShipment_({ id: vf.id, fields: { note: note + ' ' + String(vf.note || '') } }); vf.note = note + ' ' + String(vf.note || ''); changed++; }
      else {
        var r = handleAddShipment_({ quote_no: quoteNo, fields: { ship_date_est: b.date, ship_date_actual: b.date, note: note } });
        existingShips.push({ id: r.id, quote_no: quoteNo, ship_date_actual: b.date, note: note }); changed++;
      }
    }
  });
  // 複檢 0923：廠務刪掉（或重編）的出貨批次 → 這邊那筆 [FX:單號:批次] 也要拿掉，不然行事曆一直顯示一趟沒發生的出貨。
  //   只動同步自己寫的列；有接管驗收單（note 後段帶 [VF:…]）的只去掉 FX 段、驗收單那段留著。
  var alive = {}; batches.forEach(function (b) { alive[String(b.seq)] = true; });
  var removed = 0;
  // 廠務 extGetOrders 讀出貨紀錄失敗時會回空陣列（ok 照樣 true）→ 這張單的批數（shipBatches，廠務另外算的）對不上就先不清
  if (opts.noRemove || batches.length !== (Number(o.shipBatches) || 0)) return { batches: batches, changed: changed, removed: 0 };
  for (var x = existingShips.length - 1; x >= 0; x--) {
    var e2 = existingShips[x];
    if (String(e2.quote_no) !== String(quoteNo)) continue;
    var sq = fxShipTagSeq_(e2.note, o.orderNo);
    if (sq === null || alive[String(sq)]) continue;
    var nt = String(e2.note || ''), vp = nt.indexOf(' [VF:');
    var hasMoney = ['amount', 'invoice_no', 'invoice_last5'].some(function (k) { return String(e2[k] == null ? '' : e2[k]).trim() !== ''; });
    try {
      if (vp > 0) { handleUpdateShipment_({ id: e2.id, fields: { note: nt.slice(vp + 1) } }); e2.note = nt.slice(vp + 1); }
      else if (hasMoney) {
        // Molly 在這筆填過金額／發票：不刪，拿掉 [FX:] 標記（同步不再管它）、開頭註明廠務刪了這趟
        var rest = nt.replace(/^\[FX:[^\]]*\]\s*/, '');
        var nn = '⚠ 廠務已刪除這趟出貨（原第 ' + sq + ' 次）' + (rest ? '：' + rest : '');
        handleUpdateShipment_({ id: e2.id, fields: { note: nn } }); e2.note = nn;
      }
      else { handleDeleteShipment_({ id: e2.id }); existingShips.splice(x, 1); }
      removed++; changed++;
    } catch (err) {}
  }
  return { batches: batches, changed: changed, removed: removed };
}

// 反向匯入：廠務同仁建的「有金流」訂單 → 草稿報價單＋訂單追蹤；回 quoteNo
function fxImportOrder_(o, map, customers, priceCtx) {
  var quoteType = (String(o.orderType) === FX_TYPE_OEM) ? 'bottle' : 'ownbrand';
  var clientName = fxClientToQs_(map, o.client, customers);
  var cust = null;
  for (var i = 0; i < customers.length; i++) if (fxKey_(customers[i].name) === fxKey_(clientName)) { cust = customers[i]; break; }
  var items = [];
  var sub = 0;
  (o.items || []).forEach(function (it) {
    var name = fxProductToQs_(map, it.product);
    var vol = fxVolMl_(it.volume);
    var qty = Math.floor(Number(it.qty)) || 0;
    if (!name || qty <= 0) return;
    var price = fxLookupPrice_(priceCtx, clientName, name, vol);
    var lineSub = (price !== '' ? Number(price) * qty : 0);
    sub += lineSub;
    items.push({ itemType: 'bottle', name: name, lot: (fxLotOf_(o.lot) ? 'Lot ' + fxLotOf_(o.lot) : ''), volume: vol,
      unitPrice: (price !== '' ? price : 0), deduction: 0, logoFee: 0, qty: qty, unit: '瓶', subtotal: lineSub,
      flavorList: '', is_oem: (quoteType === 'bottle' ? 'Y' : 'N'), is_label: 'N', listPrice: '', discount: '', noCharge: 'N' });
  });
  if (!items.length) return { ok: false, error: '沒有可匯入的酒款' };
  var total = Number(o.total) || 0;
  // 2026-10-21 Molly：「廠務訂單轉到報價訂單金額有誤」——廠務「總金額」是實際成交金額（同仁手填），牌價只是參考。
  //   原本各款單價帶牌價、總計卻直接存廠務總金額（日光貳參 261021-002：品項 25,000／總計 12,750），報價單一打開重算就變成牌價總額。
  //   現在：有廠務總金額時，各款單價依總金額換算（照牌價比例分攤、取整、餘數逐瓶補到剛好），報價單總計＝廠務總金額；備註講明請確認各款單價。
  var pricing = fxImportPricing_(items, total);
  sub = pricing.sub;
  var priceNote = pricing.note;
  var grand = sub;
  // 複檢 0923：廠務「運費金額」（客戶付的；南坡萬付運費＝成本不進報價單）→ 報價單加一列運費，總計含運費（跟推單時的算法對稱）
  var fxShip = fxNum_(o.shipFee), extrasTotal = 0;
  if (fxShip !== '' && fxShip > 0 && String(o.shipFeePayer || '').trim() !== FX_PAYER_CO) {
    items.push({ itemType: 'extra', name: '運費', lot: '', volume: '', unitPrice: fxShip, deduction: 0, logoFee: 0, qty: 1, unit: '式', subtotal: fxShip,
      flavorList: '', is_oem: 'N', is_label: 'N', listPrice: '', discount: '', noCharge: 'N' });
    extrasTotal = fxShip; grand += fxShip;
  }
  // 2026-10-21：主表「品項合計／稅額」照前端含稅模式回算（品項合計＝總計÷1.05 取整、稅額＝總計－品項合計）；原本存原始合計＋稅額 0，列表跟打開後的數字對不上
  var netAll = Math.round(grand / 1.05), taxAmt = Math.round(grand) - netAll;
  var today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  var quote = {
    quoteType: quoteType, clientName: clientName,
    contactName: (cust && cust.contact) || o.recvName || '', clientTaxId: o.taxId || (cust && cust.tax_id) || '',
    contactPhone: (cust && cust.phone) || o.recvPhone || '', clientAddress: (cust && cust.address) || '',
    invoiceTitle: (cust && cust.invoice_title) || '',
    shipContact: o.recvName || (cust && cust.ship_contact) || '', shipPhone: o.recvPhone || (cust && cust.ship_phone) || '',
    shipAddress: o.recvAddr || (cust && cust.ship_address) || '',
    quoteDate: today, expiryDate: '', handler: o.pm || '',
    itemsSubtotal: netAll, taxAmount: taxAmt, extrasTotal: extrasTotal, grandTotal: grand,
    // 2026-09-23 Molly：客戶主檔的付款習慣帶進付款條件（自訂 Tab3）
    priceMode: 'inc', taxRate: 5,
    paymentType: (cust && String(cust.pay_habit || '').trim()) ? '3' : '',
    paymentDetail: (cust && String(cust.pay_habit || '').trim()) || '',
    remark: '由廠務訂單 ' + o.orderNo + ' 自動帶入（' + (o.orderCreator || '') + '）' + (o.orderNote ? '｜' + o.orderNote : '') + '；' + priceNote,
    status: '草稿', expectedShipDate: o.deliveryDate || '', showShipDate: (o.deliveryDate ? 'Y' : 'N'),
    items: items
  };
  if (typeof CURRENT_USER_ === 'undefined' || !CURRENT_USER_) { try { CURRENT_USER_ = { name: '廠務APP', role: 'owner' }; } catch (e) {} }
  var r = handleCreateQuote_({ quote: quote });
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'createQuote 失敗' };
  var quoteNo = r.quoteNo;
  try { logChange_('factoryImport', quoteNo, { factory_order_no: o.orderNo, client: clientName, items: items.length }); } catch (e) {}
  // 複檢 0923：廠務客戶鍵（OEM-好野吧）跟報價系統客戶名（好野吧）不同時記進對照表，之後這位客戶的單推過去才會用廠務的客戶鍵
  try {
    if (String(o.client || '').trim() && fxKey_(o.client) !== fxKey_(clientName) && !fxMapLookup_(map, 'client', 'qs_name', 'factory_name', clientName)) {
      handleSaveFactoryMap_({ rows: [{ kind: 'client', qs_name: clientName, factory_name: String(o.client).trim(), note: '匯入 ' + o.orderNo + ' 時自動記下' }] });
      map.push({ kind: 'client', qs_name: clientName, factory_name: String(o.client).trim() });
    }
  } catch (e) {}
  try { upsertShipCalendar_(quoteNo, clientName, o.deliveryDate || ''); } catch (e) {}
  // 訂單追蹤：直接帶廠務金流（這裡是「初始值」，之後兩邊不同會提示）
  var fields = { status: 'quoted', grand_total: grand, ship_date_est: o.deliveryDate || '', track_note: '廠務訂單 ' + o.orderNo };
  if (fxNum_(o.depositAmount) !== '') fields.deposit_amt = fxNum_(o.depositAmount);
  if (o.depositPaidDate) fields.deposit_date = o.depositPaidDate;
  if (fxNum_(o.finalAmount) !== '') fields.final_amt = fxNum_(o.finalAmount);
  if (o.finalDueDate) fields.final_date_est = o.finalDueDate;
  if (o.finalPaidDate) fields.final_date = o.finalPaidDate;
  if (o.invoiceLast5) fields.invoice_last5 = o.invoiceLast5;
  if (o.shipDateConfirmed && o.actualDeliveryDate && o.status === '已出貨') fields.ship_date_actual = o.actualDeliveryDate;
  try { handleUpdateOrderStatus_({ quote_no: quoteNo, fields: fields }); } catch (e) {}
  return { ok: true, quoteNo: quoteNo, clientName: clientName };
}
// 匯入時的單價：廠務有填「總金額」就以它為準。lines＝瓶裝品項（unitPrice＝查到的牌價，查不到＝0）；會直接改 lines 的 unitPrice／subtotal／listPrice／discount。
//   ・牌價合計剛好＝總金額 → 牌價照用
//   ・不等 → 每款單價＝牌價×（總金額÷牌價合計）取整；牌價查不到（或全部查不到）→ 每瓶平均；
//     取整後的餘數從瓶數最多的款開始每瓶 ±1 補到剛好（餘數小於任何一款瓶數時才會留下零頭，備註會寫出來）
//   ・公版酒（ownbrand／ownlabel）列：原價欄＝牌價、折數欄＝換算折數（前端計價＝round(原價×折數/10)，要剛好等於單價才用，否則原價欄直接放單價）
//   回 { sub: 各款小計合計, note: 備註文字, residual: 零頭 }
function fxImportPricing_(lines, total) {
  total = Math.round(Number(total) || 0);
  var listSum = 0, qtyTotal = 0, missing = false;
  lines.forEach(function (it) { var p = fxNum_(it.unitPrice); if (p === '' || !(p > 0)) missing = true; else listSum += p * it.qty; qtyTotal += it.qty; });
  var keepList = function () { lines.forEach(function (it) { var p = fxNum_(it.unitPrice); it.listPrice = (p !== '' && p > 0) ? p : ''; it.discount = ''; }); };
  if (!(total > 0)) { keepList(); return { sub: missing ? lines.reduce(function (a, it) { return a + (Number(it.subtotal) || 0); }, 0) : listSum, note: '單價為系統自動帶牌價，請確認', residual: 0 }; }
  if (!missing && Math.round(listSum) === total) { keepList(); return { sub: listSum, note: '單價為系統自動帶牌價（與廠務總金額 ' + total + ' 相符）', residual: 0 }; }
  var uniform = missing || !(listSum > 0) || !(qtyTotal > 0);
  var baseSum = uniform ? qtyTotal : listSum;
  var ratio = baseSum > 0 ? total / baseSum : 0;
  lines.forEach(function (it) { it._list = uniform ? '' : fxNum_(it.unitPrice); it._unit = Math.max(0, Math.round((uniform ? 1 : it._list) * ratio)); });
  var r = total - lines.reduce(function (a, it) { return a + it._unit * it.qty; }, 0);
  var order = lines.slice().sort(function (a, b) { return b.qty - a.qty; });
  for (var pass = 0; pass < 50 && r !== 0; pass++) {
    var moved = false;
    for (var i = 0; i < order.length && r !== 0; i++) {
      var it = order[i], sgn = r > 0 ? 1 : -1;
      if (it.qty > 0 && Math.abs(r) >= it.qty && (sgn > 0 || it._unit > 0)) { it._unit += sgn; r -= sgn * it.qty; moved = true; }
    }
    if (!moved) break;
  }
  var sub = 0;
  lines.forEach(function (it) {
    it.unitPrice = it._unit; it.subtotal = it._unit * it.qty; sub += it.subtotal;
    var lp = it._list;
    if (lp !== '' && lp > 0 && it._unit !== lp) {
      var disc = Math.round(it._unit * 1000 / lp) / 100;   // 折數（6＝6折），留兩位
      if (disc > 0 && disc <= 10 && Math.round(lp * disc / 10) === it._unit) { it.listPrice = lp; it.discount = String(disc); }
      else { it.listPrice = it._unit; it.discount = ''; }
    } else { it.listPrice = (lp !== '' && lp > 0) ? lp : it._unit; it.discount = ''; }
    delete it._list; delete it._unit;
  });
  var avg = qtyTotal > 0 ? Math.round(total / qtyTotal * 100) / 100 : 0;
  var note = '單價依廠務訂單總金額 ' + total + ' 換算（' + (uniform ? '每瓶平均 ' + avg : '牌價合計 ' + Math.round(listSum) + '，每瓶平均 ' + avg) + '），各款實際單價請確認後修改'
    + (r !== 0 ? '；⚠ 換算後總計 ' + sub + ' 與廠務總金額差 ' + r + ' 元（瓶數分不平均），請調整單價' : '');
  return { sub: sub, note: note, residual: r };
}
// 牌價查找：公版 ownbrand_products（名稱＋容量）→ 代工客戶 products（公司名＋品名＋規格）→ ''
function fxPriceCtx_() {
  var ctx = { ob: [], products: [], companies: [] };
  try { ctx.ob = v2ReadAll_(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS); } catch (e) {}
  try { var cd = handleGetCompanyData_({ refresh: true }); ctx.products = cd.products || []; ctx.companies = cd.companies || []; } catch (e) {}
  return ctx;
}
function fxLookupPrice_(ctx, clientName, name, vol) {
  var nk = fxKey_(name), vk = fxKey_(vol);
  for (var i = 0; i < ctx.ob.length; i++) {
    var p = ctx.ob[i];
    if (String(p.active).toUpperCase() === 'N') continue;
    if (fxKey_(p.name) === nk && (!vk || fxKey_(fxVolMl_(p.volume)) === vk) && fxNum_(p.list_price) !== '') {
      // 2026-10-12：舊價客戶（島羽／downstairs）用漲價前牌價
      if (ctx.legacy === undefined) { try { ctx.legacy = legacyPriceMap_(); } catch (e) { ctx.legacy = {}; } }
      var lg = ctx.legacy[String(p.sku_id)];
      if (lg > 0 && isLegacyClientName_(clientName)) return lg;
      return fxNum_(p.list_price);
    }
  }
  var cid = '';
  for (var j = 0; j < ctx.companies.length; j++) if (fxKey_(ctx.companies[j].name) === fxKey_(clientName)) { cid = String(ctx.companies[j].company_id); break; }
  if (!cid) return '';   // 客戶沒有自己的價目表就不猜別家的價
  for (var k = 0; k < ctx.products.length; k++) {
    var q = ctx.products[k];
    if (String(q.company_id) !== cid) continue;
    if (fxKey_(q.name) === nk && (!vk || fxKey_(fxVolMl_(q.spec)) === vk || !fxVolMl_(q.spec)) && fxNum_(q.unit_price) !== '') return fxNum_(q.unit_price);
  }
  return '';
}

// action: factorySync {} → 回 {ok, synced:n, imported:[...], mismatches:[...], errors:[...]}
// 複檢 0923：同步中旗標（CacheService，5.5 分鐘自動失效）＋短暫 ScriptLock 做「檢查並設定」。
//   原本整段抱著 ScriptLock 去打廠務 API（extGetOrders 可能 10～30 秒），期間別人存報價單／訂單進度等鎖等到逾時；
//   而且內層呼叫（handleUpdateOrderStatus_／handleCreateQuote_）自己 releaseLock 會把外層的鎖一起放掉，鎖本來就擋不住重疊。
function fxSyncBegin_(key) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try {
    var c = null; try { c = CacheService.getScriptCache(); } catch (e) { c = null; }
    if (!c) return true;
    if (c.get(key)) return false;
    c.put(key, String(new Date().getTime()), 330);
    return true;
  } finally { lock.releaseLock(); }
}
function fxSyncEnd_(key) { try { CacheService.getScriptCache().remove(key); } catch (e) {} }
function handleFactorySync_(params) {
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  if (!fxSyncBegin_('FX_SYNC_BUSY')) return { ok: false, busy: true, error: '另一個同步正在進行，稍後再試' };
  try {
    var r = fxCall_('extGetOrders', { fresh: '1' });
    if (!r || !r.ok) return { ok: false, error: '讀取廠務失敗：' + ((r && r.error) || '無回應') };
    var orders = r.orders || [], shipRows = r.shipments || [];
    var map = fxMapAll_();
    var links = fxLinksAll_();
    var byFx = {}, byQ = {};
    links.forEach(function (l) {
      if (l.factory_order_no && String(l.factory_status || '') !== '廠務已刪除') byFx[String(l.factory_order_no)] = l;   // 已標刪除的號碼可能被新單用走，不再拿來認
      byQ[String(l.quote_no)] = l;
    });
    var osAll = v2ReadAll_(SHEET_ORDER_STATUS, ORDER_STATUS_HEADERS);
    var osBy = {}; osAll.forEach(function (o) { osBy[String(o.quote_no)] = o; });
    var ships = v2ReadAll_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS);
    var customers = []; try { customers = v2ReadAll_(SHEET_CUSTOMERS, CUSTOMERS_HEADERS); } catch (e) {}
    var shipMap = fxShippingMap_();
    var finMap = fxQuoteFinMap_();
    var now = tpeNow_();
    var synced = 0, imported = [], mismatches = [], errors = [], shipChanged = 0, linkChanged = 0, paused = [], goneMarked = [], healed = [], shipRemoved = 0, osChanged = 0;
    var unlinked = [], redirected = [];
    var seenFx = {}, touchedQ = {};
    // 整包一筆出貨紀錄都沒有、但這邊明明有同步寫過的 [FX:] 列 → 八成是廠務那次讀出貨紀錄失敗，這輪不清任何出貨列
    var shipsTrusted = shipRows.length > 0 || !ships.some(function (s0) { return String(s0.note || '').indexOf('[FX:') === 0; });
    orders.forEach(function (o) { seenFx[String(o.orderNo)] = true; });

    orders.forEach(function (o) {
      try {
        var quoteNo = String(o.qsQuoteNo || '').trim();
        var needMark = false;
        // 2026-12-01 取代舊單：廠務的對應報價單號還是舊單（廠務 API 不給改已對應的單號），連結表記著新單、replaced_from＝這個舊單號 → 改認新單
        if (quoteNo) {
          var lkRep = byFx[String(o.orderNo)];
          if (lkRep && String(lkRep.quote_no) !== quoteNo && String(lkRep.replaced_from || '').trim() === quoteNo) {
            redirected.push(o.orderNo + '：' + quoteNo + '→' + lkRep.quote_no);
            quoteNo = String(lkRep.quote_no);
          }
        }
        if (!quoteNo) {
          // AI 欄空白：①報價系統推過去的單（建單人員/備註帶報價單號）②連結表記著這張單號——但訂單號會被廠務回收，要確認是同一張
          var pq = fxPushedQuoteNoOf_(o);
          var lk = byFx[String(o.orderNo)];
          var pqL = pq ? byQ[pq] : null;
          var pqLinked = (pqL && String(pqL.factory_status || '') !== '廠務已刪除') ? String(pqL.factory_order_no || '') : '';
          if (pq && finMap[pq] && pqLinked && pqLinked !== String(o.orderNo) && seenFx[pqLinked]) {
            // 同一張報價單已經連著另一張還在的廠務單（例：同仁複製了推過去的單）→ 不接、不匯入，提示一下
            errors.push(o.orderNo + '：看起來是報價單 ' + pq + ' 推過去的，但 ' + pq + ' 已連結廠務訂單 ' + pqLinked + '（可能是同仁複製出來的單，請確認）');
            return;
          }
          if (pq && finMap[pq]) { quoteNo = pq; needMark = true; }
          else if (lk) {
            var qf0 = finMap[String(lk.quote_no)] || {};
            var lf0 = {}; try { lf0 = JSON.parse(lk.factory_fin_json || '{}') || {}; } catch (e) { lf0 = {}; }
            // 同一位客戶：上次同步記下的廠務客戶名／對照表換算回來的報價系統客戶名／名字本身，任一個對得上就是
            var sameClient = fxSameClient_(o.client, lf0.client) || fxSameClient_(fxClientToQs_(map, o.client, customers), qf0.client) || fxSameClient_(o.client, qf0.client);
            if (sameClient) { quoteNo = String(lk.quote_no); needMark = true; }
            else {
              // 同一個訂單號換成了別的客戶的新單（原單被刪、號碼被回收）→ 舊連結標「廠務已刪除」，這張當未連結處理
              fxLinkUpsert_(String(lk.quote_no), { factory_status: '廠務已刪除', fin_mismatch: '', ship_json: '', note: '廠務訂單 ' + o.orderNo + ' 原單已刪除（號碼被新單 ' + (o.client || '') + ' 用走）' });
              goneMarked.push(String(lk.quote_no)); delete byFx[String(o.orderNo)];
            }
          }
        }
        if (needMark) {
          var mk0 = fxCall_('extMarkImported', { orderNo: o.orderNo, quoteNo: quoteNo });
          if (mk0 && mk0.ok) healed.push(o.orderNo + '→' + quoteNo); else errors.push(o.orderNo + '：補回對應報價單號失敗（' + ((mk0 && mk0.error) || '無回應') + '）');
        }
        if (!quoteNo) {
          // 2026-12-01 Molly 選「改成提醒，不自動開單」：同仁在廠務建的有金流訂單，原本每小時自動開成草稿報價單——
          //   同仁也在報價系統開了單（先開或後開）就變成同一筆生意兩張；自動開的那張單價常是 $0（廠務當下沒填金額）。
          //   現在只列進「廠務有單、報價系統還沒對到」提醒清單（訂單追蹤頁上方），由人「連到既有報價單」或「一鍵建立」（factoryImportOne）。
          if (fxShouldImport_(o)) unlinked.push(fxUnlinkedSummary_(o));   // 舊單／寄售單／報價系統推過去的單照舊不列
          return;
        }
        touchedQ[quoteNo] = String(o.orderNo);
        var qf = finMap[quoteNo] || {};
        var qStatus = String(qf.status || '');
        // 複檢 0923：報價單已刪除／純報價 → 不再往訂單追蹤／出貨紀錄寫任何東西（原本每小時照寫，已刪的單會長回殘留列）
        if (qStatus === '已刪除' || qStatus === '純報價') {
          var pr = fxLinkUpsert_(quoteNo, { factory_order_no: o.orderNo, factory_status: o.status || '', factory_lot: o.lot || '', fin_mismatch: '',
            note: '報價單' + qStatus + '：已停止同步（廠務訂單 ' + o.orderNo + ' 還在，要不要刪請跟同仁確認）', last_sync: now });
          if (pr && pr.changed) linkChanged++;
          paused.push({ quote_no: quoteNo, factory_order_no: o.orderNo, status: qStatus });
          return;
        }
        var os = osBy[quoteNo] || null;
        var mis = fxFinCompare_(os, o, shipMap[quoteNo] || 0, fxConv_(!!shipMap.__excl[quoteNo], qf.gt, qf.tax));
        var sres = fxSyncShipments_(quoteNo, o, shipRows, ships, { noRemove: !shipsTrusted });
        shipChanged += sres.changed; shipRemoved += (sres.removed || 0);
        // 出貨以廠務為主：全部出清（狀態＝已出貨，或每款都沒有寄倉餘量）→ 實際出貨日
        var allOut = String(o.status) === '已出貨' || ((Number(o.shipBatches) || 0) > 0 && (o.items || []).length > 0 &&
          (o.items || []).every(function (it) { return (Number(it.remainStock) || 0) === 0; }));
        var actual = allOut ? (o.lastShipDate || (o.shipDateConfirmed ? o.actualDeliveryDate : '') || '') : '';
        var prevFxActual = String((byQ[quoteNo] && byQ[quoteNo].factory_ship_actual) || '');
        if (actual && os && !os.ship_date_actual) {
          try { handleUpdateOrderStatus_({ quote_no: quoteNo, fields: { ship_date_actual: actual } }); os.ship_date_actual = actual; osChanged++; } catch (e) { errors.push(quoteNo + '：回寫實際出貨日失敗 ' + e.message); }
        } else if (actual && os && os.ship_date_actual && prevFxActual && String(os.ship_date_actual) === prevFxActual && actual !== prevFxActual) {
          // 之前是同步幫忙填的日期、廠務後來改了 → 跟著改（Molly 自己改過的日期不碰）
          try { handleUpdateOrderStatus_({ quote_no: quoteNo, fields: { ship_date_actual: actual } }); os.ship_date_actual = actual; osChanged++; } catch (e) { errors.push(quoteNo + '：更新實際出貨日失敗 ' + e.message); }
        }
        var lr = fxLinkUpsert_(quoteNo, {
          factory_order_no: o.orderNo, factory_status: o.status || '', factory_lot: o.lot || '',
          factory_ship_est: o.deliveryDate || '', factory_ship_actual: actual || (o.shipDateConfirmed ? o.actualDeliveryDate : ''),
          factory_fin_json: JSON.stringify({ total: o.total, depositAmount: o.depositAmount, depositPaidDate: o.depositPaidDate, finalAmount: o.finalAmount,
            finalPaidDate: o.finalPaidDate, finalAdjusted: !!o.finalAdjusted, finalAdjustedAmount: o.finalAdjustedAmount, depositStatus: o.depositStatus, pm: o.pm, client: o.client,
            shipFee: fxNum_(o.shipFee), shipFeePayer: String(o.shipFeePayer || ''), shipCost: fxShipCostOf_(o) }),
          fin_mismatch: mis.join('；'),
          ship_json: JSON.stringify({ orderNo: o.orderNo, client: o.client, lot: o.lot || '', pm: o.pm || '', items: (o.items || []).map(function (it) { return { product: it.product, volume: it.volume, bottleType: it.bottleType, qty: it.qty, shipped: it.shipped || 0 }; }), batches: sres.batches }),
          last_sync: now
        });
        if (lr && lr.changed) linkChanged++;
        if (mis.length) mismatches.push({ quote_no: quoteNo, factory_order_no: o.orderNo, items: mis });
        synced++;
      } catch (e) { errors.push((o && o.orderNo) + '：' + (e && e.message || e)); }
    });
    // 複檢 0923：連結著、但廠務那張已經不見了（被刪）→ 標「廠務已刪除」、清掉過期的金額不符提示（只在這次真的有抓到訂單時判斷）
    if (orders.length) {
      Object.keys(byFx).forEach(function (fxNo) {
        if (seenFx[fxNo]) return;
        var l = byFx[fxNo];
        if (String(l.factory_status || '') === '廠務已刪除') return;
        if (touchedQ[String(l.quote_no)] && touchedQ[String(l.quote_no)] !== fxNo) return;   // 這張報價單本輪已接上別張廠務單
        fxLinkUpsert_(String(l.quote_no), { factory_status: '廠務已刪除', fin_mismatch: '', note: '廠務訂單 ' + fxNo + ' 已不在廠務系統（被刪除）' });
        goneMarked.push(String(l.quote_no)); linkChanged++;
      });
    }
    try { PropertiesService.getScriptProperties().setProperty('FACTORY_LAST_SYNC', now); } catch (e) {}
    // 提醒清單只在這次真的有抓到廠務訂單時更新（廠務讀取失敗回空清單時不要把提醒洗掉）
    var unl = orders.length ? fxUnlinkedSave_(unlinked, unlinked.length, now) : fxUnlinkedList_();
    return { ok: true, synced: synced, imported: imported, mismatches: mismatches, shipChanged: shipChanged, shipRemoved: shipRemoved, osChanged: osChanged,
      linkChanged: linkChanged, paused: paused, gone: goneMarked, healed: healed, errors: errors, at: now,
      unlinked: Number(unl.total) || 0, redirected: redirected };
  } finally { fxSyncEnd_('FX_SYNC_BUSY'); }
}

// ── 排程 ──────────────────────────────────────────────
function runFactorySync() {
  if (!fxConfigured_()) return;
  // 複檢 0923：排程不走 doPost，MAIN_COLS／ITEM_COLS 的動態欄位對應要自己先解析（不然主表搬過欄時會讀／寫錯欄）
  try { if (typeof ssCacheReset_ === 'function') ssCacheReset_(); } catch (e) {}
  try { if (typeof resolveColMaps_ === 'function') resolveColMaps_(); } catch (e) {}
  // 2026-12-10 Molly：以廠務為主後，停掉「廠務→報價系統」的狀態／出貨抄回與金額比對（handleFactorySync_）；推單、寄售、主檔同步照舊
  // 2026-09-23：寄售帳也跟著每小時同步（以廠務為主）；失敗不影響上面訂單同步
  try { var c = handleFactoryConsignSync_({}); Logger.log('consign: ' + JSON.stringify(c).slice(0, 500)); } catch (e) { Logger.log('runFactorySync consign error: ' + e); }
  // 2026-12-09 階段 1b：客戶／公版酒／代工價目跟著每小時從廠務主檔同步（主檔沒變就跳過）
  try { var ms = syncFactoryMasters_({}); Logger.log('masters: ' + JSON.stringify(ms).slice(0, 500)); } catch (e) { Logger.log('runFactorySync masters error: ' + e); }
}
function setupFactorySyncTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'runFactorySync') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('runFactorySync').timeBased().everyHours(1).create();
  return 'runFactorySync 每小時觸發已建立';
}
function handleFactorySetupTrigger_() { return { ok: true, result: setupFactorySyncTrigger() }; }

// ── 連結廠務「已有」的訂單（上線前同仁就建好的舊單，跟既有報價單手動對上）──────
// action: factoryUnlinkedOrders {} → 有金流兩型、AI 欄空白、factory_links 也沒有的廠務訂單摘要
function handleFactoryUnlinkedOrders_(params) {
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var r = fxCall_('extGetOrders', { fresh: '1' });
  if (!r || !r.ok) return { ok: false, error: '讀取廠務失敗：' + ((r && r.error) || '無回應') };
  var linked = {};
  fxLinksAll_().forEach(function (l) { if (l.factory_order_no) linked[String(l.factory_order_no)] = true; });
  var list = (r.orders || []).filter(function (o) {
    return !String(o.qsQuoteNo || '').trim() && !linked[String(o.orderNo)] && FX_IMPORT_TYPES.indexOf(String(o.orderType)) >= 0
      && !fxIsConsignOrder_(o) && !fxPushedQuoteNoOf_(o);   // 複檢 0923：寄售單走寄售帳；推過去的單已經有主
  }).map(function (o) {
    return { orderNo: o.orderNo, client: o.client, orderType: o.orderType, status: o.status, lot: o.lot || '', deliveryDate: o.deliveryDate || '',
      total: o.total, createdAt: fxParseTw_(o.createdAt) || o.createdAt,
      items: (o.items || []).map(function (it) { return it.product + '×' + it.qty; }).join('、') };
  });
  list.sort(function (a, b) { return String(b.orderNo).localeCompare(String(a.orderNo)); });
  return { ok: true, orders: list, since: fxImportSince_() };
}
// action: factoryLinkExisting {quote_no, factory_order_no} → 廠務 AI 欄回填＋factory_links 建列（不建新訂單）；接著跑一次同步把狀態抓回來
function handleFactoryLinkExisting_(params) {
  var quoteNo = String(params.quote_no || params.quoteNo || '').trim();
  var orderNo = String(params.factory_order_no || params.orderNo || '').trim();
  if (!quoteNo || !orderNo) throw new Error('缺少 quote_no 或 factory_order_no');
  var cur = fxLinksAll_().filter(function (l) { return String(l.quote_no) === quoteNo && l.factory_order_no; })[0];
  if (cur && String(cur.factory_order_no) !== orderNo) return { ok: false, error: '這張報價單已連結廠務訂單 ' + cur.factory_order_no };
  // 2026-12-09 階段 1：連結時一起把【報價單備註】段帶到廠務（廠務 extMarkImported 只換這一段，同仁寫的不動）。
  //   標準報價單才帶；自訂報價單（讀不到 getQuoteById）先不帶，要帶哪些內容待 Molly 決定。
  var mkp = { orderNo: orderNo, quoteNo: quoteNo };
  try {
    var qq = handleGetQuoteById_({ quoteNo: quoteNo });
    if (qq && qq.ok && qq.quote) mkp.noteSection = fxQuoteNoteSection_(qq.quote);
    else { var cs = fxCustomNoteSection_(quoteNo); if (cs !== null) mkp.noteSection = cs; }
  } catch (e) {}
  var mk = fxCall_('extMarkImported', mkp);
  if (!mk || !mk.ok) return { ok: false, error: '廠務回填失敗：' + ((mk && mk.error) || '無回應') };
  fxLinkUpsert_(quoteNo, { factory_order_no: orderNo, source: 'link', note: '手動連結廠務既有訂單' });
  try { logChange_('factoryLinkExisting', quoteNo, { factory_order_no: orderNo }); } catch (e) {}
  fxUnlinkedDrop_(orderNo);   // 2026-12-01：提醒清單當場拿掉這張（不用等下一次同步）
  // 複檢 0923：原本這裡直接跑一次完整同步（10～30 秒），前端 25 秒就逾時、明明連好了卻顯示失敗 → 改由前端接著另外叫 factorySync
  return { ok: true, quote_no: quoteNo, factory_order_no: orderNo };
}

// ═══ 2026-09-09 Molly：「報價單資訊有更改，訂單追蹤要跟著一起更新」═══════════════════
// 付款條件文字 → {dep, bal}（跟 v2_extensions 的 orderPayFromQuote_ 同一套規則，但吃文字不讀表，才能整批一次算）
function fxParsePay_(detail, gt) {
  var s = String(detail || '').replace(/<br\s*\/?>/gi, '\n');
  if (!s) return null;
  s = s.replace(/\$?[\d,]+(?:\.\d+)?\s*元（未稅）／\s*(\$?[\d,]+(?:\.\d+)?)\s*元（含稅）/g, '$1 元整');   // 2026-10-01：未稅／含稅並列寫法 → 換回含稅金額再讀（同前端 ordPayFromQuote）
  // 複檢 0923：自訂條款（客戶主檔付款習慣帶進來的 Tab3）常見寫法——「無訂金；驗收後 7 天內付尾款 100%」「訂金 50%，尾款 50%」
  //   跟前端 ordDepositPct（05_orders.js）同一套判斷
  if (!/支付訂金|支付(?:全額)?款項新台幣/.test(s)) {
    var g = Math.round(Number(gt) || 0);
    if (!(g > 0)) return null;
    if (/(無|免|不收|不付|不需)\s*訂金/.test(s) || /訂金\s*0+\s*%/.test(s)) return { dep: 0, bal: g };
    var mp = s.match(/訂金\s*(\d{1,3}(?:\.\d+)?)\s*%/);
    if (mp) {
      var pct = parseFloat(mp[1]);
      if (!(pct > 0 && pct < 100)) return null;
      var mb = s.match(/尾款\s*(\d{1,3}(?:\.\d+)?)\s*%/);
      if (mb && Math.round(parseFloat(mb[1]) + pct) !== 100) return null;
      var d0 = Math.round(g * pct / 100);
      return { dep: d0, bal: g - d0 };
    }
    return null;
  }
  if (!/支付訂金/.test(s)) {
    var mFull = s.match(/支付(?:全額)?款項新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/);
    if (!mFull) return null;
    var mPct = s.match(/元整\s*之\s*(\d+(?:\.\d+)?)\s*%/);
    if (mPct && Math.round(parseFloat(mPct[1])) !== 100) return null;
    var full = Math.round(parseFloat(String(mFull[1]).replace(/,/g, '')) || 0);
    if (gt > 0 && full !== Math.round(gt)) return null;
    return { dep: 0, bal: full };
  }
  var mDep = s.match(/支付訂金(?:總計)?新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/);
  if (!mDep) return null;
  var dep = Math.round(parseFloat(String(mDep[1]).replace(/,/g, '')) || 0);
  var mBal = s.match(/支付尾款新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/);
  var bal;
  if (mBal) bal = Math.round(parseFloat(String(mBal[1]).replace(/,/g, '')) || 0);
  else if (/無須另付尾款/.test(s)) bal = 0;
  else return null;
  if (gt > 0 && (dep + bal) !== Math.round(gt)) return null;
  return { dep: dep, bal: bal };
}
// 讀一次報價單主表 → { quoteNo: {client, status, gt, pay} }
function fxQuoteFinMap_() {
  var m = {};
  var sh = ssApp_().getSheetByName(SHEET_MAIN);
  if (!sh || sh.getLastRow() < 2) return m;
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, effW_(sh, MAIN_HEADERS)).getValues();
  data.forEach(function (r) {
    var no = String(r[MAIN_COLS.quoteNo - 1] || ''); if (!no) return;
    var gt = Math.round(Number(r[MAIN_COLS.grandTotal - 1]) || 0);
    m[no] = { client: String(r[MAIN_COLS.clientName - 1] || ''), status: String(r[MAIN_COLS.status - 1] || ''), gt: gt,
      tax: Math.round(Number(r[MAIN_COLS.taxAmount - 1]) || 0),
      pay: fxParsePay_(r[MAIN_COLS.paymentDetail - 1], gt) };
  });
  return m;
}
// 算這一列該改什麼：回 {fields, changed}（changed 空＝不用動）
function fxOrderStatusDiff_(os, q) {
  var fields = {}, changed = [];
  if (!q) return { fields: fields, changed: changed };
  // 2026-12-01 Molly（日富一日）：訂單總額刻意記成未稅（＝報價單總計－稅額，實收未稅；72 LANE 同例）→ 存報價單時不蓋回含稅，
  //   訂金／尾款也不照付款條件（含稅）重算。報價單金額真的改了（未稅總計對不上）才照一般規則走。
  if (q.tax > 0 && String(os.grand_total == null ? '' : os.grand_total).trim() !== '' && Math.round(Number(os.grand_total) || 0) === q.gt - q.tax) return { fields: fields, changed: changed };
  var gtChanged = q.gt > 0 && Math.round(Number(os.grand_total) || 0) !== q.gt;
  if (gtChanged) { fields.grand_total = q.gt; changed.push('總額 ' + (os.grand_total === '' ? '—' : os.grand_total) + '→' + q.gt); }
  // 複檢 0923：已經收到的錢不改——訂金收款日有填＝訂金金額凍結、差額放尾款；尾款收款日也有填＝兩腿都不動（只更新總額）
  var depPaid = !!String(os.deposit_date || '').trim(), finPaid = !!String(os.final_date || '').trim();
  var curDep = fxNum_(os.deposit_amt), curFin = fxNum_(os.final_amt);
  var want = null;
  if (finPaid) want = null;
  else if (depPaid) { if (gtChanged && curDep !== '') want = { dep: curDep, bal: Math.max(0, q.gt - curDep), why: '（訂金已收，差額放尾款）' }; }
  else if (q.pay) want = { dep: q.pay.dep, bal: q.pay.bal, why: '' };
  else if (gtChanged && curFin !== '') {
    // 付款條件讀不出來：原本只改總額、訂金尾款不動 → 訂金＋尾款≠總額，推到廠務的金額也對不起來。改成訂金不動、尾款＝總額−訂金
    want = { dep: curDep === '' ? '' : curDep, bal: Math.max(0, q.gt - (curDep === '' ? 0 : curDep)), why: '（付款條件讀不出來：訂金不動，尾款跟著總額調）' };
  }
  if (want) {
    // 全額型（訂金 0）而追蹤列訂金空白＝同一個意思（空＝沒有訂金這回事），不要把空白硬寫成 0（今日待辦／月報的「待收訂金」判斷靠這個分別）
    var depSame = want.dep === '' || (curDep === want.dep) || (want.dep === 0 && curDep === '');
    if (!depSame) { fields.deposit_amt = want.dep; changed.push('訂金 ' + (os.deposit_amt === '' ? '—' : os.deposit_amt) + '→' + want.dep + want.why); }
    if (curFin !== want.bal) { fields.final_amt = want.bal; changed.push('尾款 ' + (os.final_amt === '' ? '—' : os.final_amt) + '→' + want.bal + want.why); }
  }
  return { fields: fields, changed: changed };
}
// 報價單存檔（updateQuote）後呼叫：訂單追蹤的 總額／訂金／尾款 依報價單重算。
//   總額＝報價單總計；訂金／尾款＝從付款條件文字解析（解析不出來就不動這兩欄）。
//   ⚠ 只更新「已存在」的訂單追蹤列（不新建：純報價單／還沒建追蹤的單不碰）；日期欄一律不動。
function syncOrderStatusFromQuote_(quoteNo) {
  var q = fxQuoteFinMap_()[String(quoteNo)];
  if (!q) return { ok: false, error: '找不到報價單' };
  if (q.status === '純報價' || q.status === '已刪除') return { ok: true, changed: [], skipped: q.status };
  var os = fxOrderStatusOf_(quoteNo);
  if (!os) return { ok: true, changed: [], skipped: 'no-order-status' };
  var d = fxOrderStatusDiff_(os, q);
  if (!d.changed.length) return { ok: true, changed: [] };
  handleUpdateOrderStatus_({ quote_no: quoteNo, fields: d.fields });
  try { logChange_('syncOrderStatusFromQuote', quoteNo, d.fields); } catch (e) {}
  return { ok: true, changed: d.changed, fields: d.fields };
}
// action: resyncOrderStatusFromQuotes {dry:'1'?} → 全部訂單追蹤列重算一遍（一次性補救／定期核對用）。主表只讀一次，20 幾張單幾秒內做完。
function handleResyncOrderStatusFromQuotes_(params) {
  var dry = params && String(params.dry || '') === '1';
  var qm = fxQuoteFinMap_();
  var all = v2ReadAll_(SHEET_ORDER_STATUS, ORDER_STATUS_HEADERS);
  var out = [], errors = [];
  all.forEach(function (row) {
    var no = String(row.quote_no || ''); if (!no) return;
    var q = qm[no]; if (!q || q.status === '純報價' || q.status === '已刪除') return;
    try {
      var d = fxOrderStatusDiff_(row, q);
      if (!d.changed.length) return;
      if (!dry) { handleUpdateOrderStatus_({ quote_no: no, fields: d.fields }); try { logChange_('syncOrderStatusFromQuote', no, d.fields); } catch (e) {} }
      out.push({ quote_no: no, client: q.client, changed: d.changed, parsed: !!q.pay });
    } catch (e) { errors.push(no + '：' + (e && e.message || e)); }
  });
  return { ok: true, dry: dry, updated: out, errors: errors };
}

// ===================================================================
// 寄售 × 廠務（2026-09-23，Molly 決議「以廠務為主，報價系統自動跟」）
//   廠務 v3.71 起提供 extConsignLedger（QS_LINK_KEY、唯讀）：經銷商設定＋門市在庫異動＋牌價＋對帳單摘要。
//   這裡每小時（runFactorySync 內）＋寄售頁「⟳ 同步廠務」把廠務的
//     進貨→in／進貨取消→adjust(負)／售出→out／退貨→return／損耗→adjust(負)／盤點修正→adjust(±)
//   寫進 consign_ledger；note 開頭帶 [FXC:<廠務異動ID>|<廠務訂單#批次>] 當冪等識別（同 ID 永不重寫）。
//   起點＝Script Property FACTORY_CONSIGN_SINCE（yyyy-MM-dd HH:mm:ss，預設 2026-09-16 00:00:00）：
//   之前廠務那 17 筆島羽 Molly 已手動登過，不重複匯入（她 2026-09-23 拍板）。
//   過渡期「兩邊都登」的保險：同客戶＋同酒款＋同類型＋同數量、日期差 7 天內、還沒帶 [FXC:] 的手動列
//   → 只在那列 note 補標記、不新增（例：廠務之後補登特規單，不會跟她已登的那筆重複）。
//   客戶對照：factory_map kind='consign_client'（qs_name＝consign_customers.customer_id、factory_name＝經銷商鍵）；
//   沒設定的用名字自動配（去「經銷商－」前綴、去空白、參／叁同視、前綴包含），唯一配到才算、並自動寫進 factory_map。
//   酒款對照：廠務系統名去尾巴 V2 → 「<酒名>|<規格>」＝ownbrand_products.sku_id；也可 factory_map kind='product' 手動指定。
//   ⚠ 只會「新增／補標記」consign_ledger，不刪不改數量；廠務端刪出貨會自己寫「進貨取消」負數列，這邊照樣同步進來。
//   2026-09-23 晚 Molly 決定：①售出單價以報價系統為準（公版牌價×這位客戶的折數／例外折）——廠務的成交單價不一樣時列進 priceDiff
//     提醒請同仁把廠務的折扣率改成跟報價系統一樣；報價系統算不出來才退用廠務的（priceFallback）
//     ②月結請款兩邊都留：getFactoryConsignDealers 一併回廠務對帳單摘要（statements），寄售頁月結時提示「廠務這期已結清」防重複請款
// ===================================================================
var FXC_TAG_RE = /\[FXC:([^\]|\s]+)(?:\|([^\]]*))?\]/;
var FXC_TYPE_MAP = { '進貨': 'in', '進貨取消': 'adjust', '售出': 'out', '退貨': 'return', '損耗': 'adjust', '盤點修正': 'adjust' };
var FXC_SINCE_DEFAULT = '2026-09-16 00:00:00';
// 複檢 0923：「過渡期補標記」只認上線前（兩邊都手動登的年代）的手動列；上線後在報價系統手登的列不再拿來抵廠務的新異動
var FXC_GOLIVE_DEFAULT = '2026-09-23T12:40:00+08:00';
var FXC_NO_LINK = '-';   // factory_map consign_client 的 factory_name＝'-'：Molly 選了「不連結廠務」，自動配對也跳過這位客戶
function fxcGoLive_() { try { return String(PropertiesService.getScriptProperties().getProperty('FACTORY_CONSIGN_GOLIVE') || '').trim() || FXC_GOLIVE_DEFAULT; } catch (e) { return FXC_GOLIVE_DEFAULT; } }
function fxcSince_() { try { return String(PropertiesService.getScriptProperties().getProperty('FACTORY_CONSIGN_SINCE') || '').trim() || FXC_SINCE_DEFAULT; } catch (e) { return FXC_SINCE_DEFAULT; } }
function fxcLastSync_() { try { return String(PropertiesService.getScriptProperties().getProperty('FACTORY_CONSIGN_LAST_SYNC') || ''); } catch (e) { return ''; } }
function fxcTagOf_(note) { var m = String(note || '').match(FXC_TAG_RE); return m ? m[1] : ''; }
// 名字比對用的鍵：去經銷商前綴、去空白、小寫、參→叁、只留中英數
function fxcNameKey_(s) { return fxKey_(String(s || '').replace(FX_CLIENT_PREFIX_RE, '')).replace(/參/g, '叁').replace(/[^0-9a-z一-鿿]/g, ''); }
// 一位客戶對多家廠務經銷商時，備註要標的分店名：「經銷商－誠品生活_南西店」→「南西店」（去經銷商前綴；「客戶名_」或「客戶名」開頭也去掉；剩空白就用整個名字）
function fxcBranchLabel_(label, customers, cid) {
  var s = String(label || '').replace(FX_CLIENT_PREFIX_RE, '').trim();
  var cname = '';
  (customers || []).some(function (c) { if (String(c.customer_id) === String(cid)) { cname = String(c.name || '').trim(); return true; } return false; });
  var t = s;
  if (t.indexOf('_') > 0) t = t.slice(t.indexOf('_') + 1).trim();
  else if (cname && t.indexOf(cname) === 0 && t.length > cname.length) t = t.slice(cname.length).replace(/^[\s_\-－／/]+/, '').trim();
  return t || s;
}
function fxcDays_(a, b) { var ta = Date.parse(String(a).slice(0, 10) + 'T00:00:00Z'), tb = Date.parse(String(b).slice(0, 10) + 'T00:00:00Z'); if (isNaN(ta) || isNaN(tb)) return 9999; return Math.round((tb - ta) / 86400000); }
// 廠務「建立時間」（yyyy-MM-dd HH:mm:ss，台北）→ consign_ledger.created_at 的格式（yyyy-MM-ddTHH:mm:ss+08:00）
function fxcIso_(s) {
  var m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) { var t = fxParseTw_(s); m = t ? t.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/) : null; }
  if (!m) return tpeNow_();
  return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00') + '+08:00';
}
// 經銷商鍵 → consign customer_id（factory_map 優先；沒設定就用名字自動配、配到寫回 factory_map）。回 { map:{鍵:id}, auto:[…], ambiguous:{鍵:原因} }
function fxcDealerMap_(map, dealers, customers) {
  var out = {}, auto = [], ambiguous = {}, usedId = {}, blocked = {}, blockedDealers = {};
  var idCount = {}; (customers || []).forEach(function (c) { var id = String(c.customer_id); idCount[id] = (idCount[id] || 0) + 1; });
  (map || []).forEach(function (r) {
    if (String(r.kind) !== 'consign_client' || !r.qs_name) return;
    var qs = String(r.qs_name).trim(), fn = String(r.factory_name || '').trim();
    if (fn === FXC_NO_LINK) { blocked[qs] = true; usedId[qs] = FXC_NO_LINK; return; }
    if (!fn) return;
    // 手動指定也要檢查客戶代碼唯一（重複的代碼會讓兩家的帳混在一起）
    if (idCount[qs] > 1) { ambiguous[fn] = '客戶代碼 ' + qs + ' 在 consign_customers 重複了，先把代碼改成不重複再同步'; usedId[qs] = fn; return; }
    out[fn] = qs; usedId[qs] = fn;
  });
  (dealers || []).forEach(function (d) {
    var key = String(d.key || '').trim(); if (!key || out[key] || ambiguous[key]) return;
    var k1 = fxcNameKey_(key), k2 = fxcNameKey_(d.label);
    var nameHit = function (c) {
      var ck = fxcNameKey_(c.name); if (!ck) return false;
      if (ck === k1 || ck === k2) return true;
      return ck.length >= 2 && (k1.indexOf(ck) === 0 || k2.indexOf(ck) === 0 || ck.indexOf(k1) === 0 || ck.indexOf(k2) === 0);
    };
    var all = (customers || []).filter(nameHit);
    var hits = all.filter(function (c) { return !blocked[String(c.customer_id)]; });
    if (!hits.length && all.length) { blockedDealers[key] = String(all[0].name); return; }
    var ids = {}; hits.forEach(function (c) { ids[String(c.customer_id)] = String(c.name); });
    var idList = Object.keys(ids);
    if (idList.length !== 1) { if (idList.length > 1) ambiguous[key] = '名字同時像 ' + idList.map(function (i) { return ids[i]; }).join('／') + '，請到客戶設定手動指定'; return; }
    var id = idList[0];
    if (idCount[id] > 1) { ambiguous[key] = '客戶代碼 ' + id + ' 在 consign_customers 重複了（' + ids[id] + '），先把代碼改成不重複再同步'; return; }
    if (usedId[id]) { ambiguous[key] = '客戶「' + ids[id] + '」已對到廠務「' + usedId[id] + '」；如果這也是同一家（分店／物流中心），到客戶設定把它一起勾進去'; return; }
    out[key] = id; usedId[id] = key;
    auto.push({ kind: 'consign_client', qs_name: id, factory_name: key, note: '自動配對：' + ids[id] });
  });
  if (auto.length) { try { handleSaveFactoryMap_({ rows: auto }); } catch (e) {} }
  return { map: out, auto: auto, ambiguous: ambiguous, blocked: blocked, blockedDealers: blockedDealers };
}
// 廠務酒款（系統名，可能帶 V2 尾巴）＋規格 → ownbrand_products.sku_id；找不到回 ''
function fxcSkuOf_(map, products, product, volume) {
  var m = fxMapLookup_(map, 'product', 'factory_name', 'qs_name', product);   // 手動對照：qs_name 可填 sku_id 或酒名
  var name = (m || String(product || '')).replace(/\s*V\d+$/i, '').trim();
  var vol = String(volume || '').trim();
  if (products[name]) return name;                     // 對照表直接填了 sku_id
  var sku = name + '|' + vol;
  if (products[sku]) return sku;
  var nk = fxKey_(name) + '|' + fxKey_(vol);
  var keys = Object.keys(products);
  for (var i = 0; i < keys.length; i++) { var p = products[keys[i]]; if (fxKey_(p.name) + '|' + fxKey_(p.volume) === nk) return keys[i]; }
  return '';
}
function fxcMaxSerial_(ledger, date) {
  var prefix = 'CM-' + String(date).replace(/-/g, '') + '-', mx = 0;
  ledger.forEach(function (l) { var id = String(l.movement_id || ''); if (id.indexOf(prefix) === 0) { var n = parseInt(id.slice(prefix.length), 10); if (n > mx) mx = n; } });
  return mx;
}
// action: factoryConsignSync {} → 把廠務寄售帳同步進 consign_ledger（新增／補標記），回摘要
function handleFactoryConsignSync_(params) {
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  if (!fxSyncBegin_('FXC_SYNC_BUSY')) return { ok: false, busy: true, error: '另一個寄售同步正在進行，稍後再試' };
  try {
    var since = fxcSince_(), goLive = fxcGoLive_();
    var r = fxCall_('extConsignLedger', { since: since });   // 複檢 0923：先抓資料、不佔鎖（打廠務可能 10 秒以上）
    if (!r || !r.ok) return { ok: false, error: '讀取廠務寄售帳失敗：' + ((r && r.error) || '無回應') };
    var dealers = r.dealers || [], rows = (r.rows || []).slice();
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);   // 寫 consign_ledger 要跟 addConsignMovement(s) 用同一把鎖，單號（CM-日期-序號）才不會撞
    try {
      var customers = v2ReadAll_(SHEET_CONSIGN_CUSTOMERS, CONSIGN_CUSTOMERS_HEADERS);
      var dm = fxcDealerMap_(fxMapAll_(), dealers, customers);
      var map = fxMapAll_();   // 自動配對可能剛寫了新列，重讀
      // 2026-11-26：一位客戶對多家廠務經銷商（誠品 6 個門市）→ 進帳的備註標門市，明細才看得出是哪一店
      var dealerCount = {}; Object.keys(dm.map).forEach(function (k) { var c0 = String(dm.map[k]); dealerCount[c0] = (dealerCount[c0] || 0) + 1; });
      var dealerLabel = {}; dealers.forEach(function (d) { dealerLabel[String(d.key || '')] = String(d.label || d.key || ''); });
      var moneyAdj = [];   // 廠務「異動」＝金額調整（運費扣抵、代墊…）：不是庫存，不進 consign_ledger；列在摘要給 Molly 月結時手動加減
      var products = {}; v2ReadAll_(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS).forEach(function (p) { products[String(p.sku_id)] = p; });
      var sh = v2Sheet_(SHEET_CONSIGN_LEDGER, CONSIGN_LEDGER_HEADERS);
      var ledger = v2ReadAll_(SHEET_CONSIGN_LEDGER, CONSIGN_LEDGER_HEADERS);   // 陣列位置＝表列順序（列號＝i+2）
      var noteCol = CONSIGN_LEDGER_HEADERS.indexOf('note') + 1;
      var have = {}; ledger.forEach(function (l) { var t = fxcTagOf_(l.note); if (t) have[t] = 1; });
      var inserted = [], linked = [], skipped = [], unmappedDealers = {}, unmappedProducts = {}, serialByDate = {}, toAppend = [], possibleDup = [], priceFallback = [], priceDiff = [], ignoredDealers = {};
      rows.sort(function (a, b) { return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id || '').localeCompare(String(b.id || '')); });
      rows.forEach(function (fr) {
        var id = String(fr.id || '').trim(); if (!id || have[id]) return;
        if (id.indexOf('S2-') === 0) return;   // 2026-12-10 階段 2：從報價系統補登到廠務的列（報價系統本來就有），不再匯回來
        var dealerKey = String(fr.dealer || '').trim();
        var cid = dm.map[dealerKey];
        var typeRaw = String(fr.type || '').trim();
        if (typeRaw === '異動') {
          var aq = Number(fr.qty) || 0, ap = Number(fr.price) || 0;
          moneyAdj.push({ id: id, date: String(fr.date || '').slice(0, 10), dealer: dealerLabel[dealerKey] || dealerKey.replace(FX_CLIENT_PREFIX_RE, ''), customer_id: cid ? String(cid) : '',
            name: String(fr.product || ''), qty: aq, price: ap, amount: Math.round(aq * ap), note: String(fr.note || ''), operator: String(fr.operator || '') });
          return;
        }
        var type = FXC_TYPE_MAP[typeRaw];
        if (!type) { skipped.push(id + '：不認得的類型「' + fr.type + '」'); return; }
        if (!cid) {
          if (dm.blockedDealers && dm.blockedDealers[dealerKey]) ignoredDealers[dealerKey] = (ignoredDealers[dealerKey] || 0) + 1;
          else unmappedDealers[dealerKey] = (unmappedDealers[dealerKey] || 0) + 1;
          return;
        }
        var sku = fxcSkuOf_(map, products, fr.product, fr.volume);
        if (!sku) { var pk = String(fr.product || '') + '|' + String(fr.volume || ''); unmappedProducts[pk] = (unmappedProducts[pk] || 0) + 1; return; }
        var q = Math.round(Number(fr.qty) || 0);
        if (!q) { skipped.push(id + '：數量 0'); return; }
        var qty = (type === 'adjust') ? q : Math.abs(q);
        var date = String(fr.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { skipped.push(id + '：日期格式不對「' + fr.date + '」'); return; }
        var tag = '[FXC:' + id + (fr.orderNo ? '|' + String(fr.orderNo) + '#' + String(fr.seq || '') : '') + ']';
        var branch = (dealerCount[String(cid)] > 1) ? fxcBranchLabel_(dealerLabel[dealerKey] || dealerKey, customers, cid) : '';
        var noteBody = (branch ? '【' + branch + '】' : '') + '廠務' + (fr.orderNo ? ' ' + fr.orderNo + (fr.seq ? ' 第' + fr.seq + '次' : '') : '') + (fr.operator ? '／' + fr.operator : '') + (fr.note ? '：' + fr.note : '');
        // 過渡期保險（複檢 0923 收緊）：只拿「上線前」的手動列來抵；鋪貨容許 ±3 天、其他類型要同一天；
        //   挑日期最接近的一筆，同樣接近的有兩筆以上就不猜（照常新增，列進 possibleDup 讓 Molly 看）
        var best = -1, bestDiff = 99, tie = false, maxDiff = (type === 'in') ? 3 : 0;   // tie＝有另一筆「一樣接近、但不同天」的手動列
        for (var i = 0; i < ledger.length; i++) {
          var l = ledger[i];
          if (fxcTagOf_(l.note)) continue;
          if (String(l.created_at || '') >= goLive) continue;
          if (String(l.customer_id) !== String(cid) || String(l.sku_id) !== sku || String(l.type) !== type) continue;
          if (Math.round(Number(l.qty) || 0) !== qty) continue;
          var dd = Math.abs(fxcDays_(l.date, date));
          if (dd > maxDiff) continue;
          if (dd < bestDiff) { best = i; bestDiff = dd; tie = false; }
          else if (dd === bestDiff && String(l.date || '').slice(0, 10) !== String(ledger[best].date || '').slice(0, 10)) tie = true;
        }
        if (best >= 0) {
          // 同一天、一模一樣的手動列有好幾筆（例：同一天賣了兩次各 1 瓶）＝可互換，對第一筆；廠務下一筆會對到下一筆
          var newNote = (tag + ' ' + String(ledger[best].note || '')).trim();
          sh.getRange(best + 2, noteCol).setValue(newNote);
          ledger[best].note = newNote; have[id] = 1;
          linked.push({ fx: id, movement_id: String(ledger[best].movement_id), customer_id: String(cid), sku_id: sku, type: type, qty: qty });
          if (tie) possibleDup.push(id + '（' + date + ' ' + sku + ' ×' + qty + '：前後一樣近的手動列有兩筆，先對上 ' + String(ledger[best].movement_id) + '，請確認沒對錯）');
          return;
        }
        if (serialByDate[date] === undefined) serialByDate[date] = fxcMaxSerial_(ledger, date);
        serialByDate[date]++;
        var mid = 'CM-' + date.replace(/-/g, '') + '-' + ('0000' + serialByDate[date]).slice(-4);
        var unit = '';
        if (type === 'out') {
          // 售出單價以報價系統為準（Molly 2026-09-23）：公版牌價×這位客戶的折數（含單品例外折）
          var fxUnit = (fr.price !== '' && fr.price != null && !isNaN(Number(fr.price))) ? Number(fr.price) : '';
          var rp = null; try { rp = (typeof resolveConsignUnitPrice_ === 'function') ? resolveConsignUnitPrice_(cid, sku) : null; } catch (e) { rp = null; }
          var up = rp ? Number(rp.unitPrice) : 0;
          if (up > 0) {
            unit = up;
            if (fxUnit === '' || Math.round(fxUnit) !== Math.round(up)) priceDiff.push(id + '（' + date + ' ' + sku + '：廠務 ' + (fxUnit === '' ? '空白' : fxUnit) + '／報價系統 ' + up + '）');
          } else if (Number(fxUnit) > 0) {
            unit = fxUnit;
            priceFallback.push(id + '（' + sku + '：報價系統算不出單價，先用廠務的 ' + fxUnit + '）');
          } else {
            priceFallback.push(id + '（' + sku + '：兩邊都沒有單價，這筆先空白）');
          }
        }
        var cidCell = /^\d+$/.test(String(cid)) ? Number(cid) : String(cid);
        var vals = [mid, date, cidCell, sku, type, qty, unit, (tag + ' ' + noteBody).trim(), fxcIso_(fr.createdAt)];
        toAppend.push(vals);
        var obj = {}; CONSIGN_LEDGER_HEADERS.forEach(function (h, k) { obj[h] = vals[k]; }); ledger.push(obj); have[id] = 1;
        inserted.push({ fx: id, movement_id: mid, customer_id: String(cid), sku_id: sku, type: type, qty: qty, date: date });
      });
      if (toAppend.length) sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, CONSIGN_LEDGER_HEADERS.length).setValues(toAppend);
      try { SpreadsheetApp.flush(); } catch (e) {}
    } finally { lock.releaseLock(); }
    var now = tpeNow_();
    var summary = { at: now, inserted: inserted.length, linked: linked.length, unmappedDealers: unmappedDealers, unmappedProducts: unmappedProducts, ignoredDealers: ignoredDealers,
      ambiguous: dm.ambiguous, possibleDup: possibleDup.slice(0, 20), priceFallback: priceFallback.slice(0, 20), priceDiff: priceDiff.slice(0, 20), skipped: skipped.slice(0, 10),
      moneyAdj: moneyAdj.slice(0, 40) };
    try {
      var pr = PropertiesService.getScriptProperties();
      pr.setProperty('FACTORY_CONSIGN_LAST_SYNC', now);
      var sj = JSON.stringify(summary); if (sj.length < 8000) pr.setProperty('FACTORY_CONSIGN_LAST_RESULT', sj);
    } catch (e) {}
    if (inserted.length || linked.length) {
      try { logChange_('factoryConsignSync', inserted.length + '+' + linked.length, { inserted: inserted.map(function (x) { return x.movement_id + '=' + x.fx; }), linked: linked.map(function (x) { return x.movement_id + '=' + x.fx; }) }); } catch (e) {}
    }
    return { ok: true, inserted: inserted, linked: linked, skipped: skipped, unmappedDealers: unmappedDealers, unmappedProducts: unmappedProducts, ignoredDealers: ignoredDealers,
      ambiguous: dm.ambiguous, autoMapped: dm.auto, dealerMap: dm.map, dealers: dealers, possibleDup: possibleDup, priceFallback: priceFallback, priceDiff: priceDiff,
      moneyAdj: moneyAdj, since: since, goLive: goLive, at: now, factoryRows: rows.length };
  } finally { fxSyncEnd_('FXC_SYNC_BUSY'); }
}
// action: getFactoryConsignDealers {} → 廠務經銷商清單＋目前對照（給寄售頁客戶設定的下拉；只讀，不同步）
function handleGetFactoryConsignDealers_() {
  if (!fxConfigured_()) return { ok: true, configured: false, dealers: [], map: [], lastSync: '', since: fxcSince_() };
  var r = fxCall_('extConsignLedger', { since: '9999-12-31 00:00:00' });   // 只要經銷商設定，異動列一筆都不要
  if (!r || !r.ok) return { ok: false, error: '讀取廠務失敗：' + ((r && r.error) || '無回應') };
  var map = fxMapAll_().filter(function (x) { return String(x.kind) === 'consign_client'; });
  var last = null;
  try { var lr = PropertiesService.getScriptProperties().getProperty('FACTORY_CONSIGN_LAST_RESULT'); if (lr) last = JSON.parse(lr); } catch (e) { last = null; }
  // 廠務對帳單摘要（期別 yyyy-MM／狀態／請款金額／入帳日／認列單號）：寄售頁月結時提示「廠務這期已結清」，防兩邊重複請款
  var stmts = (r.statements || []).map(function (x) { return { dealer: x.dealer, period: x.period, status: x.status, amount: x.amount, paidDate: x.paidDate || '', orderNo: x.orderNo || '' }; });
  return { ok: true, configured: true, dealers: r.dealers || [], map: map, lastSync: fxcLastSync_(), since: fxcSince_(), lastResult: last, statements: stmts };
}

// ═══ 2026-11-26 Molly：「待出貨也能先開驗收單」═══════════════════════════════════
// action: getFactoryConsignPending {} → 廠務「還沒出完貨」的寄售鋪貨單（寄售頁「廠務待出貨」用）。只讀廠務訂單，不寫寄售帳、不動庫存。
//   ・寄售鋪貨單＝fxIsConsignOrder_（訂金狀態寄售／叫貨放行／0 元的經銷商出貨單）；月結認列單不是鋪貨，不列
//   ・客戶＝factory_map 的 consign_client 對照（一位客戶可對多家）；還沒對到客戶的經銷商另外回 unmapped（張數）
//   ・每款只回「還沒出貨的瓶數」（訂單數量 − 已出貨）；全部出完的單不回
//   ・nextSeq＝下一趟是第幾次出貨：先開的驗收單用「廠務單號＋第幾趟」編號，出貨進帳後明細那一批對回同一張留底
// 廠務訂單的日期 → yyyy-MM-dd（前端要拿去跟今天比、塞進日期欄）；認不得的格式回 ''
function fxcYmd_(s) {
  var str = String(s == null ? '' : s).trim();
  if (!str) return '';
  var m = str.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?![\dT])/);   // 純日期（或後面接空白＋時間）直接用
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  var t = Date.parse(str);   // 時間戳（…T16:00:00.000Z）／Date 字串 → 換算成台北的日期
  if (isNaN(t)) return '';
  return Utilities.formatDate(new Date(t), 'Asia/Taipei', 'yyyy-MM-dd');
}
function handleGetFactoryConsignPending_(params) {
  if (!fxConfigured_()) return { ok: true, configured: false, orders: [], unmapped: {} };
  var r = fxCall_('extGetOrders', { fresh: '1', types: JSON.stringify([FX_TYPE_SHIP, '自有酒款庫存出貨訂單']) });
  if (!r || !r.ok) return { ok: false, error: '讀取廠務失敗：' + ((r && r.error) || '無回應') };
  var map = fxMapAll_();
  var byDealer = {};
  map.forEach(function (m) {
    if (String(m.kind) !== 'consign_client' || !m.qs_name) return;
    var fn = String(m.factory_name || '').trim();
    if (fn && fn !== FXC_NO_LINK) byDealer[fn] = String(m.qs_name).trim();
  });
  var products = {};
  try { v2ReadAll_(SHEET_OWNBRAND_PRODUCTS, OWNBRAND_PRODUCTS_HEADERS).forEach(function (p) { products[String(p.sku_id)] = p; }); } catch (e) {}
  var maxSeq = {};
  (r.shipments || []).forEach(function (s) { var k = String(s.orderNo || ''), q = Math.floor(Number(s.seq)) || 0; if (k && q > (maxSeq[k] || 0)) maxSeq[k] = q; });
  var out = [], unmapped = {};
  (r.orders || []).forEach(function (o) {
    if (!o || String(o.orderType || '') === FX_TYPE_CONSIGN_SETTLE || !fxIsConsignOrder_(o)) return;
    var st = String(o.status || '').trim();
    if (st === '已出貨' || /取消|作廢/.test(st)) return;
    var items = [];
    (o.items || []).forEach(function (it) {
      var ordered = Math.floor(Number(it.qty)) || 0, shipped = Math.max(0, Math.floor(Number(it.shipped)) || 0), remain = ordered - shipped;
      if (!it.product || remain <= 0) return;
      var sku = fxcSkuOf_(map, products, it.product, it.volume);
      var p = sku ? products[sku] : null;
      items.push({ sku_id: sku || '', name: p ? String(p.name) : String(it.product).replace(/\s*V\d+$/i, '').trim(), vol: p ? String(p.volume) : String(it.volume || ''),
        qty: remain, ordered: ordered, shipped: shipped });
    });
    if (!items.length) return;
    var dealer = String(o.client || '').trim(), cid = byDealer[dealer];
    if (!cid) { unmapped[dealer] = (unmapped[dealer] || 0) + 1; return; }
    var no = String(o.orderNo || '');
    out.push({ orderNo: no, dealer: dealer, customer_id: String(cid), status: st,
      deliveryDate: fxcYmd_(o.deliveryDate), actualDeliveryDate: fxcYmd_(o.actualDeliveryDate),
      nextSeq: Math.max(maxSeq[no] || 0, Math.floor(Number(o.shipBatches)) || 0) + 1, lot: fxLotOf_(o.lot), pm: String(o.pm || ''), items: items });
  });
  out.sort(function (a, b) { return String(a.deliveryDate || '9999').localeCompare(String(b.deliveryDate || '9999')) || String(a.orderNo).localeCompare(String(b.orderNo)); });
  return { ok: true, configured: true, orders: out, unmapped: unmapped, at: tpeNow_() };
}

// ===================================================================
// 2026-12-01 報價系統複檢（Molly：「有多筆重複資料及金額不正確的」）
//   查到的主因：①每小時同步把廠務同仁建的有金流訂單自動開成草稿報價單，同仁又在報價系統開了一張 → 同一筆生意兩張
//   ②改版重開新單、舊單沒作廢 ③驗收單「取代舊留底」刪舊失敗卻顯示成功。Molly 的決定：
//   ・廠務匯入「改成提醒，不自動開單」→ 下面的提醒清單＋factoryImportOne（人按了才建）
//   ・改版「存新單可勾『取代舊單』」→ replaceQuote（新單接手訂單追蹤／廠務連結，舊單作廢）
//   ・驗收單取代改成後台存新、刪舊一次做完，失敗會明講 → replaceVerifyForm
// ===================================================================

// ── 廠務有單、報價系統還沒對到：提醒清單（Script Property FACTORY_UNLINKED，同步時重算）──────────────
var FX_UNLINKED_PROP = 'FACTORY_UNLINKED';
var FX_UNLINKED_MAX = 30;
function fxUnlinkedSummary_(o) {
  return { orderNo: String(o.orderNo || ''), client: String(o.client || ''), orderType: String(o.orderType || ''), status: String(o.status || ''),
    total: fxNum_(o.total), deliveryDate: String(o.deliveryDate || ''), createdAt: fxParseTw_(o.createdAt) || String(o.createdAt || ''),
    creator: String(o.orderCreator || ''), pm: String(o.pm || ''),
    items: (o.items || []).map(function (it) { return String(it.product || '') + (it.volume ? ' ' + it.volume : '') + '×' + (Number(it.qty) || 0); }).join('、').slice(0, 160) };
}
function fxUnlinkedList_() {
  try {
    var s = PropertiesService.getScriptProperties().getProperty(FX_UNLINKED_PROP);
    var d = s ? JSON.parse(s) : null;
    if (d && Array.isArray(d.list)) return { list: d.list, total: Number(d.total) || d.list.length, at: String(d.at || '') };
  } catch (e) {}
  return { list: [], total: 0, at: '' };
}
// 位元組數（UTF-8）：Script Property 一個值上限 9KB，中文一字 3 bytes
function fxUtf8Len_(s) { return unescape(encodeURIComponent(String(s))).length; }
function fxUnlinkedSave_(list, total, at) {
  var arr = (list || []).slice().sort(function (a, b) { return String(b.orderNo).localeCompare(String(a.orderNo)); }).slice(0, FX_UNLINKED_MAX);
  var d = { list: arr, total: Math.max(Number(total) || 0, arr.length), at: at || tpeNow_() };
  var s = JSON.stringify(d);
  while (fxUtf8Len_(s) > 8000 && d.list.length > 1) { d.list.pop(); s = JSON.stringify(d); }
  try { PropertiesService.getScriptProperties().setProperty(FX_UNLINKED_PROP, s); } catch (e) {}
  return d;
}
function fxUnlinkedDrop_(orderNo) {
  var d = fxUnlinkedList_();
  var n = d.list.length;
  d.list = d.list.filter(function (x) { return String(x.orderNo) !== String(orderNo); });
  if (d.list.length !== n) fxUnlinkedSave_(d.list, Math.max(0, d.total - 1), d.at);
}

// action: factoryImportOne {factory_order_no} → 把一張廠務訂單建成報價單（以前同步自動做，現在人在提醒清單按了才做）
//   單價算法跟以前一樣（fxImportOrder_：有廠務總金額就照牌價比例分攤，沒有就帶牌價，備註寫「請確認」）
function handleFactoryImportOne_(params) {
  var orderNo = String(params.factory_order_no || params.orderNo || '').trim();
  if (!orderNo) throw new Error('缺少 factory_order_no');
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var f = fxFetchFactoryOrder_(orderNo, '');
  if (!f.ok) return { ok: false, error: f.error };
  var o = f.order;
  if (!o) { fxUnlinkedDrop_(orderNo); return { ok: false, error: '廠務找不到訂單 ' + orderNo + '（可能已經被刪掉了）' }; }
  var ai = String(o.qsQuoteNo || '').trim();
  if (ai) { fxUnlinkedDrop_(orderNo); return { ok: false, error: '廠務訂單 ' + orderNo + ' 已經對到報價單 ' + ai + '，不用再建' }; }
  var lk = fxLinksAll_().filter(function (l) { return String(l.factory_order_no) === orderNo && String(l.factory_status || '') !== '廠務已刪除'; })[0];
  if (lk) { fxUnlinkedDrop_(orderNo); return { ok: false, error: '廠務訂單 ' + orderNo + ' 已經連到報價單 ' + lk.quote_no + '，不用再建' }; }
  if (FX_IMPORT_TYPES.indexOf(String(o.orderType)) < 0) return { ok: false, error: '這種廠務訂單（' + o.orderType + '）不建報價單：只有「有金流」的單會建' };
  if (fxIsConsignOrder_(o)) return { ok: false, error: '這張是經銷商寄售單，走寄售帳、不建報價單' };
  var pq = fxPushedQuoteNoOf_(o);
  if (pq) return { ok: false, error: '這張是報價單 ' + pq + ' 推過去的，請用「連到既有報價單」連回 ' + pq };
  var map = fxMapAll_();
  var customers = []; try { customers = v2ReadAll_(SHEET_CUSTOMERS, CUSTOMERS_HEADERS); } catch (e) {}
  var imp = fxImportOrder_(o, map, customers, fxPriceCtx_());
  if (!imp.ok) return { ok: false, error: imp.error };
  // 先記連結再回填廠務 AI 欄：回填失敗時同步還認得（不會變成又一張未對到），推單時也會先補回
  fxLinkUpsert_(imp.quoteNo, { factory_order_no: orderNo, source: 'import', note: '由廠務訂單建立（提醒清單按的）' });
  var mk = fxCall_('extMarkImported', { orderNo: orderNo, quoteNo: imp.quoteNo });
  fxUnlinkedDrop_(orderNo);
  try { logChange_('factoryImportOne', imp.quoteNo, { factory_order_no: orderNo, client: imp.clientName }); } catch (e) {}
  return { ok: true, quote_no: imp.quoteNo, client: imp.clientName, factory_order_no: orderNo, total: Number(o.total) || 0,
    warn: (mk && mk.ok) ? '' : '回填廠務「對應報價單號」失敗（' + ((mk && mk.error) || '無回應') + '），下次同步會再補' };
}

// ── 取代舊單 ─────────────────────────────────────────────
// action: replaceQuote {old_no, new_no, move_vf:'1'?, skip:['欄位',…]?, dry:'1'?}
//   新單接手：訂單追蹤（新單空白的欄位才帶舊單的值；總額一律用新單的）、廠務連結（連同同步寫的 [FX:] 出貨列）、
//   第 2 張起的發票紀錄；勾 move_vf 才連驗收單留底（與它的 [VF:] 出貨列）一起搬。新單是純報價 → 轉成正式單。
//   最後舊單作廢（狀態＝已刪除；不刪圖片、不動舊單的訂單追蹤列，資料都在、要救回改狀態就好）。
//   dry＝只回「會做什麼」給前端確認視窗看，不寫任何東西。
var RQ_OS_LABEL_ = { status: '進度', deposit_amt: '訂金', deposit_date: '訂金收款日', ship_date_est: '預計出貨日', ship_date_actual: '實際出貨日',
  invoice_no: '發票號碼', invoice_date: '發票日', final_amt: '尾款', final_date: '尾款收款日', track_note: '追蹤備註', invoice_last5: '發票末五碼',
  invoice_detail: '發票明細', invoice_photos: '發票照片', final_date_est: '尾款預計日', closed_at: '結案日', cust_lot: '客戶批號' };
var RQ_STAGE_ = { quoted: 1, deposit: 2, production: 3, shipped: 4, invoiced: 5, paid: 6, closed: 7 };
function rqBlank_(v) { return String(v == null ? '' : v).trim() === ''; }
// 2026-12-08 取代舊單支援自訂單：自訂單的狀態存在 client_json（quote_only），作廢＝整列刪除（先把內容寫進異動日誌，跟 deleteCustomQuote 一樣）
function rqCustomRow_(quoteNo) {
  var r = null;
  v2ReadAll_(SHEET_CUSTOM_QUOTES, CUSTOM_QUOTES_HEADERS).forEach(function (x) { if (String(x.quote_no) === String(quoteNo)) r = x; });
  if (!r) return null;
  var cj = {}; try { cj = JSON.parse(String(r.client_json || '{}')) || {}; } catch (e1) { cj = {}; }
  var tj = {}; try { tj = JSON.parse(String(r.totals_json || '{}')) || {}; } catch (e2) { tj = {}; }
  return { custom: true, row: 0, no: String(quoteNo), client: String(r.client || ''), status: cj.quote_only ? '純報價' : '', gt: Math.round(Number(tj.total) || 0), by: '', shipDate: String(cj.ship_est || '') };
}
function rqCustomSetStatus_(quoteNo, status) {
  var rowNum = v2FindRow_(SHEET_CUSTOM_QUOTES, CUSTOM_QUOTES_HEADERS, 'quote_no', quoteNo);
  if (rowNum === -1) throw new Error('找不到自訂單 ' + quoteNo);
  var sh = v2Sheet_(SHEET_CUSTOM_QUOTES, CUSTOM_QUOTES_HEADERS);
  if (status === '已刪除') {
    var vals = sh.getRange(rowNum, 1, 1, CUSTOM_QUOTES_HEADERS.length).getValues()[0], snap = {};
    CUSTOM_QUOTES_HEADERS.forEach(function (h, i) { snap[h] = vals[i] instanceof Date ? Utilities.formatDate(vals[i], 'Asia/Taipei', 'yyyy-MM-dd') : vals[i]; });
    try { logChange_('deleteCustomQuote', quoteNo, snap); } catch (e3) {}
    sh.deleteRow(rowNum);
    return;
  }
  // 其他狀態（草稿）＝純報價轉正式單：拿掉 client_json.quote_only
  var ci = CUSTOM_QUOTES_HEADERS.indexOf('client_json') + 1;
  var cj = {}; try { cj = JSON.parse(String(sh.getRange(rowNum, ci).getValue() || '{}')) || {}; } catch (e4) { cj = {}; }
  cj.quote_only = false;
  sh.getRange(rowNum, ci).setValue(JSON.stringify(cj));
  sh.getRange(rowNum, CUSTOM_QUOTES_HEADERS.indexOf('updated_at') + 1).setValue(tpeNow_());
}
function rqQuoteRow_(quoteNo) { return rqQuoteRowMain_(quoteNo) || rqCustomRow_(quoteNo); }
function rqQuoteRowMain_(quoteNo) {
  var sh = ssApp_().getSheetByName(SHEET_MAIN);
  if (!sh || sh.getLastRow() < 2) return null;
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, effW_(sh, MAIN_HEADERS)).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][MAIN_COLS.quoteNo - 1]) !== String(quoteNo)) continue;
    var r = data[i];
    return { row: i + 2, no: String(quoteNo), client: String(r[MAIN_COLS.clientName - 1] || ''), status: String(r[MAIN_COLS.status - 1] || ''),
      gt: Math.round(Number(r[MAIN_COLS.grandTotal - 1]) || 0), by: MAIN_COLS.createdBy ? String(r[MAIN_COLS.createdBy - 1] || '') : '',
      shipDate: MAIN_COLS.expectedShipDate ? fxCellStr_(r[MAIN_COLS.expectedShipDate - 1]) : '' };
  }
  return null;
}
function rqSetStatus_(quoteNo, status) {
  if (!rqQuoteRowMain_(quoteNo) && rqCustomRow_(quoteNo)) { rqCustomSetStatus_(quoteNo, status); return; }
  var q = rqQuoteRow_(quoteNo);
  if (!q) throw new Error('找不到報價單 ' + quoteNo);
  var sh = ssApp_().getSheetByName(SHEET_MAIN);
  sh.getRange(q.row, MAIN_COLS.status).setValue(status);
  sh.getRange(q.row, MAIN_COLS.updatedAt).setValue(tpeNow_());
}
// 純報價的記號除了主表狀態，品項表 docopts 特殊列的 flavorList JSON 也有 quoteOnly——不拿掉的話，打開這張再按儲存又會變回純報價
function rqClearQuoteOnly_(quoteNo) {
  if (!rqQuoteRowMain_(quoteNo)) return 0;   // 自訂單沒有品項表的 docopts 記號
  var sh = ssApp_().getSheetByName(SHEET_ITEMS);
  if (!sh || sh.getLastRow() < 2) return 0;
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var data = sh.getRange(2, 1, sh.getLastRow() - 1, effW_(sh, ITEM_HEADERS)).getValues();
    var n = 0;
    data.forEach(function (r, i) {
      if (String(r[ITEM_COLS.quoteNo - 1]) !== String(quoteNo) || String(r[ITEM_COLS.itemType - 1]) !== 'docopts') return;
      var o = {}; try { o = JSON.parse(r[ITEM_COLS.flavorList - 1] || '{}') || {}; } catch (e) { o = {}; }
      if (o.quoteOnly === undefined) return;
      delete o.quoteOnly;
      sh.getRange(i + 2, ITEM_COLS.flavorList).setValue(JSON.stringify(o)); n++;
    });
    return n;
  } finally { lock.releaseLock(); }
}
function rqVfRows_() {
  var sh = getOrCreateVerifyFormSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, VERIFY_FORM_HEADERS.length).getValues().map(function (r, i) {
    var items = []; try { items = JSON.parse(r[VERIFY_FORM_COLS.items_json - 1] || '[]') || []; } catch (e) { items = []; }
    var qty = 0; items.forEach(function (it) { qty += Number(it && it.thisShip) || 0; });
    return { row: i + 2, id: String(r[VERIFY_FORM_COLS.id - 1] || ''), no: String(r[VERIFY_FORM_COLS.no - 1] || '').trim(),
      ship: fxcYmd_(r[VERIFY_FORM_COLS.ship_date - 1] instanceof Date ? Utilities.formatDate(r[VERIFY_FORM_COLS.ship_date - 1], 'Asia/Taipei', 'yyyy-MM-dd') : r[VERIFY_FORM_COLS.ship_date - 1]), qty: qty };
  });
}
function rqPlan_(oldNo, newNo, opts) {
  opts = opts || {};
  if (!oldNo || !newNo) return { ok: false, error: '缺少舊單號或新單號' };
  if (oldNo === newNo) return { ok: false, error: '新舊單號一樣' };
  var oq = rqQuoteRow_(oldNo), nq = rqQuoteRow_(newNo);
  if (!oq) return { ok: false, error: '找不到舊單 ' + oldNo + '（自訂報價單不能用「取代舊單」）' };
  if (!nq) return { ok: false, error: '找不到新單 ' + newNo + '（自訂報價單不能用「取代舊單」）' };
  if (oq.status === '已刪除') return { ok: false, error: '舊單 ' + oldNo + ' 已經是「已刪除」了' };
  if (nq.status === '已刪除') return { ok: false, error: '新單 ' + newNo + ' 是「已刪除」的單，不能拿來取代別張' };
  var warn = [];
  // 訂單追蹤
  var osOld = null, osNew = null;
  v2ReadAll_(SHEET_ORDER_STATUS, ORDER_STATUS_HEADERS).forEach(function (r) {
    if (String(r.quote_no) === oldNo) osOld = r;
    if (String(r.quote_no) === newNo) osNew = r;
  });
  var skip = {}; (opts.skip || []).forEach(function (k) { skip[String(k).trim()] = 1; });
  var fields = {}, carry = [];
  if (osOld) {
    ORDER_STATUS_HEADERS.forEach(function (h) {
      if (h === 'quote_no' || h === 'updated_at' || h === 'grand_total' || skip[h]) return;
      var v = osOld[h];
      if (rqBlank_(v)) return;
      var cur = osNew ? osNew[h] : '';
      if (h === 'status') {
        // 取消不帶；新單的進度比較後面就不動
        if (String(v) === 'cancelled' || !RQ_STAGE_[String(v)]) return;
        if (!rqBlank_(cur) && (RQ_STAGE_[String(cur)] || 0) >= RQ_STAGE_[String(v)]) return;
      } else if (!rqBlank_(cur)) return;
      fields[h] = v; carry.push({ field: h, label: RQ_OS_LABEL_[h] || h, value: String(v) });
    });
  }
  if ((osOld || osNew) && nq.gt > 0 && (!osNew || Math.round(Number(osNew.grand_total) || 0) !== nq.gt)) fields.grand_total = nq.gt;
  var depV = fields.deposit_amt !== undefined ? fields.deposit_amt : (osNew ? osNew.deposit_amt : '');
  var finV = fields.final_amt !== undefined ? fields.final_amt : (osNew ? osNew.final_amt : '');
  if (!rqBlank_(depV) && !rqBlank_(finV) && nq.gt > 0 && Math.round(Number(depV) + Number(finV)) !== nq.gt)
    warn.push('訂金 ' + depV + '＋尾款 ' + finV + '＝' + Math.round(Number(depV) + Number(finV)) + '，跟新單總計 ' + nq.gt + ' 不一樣，請到「訂單追蹤」確認');
  // 廠務連結
  var lOld = null, lNew = null;
  fxLinksAll_().forEach(function (l) { if (String(l.quote_no) === oldNo) lOld = l; if (String(l.quote_no) === newNo) lNew = l; });
  var fxNo = lOld ? String(lOld.factory_order_no || '').trim() : '';
  var oldDead = !!(lOld && String(lOld.factory_status || '') === '廠務已刪除');
  var newFx = lNew ? String(lNew.factory_order_no || '').trim() : '';
  var newAlive = !!(newFx && String(lNew.factory_status || '') !== '廠務已刪除');
  var link = null;
  if (fxNo && !oldDead) {
    if (newAlive && newFx !== fxNo) return { ok: false, error: '新單 ' + newNo + ' 已經連著廠務訂單 ' + newFx + '，舊單連的是 ' + fxNo + '：一張報價單只能連一張廠務訂單，請先跟同仁確認要留哪張廠務單' };
    if (newFx !== fxNo) link = { factory_order_no: fxNo, factory_ai: String(lOld.replaced_from || '').trim() || oldNo };
  } else if (fxNo && oldDead) warn.push('舊單連的廠務訂單 ' + fxNo + ' 在廠務已經被刪掉了，連結不搬');
  // 出貨紀錄：同步寫的 [FX:廠務單:N] 列跟著連結走；勾了驗收單就連 [VF:舊單:N] 列一起
  var moveVf = String(opts.move_vf || '') === '1' || opts.move_vf === true;
  var shipMove = [];
  v2ReadAll_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS).forEach(function (s) {
    if (String(s.quote_no) !== oldNo) return;
    var note = String(s.note || '');
    var isFx = !!(link && fxShipTagSeq_(note, link.factory_order_no) !== null);
    var isVf = note.indexOf('[VF:' + oldNo + ':') >= 0;
    if (isFx || (moveVf && isVf)) shipMove.push({ id: String(s.id), note: moveVf ? note.split('[VF:' + oldNo + ':').join('[VF:' + newNo + ':') : note, date: String(s.ship_date_actual || s.ship_date_est || '') });
  });
  // 驗收單留底
  var vfOld = [], vfNew = 0;
  try { rqVfRows_().forEach(function (v) { if (v.no === oldNo) vfOld.push(v); else if (v.no === newNo) vfNew++; }); } catch (e) {}
  var vfQty = vfOld.reduce(function (a, v) { return a + v.qty; }, 0);
  if (vfOld.length && !moveVf) warn.push('舊單有 ' + vfOld.length + ' 張驗收單留底（共 ' + vfQty + ' 瓶）沒有搬：跟著舊單作廢，新單的「已出貨」不會算到');
  // 發票（第 2 張起，order_invoices）：新單已有同號碼的不搬
  var invMove = [];
  try {
    var invAll = v2ReadAll_(SHEET_ORDER_INVOICES, ORDER_INV_HEADERS), newInv = {};
    invAll.forEach(function (x) { if (String(x.quote_no) === newNo && !rqBlank_(x.invoice_no)) newInv[String(x.invoice_no).trim()] = 1; });
    invAll.forEach(function (x) { if (String(x.quote_no) === oldNo && !newInv[String(x.invoice_no || '').trim()]) invMove.push(String(x.id)); });
  } catch (e) {}
  return { ok: true,
    old: { no: oldNo, client: oq.client, status: oq.status, gt: oq.gt, by: oq.by },
    'new': { no: newNo, client: nq.client, status: nq.status, gt: nq.gt, by: nq.by },
    to_order: nq.status === '純報價',
    os: { carry: carry, create: !osNew && Object.keys(fields).length > 0, grand_total: fields.grand_total !== undefined ? fields.grand_total : '' },
    link: link, ship_move: shipMove.length, inv_move: invMove.length,
    vf: { count: vfOld.length, qty: vfQty, move: moveVf && vfOld.length > 0, new_count: vfNew },
    warn: warn,
    _fields: fields, _ships: shipMove, _inv: invMove, _vf: vfOld, _nq: nq };
}
function rqPublic_(p) { var o = {}; Object.keys(p).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = p[k]; }); return o; }
function handleReplaceQuote_(params) {
  var oldNo = String(params.old_no || params.oldNo || '').trim(), newNo = String(params.new_no || params.newNo || '').trim();
  var skip = params.skip;
  if (typeof skip === 'string') { try { skip = JSON.parse(skip); } catch (e) { skip = skip.split(/[,，、\s]+/); } }
  var plan = rqPlan_(oldNo, newNo, { skip: Array.isArray(skip) ? skip : [], move_vf: params.move_vf });
  if (!plan.ok) return plan;
  if (String(params.dry || '') === '1') { var pv = rqPublic_(plan); pv.dry = true; return pv; }
  var done = [], now = tpeNow_(), linkRes = null;
  var snap = null; try { snap = getQuoteWithItems_(oldNo); } catch (e) { snap = null; }
  try {
    // ① 新單是純報價 → 轉正式單（主表狀態＋docopts 的 quoteOnly）
    if (plan.to_order) { rqSetStatus_(newNo, '草稿'); rqClearQuoteOnly_(newNo); done.push('新單由純報價轉成正式單'); }
    // ② 訂單追蹤（新單空白的欄位才帶舊單的值；總額用新單的）
    if (Object.keys(plan._fields).length) { handleUpdateOrderStatus_({ quote_no: newNo, fields: plan._fields }); done.push('訂單追蹤'); }
    // ③ 廠務連結：舊單那列改掛新單（一張廠務單只留一列）；新單原本那列（沒連東西或連的已被刪）讓位
    if (plan.link) {
      var lsh = v2Sheet_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS);
      var H = function (h) { return FACTORY_LINK_HEADERS.indexOf(h); };
      var rNew = v2FindRow_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS, 'quote_no', newNo);
      if (rNew !== -1) lsh.deleteRow(rNew);
      var rOld = v2FindRow_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS, 'quote_no', oldNo);
      if (rOld === -1) throw new Error('找不到舊單的廠務連結列');
      var cur = lsh.getRange(rOld, 1, 1, FACTORY_LINK_HEADERS.length).getValues()[0];
      var ai = plan.link.factory_ai;
      cur[H('quote_no')] = newNo; cur[H('source')] = 'replace'; cur[H('replaced_from')] = ai; cur[H('updated_at')] = now;
      cur[H('note')] = '取代舊單 ' + oldNo + '（廠務的對應報價單號還是 ' + ai + '）';
      lsh.getRange(rOld, 1, 1, FACTORY_LINK_HEADERS.length).setValues([cur]);
      // 試著把廠務的對應報價單號也改成新單：廠務 API 目前不給改已對應的單號，失敗是預期的（靠 replaced_from 認）；成功就不用再靠它
      var mk = fxCall_('extMarkImported', { orderNo: plan.link.factory_order_no, quoteNo: newNo });
      if (mk && mk.ok) {
        lsh.getRange(rOld, H('replaced_from') + 1).setValue('');
        lsh.getRange(rOld, H('note') + 1).setValue('取代舊單 ' + oldNo + '（廠務的對應報價單號已改成 ' + newNo + '）');
      }
      linkRes = { factory_order_no: plan.link.factory_order_no, factory_ai: (mk && mk.ok) ? newNo : ai, factory_updated: !!(mk && mk.ok) };
      done.push('廠務連結 ' + plan.link.factory_order_no);
    }
    // ④ 出貨紀錄搬到新單、批次序號依日期重排
    if (plan._ships.length) {
      var ssh = v2Sheet_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS);
      var iQ = ORDER_SHIP_HEADERS.indexOf('quote_no') + 1, iN = ORDER_SHIP_HEADERS.indexOf('note') + 1, iU = ORDER_SHIP_HEADERS.indexOf('updated_at') + 1, iS = ORDER_SHIP_HEADERS.indexOf('seq') + 1;
      plan._ships.forEach(function (x) {
        var r = v2FindRow_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS, 'id', x.id); if (r === -1) return;
        ssh.getRange(r, iQ).setValue(newNo); ssh.getRange(r, iN).setValue(x.note); ssh.getRange(r, iU).setValue(now);
      });
      var mine = v2ReadAll_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS).filter(function (s) { return String(s.quote_no) === newNo; });
      mine.sort(function (a, b) {
        var da = String(a.ship_date_actual || a.ship_date_est || ''), db = String(b.ship_date_actual || b.ship_date_est || '');
        return da < db ? -1 : (da > db ? 1 : String(a.created_at || '').localeCompare(String(b.created_at || '')));
      });
      mine.forEach(function (s, i) { if (Number(s.seq) !== i + 1) { var r2 = v2FindRow_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS, 'id', s.id); if (r2 !== -1) ssh.getRange(r2, iS).setValue(i + 1); } });
      done.push('出貨紀錄 ' + plan._ships.length + ' 筆');
    }
    // ⑤ 發票（第 2 張起）
    if (plan._inv.length) {
      var ish = v2Sheet_(SHEET_ORDER_INVOICES, ORDER_INV_HEADERS), iq2 = ORDER_INV_HEADERS.indexOf('quote_no') + 1;
      plan._inv.forEach(function (id) { var r3 = v2FindRow_(SHEET_ORDER_INVOICES, ORDER_INV_HEADERS, 'id', id); if (r3 !== -1) ish.getRange(r3, iq2).setValue(newNo); });
      done.push('發票紀錄 ' + plan._inv.length + ' 筆');
    }
    // ⑥ 驗收單留底（勾了才搬）
    if (plan.vf.move) {
      var vsh = getOrCreateVerifyFormSheet_();
      var ids = {}; plan._vf.forEach(function (v) { ids[v.id] = 1; });
      rqVfRows_().forEach(function (v) { if (ids[v.id] && v.no === oldNo) vsh.getRange(v.row, VERIFY_FORM_COLS.no).setValue(newNo); });
      done.push('驗收單留底 ' + plan._vf.length + ' 張');
    }
    // ⑦ 舊單作廢（不刪圖片、不動舊單的訂單追蹤列）；行事曆跟著換
    rqSetStatus_(oldNo, '已刪除');
    done.push('舊單作廢');
  } catch (e) {
    try { logChange_('replaceQuoteFailed', newNo, { old_no: oldNo, done: done, error: String(e && e.message || e) }); } catch (e2) {}
    return { ok: false, error: '做到一半失敗：' + (e && e.message || e) + '。已完成：' + (done.join('、') || '（還沒動到資料）') + (done.indexOf('舊單作廢') < 0 ? '；舊單還沒作廢，可以再按一次' : ''), done: done };
  }
  try { upsertShipCalendar_(oldNo, '', ''); } catch (e) {}
  if (plan.to_order) { try { upsertShipCalendar_(newNo, plan._nq.client, plan._nq.shipDate); } catch (e) {} }
  try { logChange_('deleteQuote', oldNo, snap || { note: '取代舊單時讀不到內容' }); } catch (e) {}
  try { logChange_('replaceQuote', newNo, { old_no: oldNo, carried: plan._fields, link: linkRes, ships: plan._ships.length, inv: plan._inv.length, vf: plan.vf.move ? plan._vf.length : 0, to_order: plan.to_order }); } catch (e) {}
  var out = rqPublic_(plan);
  out.done = done; out.link_result = linkRes;
  if (linkRes && !linkRes.factory_updated) out.warn = out.warn.concat(['廠務訂單 ' + linkRes.factory_order_no + ' 的「對應報價單號」還是 ' + linkRes.factory_ai + '（廠務那邊改不了），報價系統這邊已經改認 ' + newNo + '，同步、更新廠務訂單都照常']);
  return out;
}

// ── 驗收單「取代舊留底」：存新、刪舊一次做完 ───────────────────────────────
// action: replaceVerifyForm {record, replace_id}
//   原本前端分兩次叫（saveVerifyForm 再 deleteVerifyForm），刪舊那次失敗（例：前端拿的是舊的紀錄ID、或一般帳號沒有刪除權限）照樣顯示「已更新」→ 同一張單留底兩筆。
//   ・舊那筆找不到：寄售單號（CS- 開頭，一趟一個號）改取代同單號最新那筆；報價單的單號一張單有好幾趟、不猜 → 存成新的一筆並回 warn
//   ・刪舊失敗 → 把剛存的新筆撤掉、回錯誤（維持原狀）
//   ・只准取代同一個單號的留底（不能拿來刪別張單的）；一般帳號也能用（取代＝修改，舊內容會留在 change_log）
function handleReplaceVerifyForm_(params) {
  var rec = (params && params.record) || {};
  var oldId = String((params && (params.replace_id || params.replaceId)) || '').trim();
  if (!oldId) return handleSaveVerifyForm_(params);
  var no = String(rec.no == null ? '' : rec.no).trim();
  if (!no) return { ok: false, error: '缺少單號' };
  var rows = rqVfRows_();
  var target = null, fellBack = false;
  rows.forEach(function (v) { if (v.id === oldId) target = v; });
  if (!target && /^CS-/.test(no)) {
    rows.forEach(function (v) { if (v.no === no) target = v; });   // 表是依時間往下加的，最後一筆＝最新
    fellBack = !!target;
  }
  if (target && target.no !== no) return { ok: false, error: '要取代的那筆留底是單號 ' + target.no + '，跟這張 ' + no + ' 不同，這次沒有存' };
  var saved = handleSaveVerifyForm_(params);
  if (!saved || !saved.ok) return saved || { ok: false, error: '存檔失敗' };
  if (!target) {
    try { logChange_('replaceVerifyForm', no, { new_id: saved.id, old_id: oldId, replaced: false }); } catch (e) {}
    return { ok: true, id: saved.id, replaced: false, warn: '找不到要取代的那筆舊留底（可能已經被取代或刪除），這次存成新的一筆；請到「驗收單留底」看一下單號 ' + no + ' 有沒有重複' };
  }
  try { handleDeleteVerifyForm_({ id: target.id }); }
  catch (e) {
    var undo = '';
    try { handleDeleteVerifyForm_({ id: saved.id }); } catch (e2) { undo = '；剛存的新筆也沒撤掉（' + (e2 && e2.message || e2) + '），請到「驗收單留底」刪掉重複的那筆'; }
    return { ok: false, error: '舊留底刪除失敗（' + (e && e.message || e) + '），這次沒有存' + undo };
  }
  try { logChange_('replaceVerifyForm', no, { new_id: saved.id, old_id: target.id, fell_back: fellBack }); } catch (e) {}
  return { ok: true, id: saved.id, replaced: true, old_id: target.id, fell_back: fellBack };
}

// ===================================================================
// v10_stage2.gs — 2026-12-10 報價系統併入廠務｜階段 2：訂單追蹤（金流、發票、交貨紀錄）併進廠務訂單
// action: factoryStage2Migrate {apply?:'1', creates?:'報價單號,報價單號'}
//   沒帶 apply ＝只試算（廠務 extStage2Apply apply=false，不寫任何東西），回每張單（客戶名＋Lot）要改什麼。
//   帶 apply='1' ＝真的寫：廠務訂單欄位、發票表、交貨紀錄表；報價系統這邊只改 C 組 12 張的狀態、拿掉過期連結。
// Molly 12/10 決定：合併規則照設計書；日光貳叁先不動；福寶寶維持純報價；昭和浪漫不搬；酒旺／湧金補建（只記金流）。
// 金額換算一律沿用 fxBuildOrderPayload_（運費拆開、未稅顯示換算、訂金尾款規則），不另寫一套。
// ===================================================================

// 不搬、拿掉連結（日光貳叁 20261021-02 先不動，所以不在這裡也不在搬移清單）
var S2_DROP_LINKS = { '20260909-03': '福寶寶：維持純報價', '20260915-02': '昭和浪漫：不搬', '20260918-01': '酒肉朋友 Lot 2 舊版（已刪除）', '20260923-03': '好野吧 Lot 35 舊版（已刪除）' };
var S2_HOLD = { '20261021-02': '日光貳叁：Molly 再確認', '20261021-01': '日光貳叁 Lot 1 寄售：Molly 再確認', '20261019-01': '日光貳叁 Lot 2 公版：Molly 再確認',
  '20260727-01': '日光貳叁 Lot 1 公版：Molly 再確認', '20260817-02': '滿枝枒-華山 Lot 1：Molly 再確認', '20260724-01': '滿枝枒：Molly 再確認' };   // 12/10 Molly：日光相關先不動
// 4 張暫緩舊單＋島羽 11 月月結：照對照表連
var S2_EXTRA_LINKS = { '20260701-01': '260704-002', '20260729-01': '260704-003', '20260806-01': '260905-001', '20260909-02': '260719-001', '20261203-01': '261203-003' };
// 第六節 C 組（Molly 12/10 照建議）：報價系統停在「報價中」→ 改成
var S2_STATUS_FIX = { '20261031-01': 'paid', '20261102-01': 'paid', '20261106-02': 'paid', '20261109-03': 'paid',
  '20261020-01': 'deposit', '20261020-02': 'deposit', '20261201-01': 'deposit',
  '20261201-02': 'production', '20261202-02': 'production',
  '20261106-01': 'shipped', '20261202-01': 'shipped', '20261204-01': 'shipped' };
var S2_CREATE_DEFAULT = ['20260623-01', '20260715-02', '20260728-03'];   // 酒旺 6 月宴會（兩列同金額，試算時看哪張還在）、湧金啤酒廠

function s2Iso_(v) {
  if (v === '' || v == null) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Asia/Taipei', 'yyyy-MM-dd');
  var s = String(v).trim(); var m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : s;
}
function s2Put_(f, k, v) { if (v === '' || v == null) return; f[k] = String(v); }   // 報價系統這邊空白＝不動廠務的

function s2Build_(quoteNo, orderNo, map, invAll, shipAll, extra) {
  var q = handleGetQuoteById_({ quoteNo: quoteNo });
  if (!q || !q.ok) return { error: '找不到報價單 ' + quoteNo };
  var quote = q.quote, os = fxOrderStatusOf_(quoteNo);
  if (String(quote.status) === '已刪除') return { error: '報價單已刪除', quote: quote };
  var p = fxBuildOrderPayload_(quote, os, map);
  var f = {};
  s2Put_(f, 'total', p.total);
  s2Put_(f, 'balance', p.balance);
  if (Number(p.shipFee) > 0) { f.ship_fee = String(p.shipFee); f.ship_fee_payer = FX_PAYER_CLIENT; }
  s2Put_(f, 'deposit_amount', p.depositAmount);
  s2Put_(f, 'deposit_paid_date', s2Iso_(p.depositPaidDate));
  s2Put_(f, 'final_amount', p.finalAmount);
  s2Put_(f, 'final_due_date', s2Iso_(p.finalDueDate));
  s2Put_(f, 'final_paid_date', s2Iso_(p.finalPaidDate));
  s2Put_(f, 'actual_delivery_date', s2Iso_(os && os.ship_date_actual));
  s2Put_(f, 'invoice_last5', os && os.invoice_last5);
  var st = S2_STATUS_FIX[quoteNo] || (os && os.status) || '';
  s2Put_(f, 'cash_status', st);
  s2Put_(f, 'closed_at', s2Iso_(os && os.closed_at));
  s2Put_(f, 'cust_lot', os && os.cust_lot);
  if (extra) f.qs_quote_no = quoteNo;
  // 發票：多張發票表＋訂單追蹤上的發票欄（同號碼只算一次）
  var invs = [], seen = {};
  invAll.filter(function (r) { return String(r.quote_no) === quoteNo; }).forEach(function (r) {
    seen[String(r.invoice_no || '') + '|' + String(r.invoice_last5 || '')] = 1;
    invs.push({ id: String(r.id), seq: String(r.seq || ''), invoiceNo: String(r.invoice_no || ''), invoiceDate: s2Iso_(r.invoice_date), last5: String(r.invoice_last5 || ''),
      detail: String(r.invoice_detail || ''), photos: String(r.photos || ''), note: String(r.note || '') });
  });
  if (os && (String(os.invoice_no || '').trim() || String(os.invoice_date || '').trim() || String(os.invoice_last5 || '').trim())) {
    var k = String(os.invoice_no || '') + '|' + String(os.invoice_last5 || '');
    if (!seen[k]) invs.push({ id: 'OS-' + quoteNo, seq: String(invs.length + 1), invoiceNo: String(os.invoice_no || ''), invoiceDate: s2Iso_(os.invoice_date), last5: String(os.invoice_last5 || ''),
      detail: String(os.invoice_detail || ''), photos: String(os.invoice_photos || ''), note: '報價系統訂單追蹤的發票欄' });
  }
  // 交貨紀錄：報價系統出貨表（驗收單那幾趟）；[FX:…] 開頭的是從廠務抄回來的鏡像，不再送回去
  var dels = shipAll.filter(function (r) { return String(r.quote_no) === quoteNo && String(r.note || '').indexOf('[FX:') !== 0; }).map(function (r) {
    return { id: String(r.id), seq: String(r.seq || ''), dateEst: s2Iso_(r.ship_date_est), dateActual: s2Iso_(r.ship_date_actual), amount: String(r.amount === '' || r.amount == null ? '' : r.amount),
      invoiceNo: String(r.invoice_no || ''), last5: String(r.invoice_last5 || ''), note: String(r.note || ''), src: '報價系統出貨表' };
  });
  var lot = fxQuoteLot_(quote);
  return { item: { orderNo: orderNo, quoteNo: quoteNo, fields: f, invoices: invs, deliveries: dels },
    label: String(quote.clientName || '') + (lot ? ' Lot ' + lot : '') + (os && os.cust_lot ? '（客戶批號 ' + os.cust_lot + '）' : ''), quote: quote, os: os, payload: p };
}

function handleFactoryStage2Migrate_(params) {
  if (!fxConfigured_()) return { ok: false, error: '廠務連結尚未設定' };
  var apply = String(params.apply || '') === '1';
  var creates = String(params.creates || '').trim() ? String(params.creates).split(',').map(function (s) { return s.trim(); }).filter(String) : (apply ? [] : S2_CREATE_DEFAULT);
  var map = fxMapAll_();
  var invAll = v2ReadAll_(SHEET_ORDER_INVOICES, ORDER_INV_HEADERS), shipAll = v2ReadAll_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS);
  var items = [], labels = {}, skipped = [];
  var linked = {};
  fxLinksAll_().forEach(function (l) {
    var qn = String(l.quote_no), fo = String(l.factory_order_no || '').trim();
    if (!fo) return;
    if (S2_DROP_LINKS[qn]) { skipped.push(qn + '：' + S2_DROP_LINKS[qn] + '（拿掉連結 ' + fo + '）'); return; }
    if (S2_HOLD[qn]) { skipped.push(qn + '：' + S2_HOLD[qn] + '（不動）'); return; }
    if (String(l.factory_status || '') === '廠務已刪除') { skipped.push(qn + '：廠務單 ' + fo + ' 已刪除（不動，請看清單）'); return; }
    linked[qn] = fo;
  });
  Object.keys(S2_EXTRA_LINKS).forEach(function (qn) { if (!linked[qn]) linked[qn] = { extra: S2_EXTRA_LINKS[qn] }; });
  Object.keys(linked).forEach(function (qn) {
    var v = linked[qn], extra = typeof v === 'object';
    var b = s2Build_(qn, extra ? v.extra : v, map, invAll, shipAll, extra);
    if (b.error) { skipped.push(qn + '：' + b.error); return; }
    items.push(b.item); labels[b.item.orderNo] = b.label;
  });
  creates.forEach(function (qn) {
    var b = s2Build_(qn, '', map, invAll, shipAll, true);
    if (b.error) { skipped.push(qn + '（補建）：' + b.error); return; }
    var qd = s2Iso_(b.quote.quoteDate || b.quote.createdAt || '').replace(/-/g, '');
    b.item.orderNo = qd.slice(2, 8) + '-';
    var its = JSON.parse(b.payload.items || '[]').map(function (it) { it.status = '完成'; return it; });
    b.item.create = { client: b.payload.client, orderType: b.payload.orderType, deliveryDate: s2Iso_(b.payload.actualDeliveryDate || b.payload.deliveryDate),
      items: JSON.stringify(its), status: '已完成', pm: b.payload.pm, note: b.payload.orderNote + '｜階段 2 補建：只記金流，不扣庫存（Molly 12/10）' };
    items.push(b.item); labels['補建 ' + qn] = b.label;
  });
  var r = fxCall_('extStage2Apply', { items: JSON.stringify(items), apply: apply ? 'true' : 'false', operator: fxCreatorName_() });
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || '廠務沒有回應', skipped: skipped };
  var out = (r.report || []).map(function (x) {
    var lab = labels[x.orderNo] || labels['補建 ' + x.quoteNo] || '';
    return { label: lab, quoteNo: x.quoteNo, orderNo: x.orderNo, created: !!x.created, error: x.error || '', changes: x.changes || [], invoices: x.invoices || 0, deliveries: x.deliveries || 0 };
  });
  if (apply) {
    out.forEach(function (x) {
      if (x.error) return;
      if (S2_STATUS_FIX[x.quoteNo]) handleUpdateOrderStatus_({ quote_no: x.quoteNo, fields: { status: S2_STATUS_FIX[x.quoteNo] } });
      if (x.created || S2_EXTRA_LINKS[x.quoteNo]) fxLinkUpsert_(x.quoteNo, { factory_order_no: x.orderNo, source: '階段2', note: '階段 2 合併（Molly 12/10）' });
    });
    Object.keys(S2_DROP_LINKS).forEach(function (qn) {
      if (v2FindRow_(SHEET_FACTORY_LINKS, FACTORY_LINK_HEADERS, 'quote_no', qn) === -1) return;
      fxLinkUpsert_(qn, { factory_order_no: '', factory_status: '階段2解除連結', note: S2_DROP_LINKS[qn] });
    });
    try { logChange_('factoryStage2Migrate', 'stage2', { orders: out.length, skipped: skipped.length }); } catch (e) {}
  }
  return { ok: true, apply: apply, report: out, skipped: skipped };
}

// ═══ 2026-12-10 Molly：搬移完成後以廠務為主，報價系統只拿來查舊紀錄 ═══
// 已連到廠務訂單（factory_links 有廠務單號、不是「廠務已刪除」）的報價單：訂單追蹤、分批出貨、發票的寫入一律擋下，請到廠務系統改。
// 沒有廠務訂單的（純報價、草稿）照舊可以改（Molly 12/10：未成交列留在試算表）。手動「同步廠務」也停用。
var QS_ORD_LOCK_MSG = '這張單已改在廠務系統更新（2026-12-10 起以廠務為主），報價系統只能查看。請到廠務 APP 訂單詳情修改。';
function qsOrdLockedQuote_(quoteNo) {
  var q = String(quoteNo || '').trim(); if (!q) return false;
  if (typeof S2_HOLD !== 'undefined' && S2_HOLD[q]) return false;   // 日光貳叁相關還沒搬（Molly 12/10 再確認），先照舊可改
  return fxLinksAll_().some(function (l) { return String(l.quote_no) === q && String(l.factory_order_no || '').trim() && String(l.factory_status || '') !== '廠務已刪除'; });
}
function qsOrdQuoteOfRow_(sheet, headers, id) {
  var r = v2ReadAll_(sheet, headers).filter(function (x) { return String(x.id) === String(id || ''); })[0];
  return r ? String(r.quote_no || '') : '';
}
// 2026-12-10 階段 3 第 1 步：報價單改在廠務 APP 開單、改單、轉訂單（報價系統只留查舊單），這裡的新增／修改／刪除一律擋下，避免兩邊各發一個單號
var QS_QUOTE_LOCK_ACTIONS = ['createQuote', 'updateQuote', 'deleteQuote', 'saveCustomQuote', 'deleteCustomQuote', 'replaceQuote', 'factoryImportOne', 'factoryPushOrder',
  // 2026-12-11 階段 3 第 2 步：驗收單留底、客戶回報改存廠務；v121（12/11 誠品寄售驗收單存不了）：存檔／讀取改經轉接寫進廠務（verifyFxForward_），只有刪除仍擋（到廠務刪）
  'deleteVerifyForm', 'deleteVerification',
  // 2026-12-11 階段 3 第 3 步：寄倉帳搬進廠務，報價系統只讀
  'addStorageMove', 'addStorageMoves', 'deleteStorageMove'];
var QS_QUOTE_LOCK_MSG = '報價單已改在廠務 APP 開單、改單（2026-12-10 起），報價系統只能查看舊單。請到廠務 APP「報價單」分頁操作。';
var QS_STORAGE_LOCK_MSG = '寄倉進出已改在廠務 APP（成品庫存 → 客戶寄倉，2026-12-11 起），報價系統只能查看。';
var QS_VERIFY_LOCK_MSG = '驗收單已改在廠務 APP 開（2026-12-11 起）：在訂單的出貨紀錄按「🧾 驗收單」，或從廠務「報價單」分頁打開表單。報價系統只能查看舊的驗收單。';
function qsOrdLockCheck_(action, params) {
  var p = params || {};
  if (QS_QUOTE_LOCK_ACTIONS.indexOf(action) >= 0) return /Storage/.test(action) ? QS_STORAGE_LOCK_MSG : (/Verif/.test(action) ? QS_VERIFY_LOCK_MSG : QS_QUOTE_LOCK_MSG);
  if (action === 'factorySync') return '「同步廠務」已停用：2026-12-10 起訂單金流以廠務為主，不再把廠務狀態抄回報價系統。';
  var q = '';
  if (action === 'updateOrderStatus' || action === 'addShipment' || action === 'addInvoice' || action === 'saveInvoicePhotos') q = p.quote_no || p.quoteNo;
  else if (action === 'updateShipment' || action === 'deleteShipment') q = qsOrdQuoteOfRow_(SHEET_ORDER_SHIPMENTS, ORDER_SHIP_HEADERS, p.id);
  else if (action === 'updateInvoice' || action === 'deleteInvoice') q = qsOrdQuoteOfRow_(SHEET_ORDER_INVOICES, ORDER_INV_HEADERS, p.id);
  else return '';
  return qsOrdLockedQuote_(q) ? QS_ORD_LOCK_MSG : '';
}


/* v121（2026-12-11）：誠品寄售驗收單在報價系統一般頁面存不了（v120 把留底存檔擋掉，但寄售單在廠務沒有入口）。
   根本做法：報價系統一般頁面的驗收單留底／客戶回報，讀寫都經轉接直接用廠務那份（跟廠務模式同一份資料），不再寫試算表。
   刪除不轉（QS_QUOTE_LOCK_ACTIONS 仍擋），到廠務 APP 刪。 */
var QS_VERIFY_FX_OPS = ['listVerifyForms', 'saveVerifyForm', 'replaceVerifyForm', 'getVerifications', 'updateVerificationStatus', 'addVerification'];
function verifyFxForward_(action, params) {
  var body = {};
  Object.keys(params || {}).forEach(function (k) { if (k !== 'token' && k !== 'action') body[k] = params[k]; });
  body.op = action;
  body.qsUser = (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) ? String(CURRENT_USER_.name) : '報價系統';
  return fxCall_('extVerify', body);
}
