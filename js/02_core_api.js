/* ============================================================
   API 層 + 系統功能（登入 / 儲存 / 列表 / 匯出）
   ============================================================ */
const API_URL = "https://script.google.com/macros/s/AKfycbytSqCF0St1Gu8F_u8KW9rcKJnkkGAfrdaHYyrQ6wDKa19Z3TxZd-GRRi_3Ii3Ijv4i/exec";
let AUTH_TOKEN = null;
let USER_ROLE = 'owner';      // 'owner'（Molly，全權限）｜'general'（一般使用者，如阿軒/Vic）
let USER_NAME = '';
let currentPage = 'new';      // new | records

/* ============================================================
   角色權限（2026-08-07 加，配合後端 v46/v50）
   ⚠ 這裡只是「把不能用的東西藏起來」讓畫面乾淨，**不是安全機制**。
      真正的把關在後端 OWNER_ONLY_ACTIONS_，一般使用者就算硬打 API 也會被擋。
   ⚠ 後端擋下來時回的錯誤開頭是 FORBIDDEN（不是 UNAUTHORIZED），
      所以不會被 apiCall 誤判成「登入過期」而把人踢出去。
   ============================================================ */
function isOwner(){ return USER_ROLE !== 'general'; }

// 給寫入類函式開頭用：不是老闆就擋下並提示，回 false
function needOwner(what){
  if(isOwner()) return true;
  toast((what ? what + '：' : '') + '這個功能只有老闆帳號能操作', 'err');
  return false;
}

/* 一般使用者要藏起來的按鈕：比對 onclick 裡呼叫的函式名。
   用「掃 onclick」而不是逐一改每個 render 函式，是因為這些按鈕散在十幾個
   樣板字串裡，逐一改動到的地方太多、容易漏也容易改壞。 */
const OWNER_ONLY_FNS = [
  // 訂單追蹤（唯讀）
  'openOrdEdit','saveOrdEdit','shpAddRow','shpDelRow','shpSaveRow','shpToggle','fillHalf','openChangeLog',
  // 寄售管理（唯讀）
  'openConsignMove','saveConsignMove','csAddMoveRow','csDelMoveRow',
  'openConsignCustomerEdit','saveConsignCustomerForm','addConsignException','delConsignException',
  'consignMonthlyToQuote',
  // 客戶主檔／價目表
  'openCusEdit','saveCusEdit','deleteCusEdit','cusSeedFromQuotes','applyCusSync','syncCustomerRecipe',
  /* 複檢 2026-08-13：quickAddOwnbrand／quickAddProduct／quickAddProductCustom 是「純前端把品項帶進表單」，
     不打任何 API。原本被藏起來，害一般使用者只能照著螢幕手打單價，反而更容易報錯價，所以移出名單。 */
  // 行事曆
  'openCalAdd','openCalEdit','saveCalItem','deleteCalItem','syncGCal','toggleTodoDone',
  // 今日待辦上的入口（點下去會開 owner-only 的編輯彈窗，儲存鈕被藏＝填半天存不進去）
  'tdOpenOrder','tdOpenCal',
  /* 客戶寄倉：2026-09-02 Molly 定案「其他使用者可登記可編輯，但都須留底」
     → 整頁對員工開放（登記入倉／提領／作廢），因為刪除已經改成「作廢」：
       紀錄留著、標示誰在什麼時候作廢的，餘額不算它。所以這裡不再列管 stDeleteMove。 */
  // 今日焦點的打勾（等同於改訂單追蹤的實際出貨日／完成狀態，訂單對員工是唯讀）
  'calFocusShip','calFocusDone',
  // 刪除類
  'deleteRecord','deleteCustomRecord','vmDelForm','vmDelReport',
  /* 2026-09-23 複檢：廠務連結的寫入動作（轉單／同步／對照表／連結既有單）與寄售「同步廠務」——
     後端 OWNER_ONLY_ACTIONS_ 同步加擋；一般使用者看到按鈕按了只會吃 FORBIDDEN，不如藏起來 */
  'fxPushOrder','fxPushOrderDo','fxOpenMap','fxSaveMap','fxOpenLinkDialog','fxLinkExisting','fxLinkCreateNew','fxSyncNow','csFxSyncNow',
  // 2026-12-01：廠務提醒清單（連到既有報價單／建立報價單）、取代舊單——後端都是 owner-only
  'fxUnlinkedPick','fxUnlinkedLink','fxUnlinkedCreate','rqRun'
];
const OWNER_FN_RE = new RegExp('\\b(' + OWNER_ONLY_FNS.join('|') + ')\\s*\\(');

let ROLE_SWEEP_T = null;
function roleSweep(){
  if(isOwner()) return;
  /* 複檢 2026-08-13：index.html 上「工作行事曆」「客戶管理」「管理客戶」標了 data-owner-only，
     但以前沒有任何程式讀這個屬性，等於完全沒擋（點進去會看到空白破版的月曆、或整份客戶主檔）。 */
  document.querySelectorAll('[data-owner-only]').forEach(function(el){
    if(el.dataset.roleHidden) return;
    el.dataset.roleHidden='1'; el.style.display='none';
  });
  document.querySelectorAll('[onclick]').forEach(function(el){
    if(el.dataset.roleHidden) return;
    var h = el.getAttribute('onclick') || '';
    if(!OWNER_FN_RE.test(h)) return;
    /* 複檢 2026-08-13：表格的資料列（tr/td）也帶 onclick（點列＝開編輯進度），原本整列被藏掉，
       造成月報表「明細一列都沒有、合計卻還顯示金額」，看起來像資料掉了。
       資料列本身只是唯讀內容，改成只拿掉點擊行為、不隱藏內容。 */
    /* 2026-09-01 複檢追加：今日待辦的三張卡片（🚚 出貨／💰 尾款／🧾 未開發票）每一列是
       <button class="td-row">，點下去會開 owner-only 的「編輯進度」。原本整列被藏起來 →
       員工看到的是「標題寫 3 件、底下一片空白」，會以為系統壞了或資料掉了。
       跟資料列同樣處理：內容留著、只拿掉點擊。 */
    if(el.tagName==='TR'||el.tagName==='TD'||el.classList.contains('td-row')){
      el.dataset.roleHidden='1'; el.removeAttribute('onclick'); el.style.cursor='default'; return;
    }
    el.dataset.roleHidden='1'; el.style.display='none';
  });
}
function roleSweepSoon(){
  if(isOwner()) return;
  clearTimeout(ROLE_SWEEP_T);
  ROLE_SWEEP_T = setTimeout(roleSweep, 120);
}
function applyRoleUI(){
  document.body.classList.toggle('role-general', !isOwner());
  if(isOwner()) return;
  roleSweep();
  // 表格/彈窗都是後端資料回來才畫，所以要持續盯著新長出來的節點
  try{
    if(!window.__ROLE_OBS){
      window.__ROLE_OBS = new MutationObserver(roleSweepSoon);
      window.__ROLE_OBS.observe(document.body, {childList:true, subtree:true});
    }
  }catch(e){}
}
function setUser(role, name){
  USER_ROLE = (role === 'general') ? 'general' : 'owner';
  USER_NAME = name || '';
  /* 2026-09-01 複檢 #22：報價單的「處理人員」原本寫死 Molly，阿軒或 Vic 開的單，
     客戶收到的 PDF 上會印她的名字。系統知道現在登入的是誰，直接帶入（仍可手改）。 */
  try{
    const _h=document.getElementById('f-hdl');
    if(_h && USER_NAME && (!_h.value.trim() || _h.value.trim()==='Molly')) _h.value=USER_NAME;
  }catch(e){}
  try{
    sessionStorage.setItem('quote_role', USER_ROLE);
    sessionStorage.setItem('quote_name', USER_NAME);
  }catch(e){}
  applyRoleUI();
}
let editingQuoteNo = null;    // 若非 null 表示正在編輯既有報價單
/* 2026-10-07：這張單「打開的時候」是不是純報價單（applyDocOpts 還原勾選時寫入、resetAll 清回 false）。
   存檔後 qoShipCalendarOnSave 要靠它分辨「轉成純報價」與「從純報價轉回正式單」。 */
let QUOTE_WAS_QO = false;

/* ---- API 呼叫核心（GAS Web App 用 text/plain 避開 CORS preflight）---- */
const _busy={};   // 各儲存動作的「進行中」旗標，避免連點重複送出
/* 2026-09-23 複檢：廠務連結的動作要等廠務那台回應（整包訂單＋出貨紀錄實測 15～20 秒），25 秒常常不夠
   → 這幾支放寬到 70 秒（按鈕照樣顯示處理中）；逾時的話後端其實多半已經做完，同步／推單都是冪等、再按一次沒關係 */
const API_SLOW_ACTIONS=['factorySync','factoryPushOrder','factoryUnlinkedOrders','factoryLinkExisting','factoryConsignSync','getFactoryConsignDealers','factoryPing'];

/* ═══ 2026-12-10 階段 3 第 1 步：廠務模式（Molly：報價做進廠務，報價系統只留查舊單）══════════════
   從廠務 APP 開這一頁時網址帶 ?fx=sbx（沙盒）或 ?fx=prod（正式），用的是同一個分頁裡廠務的登入（sessionStorage np_sess）。
   報價單、自訂報價單的讀寫改走廠務後端（qs* 動作，回傳格式照這邊的 Apps Script，表單計算不用改）；
   產生 PDF／Word 仍由 Apps Script 產生，但整張單由廠務帶過去；其他功能照舊走報價系統。
   報價單存檔後順手建「訂單追蹤」的動作在廠務模式不做（訂單由廠務「轉成訂單」建立）。 */
const FX_MODE = (function(){
  try{
    const m = location.search.match(/[?&]fx=(sbx|prod)(?:&|$)/); if(!m) return null;
    let s = null; try{ s = JSON.parse(sessionStorage.getItem('np_sess') || 'null'); }catch(e){}
    return { env: m[1], token: s && s.t || '', user: s && s.u || '', role: s && s.r || '',
      url: 'https://lzbkbzrhwbnajoxkbcle.supabase.co/functions/v1/' + (m[1] === 'sbx' ? 'factory-api-sbx' : 'factory-api') };
  }catch(e){ return null; }
})();
function fxOn(){ return !!FX_MODE; }
if(FX_MODE){ try{ BATCH_OK = false; }catch(e){} }
if(FX_MODE){   // 頁面最上方標示：現在存的是廠務（沙盒／正式）
  const _fxBar = function(){ try{ if(document.getElementById('fx-mode-bar')) return; const d = document.createElement('div'); d.id = 'fx-mode-bar';
    d.style.cssText = 'position:sticky;top:0;z-index:9999;padding:6px 12px;font-size:13px;font-weight:600;text-align:center;color:#fff;background:' + (FX_MODE.env === 'sbx' ? '#b7791f' : '#1B4D2E');
    d.textContent = '🏭 廠務模式（' + (FX_MODE.env === 'sbx' ? '沙盒測試資料' : '正式') + '）：報價單存進廠務系統' + (FX_MODE.token ? '｜廠務帳號 ' + FX_MODE.user : '｜⚠ 沒有廠務登入，請從廠務 APP 開');
    document.body.insertBefore(d, document.body.firstChild); }catch(e){} };
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _fxBar); else _fxBar();
}   // 廠務模式：讀取不合併成 batch（batch 只有 Apps Script 有）
const FX_ROUTE = { getQuotes:'qsGetQuotes', getQuoteById:'qsGetQuoteById', createQuote:'qsCreateQuote', updateQuote:'qsUpdateQuote',
  deleteQuote:'qsDeleteQuote', listCustomQuotes:'qsListCustomQuotes', saveCustomQuote:'qsSaveCustomQuote', deleteCustomQuote:'qsDeleteCustomQuote',
  getStorageData:'stList' };   // 2026-12-11 階段 3 第 3 步：寄倉帳讀廠務
// 2026-12-11 階段 3 第 2 步：驗收單留底、客戶回報紀錄改存廠務（12/11 10:4x 正式上線，沙盒、正式都走廠務）
const FX_VF_ON = !!FX_MODE;
const FX_ROUTE_VF = {
  listVerifyForms:'qsListVerifyForms', saveVerifyForm:'qsSaveVerifyForm', replaceVerifyForm:'qsReplaceVerifyForm', deleteVerifyForm:'qsDeleteVerifyForm',
  getVerifications:'qsGetVerifications', updateVerificationStatus:'qsUpdateVerificationStatus', addVerification:'qsAddVerification', deleteVerification:'qsDeleteVerification' };
const FX_BLOCK = { factoryPushOrder:'廠務模式：請回廠務 APP 用「轉成訂單」', replaceQuote:'廠務模式不支援「取代舊單」',
  updateOrderStatus:'廠務模式：訂單進度請在廠務 APP 更新', syncCalendarNow:'廠務模式：行事曆同步請在報價系統原頁面操作',
  addShipment:'廠務模式：出貨請在廠務 APP 登記', updateShipment:'廠務模式：出貨請在廠務 APP 修改', deleteShipment:'廠務模式：出貨請在廠務 APP 修改',
  addStorageMove:'寄倉進出請在廠務 APP 記', addStorageMoves:'寄倉進出請在廠務 APP 記', deleteStorageMove:'寄倉進出請在廠務 APP 記' };
async function fxPost(body){
  if(!FX_MODE.token) throw new Error('沒有廠務登入：請從廠務 APP 的「報價單」分頁開啟');
  const ctrl = new AbortController(); const timer = setTimeout(()=>ctrl.abort(), 30000);
  let res;
  try{ res = await fetch(FX_MODE.url, { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(Object.assign({}, body, { token: FX_MODE.token })), signal: ctrl.signal }); }
  catch(e){ clearTimeout(timer); throw new Error(e && e.name === 'AbortError' ? '廠務後台逾時，請先重新整理列表確認有沒有存到，不要直接再按一次' : '無法連線到廠務後台'); }
  clearTimeout(timer);
  let d; try{ d = JSON.parse(await res.text()); }catch(e){ throw new Error('廠務後台回應異常'); }
  if(d && d.ok === false && d.error === 'SESSION_EXPIRED') throw new Error('廠務登入已過期，請回廠務 APP 重新登入後再開這一頁');
  return d;
}
async function fxRoute(payload){
  const a = payload.action;
  if(a === 'batch') return undefined;                     // 廠務模式不合併（BATCH_OK 已關），保險起見照舊
  if(FX_BLOCK[a]) return { ok:false, error: FX_BLOCK[a] };
  const _to = FX_ROUTE[a] || (FX_VF_ON ? FX_ROUTE_VF[a] : '');
  if(_to){
    const b = Object.assign({}, payload); delete b.token; b.action = _to;
    const d = await fxPost(b);
    if(!rcIsRead(a)) rcClear();
    return d;
  }
  if(a === 'generateQuoteDocument'){                      // 整張單從廠務讀出來 → Apps Script 只負責產生文件 → 連結寫回廠務
    const g = await fxPost({ action:'qsGetQuoteById', quoteNo: payload.quoteNo });
    if(!g || !g.ok) return g || { ok:false, error:'讀不到報價單' };
    const q = g.quote;
    const gen = await fxGasCall({ action:'generateQuoteDocument', token:AUTH_TOKEN, quoteNo: payload.quoteNo, overwrite: payload.overwrite, quote: q, prevPdfUrl: q.pdfUrl || '', prevDocUrl: q.docUrl || '' });
    if(gen && gen.ok){
      const u = await fxPost({ action:'qsUpdateQuote', quoteNo: payload.quoteNo, quote:{ pdfUrl: gen.pdfUrl, docUrl: gen.docUrl } });
      if(!u || !u.ok) toast('⚠ 文件已產生，但連結沒寫回廠務：' + ((u && u.error) || ''), 'err');
    }
    rcClear();
    return gen;
  }
  return undefined;                                       // 其他照舊走報價系統
}
/* 2026-12-11 階段 3 第 2 步：從廠務出貨開驗收單（?fx=…&vfo=訂單編號&vfs=第幾次出貨）
   廠務先算好這次出貨對到報價單的哪幾列（verifyShipPrefill），這裡打開驗收單並帶入數量、配送日期、第幾次出貨。只做一次。 */
