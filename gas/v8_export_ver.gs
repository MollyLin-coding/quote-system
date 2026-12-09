/* ===================================================================
 * v8：匯出版本號（2026-11-12 Molly 定案）
 * PDF／Word 檔名：客戶[_Lot]_報價單_凱文南坡萬實業社_報價日期_vN
 * N ＝「同一張單第幾次匯出」，跨帳號共用（Molly、Kevin、Vic 匯同一張單會接著編號）。
 * 紀錄存在「export_log」分頁：每匯出一次寫一列。
 * =================================================================== */
var EXPORT_LOG_TAB_ = 'export_log';
var EXPORT_LOG_HEADERS_ = ['export_key', 'ver', 'quote_no', 'client', 'filename', 'exported_by', 'exported_at'];

function handleNextExportVer_(params) {
  var key = String(params.key || '').trim();
  if (!key) throw new Error('缺少匯出鍵值（單號）');
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = v2Sheet_(EXPORT_LOG_TAB_, EXPORT_LOG_HEADERS_);
    var last = sh.getLastRow();
    var ver = 0;
    if (last >= 2) {
      var vals = sh.getRange(2, 1, last - 1, 2).getValues();
      for (var i = 0; i < vals.length; i++) {
        if (String(vals[i][0]) === key) {
          var v = Number(vals[i][1]) || 0;
          if (v > ver) ver = v;
        }
      }
    }
    ver += 1;
    var who = '';
    try { if (CURRENT_USER_ && CURRENT_USER_.name) who = CURRENT_USER_.name; } catch (e) {}
    var fname = String(params.filename || '').replace(/\{VER\}/g, 'v' + ver);
    sh.appendRow([key, ver, String(params.quote_no || ''), String(params.client || ''), fname, who, tpeNow_()]);
    return { ok: true, ver: ver };
  } finally {
    lock.releaseLock();
  }
}
