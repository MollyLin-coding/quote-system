/* ============================================================
   19_readonly.js — 2026-12-11 階段 3 第 6 步：報價系統改成唯讀（v123）
   Molly 12/10 方向 B：搬移完成後以廠務為主，報價系統只查舊紀錄、產生舊單文件與合約。
   後端 v10_readonly.gs 已把所有會寫試算表的動作擋掉；這裡做三件事，讓使用者一看就懂：
     1. 同一份清單在前端先擋（不打後端，直接提示去廠務哪一頁）。
     2. 畫面頂端常駐「唯讀」橫幅＋廠務 APP 連結；側欄「新增報價單」藏起來。
     3. newQuote() 改成提示並跳到報價紀錄（複製舊單、客戶管理「建新單」都會走到這裡）。
   要解除：QS_READ_ONLY 改 false（後端 v10_readonly.gs 同名旗標也要改）。
   ============================================================ */
const QS_READ_ONLY = true;
const QS_FACTORY_APP_URL = 'https://mollylin-coding.github.io/recipe/';
const QS_RO_BLOCKED = {
  createQuote: 'quote', updateQuote: 'quote', deleteQuote: 'quote', saveCustomQuote: 'quote', deleteCustomQuote: 'quote', replaceQuote: 'quote',
  factoryImportOne: 'quote', factoryPushOrder: 'quote', factoryLinkExisting: 'quote',
  deleteVerifyForm: 'verify', deleteVerification: 'verify',
  updateOrderStatus: 'order', addShipment: 'order', updateShipment: 'order', deleteShipment: 'order',
  addInvoice: 'order', updateInvoice: 'order', deleteInvoice: 'order', saveInvoicePhotos: 'order', resyncOrderStatusFromQuotes: 'order',
  factorySync: 'order', factoryConsignSync: 'order', factoryStage2Migrate: 'order', factorySetup: 'order', factorySetupTrigger: 'order', saveFactoryMap: 'order',
  addStorageMove: 'storage', addStorageMoves: 'storage', deleteStorageMove: 'storage',
  addConsignMovement: 'consign', addConsignMovements: 'consign', saveConsignCustomer: 'consign', saveConsignDiscount: 'consign', deleteConsignDiscount: 'consign',
  saveCustomer: 'customer', deleteCustomer: 'customer', seedCustomersFromQuotes: 'customer',
  syncCustomerProducts: 'customer', syncAllCustomerProducts: 'customer', syncOwnbrandProducts: 'customer',
  saveCalendarItem: 'calendar', deleteCalendarItem: 'calendar', syncCalendarNow: 'calendar',
  saveUser: 'admin', setupItemHeaders: 'admin', protectHeaders: 'admin'
};
const QS_RO_GENERIC_MSG = '報價系統已改為唯讀（2026-12-11 起）：新增、修改、刪除都請到廠務 APP 操作，這裡只能查舊紀錄、產生舊單文件與合約。';
const QS_RO_MSGS = {
  quote: '報價單已改在廠務 APP 開單、改單（2026-12-10 起），報價系統只能查看舊單。請到廠務 APP「報價單」分頁操作。',
  verify: '驗收單已改在廠務 APP 開（2026-12-11 起）：在訂單的出貨紀錄按「🧾 驗收單」。報價系統只能查看舊的驗收單，要刪請到廠務 APP。',
  order: '訂單追蹤、出貨、發票已改在廠務 APP 更新（2026-12-10 起），報價系統只能查看。請到廠務 APP 訂單詳情修改。',
  storage: '客戶寄倉已改在廠務 APP 管理（2026-12-11 起）：廠務「庫存」頁的寄倉區。報價系統只能查看舊帳。',
  consign: '寄售帳已改在廠務 APP 管理（2026-12-10 起）：廠務「經銷商寄售」頁。報價系統只能查看。',
  customer: '客戶與價目已改在廠務 APP 管理（2026-12-09 起）：廠務「客戶與價目」頁。報價系統只能查看。',
  calendar: '工作行事曆已停用（2026-12-11 起），改看廠務 APP 的「今日待辦」。',
  admin: QS_RO_GENERIC_MSG
};
function qsRoMsg(action){
  if(!QS_READ_ONLY) return '';
  const g=QS_RO_BLOCKED[String(action||'')];
  return g ? (QS_RO_MSGS[g]||QS_RO_GENERIC_MSG) : '';
}
function qsRoMsgOfPayload(payload){
  if(!payload) return '';
  if(payload.action==='batch' && Array.isArray(payload.calls)){
    for(const c of payload.calls){ const m=qsRoMsg(c && c.action); if(m) return m; }
    return '';
  }
  return qsRoMsg(payload.action);
}
/* 1) 先擋在前端：apiCall 整個包起來（function 宣告的全域綁定可以重新指定，其他檔案呼叫的 apiCall 會拿到這個） */
(function(){
  if(typeof apiCall!=='function') return;
  const _apiCallOrig=apiCall;
  apiCall=async function(payload){
    const m=qsRoMsgOfPayload(payload);
    if(m){ try{ toast(m,'err'); }catch(e){} throw new Error(m); }
    return _apiCallOrig(payload);
  };
})();
/* 3) 新增報價單 → 提示＋跳報價紀錄 */
(function(){
  if(typeof newQuote!=='function') return;
  newQuote=function(){
    try{ toast(QS_RO_MSGS.quote,'err'); }catch(e){}
    try{ gotoPage('records'); }catch(e){}
    return false;
  };
})();
/* 2) 橫幅＋藏「新增報價單」 */
function qsRoBanner(){
  if(!QS_READ_ONLY || document.getElementById('qs-ro-banner')) return;
  const main=document.querySelector('.main'); if(!main) return;
  const b=document.createElement('div');
  b.id='qs-ro-banner';
  b.setAttribute('role','status');
  b.style.cssText='background:#fff4e5;border-bottom:2px solid #f0a040;color:#7a4a00;padding:8px 14px;font-size:13px;line-height:1.6;display:flex;gap:10px;align-items:center;flex-wrap:wrap;';
  b.innerHTML='<b>🔒 報價系統已改為唯讀（2026-12-11 起）</b>'
    +'<span>報價單、訂單、出貨、發票、驗收單、寄倉、寄售、客戶都在廠務 APP 操作；這裡只查舊紀錄、產生舊單 PDF／Word 與合約。</span>'
    +'<a href="'+QS_FACTORY_APP_URL+'" target="_blank" rel="noopener" style="margin-left:auto;background:#7a4a00;color:#fff;padding:4px 12px;border-radius:999px;text-decoration:none;font-weight:600;white-space:nowrap;">開啟廠務 APP ↗</a>';
  main.insertBefore(b, main.firstChild);
  const nn=document.getElementById('nav-new'); if(nn) nn.style.display='none';
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', qsRoBanner); else qsRoBanner();