if(FX_MODE){
  (function(){
    let _q=null; try{ _q=new URLSearchParams(location.search); }catch(e){}
    const vfo=_q?String(_q.get('vfo')||''):'', vfs=_q?parseInt(_q.get('vfs')||'0',10):0;
    if(!vfo || !vfs) return;
    let tries=0;
    const go=async function(){
      if(!AUTH_TOKEN || typeof openVerifyForm!=='function'){ if(++tries<240) setTimeout(go, 500); return; }
      try{
        const r=await fxPost({ action:'verifyShipPrefill', orderNo:vfo, seq:vfs });
        if(!r || !r.ok){ toast('開驗收單失敗：'+((r&&r.error)||'讀不到這次出貨'),'err'); return; }
        await openVerifyForm(r.quoteNo, { fromShip:{ items:r.items, date:r.date, seq:r.seq, missing:r.missing||[] } });
      }catch(e){ toast(e.message||'開驗收單失敗','err'); }
    };
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', ()=>setTimeout(go, 300)); else setTimeout(go, 300);
  })();
}
let fxGasCall = (p)=>apiCall(Object.assign({}, p, { __fxGas: true }));   // 指到原本打 Apps Script 的路（apiCall 內部），避免 generateQuoteDocument 又被廠務模式攔回來
async function apiCall(payload){
  if(FX_MODE && payload && payload.action && !payload.__fxGas){ const fr = await fxRoute(payload); if(fr !== undefined) return fr; }
  const ctrl = new AbortController();
  const timer = setTimeout(()=>ctrl.abort(), (payload && API_SLOW_ACTIONS.indexOf(payload.action)>=0) ? 70000 : 25000);   // 25 秒逾時，避免按鈕永久卡住
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
  } catch(err) {
    clearTimeout(timer);
    /* 複檢 2026-08-06 #21：寫入類請求拋錯時（GAS 冷啟動 >25 秒逾時、斷線）原本會直接 throw，
       跳過下面的 rcClear()。但後端很可能其實已經寫入成功——快取沒清的話，90 秒內進報價紀錄
       看不到剛存的單，使用者照提示「再試一次」就會存出重複單。結果未知時寧可清掉快取。 */
    if(!rcIsRead(payload && payload.action)) rcClear();
    if(err && err.name==='AbortError') throw new Error('連線逾時，請檢查網路後再試一次（後台可能已經存好了，請先重新整理列表確認，不要直接重存）');
    throw new Error('無法連線到後台，請確認網路後再試一次');
  }
  clearTimeout(timer);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch(e){
    if(!rcIsRead(payload && payload.action)) rcClear();   // 同上：回應壞掉也可能已經寫入成功
    throw new Error('無法連線到後台（伺服器回應異常），請稍後再試');
  }
  if(data.ok === false && data.error && data.error.indexOf('UNAUTHORIZED') === 0){
    // token 失效，回登入頁
    AUTH_TOKEN = null;
    sessionStorage.removeItem('quote_token');
    rememberClear();                                       // 記住我的通行證也失效了，一起清掉
    if(typeof tdCacheClear==='function') tdCacheClear();   // 今日待辦的離線快取一併清掉，別讓下一個人看到上一個人的資料
    rcClear();                                             // 讀取快取也整包清掉，同理
    showLogin();
    throw new Error('登入已過期，請重新登入');
  }
  // batch 的子回應也要攔 UNAUTHORIZED（batch 頂層 ok:true，會繞過上面的檢查；不攔的話頁面會把
  // 「token 無效」當一般錯誤印在表格裡，還會再平行打一輪注定失敗的個別請求才彈登入）
  if(payload && payload.action==='batch' && data && data.ok && Array.isArray(data.results)
     && data.results.some(d=>d && d.ok===false && d.error && String(d.error).indexOf('UNAUTHORIZED')===0)){
    AUTH_TOKEN = null;
    sessionStorage.removeItem('quote_token');
    rememberClear();
    if(typeof tdCacheClear==='function') tdCacheClear();
    rcClear();
    showLogin();
    throw new Error('登入已過期，請重新登入');
  }
  // 只要不是「純讀取」（存單／改進度／刪除／登入…），一律把讀取快取清掉，
  // 下一次進任何頁面都會拿到最新資料，不會出現「明明存好了卻還顯示舊的」。
  if(!rcIsRead(payload && payload.action)) rcClear();
  // 2026-08-31：這趟正常回應（不管 ok 是 true 還是業務上的 false）代表通行證還有效，
  // 順手把「記住我」的到期時間往後推——只要這台裝置持續在用就不會過期，
  // 真的擱置很久沒開才會需要重新輸入 PIN（見 rememberTouch 的說明）。
  if(typeof rememberTouch==='function') rememberTouch();
  return data;
}

/* ---- 「在這台裝置記住我」------------------------------------------
   2026-08-31 起改成「除非登出，不必再打 PIN」：勾了會把通行證存進
   localStorage（不像 sessionStorage 分頁一關就沒了），到期時間設一個很長的
   上限（REMEMBER_TTL_MS，目前 90 天）；只要這台裝置持續在用，每趟 apiCall
   成功就會透過 rememberTouch() 把到期時間往後推（見 apiCall 尾端），
   等於「一直在用就一直不用打 PIN」。真的擱置超過 90 天沒開，或按「登出」，
   才會清掉、下次要重新輸入 PIN。
   ⚠ 後端（GAS）的通行證也要對應延長，否則前端記得住、後端還是會判過期
     （見 generateToken_／validateToken_ 的 TOKEN_TTL_MS）。
   ⚠ 這是使用者自己選的：勾了等於「這台裝置除非登出都不用再打 PIN」，
     所以只在自己的電腦勾；側邊選單有「登出」可以隨時清掉。
   ------------------------------------------------------------------ */
const REMEMBER_KEY = 'qs_session_v1';
const REMEMBER_TTL_MS = 90 * 24 * 60 * 60 * 1000;   // 90 天；要跟後端 TOKEN_TTL_MS 對齊
function rememberSave(token){
  try{ localStorage.setItem(REMEMBER_KEY, JSON.stringify({ t:token, exp:Date.now()+REMEMBER_TTL_MS, r:USER_ROLE, n:USER_NAME })); }catch(e){}
}
function rememberClear(){ try{ localStorage.removeItem(REMEMBER_KEY); }catch(e){} }
function rememberRead(){
  try{
    const c = JSON.parse(localStorage.getItem(REMEMBER_KEY) || 'null');
    if(!c || !c.t || !c.exp || Date.now() >= c.exp){ rememberClear(); return null; }
    if(c.r) setUser(c.r, c.n);
    return c.t;
  }catch(e){ rememberClear(); return null; }
}
// 有勾「記住我」時，每趟成功的 apiCall 都呼叫這支，把到期時間往後推 90 天
// （滑動視窗）；沒勾（localStorage 裡沒存）就什麼都不做。
function rememberTouch(){
  try{
    const raw = localStorage.getItem(REMEMBER_KEY);
    if(!raw) return;
    const c = JSON.parse(raw);
    if(!c || !c.t) return;
    c.exp = Date.now() + REMEMBER_TTL_MS;
    localStorage.setItem(REMEMBER_KEY, JSON.stringify(c));
  }catch(e){}
}
function doLogout(){
  AUTH_TOKEN = null;
  try{ sessionStorage.removeItem('quote_token'); sessionStorage.removeItem('quote_role'); sessionStorage.removeItem('quote_name'); }catch(e){}
  rememberClear();
  if(typeof tdCacheClear==='function') tdCacheClear();
  rcClear();
  location.reload();
}

/* ---- 登入 ---- */
/* v51：登入頁的使用者下拉。這支不需要通行證（登入前就要用），
   後端只回名字，不回密碼也不回角色。抓不到就留一個預設值，不擋登入。 */
async function loadLoginUsers(){
  const sel = document.getElementById('login-user');
  if(!sel) return;
  LOGIN_USERS_REQ=true;
  sel.innerHTML = '<option value="">載入中…</option>';
  try{
    const d = await apiCall({ action:'getLoginUsers' });
    const names = (d && d.ok && Array.isArray(d.users) && d.users.length) ? d.users : ['Molly'];
    sel.innerHTML = names.map(n=>'<option value="'+escAttr(n)+'">'+escHtml(n)+'</option>').join('');
    // 記住上次是誰登入的，下次直接選好
    try{
      const last = localStorage.getItem('qs_last_user');
      if(last && names.indexOf(last)>=0) sel.value = last;
    }catch(e){}
  }catch(e){
    sel.innerHTML = '<option value="">Molly</option>';
  }
}

async function doLogin(){
  const pin = document.getElementById('login-pin').value.trim();
  const userSel = document.getElementById('login-user');
  const who = userSel ? (userSel.value||'') : '';
  const errEl = document.getElementById('login-err');
  const btn = document.getElementById('login-btn');
  errEl.textContent = '';
  if(!pin){ errEl.textContent = '請輸入 PIN 碼'; return; }
  // 後端登入時會順便整理今天的待辦（v38），所以這一趟比單純驗 PIN 久一點，
  // 文字寫清楚在做什麼，才不會覺得卡住。
  btn.disabled = true; btn.textContent = '登入中…正在整理今天的待辦';
  try {
    const data = await apiCall({ action:'login', pin, name: who });
    if(data.ok && data.token){
      AUTH_TOKEN = data.token;
      sessionStorage.setItem('quote_token', data.token);
      setUser(data.role, data.name);          // v46 起後端登入會回角色；舊後端沒回就當老闆（維持原行為）
      try{ if(data.name) localStorage.setItem('qs_last_user', data.name); }catch(e){}
      const rem = document.getElementById('login-remember');
      if(rem && rem.checked) rememberSave(data.token); else rememberClear();
      hideLogin();
      toast('登入成功','ok');
      // v38：後端登入時就把今日待辦一起帶回來了，直接用，省掉第二趟 2.5 秒。
      // 舊後端沒有這個欄位也沒關係，loadToday() 會照舊自己去要。
      if(data.digest && data.digest.ok !== false && typeof tdSeed==='function') tdSeed(data.digest);
      initV2();
    } else {
      errEl.textContent = data.error || 'PIN 碼錯誤';
    }
  } catch(e){
    errEl.textContent = e.message || '連線失敗，請稍後再試';
  } finally {
    btn.disabled = false; btn.textContent = '登入';
  }
}
function showLogin(){
  document.getElementById('login-overlay').style.display='flex';
  /* 2026-09-11 複檢：登入逾時彈回來的登入框，使用者下拉是空的（名單只在開頁沒 token 那條路載）
     → 選不到自己是誰、送出的 name 是空字串。名單空的就補載一次。 */
  setTimeout(()=>{ try{
    const s=document.getElementById('login-user');
    const empty=s && (s.options.length===0 || (s.options.length===1 && !s.options[0].value));
    if(empty && !LOGIN_USERS_REQ && typeof loadLoginUsers==='function') loadLoginUsers();
  }catch(e){} }, 0);
}
let LOGIN_USERS_REQ=false;   // loadLoginUsers 打過（含進行中）就 true，避免 boot 與 showLogin 各打一趟
function hideLogin(){
  document.getElementById('login-overlay').style.display='none';
  document.getElementById('login-pin').value='';
}

/* ---- toast ---- */
let toastTimer=null;
function toast(msg, type){
  const t=document.getElementById('toast');
  document.getElementById('toast-msg').textContent=msg;
  t.className='toast show'+(type==='ok'?' ok':type==='err'?' err':'');
  const ic=t.querySelector('i');
  ic.className = type==='err' ? 'ti ti-alert-triangle' : 'ti ti-check';
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{ t.className='toast'+(type==='ok'?' ok':type==='err'?' err':''); }, type==='err'?6000:3200);
}

