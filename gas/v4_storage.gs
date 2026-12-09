/* ============================================================
   v4_storage.gs —— 客戶寄倉（2026-08-28）
   一次性採購買斷後，客戶把酒寄放我方倉庫的進出帳。
   跟寄售（consign_*）完全分開：寄售＝貨還是我方的；寄倉＝客戶已買斷。
   ・資料表 storage_ledger（自動建立）
   ・action：getStorageData（唯讀）/ addStorageMove / deleteStorageMove
   ・沿用既有共用：v2Sheet_ / logChange_ / requireAuth_（dispatch 呼叫）/ CURRENT_USER_
   ============================================================ */
var SHEET_STORAGE_LEDGER = 'storage_ledger';
var STORAGE_LEDGER_HEADERS = ['move_id', 'date', 'customer', 'sku_id', 'name', 'volume',
  'direction', 'qty', 'quote_no', 'note', 'operator', 'created_at', 'src',
  'void_at', 'void_by', 'void_note', 'lot'];   // v92（2026-09-30）：lot＝Lot 號（彙總／提領餘額依 Lot 分開算）   // v67：src＝來源識別（冪等用，例 VF:單號:第幾次:品名:容量）

function storageSheet_() {
  return storageEnsureHeaders_();   // v92：舊表只有 16 欄，要先補 lot 欄，否則讀 17 欄會超出範圍
}
function storageRows_() {
  var sh = storageSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(2, 1, last - 1, STORAGE_LEDGER_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (String(r[0]) === '') continue;
    var o = {};
    for (var j = 0; j < STORAGE_LEDGER_HEADERS.length; j++) {
      var v = r[j];
      if (v instanceof Date) v = Utilities.formatDate(v, 'Asia/Taipei', 'yyyy-MM-dd');
      o[STORAGE_LEDGER_HEADERS[j]] = (v === null || v === undefined) ? '' : String(v);
    }
    o._row = i + 2;
    out.push(o);
  }
  return out;
}
/* 2026-09-02 Molly 定案「都須留底」：寄倉紀錄不再真的刪掉，改成標記作廢。
   已作廢的列還留在表上（畫面用刪除線顯示誰在什麼時候作廢的），但不列入餘額、
   也不佔用 src 冪等鍵（驗收單重印才寫得回去）。 */