/* ---- 頁面切換 ---- */
function gotoPage(p){
  currentPage=p;
  document.getElementById('page-new').classList.toggle('on', p==='new');
  document.getElementById('page-records').classList.toggle('on', p==='records');
  document.getElementById('page-custom').classList.toggle('on', p==='custom');
  document.getElementById('page-orders').classList.toggle('on', p==='orders');
  document.getElementById('page-cal').classList.toggle('on', p==='cal');
  { const e=document.getElementById('page-report'); if(e) e.classList.toggle('on', p==='report'); }
  { const e=document.getElementById('page-verify'); if(e) e.classList.toggle('on', p==='verify'); }
  { const e=document.getElementById('page-consign'); if(e) e.classList.toggle('on', p==='consign'); }
  { const e=document.getElementById('page-storage'); if(e) e.classList.toggle('on', p==='storage'); }   // 2026-08-28：客戶寄倉獨立頁
  { const e=document.getElementById('page-today'); if(e) e.classList.toggle('on', p==='today'); }
  { const e=document.getElementById('page-customer'); if(e) e.classList.toggle('on', p==='customer'); }
  { const e=document.getElementById('page-contract'); if(e) e.classList.toggle('on', p==='contract'); }   // 2026-09-15：合約產生
  { const e=document.getElementById('page-pricesheet'); if(e) e.classList.toggle('on', p==='pricesheet'); }   // 2026-10-12：通路報價單
  document.getElementById('tbr-standard').style.display = (p==='custom'||p==='orders'||p==='report'||p==='cal'||p==='consign'||p==='storage'||p==='verify'||p==='today'||p==='customer'||p==='contract'||p==='pricesheet') ? 'none' : 'flex';
  document.getElementById('tbr-custom').style.display = p==='custom' ? 'flex' : 'none';
  const _titles={today:['今日待辦','今天該做的事，一頁看完，點下去就能處理'],
    custom:['自訂報價單','自由建立非常規報價單，可儲存到後台備份，並直接匯出 PDF / Word'],
    orders:['訂單追蹤','報價 → 訂金 → 出貨 → 發票 → 尾款，一眼掌握每張單走到哪'],
    report:['月報表','對帳一眼看懂：已收訂金／已收尾款／還沒收的尾款，一頁掌握'],
    verify:['出貨驗收管理','驗收單留底、客戶掃碼回報處理、未回報催單，一頁掌握'],
    cal:['工作行事曆','訂單日程自動連動＋備忘與待辦，防止遺漏'],
    consign:['寄售管理','公版酒鋪貨・銷售・庫存・月結，一頁掌握'],
    storage:['客戶寄倉','客戶買斷後寄放我方倉庫的酒：登記入倉／提領，隨時看剩幾瓶'],
    customer:['客戶管理','每個客戶的聯絡資訊、往來報價單、訂單進度與未收款、驗收客訴，一頁看完'],
    contract:['合約','從報價單一鍵帶入，產生代工／寄售合約：Google 文件可手改＋PDF＋Word'],
    pricesheet:['通路報價單','標準通路報價單：價格依公版酒主檔自動產生，隨時下載 PDF']};
  document.getElementById('tb-title').textContent = _titles[p]?_titles[p][0]:'報價單製作';
  document.getElementById('tb-sub').textContent = _titles[p]?_titles[p][1]:'填寫後可即時預覽，並匯出 PDF / Word';
  document.querySelectorAll('.nb').forEach(b=>b.classList.remove('on'));
  const QUOTE_SUBPAGES=['new','custom','records','pricesheet'];
  document.getElementById('nav-quote').classList.toggle('parent-active', QUOTE_SUBPAGES.includes(p));
  if(QUOTE_SUBPAGES.includes(p)) setQuoteMenuOpen(true);
  if(p==='new'){ document.getElementById('nav-new').classList.add('on'); }
  if(p==='today'){ document.getElementById('nav-today').classList.add('on'); loadToday().catch(()=>{}); }
  if(p==='records'){ document.getElementById('nav-records').classList.add('on'); loadRecords(); }
  if(p==='orders'){ document.getElementById('nav-orders').classList.add('on'); loadOrders().catch(()=>{}); }
  if(p==='report'){
    document.getElementById('nav-report').classList.add('on');
    if(ORDERS_CACHE) renderReport();                       // 有現成資料就先畫，不用等後端
    /* 複檢 2026-08-11 #4：月報表一定要用完整清單。
       訂單追蹤平常只抓最近 300 張報價單（LIST_LIMIT）比較快，但月報表的
       「還沒收的尾款」是累計型數字，用裁切過的清單算會安靜地漏掉舊欠款，
       而且翻回幾個月前看數字會愈來愈小。進到這一頁就補抓完整的一次。 */
    const _needAll=(typeof ordSetLoadAll==='function')?ordSetLoadAll():false;
    loadOrders(_needAll).then(renderReport).catch(()=>{});
  }
  if(p==='verify'){ document.getElementById('nav-verify').classList.add('on'); loadVerifyMgmt().catch(()=>{}); }
  if(p==='cal'){ document.getElementById('nav-cal').classList.add('on'); loadCalendar().catch(()=>{}); }
  if(p==='consign'){ document.getElementById('nav-consign').classList.add('on'); initConsignPage().catch(()=>{}); }
  if(p==='storage'){ document.getElementById('nav-storage').classList.add('on'); loadStorage().catch(()=>{}); }
  if(p==='customer'){ document.getElementById('nav-customer').classList.add('on'); loadCustomers().catch(()=>{}); }
  if(p==='pricesheet'){ const nb=document.getElementById('nav-pricesheet'); if(nb) nb.classList.add('on'); if(typeof loadPriceSheet==='function') loadPriceSheet(false); }
  if(p==='contract'){ const nb=document.getElementById('nav-contract'); if(nb) nb.classList.add('on'); if(typeof loadContracts==='function') loadContracts().catch(()=>{}); }
  if(p==='custom'){
    document.getElementById('nav-custom').classList.add('on');
    if(customItems.length===0){ addCustomRow(); }
    calcCustom();
  }
  closeMobileNav();
  runHooks('afterGotoPage', p);   // 各模組想在換頁後補做的事（例：客戶下拉補資料）
}

/* 側邊「報價單」原地展開子選單（新增／自訂／紀錄／預覽） */
function setQuoteMenuOpen(open){
  document.getElementById('qm-sub').classList.toggle('open', open);
  document.getElementById('qm-chev').classList.toggle('rot', open);
}
function toggleQuoteMenu(){
  setQuoteMenuOpen(!document.getElementById('qm-sub').classList.contains('open'));
}

/* ---- 手機版側邊選單開關 ---- */
function openMobileNav(){
  document.getElementById('sb').classList.add('open');
  document.getElementById('sb-backdrop').classList.add('open');
}
function closeMobileNav(){
  document.getElementById('sb').classList.remove('open');
  document.getElementById('sb-backdrop').classList.remove('open');
}
/* 視窗放大回桌機寬度時，關掉手機選單抽屜與遮罩，避免殘留 */
window.addEventListener('resize', ()=>{ if(window.innerWidth>860) closeMobileNav(); });

/* ---- 收集表單資料成 quote 物件 ---- */
function collectQuote(){
  const g=id=>document.getElementById(id);
  const val=id=>{const e=g(id);return e?e.value.trim():''};
  const num=id=>{const e=g(id);return e?(parseFloat(e.value)||0):0};

  const items=[];
  if(qType==='bottle'||qType==='ownbrand'||qType==='ownlabel'||qType==='consign'){
    botItems.forEach(rid=>{
      const row=document.getElementById(`r-${rid}`); if(!row) return;
      // 2026-12-04 單價打折：計價（unitPrice／小計）用折後單價；原單價、折數另存 listPrice／discount（自有品牌那兩欄照舊存原價×折數）
      const _pd=botPDiscOf(row), _up=botUnitPrice(row);
      const name=gs(row,'name'); const sub=(_up+(colDed?gv(row,'ded'):0)+(colLogo?gv(row,'logo'):0))*gv(row,'qty');
      if(!name && !sub) return;
      const _marked=(row.querySelector('[data-f="mark"]')&&row.querySelector('[data-f="mark"]').checked)?'Y':'N';
      /* 2026-09-01 複檢：贈品欄收起來時 checkbox 不存在，原本會存成「要收錢」。改讀 calc() 同一份快取。 */
      const _giftEl=row.querySelector('[data-f="gift"]');
      const _gift=(_giftEl ? _giftEl.checked : !!(typeof botGiftCache!=='undefined' && botGiftCache[rid]))?'Y':'N';
      let _lot=gs(row,'lot'); if(_lot.replace(/\s/g,'').toLowerCase()==='lot') _lot='';   // 未填數字的預填「Lot 」不存
      const _lpEl=row.querySelector('[data-f="lp"]'),_diEl=row.querySelector('[data-f="disc"]');
      /* 複檢 2026-08-11 #2：把「這一列是公司報價檔的哪個產品」（product_id）一起存下來。
         沒有它，舊單重新載入後就跟報價檔永久脫鉤——改瓶數不會換級距價（停在舊價＝多收或少收）、
         MOQ 未達提醒也不會出現，而且重選一次公司也救不回來（列上仍然沒有 pid）。
         借用 bottle 列從來沒用到的 flavorList 欄存放（比照 taglabel／banquet_free 的借欄約定），
         不動資料庫結構；後端正式文件的瓶裝表也不會印這一欄（只有宴會列會印）。 */
      items.push({ itemType:'bottle', name, lot:_lot, volume:gv(row,'vol'),
        unitPrice:_up, deduction:colDed?gv(row,'ded'):0, logoFee:colLogo?gv(row,'logo'):0,
        qty:gv(row,'qty'), unit:'瓶', subtotal:(_gift==='Y'?0:sub), flavorList:(row.dataset.pid||''),
        is_oem:(qType==='bottle'?_marked:'N'), is_label:(qType==='ownlabel'?'Y':'N'), noCharge:_gift,
        listPrice:(colOwn&&_lpEl?(parseFloat(_lpEl.value)||''):(_pd?gv(row,'price'):'')),
        discount:(colOwn&&_diEl?_diEl.value.trim():(_pd?String(_pd):'')) });
    });
  } else {
    // banquet groups（2026-08-31 起：每一款各自一列，每列各自單價／數量；unit 依計價方式存「杯」或「ml」；
    //   借用向來沒用到的 lot 欄存 'g1'/'g2' 分組記號，供載入時歸回原本的組——後端品項表不印 lot，這欄純前端內部用）
    ['g1','g2'].forEach(g=>{
      const gu=banUnitLabel(g);
      banGroupItems(g).forEach(rid=>{
        const row=document.getElementById(`bg-${g}-${rid}`); if(!row) return;
        const name=gs(row,'name'); const info=banGroupRowInfo(row); const sub=Math.round(info.sub);
        if(!name && !sub) return;
        items.push({ itemType:'banquet_group', name, lot:g, volume:'',
          unitPrice:gv(row,'price'), deduction:0, logoFee:0, qty:gv(row,'qty'), unit:gu, subtotal:sub, flavorList:'' });
      });
    });
    banFreeItems.forEach(rid=>{
      const row=document.getElementById(`bf-${rid}`); if(!row) return;
      const name=gs(row,'name'); const info=banFreeRowInfo(row); const sub=Math.round(info.sub);
      if(!name && !sub) return;
      // 免費列：subtotal 存 0（不計價），原金額借放 deduction 供載入／預覽還原劃線價；
      // 備註借放 flavorList 欄（後端品項表沒有備註欄，宴會自訂列原本不用此欄）
      items.push({ itemType:'banquet_free', name, lot:'', volume:'', unitPrice:gv(row,'price'),
        deduction:(info.free?sub:0), logoFee:0, qty:gv(row,'qty'), unit:gs(row,'unit'),
        subtotal:(info.free?0:sub), flavorList:gs(row,'note'), noCharge:(info.free?'Y':'N') });
    });
    banAddonItems.forEach(rid=>{
      const row=document.getElementById(`ba-${rid}`); if(!row) return;
      const name=gs(row,'name'); const sub=gv(row,'price')*gv(row,'qty');
      if(!name && !sub) return;
      items.push({ itemType:'banquet_addon', name, lot:'', volume:'', unitPrice:gv(row,'price'),
        deduction:0, logoFee:0, qty:gv(row,'qty'), unit:gs(row,'unit'), subtotal:sub, flavorList:'' });
    });
  }
  // bottle / 公版買斷 extras 也放進 items
  if(qType==='bottle'||qType==='ownbrand'||qType==='ownlabel'||qType==='consign'){
    extras.forEach(e=>{
      // 複檢 2026-08-06 #5：自動規則列（運費/扣標）的 auto 標記要一起存，
      // 否則載入舊單再重選公司時 applyAutoRules 認不得它，會再長出一列重複的運費。
      // 借用 extras 用不到的 unit 欄位存 auto key（'ship'/'label'），不動資料庫結構。
      items.push({ itemType:'extra', name:e.n, lot:'', volume:'', unitPrice:e.a,
        deduction:0, logoFee:0, qty:1, unit:e.auto||'', subtotal:e.a, flavorList:'' });
    });
  }
  // 免運優惠（顯示用、不計價）：以特殊品項存進 items_json，適用所有單型；金額放 deduction，unitPrice/subtotal=0 不影響總計
  { const _fs=parseFloat(document.getElementById('f-freeship')?.value)||0;
    if(_fs>0){ items.push({ itemType:'freeship', name:'免運優惠', lot:'', volume:'', unitPrice:0, deduction:_fs, logoFee:0, qty:1, unit:'', subtotal:0, flavorList:'' }); } }
  // 批次標籤（Lot/日期標記＋客戶名稱標籤）：後端主表沒有 tagLot/tagCli 欄位，直接存會被丟掉、重開就消失；
  // 比照免運優惠存成特殊品項列（品項後端全欄保存），Lot 標記放 lot 欄、客戶名稱標籤借放 flavorList 欄，載入時還原
  { const _tl=val('f-tag-lot'), _tc=val('f-tag-cli');
    if(_tl||_tc){ items.push({ itemType:'taglabel', name:'批次標籤', lot:_tl, volume:'', unitPrice:0, deduction:0, logoFee:0, qty:1, unit:'', subtotal:0, flavorList:_tc }); } }
  // 文件顯示設定（不顯示總計區／圖片大小）：2026-08-27 起存成 docopts 特殊列（flavorList 放 JSON），只在有非預設設定時才加
  { const _do=(typeof buildDocOptsItem==='function')?buildDocOptsItem():null; if(_do) items.push(_do); }

  const numFromText=id=>parseFloat((document.getElementById(id).textContent||'0').replace(/[$,]/g,''))||0;
  const svcMode=g('svc-mode')?g('svc-mode').value:'';
  const svcAmt1=parseFloat(document.getElementById('svc-amt1')?.value)||0;
  const svcAmt2=parseFloat(document.getElementById('svc-amt2')?.value)||0;
  const svcQty=parseFloat(document.getElementById('svc-qty')?.value)||1;
  let svcAmount=0;
  if(svcMode){
    svcAmount=(svcAmt1+(svcMode==='travel'?svcAmt2:0))*svcQty;
    // 服務費拆項：後端主表只存 svcMode/svcAmount，拆項（調酒師費/車馬費/人數）存成特殊列供重開還原
    // unitPrice=svcAmt1、deduction=svcAmt2（借欄）、qty=svcQty；subtotal=0 不影響金額
    items.push({ itemType:'svcdetail', name:'服務費拆項', lot:'', volume:'', unitPrice:svcAmt1, deduction:svcAmt2, logoFee:0, qty:svcQty, unit:'', subtotal:0, flavorList:'' });
  }

  return {
    quoteNo: editingQuoteNo || val('f-no'),
    quoteType: qType,
    clientName: val('f-cli'), contactName: val('f-con'), clientTaxId: val('f-tax'),
    invoiceTitle: val('f-inv'),
    contactPhone: val('f-ph'), clientAddress: val('f-ad'),
    shipContact: val('f-shipcon'), shipPhone: val('f-shipph'), shipAddress: val('f-shipad'),
    quoteDate: val('f-dt'), expiryDate: val('f-ex'), handler: val('f-hdl'),
    itemsSubtotal: numFromText('t-sub'), taxAmount: numFromText('t-tax'),
    extrasTotal: numFromText('t-ext'), grandTotal: numFromText('t-tot'),
    priceMode: taxMode, taxRate: num('taxrate'),
    paymentType: String(payTab), paymentDetail: getPayTerms(),
    remark: val('f-note'),
    images: imgs.filter(i=>i&&i.data).map(i=>({name:i.name||'圖片', mime:i.mime||'image/jpeg', data:i.data})), // B4：整組現有圖片以 base64 送後端；後端據此保存並回寫 imageLinks（不再送 imageLinks，避免清空後台已存連結）
    status: (document.getElementById('f-quoteonly')?.checked ? '純報價' : '草稿'),   // 2026-08-28：純報價單借用既有狀態欄做記號（取消勾選再存就回「草稿」），不動資料表結構
    venue: val('f-ven'), entryTime: val('f-ent'), serviceTime: val('f-svc'), exitTime: val('f-ext'),
    svcMode: svcMode, svcAmount: svcAmount,
    svcAmt1: svcAmt1, svcAmt2: svcAmt2, svcQty: svcQty,
    tagLot: val('f-tag-lot'), tagCli: val('f-tag-cli'),
    quoteOnly: (document.getElementById('f-quoteonly')?.checked ? 'Y' : 'N'),   // 2026-08-28 純報價單（給存檔流程判斷用；持久化走上面的 status='純報價'）
    expectedShipDate: val('f-shipdate'), showShipDate: (document.getElementById('f-shipdate-show')?.checked ? 'Y' : 'N'),
    items
  };
}

/* ---- 儲存（新增 or 更新）---- */
/* 判斷標準報價單是否至少有一筆品項（含瓶裝列／宴會自訂列／宴會加購列／宴會兩組數量）*/
function quoteHasItems(){
  // 排除 checkbox（其 .value 恆為 'on'，會把空列誤判成有內容）
  // 排除 checkbox（.value 恆為 'on'）與批次欄的預填字「Lot 」（新空列自動塞的，不算有內容）
  const check=(ids,pfx)=>ids.some(id=>{ const r=document.getElementById(pfx+'-'+id); return r&&Array.from(r.querySelectorAll('[data-f]')).some(i=>{ if(i.type==='checkbox') return false; const v=(i.value||'').trim(); if(!v) return false; if(i.dataset.f==='lot'&&v==='Lot') return false; return true; }); });
  if(check(botItems,'r')) return true;
  if(check(banFreeItems,'bf')) return true;
  if(check(banAddonItems,'ba')) return true;
  if(check(banG1Items,'bg-g1')) return true;
  if(check(banG2Items,'bg-g2')) return true;
  return false;
}
async function saveQuote(){
  if(!AUTH_TOKEN){ showLogin(); return; }
  /* 2026-09-03：客戶名稱改成必填。報價紀錄清單、訂單追蹤清單、正式文件 PDF 三個地方
     都是直接印 clientName，空的就整欄不見（線上實際有兩張這種單）。在存檔前擋下來，
     比事後回頭補資料便宜太多。原本「客戶名稱空白＋完全沒品項才擋」的規則已被這條涵蓋。 */
  const cliName=(document.getElementById('f-cli')?.value||'').trim();
  if(!cliName){
    toast('請先填寫客戶名稱再儲存（報價紀錄、訂單追蹤、正式文件都要用到）','err');
    const _c=document.getElementById('f-cli');
    if(_c){ if(typeof gotoPage==='function' && typeof currentPage!=='undefined' && currentPage!=='new') gotoPage('new');
            try{ _c.focus(); _c.scrollIntoView({block:'center'}); }catch(e){} }
    return;
  }
  const rq=rqWanted();   // 2026-12-01：勾了「取代舊單」→ {old}；單號沒填好＝false（已提示，不存）
  if(rq===false) return;
  const quote=collectQuote();
  const wasNewQuote=!editingQuoteNo;   // 2026-08-12：存檔前先記住是不是新單，決定要不要順便建訂單追蹤進度
  const wasQuoteOnly=!!QUOTE_WAS_QO;   // 2026-10-07：存檔前的純報價狀態（存完要用來判斷是轉入還是轉出）
  const btn=document.getElementById('btn-save');
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader"></i>儲存中…'; }
  try {
    let data;
    if(editingQuoteNo){
      data=await apiCall({ action:'updateQuote', token:AUTH_TOKEN, quoteNo:editingQuoteNo, quote });
    } else {
      data=await apiCall({ action:'createQuote', token:AUTH_TOKEN, quote });
    }
    if(data.ok){
      editingQuoteNo=data.quoteNo;
      /* 複檢 2026-08-06 #10：後端會自己發號（會同時掃標準單與自訂單），前端 autoNextSerial
         只掃標準單，同一天先存過自訂單時兩邊會不一樣。存檔後必須把後端實際發的單號寫回
         畫面，否則接著用瀏覽器列印/匯出 PDF，客戶拿到的單號跟資料庫（訂單追蹤、驗收單
         都以單號為鍵）對不上。 */
      if(data.quoteNo){
        const _fn=document.getElementById('f-no'); if(_fn) _fn.value=data.quoteNo;
        const _pn=document.getElementById('pl-no'); if(_pn) _pn.textContent=data.quoteNo;
        const _m=String(data.quoteNo).match(/-(\d+)\s*$/);
        if(_m){ const _s=document.getElementById('f-ser'); if(_s) _s.value=parseInt(_m[1],10)||1; }
      }
      FORM_DIRTY=false;
      quote.quoteNo=data.quoteNo;   // collectQuote() 存的是存檔前的猜測值，這裡校正成後端實際發的單號
      toast('已儲存：'+data.quoteNo,'ok');
      if(wasNewQuote && typeof updateOrdProgVisibility==='function') updateOrdProgVisibility();
      // 2026-08-28 純報價單：不建、也不同步訂單追蹤進度
      const _qOnly=(quote.quoteOnly==='Y');
      if(wasNewQuote){ if(!_qOnly) await maybeCreateOrderProgressOnSave(data.quoteNo, quote); }
      else if(!_qOnly) await maybeSyncOrderProgressOnEdit(data.quoteNo, quote);
      runHooks('afterSaveQuote', quote);   // 客戶主檔比對提醒登記在 11_customers.js
      /* 2026-09-02：存檔後背景補打一次 Google 日曆同步，改了「預計出貨日」不用等每小時的排程
         （跟 saveOrdEdit／calFocusShipSave 同一套做法）。純報價單不建行事曆，跳過。
         唯讀 action、失敗不影響存檔，所以不 await、也不跳錯誤提示。 */
      if(!_qOnly && isOwner()){
        try{ apiCall({action:'syncCalendarNow', token:AUTH_TOKEN}).catch(()=>{}); }catch(e){}
      }
      /* 2026-10-07 Molly：「福寶寶報價單轉純報價後行事曆沒有移除 10/31 的出貨紀錄」。
         純報價單不建行事曆，但這張單之前是正式單時「預計出貨日」早就同步進訂單追蹤進度列，
         Google 日曆的 🚚 事件是後端照那一欄推的——轉純報價時沒人清它，提醒就一直留在原本那天。
         規則與兩個方向的處理都在 js/05_orders.js 的 qoShipCalendarOnSave（只動出貨日）。 */
      if(!wasNewQuote && typeof qoShipCalendarOnSave==='function'){   // 全新的單不可能有進度列，省一次讀取
        try{ await qoShipCalendarOnSave(data.quoteNo, quote, _qOnly, wasQuoteOnly); }catch(e){}
      }
      QUOTE_WAS_QO=_qOnly;   // 存檔後這張單的新狀態（接著再按一次儲存不會被誤判成又轉了一次）
      if(rq) await rqRun(rq.old, data.quoteNo);   // 2026-12-01：報價單先存好，再取代舊單（中途取消／失敗，這張照樣存著、舊單不動）
    } else {
      toast(data.error||'儲存失敗','err');
    }
  } catch(e){
    toast(e.message||'儲存失敗','err');
  } finally {
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-device-floppy"></i>儲存'; }
  }
}
/* ---- 2026-12-01 取代舊單（Molly 選「存新單可勾『取代舊單』」）----
   報價系統複檢發現同一筆生意常有兩三張單都掛在訂單追蹤（改版重開新單、舊單沒作廢；廠務匯入的又一張），月報表營收重複算。
   表單底下「這張是改版：存檔後取代舊單」（只有老闆帳號看得到，新單、編輯既有單都可以用）。報價單照常先存好，接著：
   ① 問後端 replaceQuote（dry）會搬什麼 → 確認視窗列出來 ② 舊單有驗收單留底再問一次要不要一起搬（同一批貨已在新單開過就不要搬，會重複算）
   ③ 正式執行：新單接手訂單追蹤（新單沒填的欄位才帶）、廠務連結（含同步寫的出貨紀錄），舊單作廢（狀態＝已刪除，資料都在）。
   中途取消或失敗：這張照樣存著、舊單不動，之後打開這張再勾一次存檔就好。 */
function rqUpdateBlock(){
  // 區塊本身標 data-owner-only（一般帳號由 roleSweep 藏起來）；這裡只負責一般帳號時把勾選清掉，存檔不會誤觸
  if(typeof isOwner==='function' && !isOwner()){ const box=document.getElementById('replace-block'); if(box) box.style.display='none'; rqResetFields(); }
}
function rqResetFields(){
  const c=document.getElementById('f-replace'); if(c) c.checked=false;
  const n=document.getElementById('f-replace-no'); if(n) n.value='';
  const row=document.getElementById('f-replace-row'); if(row) row.style.display='none';
  const info=document.getElementById('f-replace-info'); if(info) info.textContent='';
}
/* 「複製」出來的新單：舊單單號先幫她填好（勾不勾她決定——複製也常拿來開別位客戶的單） */
function rqPrefill(no){ rqResetFields(); const n=document.getElementById('f-replace-no'); if(n) n.value=no||''; }
async function rqFillList(){
  const dl=document.getElementById('f-replace-list'); if(!dl) return;
  try{ if(!REC_QUOTES){ const d=await readCall({action:'getQuotes', token:AUTH_TOKEN, filters:{}}); if(d&&d.ok) REC_QUOTES=d.quotes||[]; } }catch(_){}
  const key=s=>String(s||'').replace(/[\s　]+/g,'').toLowerCase();
  const cli=key(document.getElementById('f-cli')?.value).slice(0,4);
  const cur=String(editingQuoteNo||'');
  const list=(REC_QUOTES||[]).filter(q=>q&&q.status!=='已刪除'&&String(q.quoteNo)!==cur);
  const same=q=>(cli && key(q.clientName).indexOf(cli)>=0)?0:1;
  list.sort((a,b)=>same(a)-same(b) || String(b.quoteNo).localeCompare(String(a.quoteNo)));
  dl.innerHTML=list.slice(0,80).map(q=>`<option value="${escAttr(q.quoteNo)}">${escHtml((q.clientName||'')+'｜'+money(q.grandTotal||0)+(q.status==='純報價'?'｜純報價':''))}</option>`).join('');
  onReplaceChange(false);
}
function onReplaceChange(fromBox){
  const c=document.getElementById('f-replace'); const on=!!(c&&c.checked);
  const row=document.getElementById('f-replace-row'); if(row) row.style.display=on?'flex':'none';
  if(fromBox){
    FORM_DIRTY=true;
    if(on){
      const qo=document.getElementById('f-quoteonly');
      if(qo&&qo.checked){ qo.checked=false; if(typeof updateOrdProgVisibility==='function') updateOrdProgVisibility(); toast('取代舊單＝這張要當正式訂單，「純報價單」的勾已經取消','ok'); }
      rqFillList();
    }
  }
  const info=document.getElementById('f-replace-info'); if(!info) return;
  const no=(document.getElementById('f-replace-no')?.value||'').trim();
  if(!on||!no){ info.textContent=''; return; }
  const q=(REC_QUOTES||[]).find(x=>String(x.quoteNo)===no);
  info.textContent=q ? `${q.clientName||''}｜${money(q.grandTotal||0)}${q.createdBy?'｜'+q.createdBy:''}${q.status==='純報價'?'｜純報價':''}`
    : (/^\d{8}-\d{2,3}$/.test(no) ? '（清單裡沒看到這張，存檔時會再確認）' : '單號格式：20261027-01');
}
/* 存檔前：勾了取代就要有像樣的舊單號；回 {old}／null（沒勾）／false（擋下） */
function rqWanted(){
  const c=document.getElementById('f-replace');
  if(!c||!c.checked||!(typeof isOwner==='function'&&isOwner())) return null;
  const inp=document.getElementById('f-replace-no');
  const no=(inp?.value||'').trim();
  if(!/^\d{8}-\d{2,3}$/.test(no)){ toast('請填要取代的舊單單號（例：20261027-01），或把「取代舊單」的勾取消','err'); try{ inp&&inp.focus(); }catch(_){} return false; }
  if(editingQuoteNo && no===String(editingQuoteNo)){ toast('舊單單號不能是這張自己','err'); return false; }
  return { old:no };
}
function rqFmt(x){
  const n=Number(x.value);
  if(/_amt$/.test(x.field) && isFinite(n)) return money(n);
  if(x.field==='status' && typeof stageLabel==='function') return stageLabel(x.value);
  return String(x.value);
}
async function rqRun(oldNo, newNo, isCustom){
  let p;
  try{ p=await apiCall({action:'replaceQuote', token:AUTH_TOKEN, old_no:oldNo, new_no:newNo, dry:'1'}); }
  catch(e){ alert(`報價單 ${newNo} 已存好，但取代舊單沒有做：${e.message||'連線失敗'}\n舊單 ${oldNo} 沒有動；要的話打開這張、再勾一次「取代舊單」存檔就好。`); return; }
  if(!p||!p.ok){ alert(`報價單 ${newNo} 已存好，但取代舊單 ${oldNo} 沒有做：\n${(p&&p.error)||'不明原因'}\n\n舊單沒有動。`); return; }
  const L=[`用 ${newNo} 取代舊單 ${oldNo}（${p.old.client}，${money(p.old.gt)}${p.old.by?'，'+p.old.by+' 開的':''}）？`, ''];
  L.push(`• 舊單 ${oldNo} 作廢：狀態改「已刪除」，資料都還在（要救回改回狀態就好）；不再出現在報價紀錄、訂單追蹤、月報表`);
  if(p.to_order) L.push(`• ${newNo} 現在是「純報價」→ 轉成正式訂單`);
  const carry=(p.os&&p.os.carry)||[];
  L.push(carry.length ? '• 訂單追蹤帶過來（新單沒填的欄位才帶）：'+carry.map(x=>x.label+' '+rqFmt(x)).join('、') : '• 訂單追蹤：沒有要帶過來的');
  if(p.link) L.push(`• 廠務訂單 ${p.link.factory_order_no} 改連到 ${newNo}`+(p.ship_move?`（含 ${p.ship_move} 筆出貨紀錄）`:''));
  if(p.inv_move) L.push(`• 發票紀錄 ${p.inv_move} 筆搬到 ${newNo}`);
  const pw=(p.warn||[]).filter(w=>!/驗收單留底/.test(w));   // 驗收單另外問
  if(pw.length){ L.push(''); pw.forEach(w=>L.push('⚠ '+w)); }
  if(!confirm(L.join('\n'))){ toast(`沒有取代：${newNo} 已存，${oldNo} 沒有動`,'ok'); return; }
  let moveVf=false;
  if(p.vf&&p.vf.count){
    moveVf=confirm(`舊單 ${oldNo} 有 ${p.vf.count} 張驗收單留底（共 ${p.vf.qty} 瓶）。\n\n要一起搬到 ${newNo} 嗎？\n・確定：搬過去，${newNo} 的「已出貨」會算到這些\n・取消：不搬，跟著舊單作廢——同一批貨已經在 ${newNo} 開過驗收單時選這個，不然會重複算`);
  }
  let r;
  try{ r=await apiCall({action:'replaceQuote', token:AUTH_TOKEN, old_no:oldNo, new_no:newNo, move_vf:moveVf?'1':''}); }
  catch(e){ alert('取代舊單失敗：'+(e.message||'連線失敗')+'\n舊單沒有作廢；可以打開這張再勾一次「取代舊單」存檔重試。'); return; }
  if(!r||!r.ok){ alert('取代舊單失敗：\n'+((r&&r.error)||'不明原因')); return; }
  rqResetFields();
  if(isCustom && typeof cxAfterReplace==='function') cxAfterReplace(r);   // 2026-12-08 自訂單取代舊單
  if(r.to_order && !isCustom){ const qo=document.getElementById('f-quoteonly'); if(qo) qo.checked=false; if(typeof QUOTE_WAS_QO!=='undefined') QUOTE_WAS_QO=false; if(typeof updateOrdProgVisibility==='function') updateOrdProgVisibility(); }
  REC_QUOTES=null;
  toast(`已取代：${oldNo} 作廢，訂單追蹤${r.link_result?'、廠務連結':''}都在 ${newNo}`,'ok');
  const extra=(r.warn||[]).filter(w=>(p.warn||[]).indexOf(w)<0);   // 確認視窗沒列過的（例：廠務那邊的對應報價單號改不了）
  if(extra.length) alert('取代完成，請留意：\n\n'+extra.map(w=>'• '+w).join('\n'));
  try{ if(typeof loadOrders==='function') loadOrders(true).catch(()=>{}); }catch(_){}
}