function storageVoided_(r) {
  return String((r && r.void_at) || '') !== '';
}
function generateStorageMoveId_(dateStr) {
  var prefix = 'ST' + String(dateStr || '').replace(/-/g, '') + '-';
  var rows = storageRows_();
  var maxSeq = 0;
  for (var i = 0; i < rows.length; i++) {
    var id = String(rows[i].move_id || '');
    if (id.indexOf(prefix) === 0) {
      var n = parseInt(id.substring(prefix.length), 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
  }
  return prefix + ('0' + (maxSeq + 1)).slice(-2);
}

/* ---- action: getStorageData（唯讀）---- */
function handleGetStorageData_(params) {
  var rows = storageRows_();
  var moves = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    moves.push({ move_id: r.move_id, date: r.date, customer: r.customer, sku_id: r.sku_id,
      name: r.name, volume: r.volume, direction: r.direction, qty: Number(r.qty) || 0,
      quote_no: r.quote_no, note: r.note, operator: r.operator, created_at: r.created_at,
      src: r.src, void_at: r.void_at, void_by: r.void_by, void_note: r.void_note, lot: r.lot });
  }
  return { ok: true, moves: moves };
}

/* ---- action: addStorageMove ---- */
/* 2026-09-01 複檢：同一位客戶底下的同一支酒，只要「酒款名＋容量」相同就算同一筆帳。
   原本的判斷是「有 sku_id 就只比 sku_id、沒有就只比名稱」，於是驗收單自動登記（沒有 sku_id）
   跟手動選公版酒登記（有 sku_id）會變成兩本帳：彙總表同一支酒出現兩列，而且客戶真的來提貨時
   會被「提領超過剩餘量」擋死（實際上倉庫裡有貨）。前端 stSameItem() 用同一套規則。 */
function storageSameItem_(row, skuId, name, vol) {
  var rSku = String((row && row.sku_id) || '').trim();
  var mSku = String(skuId || '').trim();
  if (rSku && mSku) return rSku === mSku;
  var nm = function (x) { return String(x == null ? '' : x).trim().toLowerCase().replace(/\s+/g, ''); };
  var vl = function (x) { return nm(x).replace(/ml$/, ''); };
  return nm(row && row.name) === nm(name) && vl(row && row.volume) === vl(vol);
}

/* v92（2026-09-30）Lot 比對：不分大小寫、忽略空白與開頭的「Lot」（前端 stLotKey 同一套）。
   「Lot 18」「LOT18」「18」視為同一個 Lot；空字串＝未填 Lot，只跟未填的比。 */
/* v93（2026-09-30）客戶名稱比對不分大小寫、忽略空白（Babyface／babyface 同一本帳；前端 stCusKey 同一套） */
function storageCusKey_(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '');
}
function storageLotKey_(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '').replace(/^lot[-_#:.]?/, '');
}
function storageLotFmt_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  return /^lot/i.test(s) ? s.replace(/^lot\s*/i, 'Lot ').trim() : ('Lot ' + s);
}
function handleAddStorageMove_(params) {
  var customer = String(params.customer || '').trim();
  var direction = String(params.direction || '');
  var qty = Number(params.qty);
  if (!customer) throw new Error('缺少 customer（客戶名稱）');
  if (direction !== 'in' && direction !== 'out') throw new Error('direction 必須是 in（入倉）或 out（提領）');
  if (isNaN(qty) || qty <= 0) throw new Error('qty 必須為正數');
  var name = String(params.name || '').trim();
  var skuId = String(params.sku_id || '').trim();
  if (!name && !skuId) throw new Error('缺少酒款（sku_id 或 name 至少一個）');

  var now = new Date();
  var dateStr = String(params.date || '') || Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM-dd');
  var operator = '';
  try { if (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) operator = CURRENT_USER_.name; } catch (e) {}

  /* 提領防呆：不能領超過剩餘量（前端也會擋，這裡是最後一道；兩台裝置同時操作靠鎖 serialize） */
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var saved;
  try {
    if (direction === 'out') {
      var rows = storageRows_(), bal = 0;
      for (var i = 0; i < rows.length; i++) {
        var m = rows[i];
        if (storageCusKey_(m.customer) !== storageCusKey_(customer)) continue;   // v93：不分大小寫
        if (storageVoided_(m)) continue;   // 已作廢的不算進餘額
        var same = storageSameItem_(m, skuId, name, String(params.volume || '').trim());
        if (!same) continue; if (storageLotKey_(m.lot) !== storageLotKey_(params.lot)) continue;   // v92：餘額按 Lot 算
        bal += (m.direction === 'out' ? -1 : 1) * (Number(m.qty) || 0);
      }
      if (qty > bal) throw new Error('提領超過剩餘量（' + (storageLotFmt_(params.lot) || '未填 Lot') + ' 目前剩 ' + bal + ' 瓶）');
    }
    var moveId = generateStorageMoveId_(dateStr);
    var rowVals = [moveId, dateStr, customer, skuId, name, String(params.volume || '').trim(),
      direction, qty, String(params.quote_no || '').trim(), String(params.note || '').trim(), operator,
      Utilities.formatDate(now, 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss'+08:00'"), String(params.src || '').trim(), '', '', '', storageLotFmt_(params.lot)];
    storageSheet_().appendRow(rowVals);
    SpreadsheetApp.flush();
    saved = {};
    for (var k = 0; k < STORAGE_LEDGER_HEADERS.length; k++) saved[STORAGE_LEDGER_HEADERS[k]] = rowVals[k];
  } finally {
    lock.releaseLock();
  }
  logChange_('addStorageMove', saved.move_id, saved);
  return { ok: true, move: saved };
}

/* ---- action: deleteStorageMove（登記錯誤時修正用；刪除前整列快照進 change_log）---- */
function handleDeleteStorageMove_(params) {
  var moveId = String(params.move_id || '').trim();
  if (!moveId) throw new Error('缺少 move_id');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var rows = storageRows_();
    var hit = null;
    for (var i = 0; i < rows.length; i++) { if (rows[i].move_id === moveId) { hit = rows[i]; break; } }
    if (!hit) throw new Error('找不到這筆寄倉紀錄：' + moveId);
    var snap = {};
    for (var k = 0; k < STORAGE_LEDGER_HEADERS.length; k++) snap[STORAGE_LEDGER_HEADERS[k]] = hit[STORAGE_LEDGER_HEADERS[k]];
    if (String(hit.void_at || '') !== '') throw new Error('這筆寄倉紀錄已經作廢過了：' + moveId);
    var voidBy = '';
    try { if (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) voidBy = CURRENT_USER_.name; } catch (e2) {}
    var vAt = Utilities.formatDate(new Date(), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss'+08:00'");
    var vNote = String(params.note || '').trim();
    var shV = storageEnsureHeaders_();
    shV.getRange(hit._row, STORAGE_LEDGER_HEADERS.indexOf('void_at') + 1, 1, 3).setValues([[vAt, voidBy, vNote]]);
    snap.void_at = vAt; snap.void_by = voidBy; snap.void_note = vNote;
    logChange_('voidStorageMove', moveId, snap);   // 先留快照再刪，刪失敗也只是多一筆日誌
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/* ============================================================
   v67（2026-08-28 下午）：驗收單 → 寄倉庫存自動登記
   設計主軸：同一筆資訊只輸入一次、其他地方自動同步（見專案記憶 design-principle）
   ・addStorageMoves：一次寫多筆（一張驗收單常有好幾個品項；後端每呼叫一次固定 2.5 秒）
   ・冪等：每筆帶 src（例 'VF:20260828-05:1:琥珀琴酒:500ml'），同 src 已存在就跳過
     → 同一張驗收單重印／重存，不會重複計庫存
   ============================================================ */
/* storage_ledger 早期只有 12 欄，v67 多一欄 src；v2Sheet_ 只在 A1 空白才寫表頭，既有表要自己補 */
function storageEnsureHeaders_() {
  var sh = v2Sheet_(SHEET_STORAGE_LEDGER, STORAGE_LEDGER_HEADERS);
  var need = STORAGE_LEDGER_HEADERS.length;
  if (sh.getMaxColumns() < need) sh.insertColumnsAfter(sh.getMaxColumns(), need - sh.getMaxColumns());
  var cur = sh.getRange(1, 1, 1, need).getValues()[0];
  for (var i = 0; i < need; i++) {
    if (String(cur[i] || '') !== STORAGE_LEDGER_HEADERS[i]) { sh.getRange(1, 1, 1, need).setValues([STORAGE_LEDGER_HEADERS]); break; }
  }
  return sh;
}

/* ---- action: addStorageMoves（批次；params.moves = 陣列）---- */
function handleAddStorageMoves_(params) {
  var moves = (params && params.moves) || [];
  if (!moves.length) return { ok: true, saved: [], skipped: [] };
  if (moves.length > 50) throw new Error('一次最多 50 筆');

  var now = new Date();
  var operator = '';
  try { if (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) operator = CURRENT_USER_.name; } catch (e) {}

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var saved = [], skipped = [];
  try {
    storageEnsureHeaders_();
    var rows = storageRows_();
    var seenSrc = {};
    for (var i = 0; i < rows.length; i++) { if (rows[i].src && !storageVoided_(rows[i])) seenSrc[rows[i].src] = true; }   // 作廢過的 src 可以重寫（驗收單重印）

    var pending = [];
    for (var n = 0; n < moves.length; n++) {
      var m = moves[n] || {};
      var customer = String(m.customer || '').trim();
      var direction = String(m.direction || '');
      var qty = Number(m.qty);
      var name = String(m.name || '').trim();
      var skuId = String(m.sku_id || '').trim();
      var src = String(m.src || '').trim();
      var vol = String(m.volume || '').trim();
    var lot = storageLotFmt_(m.lot);
      if (!customer || (direction !== 'in' && direction !== 'out') || isNaN(qty) || qty <= 0 || (!name && !skuId)) {
        skipped.push({ src: src, reason: '欄位不完整' }); continue;
      }
      if (src && seenSrc[src]) { skipped.push({ src: src, name: name, reason: '這筆先前已登記過' }); continue; }

      if (direction === 'out') {
        var bal = 0, k, r, same;
        for (k = 0; k < rows.length; k++) {
          r = rows[k];
          if (storageCusKey_(r.customer) !== storageCusKey_(customer)) continue;   // v93：不分大小寫
          if (storageVoided_(r)) continue;   // 已作廢的不算進餘額
          same = storageSameItem_(r, skuId, name, vol);
          if (!same) continue; if (storageLotKey_(r.lot) !== storageLotKey_(lot)) continue;   // v92：餘額按 Lot 算
          bal += (r.direction === 'out' ? -1 : 1) * (Number(r.qty) || 0);
        }
        for (k = 0; k < pending.length; k++) {
          r = pending[k];
          if (storageCusKey_(r.customer) !== storageCusKey_(customer)) continue;   // v93：不分大小寫
          same = storageSameItem_(r, skuId, name, vol);
          if (!same) continue; if (storageLotKey_(r.lot) !== storageLotKey_(lot)) continue;
          bal += (r.direction === 'out' ? -1 : 1) * r.qty;
        }
        if (qty > bal) { skipped.push({ src: src, name: name, reason: name + '（' + (lot || '未填 Lot') + '）提領超過剩餘量（剩 ' + bal + ' 瓶）' }); continue; }
      }
      pending.push({ customer: customer, sku_id: skuId, name: name, volume: vol, direction: direction, qty: qty,
        date: String(m.date || '') || Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM-dd'),
        quote_no: String(m.quote_no || '').trim(), note: String(m.note || '').trim(), src: src, lot: lot });
      if (src) seenSrc[src] = true;
    }

    if (pending.length) {
      var sh = storageSheet_();
      var vals = [], usedSeq = {};
      for (var x = 0; x < pending.length; x++) {
        var q = pending[x];
        var mid = generateStorageMoveId_(q.date);
        var pre = mid.substring(0, mid.lastIndexOf('-') + 1);
        var seq = parseInt(mid.substring(mid.lastIndexOf('-') + 1), 10);
        while (usedSeq[pre + seq]) seq++;            // 同一批多筆：往後遞增，避免撞號
        usedSeq[pre + seq] = true;
        mid = pre + ('0' + seq).slice(-2);
        vals.push([mid, q.date, q.customer, q.sku_id, q.name, q.volume, q.direction, q.qty,
          q.quote_no, q.note, operator, Utilities.formatDate(now, 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss'+08:00'"), q.src, '', '', '', q.lot]);
        saved.push({ move_id: mid, name: q.name, direction: q.direction, qty: q.qty, src: q.src, lot: q.lot });
      }
      sh.getRange(sh.getLastRow() + 1, 1, vals.length, STORAGE_LEDGER_HEADERS.length).setValues(vals);
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }
  if (saved.length) logChange_('addStorageMoves', (saved[0] && saved[0].move_id) || '', { saved: saved, skipped: skipped });
  return { ok: true, saved: saved, skipped: skipped };
}