/* 2026-08-12：「訂單追蹤進度」併入報價單表單本身（index.html #ordprog-block），存檔成功後
   （只有「新增」，不含編輯既有單——見 saveQuote 的 wasNewQuote）直接呼叫既有的
   updateOrderStatus 建一筆進度，不用另外再跑一趟「訂單追蹤」→「編輯進度」。
   三格（訂金日期／客戶批號／備註）都留空就完全不呼叫——維持「沒編輯進度就不建列」的原本行為，
   不會平白多出一堆空的訂單追蹤紀錄。訂金／尾款金額算法跟 05_orders.js 的 openOrdEdit 自動帶入
   完全同一套（ordPayFromQuote 優先讀報價單條款上的實際金額，讀不出來才退回客戶主檔的訂金比例）。 */
async function maybeCreateOrderProgressOnSave(quoteNo, quote){
  if(fxOn()) return;   // 廠務模式：訂單由廠務「轉成訂單」建立，這裡不建訂單追蹤
  const depDate=(document.getElementById('f-ord-depdate')?.value||'').trim();
  const lot=(document.getElementById('f-ord-lot')?.value||'').trim();
  const note=(document.getElementById('f-ord-note')?.value||'').trim();
  if(!depDate && !lot && !note) return;
  const gt=Math.round(parseFloat(quote.grandTotal)||0);
  const fields={};
  if(gt>0) fields.grand_total=gt;
  if(lot) fields.cust_lot=lot;
  if(note) fields.track_note=note;
  let _amtUnknown=false;
  if(depDate){
    fields.deposit_date=depDate;
    if(gt>0){
      /* 複檢 2026-08-13 #1-1：這裡是「不經人眼、直接寫進資料庫」的路徑，讀不出金額就不要猜。
         原本付款條件選「自訂」或「不顯示此欄位」時會靜默寫入「總額各半」，那兩個數字報價單上
         根本不存在、畫面上也從沒出現過，卻會流進月報表的已收訂金、今日待辦的尾款金額、
         客戶頁的未收款。改成：只有從報價單條款上真的讀得到金額才寫，讀不到就留空並明講。 */
      const fromQuote=(typeof ordPayFromQuote==='function')?ordPayFromQuote({payDetail:quote.paymentDetail}, gt):null;
      if(fromQuote){ fields.deposit_amt=fromQuote.dep; fields.final_amt=fromQuote.bal; }
      else _amtUnknown=true;
    }
  }
  if(typeof effOrdStatus==='function'){
    const eff=effOrdStatus(fields);
    if(eff) fields.status=eff;
  }
  try{
    const d=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:quoteNo, fields });
    if(d&&d.ok){
      if(_amtUnknown) toast('已建立訂單追蹤進度。⚠ 這張單的付款條件讀不出訂金／尾款金額，兩欄先留空（不亂猜），請到「訂單追蹤」自行填寫','err');
      else toast('已同時建立訂單追蹤進度','ok');
    }
    else toast('報價單已存，但訂單追蹤進度建立失敗：'+((d&&d.error)||'請到「訂單追蹤」手動補上'),'err');
  }catch(e){ toast('報價單已存，但訂單追蹤進度建立失敗，請到「訂單追蹤」手動補上','err'); }
}
/* 2026-08-12（Molly 追加需求）：編輯既有報價單、金額有改的話，要「聯動更新」訂單追蹤裡的資料，
   不用改完報價單又跑一趟訂單追蹤手動對金額。規則（Molly 選的，避免蓋掉已經實際收款的金額）：
   - 這張單從沒建過訂單追蹤進度（getOrderStatusList 查不到這個 quote_no）→ 不主動建立，維持
     「當初報價單存檔時三格留空＝不追蹤這張單」的選擇；純編輯金額不會平白生出訂單追蹤紀錄。
   - 已經建過、但還沒開始收訂金（deposit_date 空）→ 視為「沒有進度」，總額＋訂金／尾款
     一起用最新金額重新算好（跟 maybeCreateOrderProgressOnSave 同一套算法）。
   - 已經有進度（deposit_date 有填，代表可能已經實際收了訂金）→ 只更新 grand_total 這個
     「總額參考」欄位，訂金／尾款金額完全不動，避免把已經收到的實際金額覆蓋掉；要調整
     還是得手動去「訂單追蹤」改。updateOrderStatus 後端是逐欄位覆蓋（沒送的欄位不會被動到），
     所以這裡只要不把 deposit_amt/final_amt 放進 fields 就不會被改。
   - 金額其實沒變就不打後端（用快取 getOrderStatusList 比對，省一次呼叫）。 */
async function maybeSyncOrderProgressOnEdit(quoteNo, quote){
  if(fxOn()) return;   // 廠務模式：金額改在廠務訂單同步（轉成訂單時帶過去）
  const gt=Math.round(parseFloat(quote.grandTotal)||0);
  if(gt<=0 || typeof readCall!=='function') return;
  try{
    const d=await readCall({ action:'getOrderStatusList', token:AUTH_TOKEN });
    const list=(d&&d.orders)||[];
    const st=list.find(o=>o.quote_no===quoteNo);
    if(!st) return;   // 從沒連結過訂單追蹤，編輯報價單不會主動建立
    if(gt===Math.round(parseFloat(st.grand_total)||0)) return;   // 金額沒變，不用同步
    const hasProgress=String(st.deposit_date||'').trim()!=='';
    const fields={ grand_total: gt };
    let _amtUnknown=false;
    if(!hasProgress){
      // 複檢 2026-08-13 #1-1：同上，讀不出來就不要猜著寫進資料庫
      const fromQuote=(typeof ordPayFromQuote==='function')?ordPayFromQuote({payDetail:quote.paymentDetail}, gt):null;
      if(fromQuote){ fields.deposit_amt=fromQuote.dep; fields.final_amt=fromQuote.bal; }
      else _amtUnknown=true;
    }
    const r=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:quoteNo, fields });
    if(r&&r.ok){
      if(hasProgress) toast('金額已修改，訂單追蹤總額已同步（訂金/尾款已有進度，未變動）','ok');
      else if(_amtUnknown) toast('金額已修改，訂單追蹤總額已同步。⚠ 付款條件讀不出訂金／尾款金額，那兩欄沒有動，請到「訂單追蹤」確認','err');
      else toast('金額已修改，訂單追蹤的訂金/尾款也一起重新算好了','ok');
    }
    /* 複檢 2026-08-13 #1-5：原本失敗完全靜默。一般使用者（阿軒／Vic）沒有 updateOrderStatus 權限，
       每次改金額都會失敗、而且完全沒有提示，Molly 看到的訂單總額會一直停在舊值。改成明確提示。 */
    else toast('⚠ 報價單已存，但訂單追蹤的總額沒有同步到：'+((r&&r.error)||'請到「訂單追蹤」手動更新總額'),'err');
  }catch(e){ toast('⚠ 報價單已存，但訂單追蹤的總額沒有同步到，請到「訂單追蹤」手動更新總額','err'); }
}

/* ---- 產生正式 PDF/Word 文件（GAS 動態建立 Google Doc）----
   v31：改為先開視窗選「保留舊版（預設）／覆蓋舊版」，並可查歷史版本（listQuotePdfs） */
function generateOfficialDocument(){
  if(!AUTH_TOKEN){ showLogin(); return; }
  if(!editingQuoteNo){
    toast('請先「儲存」報價單後再產生正式文件','err');
    return;
  }
  /* 複檢 2026-08-06 #11：正式文件是後端拿「資料庫裡已存的資料」產的，畫面上改了沒存
     就按下去，會拿到改之前的舊金額而且完全沒有提示。這裡先擋一下。 */
  if(typeof FORM_DIRTY!=='undefined' && FORM_DIRTY && currentPage==='new'){
    if(!confirm('這張單有修改還沒儲存。\n\n正式文件是依「後台已儲存的資料」產生的，現在產出來會是修改前的版本。\n\n建議先按「儲存」再產生。仍要繼續嗎？')) return;
  }
  document.getElementById('gd-title').textContent='產生正式文件 — '+editingQuoteNo;
  const keep=document.querySelector('input[name="gd-ow"][value="keep"]'); if(keep) keep.checked=true;
  document.getElementById('gd-overlay').style.display='flex';
  loadGendocHistory();
}
function closeGendoc(){ document.getElementById('gd-overlay').style.display='none'; }
function gdFmtDt(s){
  if(!s) return '';
  const str=String(s);
  const d=new Date(str);
  if(isNaN(d)) return str.slice(0,16);
  const tpe=new Date(d.getTime()+8*60*60*1000);           // 以台北時間顯示（同 vmLocalYmd 作法）
  return tpe.toISOString().slice(0,16).replace('T',' ');
}
async function loadGendocHistory(){
  const box=document.getElementById('gd-history');
  box.innerHTML=sklBlock(4);
  try{
    const d=await apiCall({ action:'listQuotePdfs', token:AUTH_TOKEN, quote_no:editingQuoteNo });
    if(!d.ok){ box.innerHTML=`<div class="rec-empty">${d.error||'載入失敗'}</div>`; return; }
    const list=(d.versions||d.pdfs||d.list||[]).slice();
    if(!list.length){ box.innerHTML='<div class="rec-empty">這張單還沒產生過正式文件</div>'; return; }
    list.sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
    box.innerHTML=list.map(v=>{
      const inactive=(v.active===false||v.active===0||String(v.active).toUpperCase()==='FALSE');
      return `<div style="display:flex;gap:8px;align-items:center;padding:7px 4px;border-bottom:1px solid #E8E5DD;${inactive?'opacity:.55':''}">
        <span style="white-space:nowrap;color:var(--sub)">${escHtml(gdFmtDt(v.created_at))}</span>
        <span style="flex:1;word-break:break-all">${escHtml(v.file_name||'')}${inactive?' <span class="ob grey">已作廢</span>':''}</span>
        ${v.pdf_url?`<a class="rec-act-btn" href="${escHtml(v.pdf_url)}" target="_blank" rel="noopener">PDF</a>`:''}
        ${v.doc_url?`<a class="rec-act-btn" href="${escHtml(v.doc_url)}" target="_blank" rel="noopener">Doc</a>`:''}
      </div>`;
    }).join('');
  }catch(e){ box.innerHTML=`<div class="rec-empty">${e.message||'載入失敗'}</div>`; }
}
async function gendocRun(){
  if(_busy.gendoc) return; _busy.gendoc=true;
  const ow=((document.querySelector('input[name="gd-ow"]:checked')||{}).value==='over');
  const btn=document.getElementById('gd-run');
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader"></i>產生中…'; }
  try {
    const data=await apiCall({ action:'generateQuoteDocument', token:AUTH_TOKEN, quoteNo:editingQuoteNo, overwrite:ow });
    if(!data.ok){ toast(data.error||'產生失敗','err'); return; }
    downloadBase64_(data.pdfBase64, 'application/pdf', data.fileNameBase+'.pdf');
    downloadBase64_(data.docxBase64, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data.fileNameBase+'.docx');
    toast(ow?'已產生新版並開始下載（舊版已丟垃圾桶）':'已產生新版並開始下載（舊版保留）','ok');
    loadGendocHistory();
  } catch(e){
    toast(e.message||'產生失敗','err');
  } finally {
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-file-text"></i>產生並下載'; }
    _busy.gendoc=false;
  }
}

function downloadBase64_(base64, mime, filename){
  if(!base64) return;
  const byteChars=atob(base64);
  const byteNumbers=new Array(byteChars.length);
  for(let i=0;i<byteChars.length;i++) byteNumbers[i]=byteChars.charCodeAt(i);
  const byteArray=new Uint8Array(byteNumbers);
  const blob=new Blob([byteArray],{type:mime});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url; a.download=filename;
  document.body.appendChild(a); a.click();
  setTimeout(()=>{ document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
}
/* ---- 載入報價記錄列表 ---- */
/* 報價紀錄
   ・清單只跟後端要「全部類型」一次（快取共用給訂單追蹤／今日待辦），
     類型與關鍵字都改成前端篩，所以打字搜尋、換類型都是 0 秒。
   ・有快取先秒開舊資料，背景再更新（loadRecords(true)＝強制重抓）。 */
let REC_QUOTES = null;
let REC_CUSTOM = null;   // 自訂報價單備份（listCustomQuotes）——2026-07-31 起一併列進報價紀錄
function recPayload(){ return withLimit({ action:'getQuotes', token:AUTH_TOKEN, filters:{} }); }
function recCustomPayload(){ return { action:'listCustomQuotes', token:AUTH_TOKEN }; }
async function loadRecords(force){
  const body=document.getElementById('rec-body');
  const P=recPayload(), PC=recCustomPayload();
  const hit=rcPeek(P), hitC=rcPeek(PC);
  if(hitC && hitC.data && hitC.data.ok!==false) REC_CUSTOM=hitC.data.quotes||[];
  if(hit && hit.data && !force){ REC_QUOTES=hit.data.quotes||[]; renderRecords(); }
  else body.innerHTML=sklTableRows(6,5);
  recLoadLots(force);                                      // 2026-09-10：Lot 背景補（走快取，不擋清單）
  if(!force && rcFresh(P) && rcFresh(PC)) return;         // 90 秒內剛抓過就不重打
  try {
    const [data,dataC]=await readCallMany([P,PC], force);
    if(!data || !data.ok){
      if(!hit) body.innerHTML=`<tr><td colspan="5" class="rec-empty">${(data&&data.error)||'載入失敗'}</td></tr>`;
      return;
    }
    REC_QUOTES=data.quotes||[];
    if(dataC && dataC.ok) REC_CUSTOM=dataC.quotes||[];
    window._CQ_CACHE=REC_CUSTOM||[];   // 讓「開啟自訂單」直接用，不用再打一次後端
    renderRecords();
  } catch(e){
    if(!hit) body.innerHTML=`<tr><td colspan="5" class="rec-empty">${e.message||'載入失敗'}</td></tr>`;
  }
}
/* 2026-09-10 Molly：「報價紀錄版面太亂，而且比起報價單號我更需要看 Lot 號」。
   Lot 的來源（跟訂單追蹤 ordCustLot 同一套優先序，再多一層廠務）：
   ①訂單進度手動填的客戶批號 cust_lot → ②驗收單留底最新一張的 lot（ORDER_VSUM.lots）→ ③廠務連結的 factory_lot
   → ④（2026-09-15）報價單本身填的「批次標籤」tagLot：後端 v82 起 getQuotes 從品項表 taglabel 列帶回；
     之前三來源都空的單（例：昭和浪漫冰室 Lot11，只在開單時填了批次標籤、還沒進編輯進度／驗收單）清單就完全不顯示。
   三份資料訂單追蹤頁本來就會抓，這裡走同樣的讀取快取，背景補進來後重畫一次（不擋清單）。 */
let REC_OS=null;   // { quote_no: order_status 列 }
async function recLoadLots(force){
  if(!AUTH_TOKEN) return;
  try{
    const jobs=[ readCall({action:'getOrderStatusList', token:AUTH_TOKEN}, force).catch(()=>null) ];
    if((force || typeof ORDER_VSUM==='undefined' || !ORDER_VSUM) && typeof loadOrderVerifyBadges==='function') jobs.push(loadOrderVerifyBadges(force));
    if((force || typeof FX_LINKS==='undefined' || !FX_LINKS) && typeof loadFactoryLinks==='function') jobs.push(loadFactoryLinks(force));
    const [os]=await Promise.all(jobs);
    if(os && os.orders){ REC_OS={}; os.orders.forEach(o=>{ if(o&&o.quote_no) REC_OS[o.quote_no]=o; }); }
    renderRecords();
  }catch(_){}
}
function recLotOf(no, tagLot){
  const m=(REC_OS && REC_OS[no] && String(REC_OS[no].cust_lot||'').trim())||'';
  const v=(typeof ORDER_VSUM!=='undefined' && ORDER_VSUM && ORDER_VSUM.lots && ORDER_VSUM.lots[no])||'';
  const f=(typeof fxLinkOf==='function') ? fxLinkOf(no) : null;
  const fl=(f && String(f.factory_lot||'').trim())||'';
  const t=String(tagLot||'').trim();   // ④ 批次標籤（後端沒帶就是空字串，行為照舊）
  const raw=String(m||v||fl||t||'').trim();
  if(!raw) return '';
  return (typeof shpLotText==='function') ? shpLotText(raw) : raw;
}
function recTypeBadge(t){
  const map={ bottle:['bottle','瓶裝酒代工'], ownbrand:['ownbrand','公版酒買斷'], ownlabel:['ownbrand','公版酒客製標'],
              consign:['consign','寄售月結'], custom:['custom','自訂報價單'], banquet:['banquet','宴會酒水'] };
  const x=map[t]||map.banquet;
  return `<span class="rec-badge ${x[0]}">${x[1]}</span>`;
}
/* 2026-12-02 Molly：報價紀錄整理——
   ①上方「全部／正式訂單／純報價」切換（附張數），真的成立的訂單跟純報價分開看
   ②依報價月份分段（月份列寫張數與合計）
   ③正式訂單在類型下面標訂單進度（讀訂單追蹤；沒載過就背景載一次）
   ④每列按鈕固定位置：開啟・預覽・驗收單（沒有驗收單的類型留空位，不會整排錯位），複製／刪除收進「⋯」 */
let REC_KIND='';   // ''＝全部、'order'＝正式訂單、'qo'＝純報價
function recIsQuoteOnly(q){ return q._custom ? !!q.quoteOnly : (q.status==='純報價'||q.quoteOnly==='Y'); }
function recSetKind(k){ REC_KIND=k||''; renderRecords(); }
function recOrderStage(no){
  if(typeof ORDERS_CACHE==='undefined' || !Array.isArray(ORDERS_CACHE)) return null;
  const o=ORDERS_CACHE.find(x=>String(x.no)===String(no)); if(!o) return null;
  const s=(typeof effOrdStatus==='function')?effOrdStatus(o.st):'quoted';
  return { key:s, label:(typeof stageLabel==='function')?stageLabel(s):s };
}
let REC_ORD_LOADING=false;
function recEnsureOrders(){
  if(REC_ORD_LOADING || (typeof ORDERS_CACHE!=='undefined' && Array.isArray(ORDERS_CACHE)) || typeof loadOrders!=='function') return;
  REC_ORD_LOADING=true;
  Promise.resolve(loadOrders(false)).then(()=>{ if(currentPage==='records') renderRecords(); }).catch(()=>{}).finally(()=>{ REC_ORD_LOADING=false; });
}
function recMoreMenu(ev, no, cli, isCustom){
  ev.stopPropagation();
  let m=document.getElementById('rec-more-menu');
  if(!m){ m=document.createElement('div'); m.id='rec-more-menu'; m.className='rec-more-menu'; document.body.appendChild(m);
    document.addEventListener('click', ()=>{ m.style.display='none'; });
    window.addEventListener('scroll', ()=>{ m.style.display='none'; }, true); }
  const n=escAttr(no), c=escAttr(cli||'');
  m.innerHTML=(isCustom?'':`<button onclick="recCopyQuote('${n}')"><i class="ti ti-copy"></i>複製成新單</button>`)+
    `<button class="del" data-no="${n}" data-cli="${c}" onclick="${isCustom?'deleteCustomRecord':'deleteRecord'}(this.dataset.no,this.dataset.cli)"><i class="ti ti-trash"></i>刪除</button>`;
  const r=ev.currentTarget.getBoundingClientRect();
  m.style.display='block';
  const w=m.offsetWidth||140;
  m.style.left=Math.max(8, Math.min(window.innerWidth-w-8, r.right-w))+'px';
  m.style.top=(r.bottom+4)+'px';
}
function renderRecords(){
  const body=document.getElementById('rec-body');
  if(!body || REC_QUOTES==null) return;
  {
    const kwEl=document.getElementById('rec-search'), tfEl=document.getElementById('rec-type-filter');
    const kw=kwEl?kwEl.value.trim():''; const tf=tfEl?tfEl.value:'';
    let quotes=REC_QUOTES.filter(q=>q.status!=='已刪除');
    // 自訂報價單備份也一併列入（正規化成同一種列格式，quoteType='custom'）
    const customs=(REC_CUSTOM||[]).map(c=>({ _custom:true, quoteNo:c.quote_no, clientName:c.client,
      quoteType:'custom', quoteDate:String(c.quote_date||'').slice(0,10),
      grandTotal:(parseJsonSafe(c.totals_json,{}).total)||0,
      quoteOnly: !!(parseJsonSafe(c.client_json,{}).quote_only) }));   // 2026-12-08 自訂單也有純報價
    let merged=(tf==='custom')?customs.slice():(tf?quotes.filter(q=>q.quoteType===tf):quotes.concat(customs));
    merged.forEach(q=>{ q._lot=recLotOf(q.quoteNo, q.tagLot); });
    // 搜尋：客戶／單號／Lot 都比對（打「15」就找得到 Lot 15）
    if(kw){ const k=kw.toLowerCase(); merged=merged.filter(q=> String(q.clientName||'').toLowerCase().includes(k) || String(q.quoteNo||'').toLowerCase().includes(k) || String(q._lot||'').toLowerCase().includes(k)); }
    // 正式訂單／純報價切換：張數依目前搜尋與類型條件算
    const nQo=merged.filter(recIsQuoteOnly).length, nAll=merged.length, nOrd=nAll-nQo;
    const seg=document.getElementById('rec-kind');
    if(seg){
      const b=(k,t,n)=>`<button class="rec-seg-btn${REC_KIND===k?' on':''}" onclick="recSetKind('${k}')">${t}<span class="rec-seg-n">${n}</span></button>`;
      seg.innerHTML=b('','全部',nAll)+b('order','正式訂單',nOrd)+b('qo','純報價',nQo);
    }
    if(REC_KIND==='order') merged=merged.filter(q=>!recIsQuoteOnly(q));
    else if(REC_KIND==='qo') merged=merged.filter(recIsQuoteOnly);
    // 單號皆為 YYYYMMDD-NN 格式，直接以單號新→舊排序（自訂單與標準單自然交錯）
    merged.sort((a,b)=>String(b.quoteNo||'').localeCompare(String(a.quoteNo||'')));
    if(merged.length===0){ body.innerHTML='<tr><td colspan="5" class="rec-empty">'+((REC_QUOTES.length||customs.length)?'沒有符合條件的報價單':'尚無報價單記錄')+'</td></tr>'; return; }
    if(REC_KIND!=='qo') recEnsureOrders();
    // 依報價月份分段（報價日沒填就用單號前 6 碼）
    const ymOf=q=>{ const d=String(q.quoteDate||''); const m=d.match(/^(\d{4})-(\d{2})/); if(m) return m[1]+'-'+m[2]; const n=String(q.quoteNo||'').match(/^(\d{4})(\d{2})/); return n?(n[1]+'-'+n[2]):''; };
    const grp={}; merged.forEach(q=>{ const k=ymOf(q); (grp[k]=grp[k]||{n:0,sum:0}); grp[k].n++; grp[k].sum+=Number(q.grandTotal)||0; });
    let lastYm=null;
    body.innerHTML=merged.map(q=>{
      const no=escAttr(q.quoteNo);
      const ym=ymOf(q);
      let head='';
      if(ym!==lastYm){ lastYm=ym; const g=grp[ym]||{n:0,sum:0};
        head=`<tr class="rec-month"><td colspan="5"><span class="rec-month-t">${ym?ym.replace('-',' 年 ').replace(/ 年 0?(\d+)$/,' 年 $1 月'):'未填日期'}</span><span class="rec-month-s">${g.n} 張・合計 ${money(g.sum)}</span></td></tr>`; }
      const qo=recIsQuoteOnly(q);
      // 2026-08-28 純報價單標記（後端 v67 起清單才帶 quoteOnly，舊後端拿不到就不顯示）
      const qoBadge=qo?' <span class="rec-badge qo">純報價</span>':'';
      const stg=qo?null:recOrderStage(q.quoteNo);
      const stgBadge=stg?`<span class="rec-stage st-${escAttr(stg.key)}">${escHtml(stg.label)}</span>`:'';
      // 2026-09-03：客戶名稱空白的舊單標紅，讓人一眼看得到要回頭補哪幾張
      const cliCell=String(q.clientName||'').trim()
        ? escHtml(q.clientName)
        : '<span class="rec-warn">⚠ 未填客戶名稱</span>';
      // 主欄：Lot 放最前面最大（Molly 用 Lot 認單）；沒有 Lot 的單就只放客戶；單號＋建立者退到第二行小字
      const lotTag=q._lot ? `<span class="rec-lot">${escHtml(q._lot)}</span>` : '';
      const sub=`<span class="rec-sub">${escHtml(q.quoteNo||'—')}${(!q._custom && q.createdBy)?`<span class="rec-dot">·</span>${escHtml(q.createdBy)}`:''}</span>`;
      const main=`<div class="rec-main">${lotTag}<span class="rec-cli">${cliCell}</span></div>${sub}`;
      const total=money(q.grandTotal||0);
      const cliArg=escAttr((q.clientName||'').replace(/'/g,''));
      if(q._custom){
        return head+`<tr class="clickable${qo?' is-qo':''}" onclick="recOpenCustom('${no}')">
          <td class="mc-main rec-id">${main}</td>
          <td data-l="類型" class="rec-type">${recTypeBadge('custom')}${qoBadge}${stgBadge}</td>
          <td data-l="報價日" class="rec-date">${escHtml(q.quoteDate||'—')}</td>
          <td data-l="總計" class="rec-total">${total}</td>
          <td class="rec-actions" data-l="操作" onclick="event.stopPropagation()">
            <button class="rec-act-btn primary" onclick="recOpenCustom('${no}')">開啟</button><button class="rec-act-btn" onclick="recPreviewCustom('${no}')">預覽</button><span class="rec-act-slot"></span><button class="rec-act-btn rec-more" title="更多" onclick="recMoreMenu(event,'${no}','${cliArg}',true)">⋯</button>
          </td>
        </tr>`;
      }
      const hasVf=['bottle','ownbrand','ownlabel','consign'].includes(q.quoteType);
      return head+`<tr class="clickable${qo?' is-qo':''}" onclick="openRecord('${no}')">
        <td class="mc-main rec-id">${main}</td>
        <td data-l="類型" class="rec-type">${recTypeBadge(q.quoteType)}${qoBadge}${stgBadge}</td>
        <td data-l="報價日" class="rec-date">${escHtml(q.quoteDate||'—')}</td>
        <td data-l="總計" class="rec-total">${total}</td>
        <td class="rec-actions" data-l="操作" onclick="event.stopPropagation()">
          <button class="rec-act-btn primary" onclick="openRecord('${no}')">開啟</button><button class="rec-act-btn" onclick="previewRecordQuote('${no}')">預覽</button>${hasVf?`<button class="rec-act-btn" onclick="openVerifyForm('${no}')">驗收單</button>`:'<span class="rec-act-slot"></span>'}<button class="rec-act-btn rec-more" title="更多" onclick="recMoreMenu(event,'${no}','${cliArg}',false)">⋯</button>
        </td>
      </tr>`;
    }).join('') + (listMaybeMore(REC_QUOTES.length) ? moreRowHtml(5) : '');
  }
}

/* ---- 開啟既有報價單（載入到編輯表單）---- */
async function openRecord(quoteNo){
  if(isFormDirty() && !confirm('目前表單尚有未儲存的資料，開啟這張單會覆蓋目前內容，確定放棄？')) return;
  try {
    const data=await readCall({ action:'getQuoteById', token:AUTH_TOKEN, quoteNo });
    if(!data.ok){ toast(data.error||'讀取失敗','err'); return; }
    loadQuoteIntoForm(data.quote);
    gotoPage('new');
    toast('已載入 '+quoteNo,'ok');
  } catch(e){ toast(e.message||'讀取失敗','err'); }
}

/* ---- 2026-08-28 另存新單／複製 ----
   共用收尾：把目前表單「斷開」成一張全新單（原單不動）——單號重編、報價日換今天（有效日自動+1月）、
   流水號帶今天下一個未用值（後端存檔時仍會自己發號，這裡只是畫面預覽用）。 */
async function detachAsNewQuote_(){
  editingQuoteNo=null;
  /* 2026-09-01 複檢：另存新單／複製時要解除「沿用原單付款條款文字」的凍結。
     原本 LOADED_PAY_DETAIL 還掛著原單存檔當下的整段文字（含當時的訂金金額、日期），
     金額若剛好一樣就永遠不會被 syncLoadedPayDetail 解凍 → 新單印出原單的舊條款。
     先把天數／比例／備註從舊文字解析回輸入欄（不讓 Molly 重打），再清掉凍結改回即時計算。 */
  if(typeof LOADED_PAY_DETAIL!=='undefined' && LOADED_PAY_DETAIL!=null){
    try{ if(typeof restorePayFieldsFromText==='function') restorePayFieldsFromText(LOADED_PAY_DETAIL); }catch(e){}
    LOADED_PAY_DETAIL=null;
    if(typeof LOADED_PAY_SIG!=='undefined') LOADED_PAY_SIG=null;
  }
  const dt=document.getElementById('f-dt'); if(dt) dt.value=todayStr();
  /* 2026-09-11 複檢：「訂單追蹤進度」三格（訂金日／客戶批號／備註）在編輯舊單時只是被藏起來、值還在，
     另存／複製後 wasNewQuote=true 會拿上一張單的訂金日替新單建進度 → 一毛沒收就標成已收訂金。一律清空。 */
  ['f-ord-depdate','f-ord-lot','f-ord-note'].forEach(id=>{ const e=document.getElementById(id); if(e) e.value=''; });
  if(typeof onDate==='function') onDate();   // 有效日+1月＋upNo 重編單號（editingQuoteNo 已斷開）
  if(typeof autoNextSerial==='function'){ try{ await autoNextSerial(); }catch(e){} }
  if(typeof updateOrdProgVisibility==='function') updateOrdProgVisibility();
  if(typeof calc==='function') calc();   // 付款條款解凍後要重算一次，預覽/存檔才拿得到新文字
}
/* 編輯既有單時的「另存新單」鈕：以目前表單內容直接建一張新報價單，原單完全不動 */
async function saveAsNewQuote(){
  if(typeof editingQuoteNo==='undefined' || !editingQuoteNo){ toast('這張本來就是新單，直接按「儲存」即可','err'); return; }
  const origNo=editingQuoteNo;
  if(!confirm('用目前的內容另存一張「新的」報價單？\n原單 '+origNo+' 不會被改動。')) return;
  await detachAsNewQuote_();
  await saveQuote();   // 走 createQuote：後端發新單號；存檔後表單就切到新單上
}
/* 報價紀錄的「複製」鈕：把那張單的內容帶進表單當新單（先不存檔，改完自己按儲存） */
async function recCopyQuote(quoteNo){
  if(isFormDirty() && !confirm('目前表單尚有未儲存的資料，複製這張單會覆蓋目前內容，確定放棄？')) return;
  try {
    const data=await readCall({ action:'getQuoteById', token:AUTH_TOKEN, quoteNo });
    if(!data.ok){ toast(data.error||'讀取失敗','err'); return; }
    loadQuoteIntoForm(data.quote);
    await detachAsNewQuote_();
    if(typeof rqPrefill==='function') rqPrefill(quoteNo);   // 2026-12-01：複製出來的改版單，舊單號先填好（要不要勾「取代舊單」她決定）
    gotoPage('new');
    FORM_DIRTY=true;   // 複製出來還沒存，離開／關頁要警告
    toast('已複製 '+quoteNo+' 的內容成一張新單，修改後按「儲存」','ok');
  } catch(e){ toast(e.message||'讀取失敗','err'); }
}

/* ---- 預覽既有報價單（載入到表單後直接開預覽視窗，不用再手動點側邊「預覽報價單」）---- */
async function previewRecordQuote(quoteNo, backPage){
  if(isFormDirty() && !confirm('目前表單尚有未儲存的資料，預覽這張單會覆蓋目前內容，確定繼續？')) return;
  try {
    toast('讀取訂單資料…','ok');
    const data=await readCall({ action:'getQuoteById', token:AUTH_TOKEN, quoteNo });
    if(!data.ok){ toast(data.error||'讀取失敗','err'); return; }
    loadQuoteIntoForm(data.quote);
    /* 2026-12-02 Molly：「預覽報價單跳出後不自動進入編輯頁面」——
       從清單（報價紀錄／訂單追蹤／客戶管理）按預覽：畫面留在原本那頁，只開預覽視窗；
       關掉預覽回到原頁並把剛載入的單清掉（不會留在填單頁變成編輯狀態）。要改這張再按預覽視窗的「編輯這張」。 */
    const from=backPage || (currentPage!=='new' ? currentPage : null);
    if(!from) gotoPage('new');
    openPreview();
    if(typeof pvSetBackPage==='function') pvSetBackPage(from);
    if(typeof pvSetPreviewOnly==='function') pvSetPreviewOnly(from ? 'new' : null);
  } catch(e){ toast(e.message||'讀取失敗','err'); }
}

/* ---- 刪除自訂報價單（2026-09-02 新增；後端 deleteCustomQuote 會先把整列快照寫進異動日誌再刪）---- */
async function deleteCustomRecord(quoteNo, cliName){
  if(typeof needOwner==='function' && !needOwner('刪除自訂報價單')) return;
  if(!confirm(`確定刪除自訂報價單 ${quoteNo}（${cliName||'—'}）？\n\n刪掉後就不會出現在報價紀錄。\n原始內容會留在異動日誌裡，要救回來請找工程師。`)) return;
  try {
    const data=await apiCall({ action:'deleteCustomQuote', token:AUTH_TOKEN, quoteNo });
    if(data.ok){ toast('已刪除 '+quoteNo,'ok'); loadRecords(); }
    else toast(data.error||'刪除失敗','err');
  } catch(e){ toast(e.message||'刪除失敗','err'); }
}

/* ---- 刪除報價單 ---- */
async function deleteRecord(quoteNo, cliName){
  if(typeof needOwner==='function' && !needOwner('刪除報價單')) return;   // 2026-09-01：第二道防線（真正把關在後端 OWNER_ONLY_ACTIONS_）
  if(!confirm(`確定刪除報價單 ${quoteNo}（${cliName}）？\n\n刪掉後就不會出現在報價紀錄、訂單追蹤與月報表。\n資料本身還留著，要救回來請找工程師。`)) return;
  try {
    const data=await apiCall({ action:'deleteQuote', token:AUTH_TOKEN, quoteNo });
    if(data.ok){ toast('已刪除 '+quoteNo,'ok'); loadRecords(); }
    else toast(data.error||'刪除失敗','err');
  } catch(e){ toast(e.message||'刪除失敗','err'); }
}

/* ---- 把 quote 物件灌回表單 ---- */
function loadQuoteIntoForm(q){
  editingQuoteNo=q.quoteNo;
  if(typeof rqResetFields==='function') rqResetFields();   // 2026-12-01：換一張單就清掉「取代舊單」的勾跟單號
  if(typeof updateOrdProgVisibility==='function') updateOrdProgVisibility();   // 編輯既有單：隱藏「訂單追蹤進度」區塊，不去動已存的進度資料
  /* 複檢 2026-08-06 #2：凍結狀態必須在載入流程「最前面」清掉。
     下面的 setType/setTaxMode/onSvcModeChange 都會觸發 calc()，若上一張單的
     LOADED_PAY_DETAIL/SIG 還掛著，指紋比對會誤判「金額有異動」——
     誤跳提示不說，還會把上一張單的比例/天數解析進這張單的付款欄位。 */
  LOADED_PAY_DETAIL=null; LOADED_PAY_SIG=null;
  // 載入舊單前先清掉「已選公司」狀態，避免殘留規則污染這張單的金額
  SELECTED_COMPANY=null; RULE_SUPPRESS={};
  { const csel=document.getElementById('qf-company'); if(csel) csel.value=''; }
  { const box=document.getElementById('qf-detail'); if(box) box.style.display='none'; }
  const set=(id,v)=>{const e=document.getElementById(id);if(e)e.value=v||''};
  setType(q.quoteType||'bottle');
  // 服務費殘留清除：先清空，宴會分支若有存 svcMode 再還原——否則上一張單的服務費會混進這張的總計
  set('svc-mode',''); set('svc-amt1',''); set('svc-amt2',''); set('svc-qty','');
  if(typeof onSvcModeChange==='function') onSvcModeChange();
  set('f-cli',q.clientName); set('f-con',q.contactName); set('f-tax',q.clientTaxId);
  set('f-inv',q.invoiceTitle);
  set('f-ph',q.contactPhone); set('f-ad',q.clientAddress);
  set('f-shipcon',q.shipContact); set('f-shipph',q.shipPhone); set('f-shipad',q.shipAddress);
  { const same=!(q.shipAddress||q.shipContact||q.shipPhone);
    const chk=document.getElementById('f-shipsame'); if(chk) chk.checked=same;
    toggleShipSame('f'); }
  // 批次標籤：後端主表沒存 tagLot/tagCli，從 taglabel 特殊列還原；物件本身有值（本地往返/測試）優先用
  { const _tg=(q.items||[]).find(it=>it.itemType==='taglabel')||{};
    set('f-tag-lot', q.tagLot||_tg.lot); set('f-tag-cli', q.tagCli||_tg.flavorList); }
  set('f-dt',q.quoteDate); set('f-hdl',q.handler);
  set('f-ven',q.venue); set('f-ent',q.entryTime); set('f-svc',q.serviceTime); set('f-ext',q.exitTime);
  set('f-note',q.remark);
  // B4：由後端回傳的 images（base64）還原附加圖片；相容舊資料（無 images 即清空）
  imgs=(Array.isArray(q.images)?q.images:[]).filter(i=>i&&i.data).map(i=>({name:i.name||'圖片', mime:i.mime||'image/jpeg', data:i.data, url:'data:'+(i.mime||'image/jpeg')+';base64,'+i.data}));
  renderImgs();
  if(typeof applyDocOpts==='function') applyDocOpts(q); // 不顯示總計區／圖片大小（docopts 特殊列）
  // 免運優惠：從 items 的 freeship 特殊列還原（所有單型共用）
  { const _fs=(q.items||[]).find(it=>it.itemType==='freeship'); const fe=document.getElementById('f-freeship'); if(fe) fe.value=_fs?((+_fs.deduction||+_fs.unitPrice||'')||''):''; }
  { const sd=document.getElementById('f-shipdate'); if(sd) sd.value=q.expectedShipDate||''; }
  { const ss=document.getElementById('f-shipdate-show'); if(ss) ss.checked=(q.showShipDate!=='N'); } // 預設顯示；後端尚未存此欄前一律視為顯示
  { const _tr=document.getElementById('taxrate'); if(_tr) _tr.value=((q.taxRate==null||q.taxRate==='')?5:q.taxRate); } // 稅率填 0（免稅）要保留 0，不能被 ||5 改回 5%；舊單空白（''）視為預設 5%，不能變 0%
  // 先把流水號從單號尾碼還原，onDate() 會用它重算單號，避免顯示/PDF 變成 -01
  if(q.quoteNo){ const m=String(q.quoteNo).match(/-(\d+)\s*$/); if(m){ const s=document.getElementById('f-ser'); if(s) s.value=parseInt(m[1],10)||1; } }
  setTaxMode(q.priceMode||'inc');
  onDate();
  // onDate()→upNo() 會依日期+流水號重組單號；強制還原成原本存的單號，確保與後台/客戶文件一致
  if(q.quoteNo){ document.getElementById('f-no').value=q.quoteNo; document.getElementById('pl-no').textContent=q.quoteNo; }
  const items=q.items||[];
  if(q.quoteType==='bottle'||q.quoteType==='ownbrand'||q.quoteType==='ownlabel'||q.quoteType==='consign'){
    /* 複檢 2026-08-13 #3-2：反方向也要清。宴會分支已經會清瓶裝的殘留（複檢 #9），但瓶裝分支沒清宴會的——
       開完一張宴會單再開一張瓶裝單、然後把單型改成「宴會酒水」，上一張宴會單的調酒組金額、
       免費列、加購列會整批冒出來並計進總計，直接存檔就把別張單的品項寫進這張。 */
    ['g1','g2'].forEach(g=>{
      const _us=document.getElementById(`ban-${g}-unit`); if(_us) _us.value='cup';
      const _gb=document.getElementById(`ban-${g}-body`); if(_gb) _gb.innerHTML='';
    });
    { const _fb=document.getElementById('ban-free-body'); if(_fb) _fb.innerHTML=''; }
    { const _ab=document.getElementById('ban-addon-body'); if(_ab) _ab.innerHTML=''; }
    try{ banFreeItems=[]; banAddonItems=[]; banG1Items=[]; banG2Items=[]; }catch(_){}
    document.getElementById('itbody-bot').innerHTML=''; botItems=[];
    extras=[];
    const realItems = items.filter(it=>it.itemType!=='extra'&&it.itemType!=='freeship'&&it.itemType!=='taglabel'&&it.itemType!=='svcdetail'&&it.itemType!=='docopts');
    // 贈品／不計價 還原：後端有明確存 noCharge（Y/N）就以它為準；沒存（舊資料空白）才用「有單價有瓶數但小計為0」推斷
    const isGiftItem = it => { const nc=String(it.noCharge||'').toUpperCase(); if(nc==='Y') return true; if(nc==='N') return false;
      return (parseFloat(it.unitPrice)>0 && parseFloat(it.qty)>0 && !(parseFloat(it.subtotal)>0)); };
    colLot = realItems.some(it=>it.lot);
    colDed = realItems.some(it=>it.deduction);
    colLogo = realItems.some(it=>it.logoFee);
    colGift = realItems.some(isGiftItem);
    colMark = false;
    colOwn = (q.quoteType==='ownbrand'||q.quoteType==='ownlabel');
    /* 2026-12-04 單價打折：用「單價打折」存的單（docopts 有 pdisc:1）才還原——那一列有「原單價＋折數」，
       而且原單價×折數剛好等於存的單價 → 打開「單價打折」欄，單價欄放原單價、折數欄放折數。
       廠務匯入的單也會填 listPrice／discount 但沒有記號；對不上的列也不套（重開不能讓金額變動），一律照存的單價載入。 */
    const _pdDopIt = items.find(x=>x&&x.itemType==='docopts');
    const _pdDop = (q.docOpts&&typeof q.docOpts==='object') ? q.docOpts : (_pdDopIt ? parseJsonSafe(_pdDopIt.flavorList,{}) : {});
    const _pdOn = !!(_pdDop && _pdDop.pdisc && _pdDop.pdisc!=='0' && _pdDop.pdisc!=='N');
    const isPDiscItem = it => {
      if(!_pdOn || colOwn) return false;
      const lp=parseFloat(it.listPrice), n=pdiscVal(it.discount);
      return isFinite(lp) && lp>0 && n>0 && Math.abs(pdiscPrice(lp,n)-(parseFloat(it.unitPrice)||0))<0.005;
    };
    colPDisc = realItems.some(isPDiscItem);
    document.getElementById('ctg-lot').classList.toggle('on',colLot);
    document.getElementById('ctg-ded').classList.toggle('on',colDed);
    document.getElementById('ctg-logo').classList.toggle('on',colLogo);
    rebuildBotHeader();
    items.forEach(it=>{
      if(it.itemType==='extra'){
        const _auto=(it.unit==='ship'||it.unit==='label')?it.unit:null;   // 複檢 #5：還原自動規則標記
        const _e={id:`ext${++_extSeq}`,n:it.name,a:it.unitPrice||it.subtotal||0};
        if(_auto) _e.auto=_auto;
        extras.push(_e);
      }
      else if(it.itemType==='freeship'){ /* 免運優惠已於上方共用區還原到 f-freeship，不建品項列 */ }
      else if(it.itemType==='taglabel'){ /* 批次標籤已於上方共用區還原到 f-tag-lot / f-tag-cli，不建品項列 */ }
      else if(it.itemType==='svcdetail'){ /* 服務費拆項＝宴會用特殊列，瓶裝型不會有；防呆跳過不建品項列 */ }
      else if(it.itemType==='docopts'){ /* 文件顯示設定已於上方 applyDocOpts 還原，不建品項列 */ }
      /* 複檢 2026-08-11 #2：還原 pid（存在 flavorList 欄）＋「載入當下的瓶數」。
         tierBaseQty 的用意：剛開起來時瓶數還沒被動過，這一列的單價就照原單顯示，
         不讓級距價在載入的瞬間把當初談好的價錢改掉；等使用者真的改了瓶數，
         applyAutoRules 才開始按級距換價（也才會出現 MOQ 提醒）。 */
      else { addBotRow({name:it.name,lot:it.lot,vol:it.volume,price:(isPDiscItem(it)?it.listPrice:it.unitPrice),pdisc:(isPDiscItem(it)?String(it.discount).trim():''),ded:it.deduction,logo:it.logoFee,qty:it.qty,mark:((it.is_oem==='Y'||it.is_label==='Y')?1:0), gift:(isGiftItem(it)?1:0),
        pid:(it.flavorList||''), tierBaseQty:((it.flavorList||'')?String(parseFloat(it.qty)||0):''),
        lp:((it.listPrice!=null&&it.listPrice!=='')?it.listPrice:it.unitPrice), disc:(it.discount!=null?it.discount:''), discManual:((it.discount!=null&&it.discount!=='')?1:0), listprice:(it.listPrice||it.unitPrice)}); }
    });
    if(botItems.length===0) addBotRow();
    renderExt();
  } else {
    /* 複檢 2026-08-06 #9：宴會分支原本只清宴會自己的欄位，上一張瓶裝單的品項列與
       額外費用會整批留在畫面上（雖然宴會不計入總計，但只要在這張單切回瓶裝型就會
       全部冒出來並算進金額，接著被存進這張宴會單）。這裡比照瓶裝分支一併清乾淨。 */
    document.getElementById('itbody-bot').innerHTML=''; botItems=[];
    extras=[]; renderExt();
    botDedCache={}; botLogoCache={}; botLotCache={};
    document.getElementById('ban-free-body').innerHTML=''; banFreeItems=[];
    document.getElementById('ban-addon-body').innerHTML=''; banAddonItems=[];
    // 先清掉兩組群組的殘留列（含計價方式），沒存到的組才不會留上一張單的資料
    ['g1','g2'].forEach(g=>{
      const gb=document.getElementById(`ban-${g}-body`); if(gb) gb.innerHTML='';
      if(g==='g1') banG1Items=[]; else banG2Items=[];
      const us=document.getElementById(`ban-${g}-unit`); if(us) us.value='cup';
      if(typeof onBanUnitChange==='function') onBanUnitChange(g);
    });
    /* 宴會群組還原（2026-08-31 起每一款各自一列）：
       - 新格式（存檔時 lot 記了 'g1'/'g2'）：it.name 就是這一款的名字，直接各自建一列。
       - 舊格式（8/31 以前存的單，lot 是空的）：整組共用一個價，品名清單存在 flavorList——
         整包還原成「一列」，name 用當初的品名清單（沒填就退回組名本身），數量／單價／手動小計沿用舊值。
       計價方式（杯／ml）看存下的 unit；手動小計靠「subtotal ≠ 單價×數量」判定（相容舊單，跟 8/31 以前邏輯一致）。 */
    const restoreBanGroupItem=(it)=>{
      const g=(it.lot==='g1'||it.lot==='g2')?it.lot:(it.name==='客製化無酒精雞尾酒'?'g2':'g1');
      const us=document.getElementById(`ban-${g}-unit`); if(us){ const _u=String(it.unit||'').toLowerCase(); us.value=(_u==='ml')?'ml':(_u==='桶'?'keg':'cup'); }
      if(typeof onBanUnitChange==='function') onBanUnitChange(g);
      const price=parseFloat(it.unitPrice)||0, qty=parseFloat(it.qty)||0;
      const auto=Math.round(price*qty);
      const st=Math.round(parseFloat(it.subtotal)||0);
      /* 複檢 2026-08-13 #3-1：原本是 if(st && …)，手動小計填 0（整組招待／併入其他費用不另計）
         會因為 0 是 falsy 而沒被勾回，重新開啟這張單就自己變回「單價×杯數」，總計無聲變大。 */
      const hasSt=(it.subtotal!=null && String(it.subtotal).trim()!=='');
      const manual=hasSt && st!==auto;
      const isNewFmt=(it.lot==='g1'||it.lot==='g2');
      const rowName=isNewFmt?(it.name||''):(it.flavorList||it.name||'');
      addBanGroupRow(g, {name:rowName, qty:it.qty, price:it.unitPrice, manual, subval:(manual?st:'')});
      calcBan();   // 補算，更新這組小計顯示（onBanUnitChange 在建這一列之前就跑過，不會算到剛加的列）
    };
    items.forEach(it=>{
      if(it.itemType==='banquet_group'){
        restoreBanGroupItem(it);
      } else if(it.itemType==='banquet_free'){
        const free=String(it.noCharge||'').toUpperCase()==='Y';
        const disp=free?(parseFloat(it.deduction)||0):(parseFloat(it.subtotal)||0);
        const auto=Math.round((parseFloat(it.unitPrice)||0)*(parseFloat(it.qty)||0));
        /* 2026-09-01 複檢：原本是 `!!disp &&`，手動小計填 0（整包招待／併入其他費用不另計）
           會因為 0 是 falsy 而沒被勾回，重開這張單就自己變回「單價×數量」，總計無聲變大。
           跟 2026-08-13 #3-1 修過的 banquet_group 是同一種病，當時漏了這條分支。 */
        const _hasVal = free ? (it.deduction!=null && String(it.deduction).trim()!=='')
                             : (it.subtotal!=null && String(it.subtotal).trim()!=='');
        const manual=_hasVal && Math.round(disp)!==auto;
        addBanFreeRow({name:it.name, qty:it.qty, unit:it.unit, price:it.unitPrice,
          note:it.flavorList||'', free, manual, subval:(manual?Math.round(disp):'')});
      } else if(it.itemType==='banquet_addon'){
        addBanAddonRow({name:it.name,qty:it.qty,unit:it.unit,price:it.unitPrice});
      }
    });
    if(banFreeItems.length===0) addBanFreeRow();
    if(banAddonItems.length===0) addBanAddonRow();
    if(q.svcMode){
      set('svc-mode',q.svcMode); onSvcModeChange();
      // 還原調酒師服務費金額：優先用物件裡的原始輸入 → 其次 svcdetail 特殊列（後端主表沒存拆項）→ 最後才用合計金額回填
      const _sd=(q.items||[]).find(it=>it.itemType==='svcdetail');
      if(q.svcAmt1!=null || q.svcAmt2!=null || q.svcQty!=null){
        set('svc-amt1', q.svcAmt1||''); set('svc-amt2', q.svcAmt2||''); set('svc-qty', (q.svcQty!=null&&q.svcQty!=='')?q.svcQty:1);
      } else if(_sd){
        set('svc-amt1', _sd.unitPrice||''); set('svc-amt2', _sd.deduction||''); set('svc-qty', (_sd.qty!=null&&_sd.qty!=='')?_sd.qty:1);
      } else if(q.svcAmount){
        set('svc-amt1', q.svcAmount); set('svc-qty', 1);
      }
      calcBan();
    }
  }
  // payment
  // 舊單若存過已移除的 Tab5（酒款訂金＋其他費用，2026-08-05 併回 Tab0），一律回到 Tab0；
  // 付款文字仍由下方 LOADED_PAY_DETAIL 沿用存檔當下的版本，客戶看到的內容不會被改掉
  let pt=parseInt(q.paymentType)||0; if(pt<0||pt>4) pt=0;
  // 2026-09-24：「隔月指定日付款」已併進 Tab0（0%＋隔 N 月 N 號）；舊單的月數／日期由下方 restorePayFieldsFromText 從原文解回
  if(pt===2) pt=0;
  { const dd=document.getElementById('dep-dual'); if(dd) dd.checked=false; if(typeof dualPrefReset==='function') dualPrefReset(); }   // 2026-10-01：先取消，下面 restorePayFieldsFromText 看條款寫法再決定要不要勾回來
  setPay(pt);
  /* 2026-10-01：自訂條款存檔時會跳脫並把換行轉成 <br>，載入要轉回來，否則欄位裡看到 <br>、再存一次就印出 &lt;br&gt;（好野吧 20260812-01） */
  if(pt===3 && q.paymentDetail){ const e=document.getElementById('p3-txt'); if(e)e.value=(typeof payHtmlToPlain==='function')?payHtmlToPlain(q.paymentDetail):q.paymentDetail; }
  // 沿用存檔當下算好的付款文字，避免重載重算改掉客戶看到的條件（setPay 已把 LOADED_PAY_DETAIL 清為 null，這裡在其後設定）
  LOADED_PAY_DETAIL=(q.paymentDetail!=null&&q.paymentDetail!=='')?q.paymentDetail:null;
  /* 複檢 2026-08-06 #1：載入當下就把原單的比例/天數/備註從凍結文字解析回付款欄位。
     這樣付款面板顯示的就是原單設定（而不是預設 50%/15/7/30），之後不管從哪條路解除凍結
     （改金額、直接編輯付款欄位、點付款分頁），重算用的都是原單的值，不會被預設值蓋掉。 */
  if(LOADED_PAY_DETAIL!=null){ try{ restorePayFieldsFromText(LOADED_PAY_DETAIL); }catch(e){} }
  calc();
  FORM_DIRTY=false; // 剛載入的舊單視為已儲存狀態
}

/* ---- 開新（清空編輯狀態）---- */
function isFormDirty(){
  if(editingQuoteNo) return FORM_DIRTY;   // 載入舊單後沒改過任何欄位＝乾淨，切單不用再跳「未儲存」警告
  if(document.getElementById('f-cli').value.trim()) return true;
  if(document.getElementById('f-con').value.trim()) return true;
  if(extras.length>0) return true;
  const hasRowData = (ids, prefix) => ids.some(id=>{
    const row=document.getElementById(`${prefix}-${id}`);
    if(!row) return false;
    return Array.from(row.querySelectorAll('[data-f]')).some(i=>i.type!=='checkbox' && i.value && i.value.trim()!=='');
  });
  if(hasRowData(botItems,'r')) return true;
  if(hasRowData(banFreeItems,'bf')) return true;
  if(hasRowData(banAddonItems,'ba')) return true;
  if(hasRowData(banG1Items,'bg-g1')) return true;
  if(hasRowData(banG2Items,'bg-g2')) return true;
  if(document.getElementById('svc-mode').value) return true;
  if(document.getElementById('f-note').value.trim()) return true;
  return false;
}
function newQuote(){
  if(isFormDirty()){
    if(!confirm('目前表單尚有未儲存的資料，確定要清除並開立新報價單？')) return false;   // 回傳 false 讓呼叫端（如 cusNewQuote）知道使用者取消了
  }
  editingQuoteNo=null;
  resetAll(true);
  gotoPage('new');
  autoNextSerial();   // 依今天已用單號自動帶下一個流水號，避免同一天重複
  return true;
}
/* 依今天已存在的單號，把流水號帶到下一個未使用值（best-effort，失敗就維持預設 1） */
async function autoNextSerial(){
  if(!AUTH_TOKEN) return;
  try{
    const today=todayStr().replace(/-/g,'');
    /* 改用讀取快取（登入後預抓早就抓好了）：開新單不用再等一趟後端。
       複檢 2026-08-06 #10：自訂報價單也會占用同一組單號（後端 generateQuoteNo_ 兩張表都掃），
       這裡只掃標準單的話，同一天存過自訂單就會帶出已被占用的流水號。 */
    const [lst, cst]=await Promise.all([
      readCall(withLimit({ action:'getQuotes', token:AUTH_TOKEN, filters:{} })),
      readCall({ action:'listCustomQuotes', token:AUTH_TOKEN }).catch(()=>null)
    ]);
    if(!lst.ok || !Array.isArray(lst.quotes)) return;
    let mx=0;
    const bump=no=>{ const m=String(no||'').match(new RegExp('^'+today+'-(\\d+)$')); if(m){ const n=parseInt(m[1],10); if(n>mx) mx=n; } };
    lst.quotes.forEach(x=>bump(x.quoteNo));
    if(cst && cst.ok && Array.isArray(cst.quotes)) cst.quotes.forEach(x=>bump(x.quote_no));
    if(mx>0 && !editingQuoteNo){ const s=document.getElementById('f-ser'); if(s){ s.value=mx+1; upNo(); } }
  }catch(_){}
}

/* ---- 組合另存新檔預設檔名 ---- */
function sanitizeFilename(s){
  return String(s).replace(/[\\/:*?"<>|]/g,'-').trim();
}
function buildExportFilename(){
  const tagCli=document.getElementById('f-tag-cli')?.value.trim();
  const tagLot=document.getElementById('f-tag-lot')?.value.trim();
  const cli=document.getElementById('f-cli')?.value.trim();
  const parts=[];
  if(tagCli) parts.push(tagCli);
  else if(cli) parts.push(cli);
  if(tagLot) parts.push(tagLot);
  parts.push('報價單_凱文南坡萬實業社');
  parts.push(exportDateStr(document.getElementById('f-dt')?.value));
  return sanitizeFilename(parts.join('_'));
}

/* 2026-11-12 Molly：匯出檔名＝客戶[_Lot]_報價單_凱文南坡萬實業社_報價日期_vN
   N＝同一張單第幾次匯出，由後端 export_log 跨帳號共用編號；後端連不上時退回這台電腦自己的計數 */
function exportDateStr(v){
  const m=String(v||'').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(m) return m[1]+m[2]+m[3];
  const d=new Date(); const z=n=>String(n).padStart(2,'0');
  return d.getFullYear()+z(d.getMonth()+1)+z(d.getDate());
}
async function nextExportVer(key, base, meta){
  meta=meta||{};
  try{
    const r=await apiCall({action:'nextExportVer', token:AUTH_TOKEN, key, filename:base+'_{VER}', quote_no:meta.quote_no||'', client:meta.client||''});
    if(r && r.ok && Number(r.ver)>0) return 'v'+Number(r.ver);
  }catch(e){}
  let n=1;
  try{
    const lk='export_ver_'+key;
    n=(parseInt(localStorage.getItem(lk)||'0',10)||0)+1;
    localStorage.setItem(lk,String(n));
  }catch(e){}
  return 'v'+n;
}

/* ---- 標準模式：PDF 匯出（瀏覽器列印；每頁固定 A4，與預覽分頁完全一致）---- */
function exportPDF(){
  /* 2026-09-01 複檢 #9：這是最顯眼的金色按鈕，原本完全不檢查有沒有存檔。
     畫面上的單號是前端先猜的，真正的單號要按「儲存」才由後端發 → 沒存就寄給客戶的話，
     這張單在系統裡不存在（訂單追蹤／月報表／驗收單都查不到），而且**下一張新單會拿到同一個號碼**。
     旁邊不顯眼的「正式文件」本來就有擋，偏偏這顆沒有。 */
  if(currentPage==='new'){
    const _dirty=(typeof FORM_DIRTY!=='undefined' && FORM_DIRTY);
    if(!editingQuoteNo || _dirty){
      const _msg = !editingQuoteNo
        ? '這張報價單還沒儲存。\n\n畫面上的單號只是暫時的——沒存檔的話這張單不會進系統，下一張新單還會用到同一個號碼。\n\n按「確定」＝先儲存再匯出\n按「取消」＝先不匯出'
        : '這張單改過還沒儲存。\n\n按「確定」＝先儲存再匯出（存檔後的內容才是系統裡的版本）\n按「取消」＝先不匯出';
      if(!confirm(_msg)) return;
      if(typeof saveQuote==='function'){
        Promise.resolve(saveQuote()).then(()=>{
          if(editingQuoteNo && !(typeof FORM_DIRTY!=='undefined' && FORM_DIRTY)) exportPDF();
          else toast('存檔沒有成功，先不匯出。請確認錯誤訊息後再試一次','err');
        }).catch(e=>toast((e&&e.message)||'存檔失敗，先不匯出','err'));
        return;
      }
    }
  }
  const pages = buildStdPagesHtml();
  const w=window.open('','_blank');
  if(!w){ toast('瀏覽器擋住了新視窗，請允許本站彈出視窗後再匯出','err'); return; }
  try{ w.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>產生中…</title></head><body style="font-family:sans-serif;padding:40px;color:#555">PDF 產生中，請稍候…</body></html>'); }catch(e){}
  const base=buildExportFilename();
  const qno=editingQuoteNo || document.getElementById('f-no')?.value.trim() || '';
  const key='std|'+(qno || base);
  nextExportVer(key, base, {quote_no:qno, client:document.getElementById('f-cli')?.value.trim()||''}).then(ver=>{
  const fname=sanitizeFilename(base+'_'+ver);
  w.document.open();
  w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${fname}</title>
    <style>
      @page{size:A4;margin:10mm}
      html,body{margin:0;padding:0}
      .cpage{page-break-after:always}
      .cpage:last-child{page-break-after:auto}
      img{page-break-inside:avoid}
    </style>
    </head><body>${pages}</body></html>`);
  w.document.close();
  setTimeout(()=>{ w.print(); }, 500);
  });
}

