/**
 * ===================================================================
 * 凱文南坡萬實業社 - 報價單系統 GAS 後端
 * ===================================================================
 * Sheet ID: 16AzAcXu_rV8ZZoZJIlyC3HiZkvCcVAnaN1hd4fUTDJ0
 *
 * 部署方式：
 * 1. 先執行 setupDatabase() 一次，建立分頁結構
 * 2. 在 Script Properties 設定 PIN_CODE（部署 > 專案設定 > Script Properties）
 * 3. 部署為 Web App，執行身分：「我」，存取權限：「任何人」
 *
 * action 列表：
 * - login            驗證 PIN，回傳 token（2026-08-07 起：多帳號，回應多帶 role/name/uid）
 * - getUsers/saveUser 帳號管理（owner-only；saveUser 不接受 pin，密碼要 Molly 自己去 users 分頁填）
 * - createQuote      建立新報價單
 * - getQuotes        取得報價單列表（可篩選）
 * - getQuoteById     取得單張報價單完整資料
 * - updateQuote      更新報價單
 * - deleteQuote       刪除報價單（軟刪除，標記狀態）
 * - generateQuoteDocument  產生正式 PDF/Word 文件（Google Doc 動態建立，不靠範本檔）
 * ===================================================================
 */

const SHEET_ID = '16AzAcXu_rV8ZZoZJIlyC3HiZkvCcVAnaN1hd4fUTDJ0';
const SHEET_MAIN = '報價單主表';
const SHEET_ITEMS = '報價單品項';

// 報價單主表欄位（A=1 開始）
const MAIN_COLS = {
  quoteNo: 1,           // A 報價單號
  quoteType: 2,         // B 報價類型 (bottle/banquet)
  clientName: 3,        // C 客戶名稱
  contactName: 4,       // D 聯絡人
  clientTaxId: 5,        // E 客戶統編
  contactPhone: 6,       // F 聯絡電話
  clientAddress: 7,      // G 聯絡地址
  quoteDate: 8,           // H 報價日期
  expiryDate: 9,          // I 有效日期
  handler: 10,             // J 處理人員
  itemsSubtotal: 11,       // K 品項合計
  taxAmount: 12,            // L 稅額
  extrasTotal: 13,          // M 額外費用合計
  grandTotal: 14,           // N 總計
  priceMode: 15,            // O 價格模式 (inc/exc)
  taxRate: 16,              // P 稅率
  paymentType: 17,          // Q 付款條件類型
  paymentDetail: 18,        // R 付款條件詳情
  remark: 19,               // S 備註
  imageLinks: 20,           // T 圖片連結
  status: 21,               // U 狀態
  createdAt: 22,            // V 建立時間
  updatedAt: 23,            // W 最後修改時間
  pdfUrl: 24,               // X PDF連結
  docUrl: 25,               // Y Word連結
  venue: 26,                // Z 佈置地點
  entryTime: 27,            // AA 進場時間
  serviceTime: 28,          // AB 供酒時間
  exitTime: 29,             // AC 撤場時間
  svcMode: 30,              // AD 調酒師服務費模式
  svcAmount: 31,            // AE 調酒師服務費金額
  invoiceTitle: 32,         // AF 發票抬頭（正式公司名，選填；客戶名稱欄放品牌名）
  shipContact: 33,          // AG 出貨聯絡人（v2.4，選填；空＝與聯絡人/地址相同）
  shipPhone: 34,            // AH 出貨電話（v2.4，選填）
  shipAddress: 35,           // AI 出貨地址（v2.4，選填；有值才視為與發票地址不同）
  expectedShipDate: 36, // AJ expected ship date (v2.5)
  showShipDate: 37,      // AK show ship date Y/N (v2.5)
  createdBy: 38          // AL 建立者（v51 多人版：存登入者姓名；舊單為空）
};

const ITEM_COLS = {
  quoteNo: 1,      // A 報價單號
  itemType: 2,     // B 品項類型
  name: 3,         // C 品名
  lot: 4,          // D 批次
  volume: 5,       // E 容量ml
  unitPrice: 6,    // F 單價
  deduction: 7,    // G 標費扣除
  logoFee: 8,      // H LOGO印刷費
  qty: 9,          // I 數量
  unit: 10,         // J 單位
  subtotal: 11,     // K 小計
  flavorList: 12, // L 品名清單
  isOem: 13, // M OEM 標記
  isLabel: 14, // N 貼牌標記
  listPrice: 15, // O 原價（自有品牌）
  discount: 16, // P 折數（自有品牌）
  noCharge: 17 // Q 不計價/贈品
};

const MAIN_HEADERS = [
  '報價單號','報價類型','客戶名稱','聯絡人','客戶統編','聯絡電話','聯絡地址',
  '報價日期','有效日期','處理人員','品項合計','稅額','額外費用合計','總計',
  '價格模式','稅率','付款條件類型','付款條件詳情','備註','圖片連結','狀態',
  '建立時間','最後修改時間','PDF連結','Word連結',
  '佈置地點','進場時間','供酒時間','撤場時間','調酒師服務費模式','調酒師服務費金額',
  '發票抬頭','出貨聯絡人','出貨電話','出貨地址','預計出貨日','顯示出貨日','建立者'
];

const ITEM_HEADERS = [
  '報價單號','品項類型','品名','批次','容量ml','單價','標費扣除','LOGO印刷費',
  '數量','單位','小計','品名清單','OEM','貼牌','原價','折數','不計價'
];

// ===================================================================
// 多使用者帳號（2026-08-07 新增）：users 分頁存個人帳號，PIN_CODE（Script
// Properties）維持是老闆帳號，兩者並存。角色只有 'owner'（老闆，全權限）跟
// 'general'（一般使用者，見 OWNER_ONLY_ACTIONS_ 白名單）。
// ===================================================================
const SHEET_USERS = 'users';
const OWNER_DISPLAY_NAME = 'Molly';   // 老闆帳號（PIN_CODE 那組）在畫面上的名字
const USERS_HEADERS = ['user_id', 'name', 'pin', 'role', 'active', 'created_at', 'updated_at'];

// 這些 action 只有 role==='owner' 才能呼叫；其餘 action 只要有效登入（不分角色）即可。
// 對照 2026-08-07 跟 Molly 定案的權限表：一般使用者＝報價查詢/新增/修改報價單、
// 出貨驗收全套、訂單追蹤唯讀、寄售管理唯讀；不能刪除任何紀錄、不能改客戶主檔／
// 價目表、不能碰帳號與系統設定、看不到工作行事曆（未討論到，先預設不開放）。
var CONTRACT_ACTIONS_ = ['contractPrefill', 'listContracts', 'generateContract', 'setContractTemplate', 'contractRecipeSources', 'contractRecipeFetch'];
var CONTRACT_ALLOWED_UIDS_ = ['owner', 'Kevin'];   // 2026-09-17：合約模組白名單（users 分頁 user_id；Molly 的 PIN 帳號 uid 固定是 owner）
var OWNER_ONLY_ACTIONS_ = [
  'setupItemHeaders',
  'deleteQuote',
  'updateOrderStatus', 'saveInvoicePhotos', 'addShipment', 'updateShipment', 'deleteShipment',
  'addInvoice', 'updateInvoice', 'deleteInvoice',
  'listCalendarItems', 'saveCalendarItem', 'deleteCalendarItem', 'syncCalendarNow', 'calendarSelfCheck',
  'getChangeLog',
  'syncOwnbrandProducts', 'syncCustomerProducts', 'syncAllCustomerProducts',
  'saveConsignCustomer', 'saveConsignDiscount', 'deleteConsignDiscount',
  'addConsignMovement', 'addConsignMovements',
  'deleteVerification', 'deleteVerifyForm', 'deleteCustomQuote',
  'setupWeeklyBackup', 'runBackupNow', 'protectHeaders',
  'saveCustomer', 'deleteCustomer', 'seedCustomersFromQuotes',
  'getUsers', 'saveUser',
  'generateContract', 'setContractTemplate',   // 2026-09-15 合約產生（v6_contract.gs）
  // 2026-09-23 複檢：廠務連結的寫入動作（推單／同步／對照表／設定／手動連結／重算訂單追蹤／寄售同步）只有老闆帳號能按
  'factoryPushOrder', 'factorySync', 'saveFactoryMap', 'factorySetup', 'factorySetupTrigger', 'factoryLinkExisting', 'resyncOrderStatusFromQuotes', 'factoryConsignSync',
  'factoryImportOne', 'replaceQuote', 'syncFactoryMasters', 'factoryStage2Migrate', // 2026-12-10 階段 2 搬移（v5_factory.gs 末段）
  // 2026-12-09 階段 1b 從廠務主檔同步（v9_masters.gs）／2026-12-01 報價系統複檢：廠務提醒清單「建立報價單」、取代舊單（v5_factory.gs）
];

// ===================================================================
// 初始化：建立分頁結構（手動執行一次）
// ===================================================================
/**
 * ⚠⚠ 破壞性：這支會把「報價單主表」與「報價單品項」整個清空重建。
 * 2026-07-25 有人在編輯器誤按執行、清掉了全部報價單（靠試算表版本記錄還原）。
 * 從此加上防呆鎖：要跑之前必須先到 專案設定 ▸ Script Properties
 * 新增 ALLOW_SETUP_DATABASE = YES，跑完請把它刪掉。
 */
function setupDatabase() {
  const guard = PropertiesService.getScriptProperties().getProperty('ALLOW_SETUP_DATABASE');
  if (String(guard) !== 'YES') {
    throw new Error('setupDatabase 已上鎖：這支會清空「報價單主表」與「報價單品項」。若真的要重建，請先在 Script Properties 設定 ALLOW_SETUP_DATABASE 為 YES。');
  }
  const ss = ssApp_();

  // 建立或取得「報價單主表」
  let mainSheet = ss.getSheetByName(SHEET_MAIN);
  if (!mainSheet) {
    mainSheet = ss.insertSheet(SHEET_MAIN);
  }
  mainSheet.clear();
  mainSheet.getRange(1, 1, 1, MAIN_HEADERS.length).setValues([MAIN_HEADERS]);
  mainSheet.getRange(1, 1, 1, MAIN_HEADERS.length)
    .setFontWeight('bold')
    .setBackground('#1B4D2E')
    .setFontColor('#FFFFFF');
  mainSheet.setFrozenRows(1);
  mainSheet.setFrozenColumns(1);

  // 建立或取得「報價單品項」
  let itemSheet = ss.getSheetByName(SHEET_ITEMS);
  if (!itemSheet) {
    itemSheet = ss.insertSheet(SHEET_ITEMS);
  }
  itemSheet.clear();
  itemSheet.getRange(1, 1, 1, ITEM_HEADERS.length).setValues([ITEM_HEADERS]);
  itemSheet.getRange(1, 1, 1, ITEM_HEADERS.length)
    .setFontWeight('bold')
    .setBackground('#1B4D2E')
    .setFontColor('#FFFFFF');
  itemSheet.setFrozenRows(1);
  itemSheet.setFrozenColumns(1);

  // 刪除預設的「工作表1」（如果存在且是空的）
  const defaultSheet = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 2) {
    ss.deleteSheet(defaultSheet);
  }

  return 'Database setup complete. Sheets: ' + ss.getSheets().map(s => s.getName()).join(', ');
}

// ===================================================================
// PIN 驗證（簡單 token 機制，給內部單人使用）
// ===================================================================
function tpeNow_() {
  return Utilities.formatDate(new Date(), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss'+08:00'");
}


// === #16 動態欄位對應：依線上標題列重寫 MAIN_COLS/ITEM_COLS，容忍搬欄/插欄 ===
var _COLS_RESOLVED_ = false;
function effW_(sh, headers) {
  var w = 0;
  try { w = sh.getLastColumn(); } catch (e) { w = 0; }
  return Math.max(headers.length, w || 0);
}
function resolveOneColMap_(sh, headers, colsObj) {
  if (!sh) return;
  var w = sh.getLastColumn();
  if (w < 1) return;
  var live = sh.getRange(1, 1, 1, w).getValues()[0];
  for (var i = 0; i < live.length; i++) live[i] = String(live[i]).trim();
  Object.keys(colsObj).forEach(function (key) {
    var canon = colsObj[key];
    var text = headers[canon - 1];
    if (text == null) return;
    var idx = live.indexOf(String(text).trim());
    if (idx !== -1) colsObj[key] = idx + 1;
  });
}
function resolveColMaps_() {
  if (_COLS_RESOLVED_) return;
  try {
    var ss = ssApp_();
    resolveOneColMap_(ss.getSheetByName(SHEET_MAIN), MAIN_HEADERS, MAIN_COLS);
    resolveOneColMap_(ss.getSheetByName(SHEET_ITEMS), ITEM_HEADERS, ITEM_COLS);
    _COLS_RESOLVED_ = true;
  } catch (e) {}
}

function getUsersSheet_() {
  return v2Sheet_(SHEET_USERS, USERS_HEADERS);
}

// 老闆帳號＝Script Properties 的 PIN_CODE（沿用舊機制，不動 Molly 現有登入方式）。
// 一般使用者＝users 分頁裡 active!=='N' 的列，逐列比對 pin。回傳 {uid,name,role} 或 null。
function identifyUserByPin_(pin, name) {
  const props = PropertiesService.getScriptProperties();
  const ownerPin = props.getProperty('PIN_CODE');
  if (!ownerPin) {
    throw new Error('系統尚未設定 PIN_CODE，請在 Script Properties 中設定');
  }
  // 有指定 name 時＝登入頁選了使用者：只比對那個人，兩個人密碼相同也不會認錯人
  if (String(pin) === String(ownerPin) && (!name || String(name) === OWNER_DISPLAY_NAME)) {
    return { uid: 'owner', name: OWNER_DISPLAY_NAME, role: 'owner' };
  }
  try {
    const sh = getUsersSheet_();
    const lastRow = sh.getLastRow();
    if (lastRow > 1) {
      const idxPin = USERS_HEADERS.indexOf('pin');
      const idxActive = USERS_HEADERS.indexOf('active');
      const idxUid = USERS_HEADERS.indexOf('user_id');
      const idxName = USERS_HEADERS.indexOf('name');
      const idxRole = USERS_HEADERS.indexOf('role');
      const rows = sh.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const rPin = r[idxPin];
        if (rPin === '' || rPin === null || rPin === undefined) continue; // 密碼欄空白＝尚未設定，不可用來登入
        if (String(r[idxActive]) === 'N') continue;
        if (name && String(r[idxName]) !== String(name)) continue;   // v51：選了使用者就只比對那一列
        if (String(rPin) === String(pin)) {
          return { uid: r[idxUid], name: r[idxName], role: r[idxRole] || 'general' };
        }
      }
    }
  } catch (e) { /* users 分頁還沒建立時視同查無此人 */ }
  return null;
}

/* v51：登入頁的使用者下拉清單。**刻意不需要 token**（登入前就要用），
   所以只回「名字」——不回 user_id、不回角色、絕不回密碼。
   只列出已設好密碼且未停用的人；老闆固定排第一個。 */
function handleGetLoginUsers_() {
  var names = [OWNER_DISPLAY_NAME];
  try {
    var sh = getUsersSheet_();
    var lastRow = sh.getLastRow();
    if (lastRow > 1) {
      var idxName = USERS_HEADERS.indexOf('name');
      var idxPin = USERS_HEADERS.indexOf('pin');
      var idxActive = USERS_HEADERS.indexOf('active');
      var rows = sh.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var pin = r[idxPin];
        if (pin === '' || pin === null || pin === undefined) continue;  // 沒設密碼的不列
        if (String(r[idxActive]) === 'N') continue;
        var nm = String(r[idxName] || '').trim();
        if (nm && names.indexOf(nm) < 0) names.push(nm);
      }
    }
  } catch (e) { /* users 分頁還沒建立時只回老闆 */ }
  return { ok: true, users: names };
}

// ===== 帳號管理（owner-only，見 OWNER_ONLY_ACTIONS_）=====
// ⚠ 刻意不接受/不會寫入 pin 欄位：新使用者的密碼一律由 Molly 自己到 Google Sheet
// 的 users 分頁手動輸入，程式碼不經手密碼值。
function handleGetUsers_(params) {
  const sh = getUsersSheet_();
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return { ok: true, users: [] };
  const idxUid = USERS_HEADERS.indexOf('user_id');
  const idxName = USERS_HEADERS.indexOf('name');
  const idxPin = USERS_HEADERS.indexOf('pin');
  const idxRole = USERS_HEADERS.indexOf('role');
  const idxActive = USERS_HEADERS.indexOf('active');
  const idxCreated = USERS_HEADERS.indexOf('created_at');
  const rows = sh.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
  const users = rows
    .filter(function (r) { return String(r[idxUid]) !== ''; })
    .map(function (r) {
      const pinVal = r[idxPin];
      return {
        user_id: r[idxUid],
        name: r[idxName],
        role: r[idxRole] || 'general',
        active: r[idxActive] || 'Y',
        pin_set: !(pinVal === '' || pinVal === null || pinVal === undefined),
        created_at: r[idxCreated]
      };
    });
  return { ok: true, users: users };
}

function handleSaveUser_(params) {
  const u = params.user || {};
  if (!u.user_id && !u.name) throw new Error('姓名必填');
  const role = (u.role === 'owner') ? 'general' : (u.role || 'general'); // owner 只能是 PIN_CODE 那組，這支 API 不能造第二個 owner
  const sh = getUsersSheet_();
  const idxUid = USERS_HEADERS.indexOf('user_id');
  const idxName = USERS_HEADERS.indexOf('name');
  const idxRole = USERS_HEADERS.indexOf('role');
  const idxActive = USERS_HEADERS.indexOf('active');
  const idxCreated = USERS_HEADERS.indexOf('created_at');
  const idxUpdated = USERS_HEADERS.indexOf('updated_at');
  const now = tpeNow_();
  let rowIdx = -1;
  if (u.user_id) {
    const lastRow = sh.getLastRow();
    if (lastRow > 1) {
      const ids = sh.getRange(2, idxUid + 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === String(u.user_id)) { rowIdx = i + 2; break; }
      }
    }
    if (rowIdx === -1) throw new Error('找不到這個 user_id：' + u.user_id);
  }
  if (rowIdx === -1) {
    const uid = 'U-' + Utilities.getUuid().slice(0, 8);
    const row = new Array(USERS_HEADERS.length).fill('');
    row[idxUid] = uid;
    row[idxName] = u.name;
    row[idxRole] = role;
    row[idxActive] = 'Y';
    row[idxCreated] = now;
    row[idxUpdated] = now;
    sh.appendRow(row);
    return { ok: true, user_id: uid, created: true };
  }
  if (u.name !== undefined) sh.getRange(rowIdx, idxName + 1).setValue(u.name);
  if (u.role !== undefined) sh.getRange(rowIdx, idxRole + 1).setValue(role);
  if (u.active !== undefined) sh.getRange(rowIdx, idxActive + 1).setValue(u.active);
  sh.getRange(rowIdx, idxUpdated + 1).setValue(now);
  return { ok: true, user_id: u.user_id, created: false };
}

// 2026-08-31：Molly 要求「這台電腦登入後除非登出，不必再打密碼」——把通行證效期從 8 小時
// 拉長到 90 天，並在 validateToken_ 裡做滑動延長（只要還在用就一直往後推，不會因為單純
// 時間到而被登出）。前端 REMEMBER_TTL_MS 要對齊這個值。
const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
// 效期拉長後 Script Properties 會累積比較多還沒過期的 token（整個屬性儲存區有數量上限，
// 塞爆會連 PIN_CODE／VERIFY_QR_SALT 一起出問題），所以再加一道保險上限。
const TOKEN_MAX_KEEP = 200;

function generateToken_(user) {
  const token = Utilities.getUuid();
  const props = PropertiesService.getScriptProperties();
  const expiry = new Date().getTime() + TOKEN_TTL_MS;
  try { sweepExpiredTokens_(props); } catch (e) {}
  const u = user || { uid: 'owner', name: 'Molly', role: 'owner' };
  props.setProperty('TOKEN_' + token, JSON.stringify({
    exp: expiry, uid: u.uid, role: u.role, name: u.name
  }));
  return token;
}

function sweepExpiredTokens_(props) {
  props = props || PropertiesService.getScriptProperties();
  const nowMs = new Date().getTime();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('TOKEN_') === 0) {
      var exp = 0;
      try {
        var d = JSON.parse(all[k]);
        exp = (d && typeof d === 'object') ? d.exp : parseInt(all[k], 10);
      } catch (e) { exp = parseInt(all[k], 10); }
      if (!exp || nowMs > exp) props.deleteProperty(k);
    }
  });
  /* 2026-08-31：掃完過期的之後再加一道數量上限——超過 TOKEN_MAX_KEEP 筆就從「最快到期」
     的開始刪。有在用的裝置因為每次驗證都會滑動延長、到期時間最遠，實務上不會被刪到。
     整段包 try/catch：這支是在登入路徑上被呼叫的，絕對不能因為清理失敗就讓人登不進來。 */
  try {
    var left = [];
    var all2 = props.getProperties();
    Object.keys(all2).forEach(function (k) {
      if (k.indexOf('TOKEN_') !== 0) return;
      var e2 = 0;
      try {
        var d2 = JSON.parse(all2[k]);
        e2 = (d2 && typeof d2 === 'object') ? d2.exp : parseInt(all2[k], 10);
      } catch (e) { e2 = parseInt(all2[k], 10); }
      left.push({ k: k, exp: e2 || 0 });
    });
    if (left.length > TOKEN_MAX_KEEP) {
      left.sort(function (a, b) { return a.exp - b.exp; });
      left.slice(0, left.length - TOKEN_MAX_KEEP).forEach(function (x) { props.deleteProperty(x.k); });
    }
  } catch (e) {}
}

// 回傳 {uid,name,role} 或 null（舊格式 token／過期／查無皆回 null）
function validateToken_(token) {
  if (!token) return null;
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('TOKEN_' + token);
  if (!raw) return null;
  var data;
  try { data = JSON.parse(raw); } catch (e) { data = null; }
  if (!data || typeof data !== 'object' || !data.exp) {
    // 舊格式 token（純過期時間字串，2026-08-07 前簽發）：一律當無效，逼重新登入一次即可拿到角色資訊
    props.deleteProperty('TOKEN_' + token);
    return null;
  }
  const nowMs = new Date().getTime();
  if (nowMs > data.exp) {
    props.deleteProperty('TOKEN_' + token);
    return null;
  }
  /* 複檢 2026-08-13 #2-6：原本只看 token 的到期時間，不回查 users 分頁的 active。
     把帳號停用（active=N）只擋得住「下一次登入」，已經發出去的通行證還能再用最多 8 小時，
     完全沒有「立刻踢人」的手段。這裡加上回查：停用的帳號一律當作 token 失效並刪掉。 */
  if (data.uid && String(data.uid) !== 'owner') {
    try {
      var _u = findUserByUid_(data.uid);
      if (_u && String(_u.active || 'Y').toUpperCase() === 'N') {
        props.deleteProperty('TOKEN_' + token);
        return null;
      }
    } catch (e) { /* users 分頁讀不到就不擋，避免整套系統登不進去 */ }
  }
  // 2026-08-31：滑動延長——剩不到一半效期（TOKEN_TTL_MS/2）時就往後推 TOKEN_TTL_MS，
  // 這樣「記住我」的裝置只要持續有在用，就不會單純因為時間到而被登出（真的擱置很久沒用才會過期）。
  if (data.exp - nowMs < TOKEN_TTL_MS / 2) {
    data.exp = nowMs + TOKEN_TTL_MS;
    try { props.setProperty('TOKEN_' + token, JSON.stringify(data)); } catch (e) {}
  }
  return { uid: data.uid, name: data.name, role: data.role };
}

// ===================================================================
// 報價單號產生：YYYYMMDD-NN
// ===================================================================
function generateQuoteNo_(dateStr) {
  const ss = ssApp_();
  const sheet = ss.getSheetByName(SHEET_MAIN);
  const datePart = dateStr.replace(/-/g, ''); // 2026-06-17 -> 20260617

  const lastRow = sheet.getLastRow();
  let maxSerial = 0;
  if (lastRow > 1) {
    const quoteNos = sheet.getRange(2, MAIN_COLS.quoteNo, lastRow - 1, 1).getValues();
    quoteNos.forEach(row => {
      const qn = row[0];
      if (qn && String(qn).startsWith(datePart + '-')) {
        const serial = parseInt(String(qn).split('-')[1], 10);
        if (serial > maxSerial) maxSerial = serial;
      }
    });
  }
  // 自訂單（custom_quotes）也用同一種單號格式，且 generateV2QuoteNo_ 會掃「主表＋自訂單」兩邊；
  // 這裡原本只掃主表，同一天「先存自訂單、再存標準單」會發出重複單號（order_status／驗收／PDF 歷史都以單號為鍵，會互相污染）。
  // 補掃自訂單表，兩邊發號從此對稱。
  try {
    if (typeof SHEET_CUSTOM_QUOTES !== 'undefined') {
      const csh = ss.getSheetByName(SHEET_CUSTOM_QUOTES);
      if (csh && csh.getLastRow() > 1) {
        const cNos = csh.getRange(2, 1, csh.getLastRow() - 1, 1).getValues();
        cNos.forEach(row => {
          const qn = String(row[0] || '');
          if (qn.indexOf(datePart + '-') === 0) {
            const serial = parseInt(qn.split('-')[1], 10);
            if (serial > maxSerial) maxSerial = serial;
          }
        });
      }
    }
  } catch (e) { /* 自訂單表不存在時照舊只看主表 */ }
  const nextSerial = String(maxSerial + 1).padStart(2, '0');
  return datePart + '-' + nextSerial;
}

// ===================================================================
// 主要 entry points
// ===================================================================
/* ---- v39：同一次請求內共用同一個試算表連線 ----------------------
   實測 getTodayDigest 要 7 秒，主因不是資料多，而是一次請求裡
   SpreadsheetApp.openById() 被呼叫了六七次，每次都是一趟對 Google 的連線。
   這個物件只是「把手」，getValues() 每次還是即時去讀，所以共用不會拿到舊資料。
   每次 doGet/doPost 進來時重設，跨請求不會沿用。
   ------------------------------------------------------------------ */
var SS_CACHE_ = null;
function ssApp_() {
  if (!SS_CACHE_) SS_CACHE_ = SpreadsheetApp.openById(SHEET_ID);
  return SS_CACHE_;
}
function ssCacheReset_() {
  SS_CACHE_ = null;
  CURRENT_USER_ = null;
  try { V2_HDR_OK_ = {}; } catch (e) {}
}

function doGet(e) {
  ssCacheReset_();
  resolveColMaps_();
  if (e && e.parameter && e.parameter.page === 'verify') {
    return renderVerifyPage_(e.parameter);
  }
  return handleRequest_(e);
}

function doPost(e) {
  ssCacheReset_();
  return handleRequest_(e);
}

function handleRequest_(e) {
  resolveColMaps_();
  let params;
  try {
    if (e.postData && e.postData.contents) {
      params = JSON.parse(e.postData.contents);
    } else {
      params = e.parameter;
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Invalid request body: ' + err.message });
  }

  const action = params.action;

  try {
    if (OWNER_ONLY_ACTIONS_.indexOf(action) !== -1) {
      requireAuth_(params);
      if (!CURRENT_USER_ || CURRENT_USER_.role !== 'owner') {
        // ⚠ 開頭一定要是 FORBIDDEN 不能是 UNAUTHORIZED：前端 apiCall 看到 UNAUTHORIZED 會判定
        // 「登入過期」→ 清空 token 踢回登入頁。一般使用者只要點到被擋的按鈕就會被登出。
        // FORBIDDEN 會照一般錯誤顯示，使用者看到的是提示訊息、登入狀態不受影響。
        throw new Error('FORBIDDEN: 這個功能只有老闆帳號能操作');
      }
    }
    // 2026-09-17 Molly 定案：合約模組（含附件二配方來源）只開放 Molly（PIN 老闆帳號 uid=owner）與 Kevin 兩個帳號，
    // 不看 role——避免日後有人被設成 owner 就看得到全部客戶配方。前端 apiCall 看到 FORBIDDEN 只提示、不登出。
    if (CONTRACT_ACTIONS_.indexOf(action) !== -1) {
      requireAuth_(params);
      if (!CURRENT_USER_ || CONTRACT_ALLOWED_UIDS_.indexOf(String(CURRENT_USER_.uid)) === -1) {
        throw new Error('FORBIDDEN: 合約功能只開放 Molly 與 Kevin 帳號');
      }
    }
    // 2026-12-10 Molly：搬移完成後以廠務為主，報價系統只查舊紀錄 → 已連到廠務訂單的單，訂單追蹤／出貨／發票不能再在這裡改（v5_factory.gs qsOrdLockCheck_）
    var _qsLock = (typeof qsOrdLockCheck_ === 'function') ? qsOrdLockCheck_(action, params) : '';
    if (_qsLock) return jsonResponse_({ ok: false, locked: true, error: _qsLock });
    switch (action) {
      case 'verifyHeaders':
        return jsonResponse_(verifyHeadersReport_());
      case 'batch':
        return jsonResponse_(handleBatch_(params));
      case 'setupItemHeaders':
        return jsonResponse_({ ok: true, result: setupItemPricingColumns() });
      case 'login':
        return jsonResponse_(handleLogin_(params));
      case 'getLoginUsers':
        return jsonResponse_(handleGetLoginUsers_());
      // ===== v5 廠務／酒譜 APP 連結（v5_factory.gs，2026-09-09）=====
      case 'factoryPing':
        requireAuth_(params);
        return jsonResponse_(handleFactoryPing_());
      case 'factoryStage2Migrate':   // 2026-12-10 階段 2：訂單追蹤併入廠務（不帶 apply＝只試算）
        requireAuth_(params);
        return jsonResponse_(handleFactoryStage2Migrate_(params));
      case 'factoryPushOrder':
        requireAuth_(params);
        return jsonResponse_(handleFactoryPushOrder_(params));
      case 'factoryConsignSync':
        requireAuth_(params);
        return jsonResponse_(handleFactoryConsignSync_(params));
      case 'getFactoryConsignDealers':
        requireAuth_(params);
        return jsonResponse_(handleGetFactoryConsignDealers_());
      case 'getFactoryConsignPending':   // 2026-11-26 寄售頁「廠務待出貨」：廠務還沒出貨的寄售鋪貨單（唯讀）
        requireAuth_(params);
        return jsonResponse_(handleGetFactoryConsignPending_(params));
      case 'factorySync':
        requireAuth_(params);
        return jsonResponse_(handleFactorySync_(params));
      case 'getFactoryLinks':
        requireAuth_(params);
        return jsonResponse_(handleGetFactoryLinks_(params));
      case 'getFactoryMap':
        requireAuth_(params);
        return jsonResponse_(handleGetFactoryMap_());
      case 'saveFactoryMap':
        requireAuth_(params);
        return jsonResponse_(handleSaveFactoryMap_(params));
      case 'factorySetup':
        requireAuth_(params);
        return jsonResponse_(handleFactorySetup_(params));
      case 'factorySetupTrigger':
        requireAuth_(params);
        return jsonResponse_(handleFactorySetupTrigger_());
      case 'factoryUnlinkedOrders':
        requireAuth_(params);
        return jsonResponse_(handleFactoryUnlinkedOrders_(params));
      case 'factoryLinkExisting':
        requireAuth_(params);
        return jsonResponse_(handleFactoryLinkExisting_(params));
      case 'factoryImportOne': // 2026-12-01 廠務提醒清單「建立報價單」（v5_factory.gs）
        requireAuth_(params);
        return jsonResponse_(handleFactoryImportOne_(params));
      case 'replaceQuote': // 2026-12-01 取代舊單（v5_factory.gs）
        requireAuth_(params);
        return jsonResponse_(handleReplaceQuote_(params));
      case 'resyncOrderStatusFromQuotes':
        requireAuth_(params);
        return jsonResponse_(handleResyncOrderStatusFromQuotes_(params));
      case 'createQuote': {
        requireAuth_(params);
        const rCreate = handleCreateQuote_(params);
        if (rCreate && rCreate.ok) {
          logChange_('createQuote', rCreate.quoteNo, params.quote || {});
          /* 2026-08-28 v68：純報價單（status='純報價'）只是報價、還不是訂單——不建出貨行事曆、不 seed 出貨日 */
          if ((params.quote||{}).status !== '純報價') {
            try { upsertShipCalendar_(rCreate.quoteNo, (params.quote||{}).clientName, (params.quote||{}).expectedShipDate); } catch (e) {}
            try { seedOrderShipDate_(rCreate.quoteNo, (params.quote||{}).expectedShipDate); } catch (e) {}
          }
        }
        return jsonResponse_(rCreate);
      }
      case 'getQuotes':
        requireAuth_(params);
        return jsonResponse_(handleGetQuotes_(params));
      case 'getQuoteById':
        requireAuth_(params);
        return jsonResponse_(handleGetQuoteById_(params));
      case 'updateQuote': {
        requireAuth_(params);
        /* 複檢 2026-08-13 #2-3：change_log 原本只記「改成什麼」（新值），沒記「改之前是什麼」。
           一般使用者不能刪單，但 updateQuote 對他們是開放的——把品項全刪、金額改成 0，
           單子看起來還在、內容卻空了，而且完全救不回來。這裡先拍一張精簡的舊值快照。
           （只留品名/容量/數量/單價/小計，不含圖片，避免 change_log 的儲存格爆掉） */
        var _snapBefore = null;
        try {
          var _q0 = getQuoteWithItems_(params.quoteNo);
          if (_q0) _snapBefore = {
            clientName: _q0.clientName, grandTotal: _q0.grandTotal, quoteType: _q0.quoteType,
            items: (_q0.items || []).map(function (it) {
              return { n: it.name, v: it.volume, q: it.qty, p: it.unitPrice, s: it.subtotal };
            })
          };
        } catch (e) { _snapBefore = null; }
        const rUpdate = handleUpdateQuote_(params);
        if (rUpdate && rUpdate.ok) {
          try { logChange_('updateQuoteBefore', params.quoteNo, _snapBefore || {}); } catch (e) {}
          logChange_('updateQuote', params.quoteNo, params.quote || {});
          /* 2026-08-28 v68：純報價單不同步行事曆/出貨日（取消勾選、存回草稿後恢復照舊） */
          if ((params.quote||{}).status !== '純報價') {
            try { if (params.quote && params.quote.expectedShipDate !== undefined) upsertShipCalendar_(params.quoteNo, params.quote.clientName, params.quote.expectedShipDate); } catch (e) {}
            try { if (params.quote && params.quote.expectedShipDate) syncOrderShipDateOnQuoteEdit_(params.quoteNo, params.quote.expectedShipDate); } catch (e) {}
            // 2026-09-09 Molly：報價單改了 → 訂單追蹤的總額／訂金／尾款跟著更新（v5_factory.gs）
            try { syncOrderStatusFromQuote_(params.quoteNo); } catch (e) {}
          }
        }
        return jsonResponse_(rUpdate);
      }
      case 'deleteQuote': {
        requireAuth_(params);
        const snapDelete = getQuoteWithItems_(params.quoteNo);
        const rDelete = handleDeleteQuote_(params);
        if (rDelete && rDelete.ok) {
          logChange_('deleteQuote', params.quoteNo, snapDelete || {});
          try { upsertShipCalendar_(params.quoteNo, '', ''); } catch (e) {}
        }
        return jsonResponse_(rDelete);
      }
      case 'generateQuoteDocument': {
        requireAuth_(params);
        const rGen = handleGenerateQuoteDocument_(params);
        if (rGen && rGen.ok) logChange_('generateQuoteDocument', params.quoteNo, { pdfUrl: rGen.pdfUrl, docUrl: rGen.docUrl });
        return jsonResponse_(rGen);
      }
      // ===== v2 新增 action（實作在 v2_extensions.gs；寫入類的 change_log 在各 handler 內）=====
      case 'getCompanyData':
        requireAuth_(params);
        return jsonResponse_(handleGetCompanyData_(params));
      case 'getOrderStatusList':
        requireAuth_(params);
        return jsonResponse_(handleGetOrderStatusList_(params));
      case 'updateOrderStatus':
        requireAuth_(params);
        return jsonResponse_(handleUpdateOrderStatus_(params));
      case 'listQuotePdfs':
        requireAuth_(params);
        return jsonResponse_(handleListQuotePdfs_(params));
      case 'saveInvoicePhotos':
        requireAuth_(params);
        return jsonResponse_(handleSaveInvoicePhotos_(params));
      case 'addShipment':
        requireAuth_(params);
        return jsonResponse_(handleAddShipment_(params));
      case 'listShipments':
        requireAuth_(params);
        return jsonResponse_(handleListShipments_(params));
      case 'updateShipment':
        requireAuth_(params);
        return jsonResponse_(handleUpdateShipment_(params));
      case 'addInvoice':
        requireAuth_(params);
        return jsonResponse_(handleAddInvoice_(params));
      case 'listInvoices':
        requireAuth_(params);
        return jsonResponse_(handleListInvoices_(params));
      case 'updateInvoice':
        requireAuth_(params);
        return jsonResponse_(handleUpdateInvoice_(params));
      case 'deleteInvoice':
        requireAuth_(params);
        return jsonResponse_(handleDeleteInvoice_(params));
      case 'saveCustomQuote':
        requireAuth_(params);
        return jsonResponse_(handleSaveCustomQuote_(params));
      case 'listCustomQuotes':
        requireAuth_(params);
        return jsonResponse_(handleListCustomQuotes_(params));
      case 'listCalendarItems':
        requireAuth_(params);
        return jsonResponse_(handleListCalendarItems_(params));
      case 'saveCalendarItem':
        requireAuth_(params);
        return jsonResponse_(handleSaveCalendarItem_(params));
      case 'deleteCalendarItem':
        requireAuth_(params);
        return jsonResponse_(handleDeleteCalendarItem_(params));
      case 'getChangeLog':
        requireAuth_(params);
        return jsonResponse_(handleGetChangeLog_(params));
      case 'syncCalendarNow':
        requireAuth_(params);
        return jsonResponse_(handleSyncCalendarNow_(params));
      // 2026-08-13 複檢建議 #1：自我檢查（唯讀，不會動任何資料）
      case 'calendarSelfCheck':
        requireAuth_(params);
        return jsonResponse_(handleCalendarSelfCheck_(params));
      // 2026-08-13 複檢 #2-1：驗收單 QR 的存取驗證碼（前端產驗收單時取用）
      case 'getVerifyKey':
        requireAuth_(params);
        return jsonResponse_(handleGetVerifyKey_(params));
      // ===== v3.0 新增 action（實作在 v3_ownbrand.gs；寫入類的 change_log 在各 handler 內）=====
      case 'getOwnbrandProducts':
        requireAuth_(params);
        return jsonResponse_(handleGetOwnbrandProducts_(params));
      case 'getOwnbrandTiers':
        requireAuth_(params);
        return jsonResponse_(handleGetOwnbrandTiers_(params));
      case 'nextExportVer':
        requireAuth_(params);
        return jsonResponse_(handleNextExportVer_(params));
      // 2026-12-09 階段 1b：公版酒／客戶酒譜不再從試算表同步，改成從廠務主檔重讀一次
      case 'syncOwnbrandProducts':
      case 'syncCustomerProducts':
      case 'syncAllCustomerProducts':
        requireAuth_(params);
        return jsonResponse_(handleSyncFactoryMasters_({ force: true }));
      case 'getConsignCustomers':
        requireAuth_(params);
        return jsonResponse_(handleGetConsignCustomers_(params));
      case 'saveConsignCustomer':
        requireAuth_(params);
        return jsonResponse_(handleSaveConsignCustomerQs_(params));   // 2026-12-09 階段 1b：折扣等以廠務為準
      case 'saveConsignDiscount':
        requireAuth_(params);
        return jsonResponse_(handleSaveConsignDiscount_(params));
      case 'deleteConsignDiscount':
        requireAuth_(params);
        return jsonResponse_(handleDeleteConsignDiscount_(params));
      case 'addConsignMovement':
        requireAuth_(params);
        return jsonResponse_(handleAddConsignMovement_(params));
      case 'addConsignMovements':
        requireAuth_(params);
        return jsonResponse_(handleAddConsignMovements_(params));
      case 'getConsignInventory':
        requireAuth_(params);
        return jsonResponse_(handleGetConsignInventory_(params));
      case 'getConsignLedger':
        requireAuth_(params);
        return jsonResponse_(handleGetConsignLedger_(params));
      case 'getConsignMonthly':
        requireAuth_(params);
        return jsonResponse_(handleGetConsignMonthly_(params));

      // ===== v4 客戶寄倉（實作在 v4_storage.gs）=====
      case 'getStorageData':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('stList', params));   // 2026-12-11 階段 3 第 3 步：寄倉帳讀廠務（原 handleGetStorageData_ 留著不用）
      case 'addStorageMove':
        requireAuth_(params);
        return jsonResponse_(handleAddStorageMove_(params));
      case 'deleteStorageMove':
        requireAuth_(params);
        return jsonResponse_(handleDeleteStorageMove_(params));
      case 'addStorageMoves':
        requireAuth_(params);
        return jsonResponse_(handleAddStorageMoves_(params));
      case 'submitVerification':
        return jsonResponse_(handleSubmitVerification_(params));
      case 'getVerifications':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('getVerifications', params));   // v121 改讀寫廠務（原 handleGetVerifications_ 留著不用）
      case 'updateVerificationStatus':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('updateVerificationStatus', params));   // v121 改讀寫廠務（原 handleUpdateVerificationStatus_ 留著不用）
      case 'addVerification':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('addVerification', params));   // v121 改讀寫廠務（原 handleAddVerification_ 留著不用）

      case 'saveVerifyForm':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('saveVerifyForm', params));   // v121 改讀寫廠務（原 handleSaveVerifyForm_ 留著不用）
      case 'replaceVerifyForm': // 2026-12-01 驗收單取代：存新、刪舊一次做完（v5_factory.gs）
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('replaceVerifyForm', params));   // v121 改讀寫廠務（原 handleReplaceVerifyForm_ 留著不用）
      case 'listVerifyForms':
        requireAuth_(params);
        return jsonResponse_(verifyFxForward_('listVerifyForms', params));   // v121 改讀寫廠務（原 handleListVerifyForms_ 留著不用）
      case 'setupWeeklyBackup':
        requireAuth_(params);
        return jsonResponse_(handleSetupWeeklyBackup_(params));
      case 'runBackupNow':
        requireAuth_(params);
        return jsonResponse_(handleRunBackupNow_(params));
      case 'protectHeaders':
        requireAuth_(params);
        return jsonResponse_(handleProtectHeaders_(params));
      case 'deleteCustomQuote':
        requireAuth_(params);
        return jsonResponse_(handleDeleteCustomQuote_(params));
      case 'deleteVerification':
        requireAuth_(params);
        return jsonResponse_(handleDeleteVerification_(params));
      case 'deleteVerifyForm':
        requireAuth_(params);
        return jsonResponse_(handleDeleteVerifyForm_(params));
      case 'deleteShipment':
        requireAuth_(params);
        return jsonResponse_(handleDeleteShipment_(params));
      case 'getTodayDigest':
        requireAuth_(params);
        return jsonResponse_(handleGetTodayDigest_(params));
      // ===== v39 客戶主檔（實作在 v2_extensions.gs）=====
      // 2026-12-09 階段 1b（Molly）：客戶主檔改由廠務「客戶與價目」頁修改，這裡只讀（v9_masters.gs）
      case 'syncFactoryMasters':
        requireAuth_(params);
        return jsonResponse_(handleSyncFactoryMasters_(params));
      case 'getCustomers':
        requireAuth_(params);
        return jsonResponse_(handleGetCustomersWithAliases_(params));
      case 'saveCustomer':
      case 'deleteCustomer':
      case 'seedCustomersFromQuotes':
        requireAuth_(params);
        return jsonResponse_({ ok: false, error: MASTERS_READONLY_MSG_ });
      case 'getUsers':
        requireAuth_(params);
        return jsonResponse_(handleGetUsers_(params));
      case 'saveUser': {
        requireAuth_(params);
        const rUser = handleSaveUser_(params);
        if (rUser && rUser.ok) logChange_('saveUser', rUser.user_id, params.user || {});
        return jsonResponse_(rUser);
      }
      // 2026-09-15 合約產生（v6_contract.gs）
      case 'contractRecipeSources':   // 2026-09-16 附件二配方帶入（酒譜書／獨立 Run Card，v6_contract.gs）
        requireAuth_(params);
        return jsonResponse_(handleContractRecipeSources_(params));
      case 'contractRecipeFetch':
        requireAuth_(params);
        return jsonResponse_(handleContractRecipeFetch_(params));
      case 'contractPrefill':
        requireAuth_(params);
        return jsonResponse_(handleContractPrefill_(params));
      case 'listContracts':
        requireAuth_(params);
        return jsonResponse_(handleListContracts_(params));
      case 'generateContract':
        requireAuth_(params);
        return jsonResponse_(handleGenerateContract_(params));
      case 'setContractTemplate':
        requireAuth_(params);
        return jsonResponse_(handleSetContractTemplate_(params));
      default:
        return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message });
  } finally {
    try {
      if (CD_CACHE_BUSTERS_.indexOf(action) >= 0) cdCacheClear_();
    } catch (e2) {}
  }
}

var CURRENT_USER_ = null;

function requireAuth_(params) {
  const user = validateToken_(params.token);
  if (!user) {
    throw new Error('UNAUTHORIZED: token 無效或已過期，請重新登入');
  }
  CURRENT_USER_ = user;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ===================================================================
// Action handlers
// ===================================================================
/* ---- PIN 登入防暴力嘗試（v33）：連錯 5 次鎖 15 分鐘 ---- */
var PIN_FAIL_LIMIT_ = 5;
var PIN_LOCK_MIN_ = 15;

/* 複檢 2026-08-13 #2-2：失敗計數原本是「全公司共用一個」，任何知道網址的人打錯 5 次密碼，
   Molly、阿軒、Vic 三個人 15 分鐘內都登不進去，而且可以無限延長（網址就印在每張驗收單上）。
   改成依「登入頁選的使用者」分開計數，鎖住一個人不影響其他人。 */
function pinFailKey_(who) {
  var w = String(who == null ? '' : who).replace(/[^\w\u4e00-\u9fff]/g, '').slice(0, 24);
  return 'PIN_FAIL_' + (w || 'ANON') + '_';
}
function findUserByUid_(uid) {
  try {
    var sh = getUsersSheet_();
    var lastRow = sh.getLastRow();
    if (lastRow < 2) return null;
    var rows = sh.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
    var iUid = USERS_HEADERS.indexOf('user_id');
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][iUid]) === String(uid)) {
        var o = {};
        USERS_HEADERS.forEach(function (h, k) { o[h] = rows[i][k]; });
        return o;
      }
    }
  } catch (e) {}
  return null;
}
function pinLockState_(who) {
  var props = PropertiesService.getScriptProperties();
  var K = pinFailKey_(who);
  var fails = parseInt(props.getProperty(K + 'COUNT') || '0', 10) || 0;
  var lastMs = parseInt(props.getProperty(K + 'LAST') || '0', 10) || 0;
  var lockMs = PIN_LOCK_MIN_ * 60 * 1000;
  var now = new Date().getTime();
  if (fails >= PIN_FAIL_LIMIT_ && (now - lastMs) < lockMs) {
    return { locked: true, retryMin: Math.max(1, Math.ceil((lockMs - (now - lastMs)) / 60000)) };
  }
  if (fails >= PIN_FAIL_LIMIT_) { pinFailClear_(who); }
  return { locked: false, retryMin: 0 };
}

function pinFailRecord_(who) {
  var props = PropertiesService.getScriptProperties();
  var K = pinFailKey_(who);
  var fails = (parseInt(props.getProperty(K + 'COUNT') || '0', 10) || 0) + 1;
  props.setProperty(K + 'COUNT', String(fails));
  props.setProperty(K + 'LAST', String(new Date().getTime()));
  return fails;
}

function pinFailClear_(who) {
  var props = PropertiesService.getScriptProperties();
  var K = pinFailKey_(who);
  props.deleteProperty(K + 'COUNT');
  props.deleteProperty(K + 'LAST');
  props.deleteProperty('PIN_FAIL_COUNT');   // 舊版全域計數，一併清掉
  props.deleteProperty('PIN_FAIL_LAST');
}

/** 被鎖住時，在編輯器選這支函式按「執行」即可立刻解鎖 */
function resetPinLockNow() {
  var _p = PropertiesService.getScriptProperties();
  var _all = _p.getProperties();
  Object.keys(_all).forEach(function (k) { if (k.indexOf('PIN_FAIL_') === 0) _p.deleteProperty(k); });
  pinFailClear_('');
  Logger.log('PIN 鎖定已解除，可以重新登入了');
}

function handleLogin_(params) {
  var lock = pinLockState_(params.name);
  if (lock.locked) {
    return { ok: false, locked: true, retry_after_min: lock.retryMin,
             error: '錯誤次數過多，請 ' + lock.retryMin + ' 分鐘後再試' };
  }
  var user = identifyUserByPin_(params.pin, params.name);
  if (!user) {
    var fails = pinFailRecord_(params.name);
    var left = PIN_FAIL_LIMIT_ - fails;
    if (left <= 0) {
      return { ok: false, locked: true, retry_after_min: PIN_LOCK_MIN_,
               error: '錯誤次數過多，請 ' + PIN_LOCK_MIN_ + ' 分鐘後再試' };
    }
    return { ok: false, error: 'PIN 錯誤（再錯 ' + left + ' 次會鎖 ' + PIN_LOCK_MIN_ + ' 分鐘）' };
  }
  pinFailClear_(params.name);
  const token = generateToken_(user);
  var res = { ok: true, token: token, role: user.role, name: user.name, uid: user.uid };
  // v38：登入成功順便把「今日待辦」一起帶回去。
  // 前端原本要先 login（2.5 秒）拿到 token，才能再打 getTodayDigest（又 2.5 秒），
  // 兩趟一定是接力的、沒辦法平行；合併之後只剩一趟往返。
  // 整段 try/catch：彙總萬一出錯也絕不能害使用者登不進來。
  try { res.digest = handleGetTodayDigest_({ _role: user.role }); } catch (e) { /* 前端會自己再打一次 */ }
  return res;
}

function handleCreateQuote_(params) {
  const quote = params.quote;
  if (!quote) throw new Error('缺少 quote 資料');

  const ss = ssApp_();
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const itemSheet = ss.getSheetByName(SHEET_ITEMS);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  verifyHeaders_(ss);
  ensureMainHeaders_(mainSheet);          // v51：確保「建立者」等新欄位有表頭
  const quoteNo = generateQuoteNo_(quote.quoteDate);
  const now = tpeNow_();

  const row = new Array(effW_(mainSheet, MAIN_HEADERS)).fill('');
  row[MAIN_COLS.quoteNo - 1] = quoteNo;
  row[MAIN_COLS.quoteType - 1] = quote.quoteType || '';
  row[MAIN_COLS.clientName - 1] = quote.clientName || '';
  row[MAIN_COLS.contactName - 1] = quote.contactName || '';
  row[MAIN_COLS.clientTaxId - 1] = taxIdText_(quote.clientTaxId);
  row[MAIN_COLS.contactPhone - 1] = quote.contactPhone || '';
  row[MAIN_COLS.clientAddress - 1] = quote.clientAddress || '';
  row[MAIN_COLS.quoteDate - 1] = quote.quoteDate || '';
  row[MAIN_COLS.expiryDate - 1] = quote.expiryDate || '';
  row[MAIN_COLS.handler - 1] = quote.handler || '';
  // v51 建立者：一律用「目前登入的人」，不吃前端傳來的值（避免被冒名）
  row[MAIN_COLS.createdBy - 1] = (typeof CURRENT_USER_ !== 'undefined' && CURRENT_USER_ && CURRENT_USER_.name) ? CURRENT_USER_.name : '';
  row[MAIN_COLS.itemsSubtotal - 1] = quote.itemsSubtotal || 0;
  row[MAIN_COLS.taxAmount - 1] = quote.taxAmount || 0;
  row[MAIN_COLS.extrasTotal - 1] = quote.extrasTotal || 0;
  row[MAIN_COLS.grandTotal - 1] = quote.grandTotal || 0;
  row[MAIN_COLS.priceMode - 1] = quote.priceMode || 'inc';
  row[MAIN_COLS.taxRate - 1] = (quote.taxRate === undefined || quote.taxRate === null || quote.taxRate === '') ? 5 : quote.taxRate;
  row[MAIN_COLS.paymentType - 1] = quote.paymentType || '';
  row[MAIN_COLS.paymentDetail - 1] = quote.paymentDetail || '';
  row[MAIN_COLS.remark - 1] = quote.remark || '';
  row[MAIN_COLS.imageLinks - 1] = Array.isArray(quote.images) ? saveQuoteImages_(quoteNo, quote.images) : (quote.imageLinks || '');
  row[MAIN_COLS.status - 1] = quote.status || '草稿';
  row[MAIN_COLS.createdAt - 1] = now;
  row[MAIN_COLS.updatedAt - 1] = now;
  row[MAIN_COLS.pdfUrl - 1] = quote.pdfUrl || '';
  row[MAIN_COLS.docUrl - 1] = quote.docUrl || '';
  row[MAIN_COLS.venue - 1] = quote.venue || '';
  row[MAIN_COLS.entryTime - 1] = quote.entryTime || '';
  row[MAIN_COLS.serviceTime - 1] = quote.serviceTime || '';
  row[MAIN_COLS.exitTime - 1] = quote.exitTime || '';
  row[MAIN_COLS.svcMode - 1] = quote.svcMode || '';
  row[MAIN_COLS.svcAmount - 1] = quote.svcAmount || 0;
  row[MAIN_COLS.invoiceTitle - 1] = quote.invoiceTitle || '';
  row[MAIN_COLS.shipContact - 1] = quote.shipContact || '';
  row[MAIN_COLS.shipPhone - 1] = quote.shipPhone || '';
  row[MAIN_COLS.shipAddress - 1] = quote.shipAddress || '';
  row[MAIN_COLS.expectedShipDate - 1] = quote.expectedShipDate || '';
  row[MAIN_COLS.showShipDate - 1] = quote.showShipDate || '';

  mainSheet.appendRow(row);
  // 2026-09-23：統編欄設成純文字再寫一次，開頭的 0 才不會被轉成數字吃掉
  try { mainSheet.getRange(mainSheet.getLastRow(), MAIN_COLS.clientTaxId).setNumberFormat('@').setValue(row[MAIN_COLS.clientTaxId - 1]); } catch (eTax) {}
  // 2026-12-07：聯絡電話／收件人電話也設成純文字再寫一次，開頭的 0 才不會被吃掉
  try { [MAIN_COLS.contactPhone, MAIN_COLS.shipPhone].forEach(function (c) { mainSheet.getRange(mainSheet.getLastRow(), c).setNumberFormat('@').setValue(phoneText_(row[c - 1])); }); } catch (ePh) {}

  // 寫入品項 —— 一定要在鎖內做完（原本在 releaseLock 之後）：
  // 與 updateQuote 的「品項整表清掉重寫」並發時，這裡的 getLastRow()+1 可能落在對方即將覆寫的範圍，
  // 品項會被蓋掉或黏到錯的位置；兩個並發 createQuote 也會搶到同一個起始列互相覆寫。
  try {
  if (quote.items && quote.items.length > 0) {
    const itemRows = quote.items.map(function (item) {
      var r = new Array(effW_(itemSheet, ITEM_HEADERS)).fill('');
      r[ITEM_COLS.quoteNo - 1] = quoteNo;
      r[ITEM_COLS.itemType - 1] = item.itemType || '';
      r[ITEM_COLS.name - 1] = item.name || '';
      r[ITEM_COLS.lot - 1] = item.lot || '';
      r[ITEM_COLS.volume - 1] = item.volume || '';
      r[ITEM_COLS.unitPrice - 1] = item.unitPrice || 0;
      r[ITEM_COLS.deduction - 1] = item.deduction || 0;
      r[ITEM_COLS.logoFee - 1] = item.logoFee || 0;
      r[ITEM_COLS.qty - 1] = item.qty || 0;
      r[ITEM_COLS.unit - 1] = item.unit || '';
      r[ITEM_COLS.subtotal - 1] = item.subtotal || 0;
      r[ITEM_COLS.flavorList - 1] = item.flavorList || '';
      r[ITEM_COLS.isOem - 1] = item.is_oem || 'N';
      r[ITEM_COLS.isLabel - 1] = item.is_label || 'N';
      r[ITEM_COLS.listPrice - 1] = (item.listPrice != null ? item.listPrice : '');
      r[ITEM_COLS.discount - 1] = (item.discount != null ? item.discount : '');
      r[ITEM_COLS.noCharge - 1] = item.noCharge || 'N';
      return r;
    });
    itemSheet.getRange(itemSheet.getLastRow() + 1, 1, itemRows.length, effW_(itemSheet, ITEM_HEADERS))
      .setValues(itemRows);
  }
  } finally {
    lock.releaseLock();
  }

  return { ok: true, quoteNo: quoteNo };
}

function handleGetQuotes_(params) {
  const ss = ssApp_();
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const lastRow = mainSheet.getLastRow();
  const filters = params.filters || {};
  if (lastRow < 2) return { ok: true, quotes: [], total: 0, page: 1, pageSize: 0, hasMore: false };

  const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
  let quotes = data.map(row => rowToQuoteObject_(row));

  if (!filters.status && !filters.includeDeleted) {
    quotes = quotes.filter(q => q.status !== '已刪除');
  }
  if (filters.clientName) {
    quotes = quotes.filter(q => q.clientName && q.clientName.includes(filters.clientName));
  }
  if (filters.status) {
    quotes = quotes.filter(q => q.status === filters.status);
  }
  if (filters.quoteType) {
    quotes = quotes.filter(q => q.quoteType === filters.quoteType);
  }

  // v33 選填 since：只回某日期之後建立的（不帶＝行為完全照舊）
  const sinceQ_ = dgYmd_((params.since !== undefined && params.since !== '') ? params.since : filters.since);
  if (sinceQ_) {
    quotes = quotes.filter(function (q) {
      const dq = dgYmd_(q.createdAt || q.quoteDate);
      return dq && dq >= sinceQ_;
    });
  }

  quotes.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  const total = quotes.length;
  const psRaw = toFiniteNumber_(filters.pageSize, 0);
  const pageSize = psRaw > 0 ? Math.floor(psRaw) : 0;
  const pgRaw = toFiniteNumber_(filters.page, 1);
  const page = pgRaw > 0 ? Math.floor(pgRaw) : 1;
  let hasMore = false;
  if (pageSize > 0) {
    const start = (page - 1) * pageSize;
    hasMore = start + pageSize < total;
    quotes = quotes.slice(start, start + pageSize);
  } else {
    // v33 選填 limit：沒用分頁時，只回最近 N 筆
    const limitQ_ = listOptNum_((params.limit !== undefined && params.limit !== '') ? params.limit : filters.limit);
    if (limitQ_) {
      hasMore = limitQ_ < total;
      quotes = quotes.slice(0, limitQ_);
    }
  }

  // v82（2026-09-15）：清單帶回報價單「批次標籤」的 Lot（品項表 itemType='taglabel' 特殊列的批次欄）。
  // 報價紀錄清單的 Lot 原本只看 訂單進度 cust_lot／驗收單留底／廠務 factory_lot，開單時填的批次標籤
  // 存在品項表、主表列拿不到 → 三來源都空的單（昭和浪漫冰室 Lot11）清單完全不顯示。只對本次回傳的單查一次品項表。
  try {
    if (quotes.length) {
      const tagMap = getTagLotMap_(ss);
      quotes.forEach(function (q) { q.tagLot = tagMap[q.quoteNo] || ''; });
    }
  } catch (eTag) { /* 品項表讀不到不影響清單，前端拿不到 tagLot 就照舊 */ }

  return { ok: true, quotes: quotes, total: total, page: page, pageSize: pageSize, hasMore: hasMore };
}

/* v82：品項表 taglabel 列 → { 報價單號: 批次標籤 Lot }。整表讀一次（跟 getQuoteById 同一種讀法）。 */
function getTagLotMap_(ss) {
  const map = {};
  const itemSheet = ss.getSheetByName(SHEET_ITEMS);
  if (!itemSheet) return map;
  const last = itemSheet.getLastRow();
  if (last < 2) return map;
  const data = itemSheet.getRange(2, 1, last - 1, effW_(itemSheet, ITEM_HEADERS)).getValues();
  data.forEach(function (row) {
    if (row[ITEM_COLS.itemType - 1] !== 'taglabel') return;
    const no = row[ITEM_COLS.quoteNo - 1];
    const lot = String(row[ITEM_COLS.lot - 1] || '').trim();
    if (no && lot) map[no] = lot;
  });
  return map;
}

/* v51：主表新增欄位時自動補表頭（只補「該位置目前是空的」，不動既有欄名）。
   主表沒有 v2Sheet_ 那種自動補欄機制，新增 MAIN_HEADERS 卻不補標籤的話，
   資料會寫進沒有標題的欄，resolveColMaps_ 之後也對不回來。 */
function ensureMainHeaders_(sh) {
  /* ⚠ v52 修：新增欄位時「試算表實際的欄數」可能還不夠。這一步一定要先做、
     而且**不能包在會吞掉錯誤的 try/catch 裡**——欄位沒補成的話，下面 appendRow
     一列的格數會對不上而失敗，等於整個「存報價單」都壞掉，卻因為錯誤被吞掉而看不出原因。 */
  var need = MAIN_HEADERS.length;
  var maxc = sh.getMaxColumns();
  if (maxc < need) sh.insertColumnsAfter(maxc, need - maxc);

  try {
    var cur = sh.getRange(1, 1, 1, need).getValues()[0];
    for (var i = 0; i < need; i++) {
      if (String(cur[i] || '').trim() === '') {
        sh.getRange(1, i + 1).setValue(MAIN_HEADERS[i])
          .setFontWeight('bold').setBackground('#1B4D2E').setFontColor('#FFFFFF');
      }
    }
  } catch (e) { /* 只有「補標籤文字」失敗可以忽略，欄位數不夠不能忽略 */ }
}

function verifyHeaders_(ss) {
  ss = ss || ssApp_();
  function chk(sheetName, expected) {
    var sh = ss.getSheetByName(sheetName);
    if (!sh) throw new Error('缺少分頁：' + sheetName);
    var lastCol = sh.getLastColumn();
    if (lastCol < 1) return;
    var actual = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (x) { return String(x).trim(); });
    var present = {};
    for (var j = 0; j < actual.length; j++) if (actual[j] !== '') present[actual[j]] = true;
    for (var i = 0; i < expected.length; i++) {
      var e = String(expected[i]).trim();
      if (e === '') continue;
      if (present[e]) continue;
      var canonCell = (i < actual.length) ? actual[i] : '';
      if (canonCell === '') continue;
      throw new Error('欄位表頭異常（' + sheetName + '）：找不到「' + e + '」，且其原欄位被「' + canonCell + '」占用，為保護資料已中止寫入，請確認欄位是否被搬移或改名。');
    }
  }
  chk(SHEET_MAIN, MAIN_HEADERS);
  chk(SHEET_ITEMS, ITEM_HEADERS);
}

function verifyHeadersReport_() {
  try { verifyHeaders_(); return { ok: true, message: '欄位表頭一致' }; }
  catch (e) { return { ok: false, error: e.message }; }
}

function computeItemsSubtotal_(items) {
  if (!Array.isArray(items)) return null;
  var sum = 0;
  items.forEach(function (it) {
    var v = Number(it && it.subtotal);
    if (isFinite(v)) sum += v;
  });
  return sum;
}

function toFiniteNumber_(v, dfl) {
  var n = Number(v);
  return isFinite(n) ? n : dfl;
}

function handleGetQuoteById_(params) {
  const quoteNo = params.quoteNo;
  if (!quoteNo) throw new Error('缺少 quoteNo');

  const ss = ssApp_();
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const lastRow = mainSheet.getLastRow();
  if (lastRow < 2) return { ok: false, error: '找不到報價單' };

  const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
  const rowIndex = data.findIndex(row => row[MAIN_COLS.quoteNo - 1] === quoteNo);
  if (rowIndex === -1) return { ok: false, error: '找不到報價單：' + quoteNo };

  const quote = rowToQuoteObject_(data[rowIndex]);

  // 取得品項
  const itemSheet = ss.getSheetByName(SHEET_ITEMS);
  const itemLastRow = itemSheet.getLastRow();
  quote.items = [];
  if (itemLastRow >= 2) {
    const itemData = itemSheet.getRange(2, 1, itemLastRow - 1, effW_(itemSheet, ITEM_HEADERS)).getValues();
    quote.items = itemData
      .filter(row => row[ITEM_COLS.quoteNo - 1] === quoteNo)
      .map(row => ({
        itemType: row[ITEM_COLS.itemType - 1],
        name: row[ITEM_COLS.name - 1],
        lot: row[ITEM_COLS.lot - 1],
        volume: row[ITEM_COLS.volume - 1],
        unitPrice: row[ITEM_COLS.unitPrice - 1],
        deduction: row[ITEM_COLS.deduction - 1],
        logoFee: row[ITEM_COLS.logoFee - 1],
        qty: row[ITEM_COLS.qty - 1],
        unit: row[ITEM_COLS.unit - 1],
        subtotal: row[ITEM_COLS.subtotal - 1],
        flavorList: row[ITEM_COLS.flavorList - 1],
        is_oem: row[ITEM_COLS.isOem - 1],
        is_label: row[ITEM_COLS.isLabel - 1],
        listPrice: row[ITEM_COLS.listPrice - 1],
        discount: row[ITEM_COLS.discount - 1],
        noCharge: row[ITEM_COLS.noCharge - 1]
      }));
  }

  quote.images = loadQuoteImages_(quote.imageLinks); return { ok: true, quote: quote };
}

function handleUpdateQuote_(params) {
  const quoteNo = params.quoteNo;
  const quote = params.quote;
  if (!quoteNo || !quote) throw new Error('缺少 quoteNo 或 quote 資料');

  const ss = ssApp_();
  verifyHeaders_(ss);
  const mainSheet = ss.getSheetByName(SHEET_MAIN);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const lastRow = mainSheet.getLastRow();
    if (lastRow < 2) return { ok: false, error: '找不到報價單：' + quoteNo };
    const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
    const rowIndex = data.findIndex(row => row[MAIN_COLS.quoteNo - 1] === quoteNo);
    if (rowIndex === -1) return { ok: false, error: '找不到報價單：' + quoteNo };

    const sheetRow = rowIndex + 2;
    const now = tpeNow_();

    const updates = {
      [MAIN_COLS.quoteType]: quote.quoteType,
      [MAIN_COLS.clientName]: quote.clientName,
      [MAIN_COLS.contactName]: quote.contactName,
      [MAIN_COLS.clientTaxId]: (quote.clientTaxId === undefined ? undefined : taxIdText_(quote.clientTaxId)),
      [MAIN_COLS.contactPhone]: quote.contactPhone,
      [MAIN_COLS.clientAddress]: quote.clientAddress,
      [MAIN_COLS.quoteDate]: quote.quoteDate,
      [MAIN_COLS.expiryDate]: quote.expiryDate,
      [MAIN_COLS.handler]: quote.handler,
      [MAIN_COLS.itemsSubtotal]: (quote.itemsSubtotal !== undefined ? toFiniteNumber_(quote.itemsSubtotal, 0) : undefined),
      [MAIN_COLS.taxAmount]: (quote.taxAmount !== undefined ? toFiniteNumber_(quote.taxAmount, 0) : undefined),
      [MAIN_COLS.extrasTotal]: (quote.extrasTotal !== undefined ? toFiniteNumber_(quote.extrasTotal, 0) : undefined),
      [MAIN_COLS.grandTotal]: (quote.grandTotal !== undefined ? toFiniteNumber_(quote.grandTotal, 0) : undefined),
      [MAIN_COLS.priceMode]: quote.priceMode,
      [MAIN_COLS.taxRate]: (quote.taxRate === undefined ? undefined : ((quote.taxRate === null || quote.taxRate === '') ? 5 : quote.taxRate)),
      [MAIN_COLS.paymentType]: quote.paymentType,
      [MAIN_COLS.paymentDetail]: quote.paymentDetail,
      [MAIN_COLS.remark]: quote.remark,
      [MAIN_COLS.imageLinks]: Array.isArray(quote.images) ? saveQuoteImages_(quoteNo, quote.images) : undefined,
      [MAIN_COLS.status]: quote.status,
      [MAIN_COLS.updatedAt]: now,
      [MAIN_COLS.pdfUrl]: quote.pdfUrl,
      [MAIN_COLS.docUrl]: quote.docUrl,
      [MAIN_COLS.venue]: quote.venue,
      [MAIN_COLS.entryTime]: quote.entryTime,
      [MAIN_COLS.serviceTime]: quote.serviceTime,
      [MAIN_COLS.exitTime]: quote.exitTime,
      [MAIN_COLS.svcMode]: quote.svcMode,
      [MAIN_COLS.svcAmount]: quote.svcAmount,
      [MAIN_COLS.invoiceTitle]: quote.invoiceTitle,
      [MAIN_COLS.shipContact]: quote.shipContact,
      [MAIN_COLS.shipPhone]: quote.shipPhone,
      [MAIN_COLS.shipAddress]: quote.shipAddress,
      [MAIN_COLS.expectedShipDate]: quote.expectedShipDate,
      [MAIN_COLS.showShipDate]: quote.showShipDate
    };

    const rowArr = data[rowIndex].slice();
    Object.keys(updates).forEach(function (col) {
      if (updates[col] !== undefined) rowArr[parseInt(col, 10) - 1] = updates[col];
    });
    rowArr[MAIN_COLS.clientTaxId - 1] = taxIdText_(rowArr[MAIN_COLS.clientTaxId - 1]);
    try { mainSheet.getRange(sheetRow, MAIN_COLS.clientTaxId).setNumberFormat('@'); } catch (eTax) {}   // 2026-09-23 統編保持文字
    // 2026-12-07 電話保持文字
    rowArr[MAIN_COLS.contactPhone - 1] = phoneText_(rowArr[MAIN_COLS.contactPhone - 1]);
    rowArr[MAIN_COLS.shipPhone - 1] = phoneText_(rowArr[MAIN_COLS.shipPhone - 1]);
    try { mainSheet.getRange(sheetRow, MAIN_COLS.contactPhone).setNumberFormat('@'); mainSheet.getRange(sheetRow, MAIN_COLS.shipPhone).setNumberFormat('@'); } catch (ePh) {}
    mainSheet.getRange(sheetRow, 1, 1, effW_(mainSheet, MAIN_HEADERS)).setValues([rowArr]);

    if (quote.items) {
      const itemSheet = ss.getSheetByName(SHEET_ITEMS);
      const itemLastRow = itemSheet.getLastRow();
      /* 複檢 2026-08-06 #4：原本的做法是「把品項表全部資料列 clearContent()，再把
         別張單的舊列＋這張單的新列一次 setValues 寫回」。清空到寫回之間只要出事
         （Sheets 暫時性錯誤、insertRowsAfter 失敗、執行逾時被中止），**全部報價單的品項
         會一次消失**，只能靠備份救。改成只刪這張單自己的列（由下往上 deleteRow，
         避免刪一列後後面的列號整個位移）再 append 新列——別張單的資料從頭到尾不會被碰到。 */
      const myRows = [];
      if (itemLastRow >= 2) {
        const qnoCol = itemSheet.getRange(2, ITEM_COLS.quoteNo, itemLastRow - 1, 1).getValues();
        for (var i = 0; i < qnoCol.length; i++) {
          if (String(qnoCol[i][0]) === String(quoteNo)) myRows.push(i + 2);   // 實際列號
        }
      }
      for (var d = myRows.length - 1; d >= 0; d--) itemSheet.deleteRow(myRows[d]);
      const newItemRows = quote.items.map(function (item) {
        var r = new Array(effW_(itemSheet, ITEM_HEADERS)).fill('');
        r[ITEM_COLS.quoteNo - 1] = quoteNo;
        r[ITEM_COLS.itemType - 1] = item.itemType || '';
        r[ITEM_COLS.name - 1] = item.name || '';
        r[ITEM_COLS.lot - 1] = item.lot || '';
        r[ITEM_COLS.volume - 1] = item.volume || '';
        r[ITEM_COLS.unitPrice - 1] = item.unitPrice || 0;
        r[ITEM_COLS.deduction - 1] = item.deduction || 0;
        r[ITEM_COLS.logoFee - 1] = item.logoFee || 0;
        r[ITEM_COLS.qty - 1] = item.qty || 0;
        r[ITEM_COLS.unit - 1] = item.unit || '';
        r[ITEM_COLS.subtotal - 1] = item.subtotal || 0;
        r[ITEM_COLS.flavorList - 1] = item.flavorList || '';
        r[ITEM_COLS.isOem - 1] = item.is_oem || 'N';
        r[ITEM_COLS.isLabel - 1] = item.is_label || 'N';
        r[ITEM_COLS.listPrice - 1] = (item.listPrice != null ? item.listPrice : '');
        r[ITEM_COLS.discount - 1] = (item.discount != null ? item.discount : '');
        r[ITEM_COLS.noCharge - 1] = item.noCharge || 'N';
        return r;
      });
      if (newItemRows.length > 0) {
        const startRow = itemSheet.getLastRow() + 1;        // 刪完之後的實際最後一列
        const needRows = startRow + newItemRows.length - 1;
        if (itemSheet.getMaxRows() < needRows) {
          itemSheet.insertRowsAfter(itemSheet.getMaxRows(), needRows - itemSheet.getMaxRows());
        }
        itemSheet.getRange(startRow, 1, newItemRows.length, effW_(itemSheet, ITEM_HEADERS)).setValues(newItemRows);
      }
    }

    return { ok: true, quoteNo: quoteNo };
  } finally {
    lock.releaseLock();
  }
}

function handleDeleteQuote_(params) {
  const quoteNo = params.quoteNo;
  if (!quoteNo) throw new Error('缺少 quoteNo');

  const ss = ssApp_();
  verifyHeaders_(ss);
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const lastRow = mainSheet.getLastRow();
  if (lastRow < 2) return { ok: false, error: '找不到報價單：' + quoteNo };
  const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
  const rowIndex = data.findIndex(row => row[MAIN_COLS.quoteNo - 1] === quoteNo);
  if (rowIndex === -1) return { ok: false, error: '找不到報價單：' + quoteNo };

  const sheetRow = rowIndex + 2;
  try { trashQuoteImages_(data[rowIndex][MAIN_COLS.imageLinks - 1]); } catch (e) {}
  mainSheet.getRange(sheetRow, MAIN_COLS.status).setValue('已刪除');
  mainSheet.getRange(sheetRow, MAIN_COLS.updatedAt).setValue(tpeNow_());

  return { ok: true };
}

/* 2026-09-23：統編一律當文字（開頭 0 不能被 Sheets 吃掉，例如酒肉朋友 00164695）。
   純數字不足 8 碼 → 補回前導 0；讀、寫都過這一關。 */
// 2026-12-07：電話保持文字；Sheets 會把純數字吃掉開頭的 0（0931999914→931999914），讀出時把 8~10 位且非 0 開頭的純數字補回 0
function phoneText_(v) {
  var s = String(v == null ? '' : v).trim();
  if (/^\d{8,10}$/.test(s) && s.charAt(0) !== '0') s = '0' + s;
  return s;
}

function taxIdText_(v) {
  var s = String(v === null || v === undefined ? '' : v).trim();
  if (/^\d{1,7}$/.test(s)) s = ('00000000' + s).slice(-8);
  return s;
}

function rowToQuoteObject_(row) {
  return {
    quoteNo: row[MAIN_COLS.quoteNo - 1],
    quoteType: row[MAIN_COLS.quoteType - 1],
    clientName: row[MAIN_COLS.clientName - 1],
    contactName: row[MAIN_COLS.contactName - 1],
    clientTaxId: taxIdText_(row[MAIN_COLS.clientTaxId - 1]),
    contactPhone: phoneText_(row[MAIN_COLS.contactPhone - 1]),
    clientAddress: row[MAIN_COLS.clientAddress - 1],
    quoteDate: formatDateValue_(row[MAIN_COLS.quoteDate - 1]),
    expiryDate: formatDateValue_(row[MAIN_COLS.expiryDate - 1]),
    handler: row[MAIN_COLS.handler - 1],
    createdBy: row[MAIN_COLS.createdBy - 1] || '',   // v51；舊單沒這欄，回空字串
    itemsSubtotal: row[MAIN_COLS.itemsSubtotal - 1],
    taxAmount: row[MAIN_COLS.taxAmount - 1],
    extrasTotal: row[MAIN_COLS.extrasTotal - 1],
    grandTotal: row[MAIN_COLS.grandTotal - 1],
    priceMode: row[MAIN_COLS.priceMode - 1],
    taxRate: row[MAIN_COLS.taxRate - 1],
    paymentType: row[MAIN_COLS.paymentType - 1],
    paymentDetail: row[MAIN_COLS.paymentDetail - 1],
    remark: row[MAIN_COLS.remark - 1],
    imageLinks: row[MAIN_COLS.imageLinks - 1],
    status: row[MAIN_COLS.status - 1],
    createdAt: row[MAIN_COLS.createdAt - 1],
    updatedAt: row[MAIN_COLS.updatedAt - 1],
    pdfUrl: row[MAIN_COLS.pdfUrl - 1],
    docUrl: row[MAIN_COLS.docUrl - 1],
    venue: row[MAIN_COLS.venue - 1],
    entryTime: row[MAIN_COLS.entryTime - 1],
    serviceTime: row[MAIN_COLS.serviceTime - 1],
    exitTime: row[MAIN_COLS.exitTime - 1],
    svcMode: row[MAIN_COLS.svcMode - 1],
    svcAmount: row[MAIN_COLS.svcAmount - 1],
    invoiceTitle: row[MAIN_COLS.invoiceTitle - 1],
    shipContact: row[MAIN_COLS.shipContact - 1],
    shipPhone: phoneText_(row[MAIN_COLS.shipPhone - 1]),
    shipAddress: row[MAIN_COLS.shipAddress - 1],
    expectedShipDate: formatDateValue_(row[MAIN_COLS.expectedShipDate - 1]),
    showShipDate: row[MAIN_COLS.showShipDate - 1]
  };
}

function formatDateValue_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, 'Asia/Taipei', 'yyyy-MM-dd');
  }
  return val;
}

// ===================================================================
// 正式文件產生（PDF / Word）— generateQuoteDocument
// 設計原則：不靠額外「範本 Google Doc」檔案，整份文件由程式碼直接建構，
// 單一真實來源（這份 .gs），避免日後範本檔被手動改壞、或範本與程式碼對不上。
// ===================================================================

const DOC_OUTPUT_FOLDER_NAME = '報價單檔案';
const LOGO_URL = 'https://raw.githubusercontent.com/MollyLin-coding/quote-system/main/assets/logo.png';

const SVC_LABEL_MAP_ = {
  basic: '調酒師服務費及運費（基礎運費）',
  equip: '調酒師費（含設備）',
  travel: '調酒師費＋車馬費及酒水運費',
  travelonly: '車馬費'
};

function handleGenerateQuoteDocument_(params) {
  const quoteNo = params.quoteNo;
  if (!quoteNo) throw new Error('缺少 quoteNo');

  // 2026-12-10 階段 3：報價單改存廠務後，廠務把整張單（含品項、圖片）帶過來，這裡只負責產生文件，不讀也不寫報價單主表
  var fxQuote = params.quote;
  if (typeof fxQuote === 'string') { try { fxQuote = JSON.parse(fxQuote); } catch (eFq) { fxQuote = null; } }
  if (fxQuote && typeof fxQuote === 'object') {
    if (String(fxQuote.quoteNo || '') !== String(quoteNo)) return { ok: false, error: '單號不一致' };
    if (!Array.isArray(fxQuote.items)) fxQuote.items = [];
    if (!Array.isArray(fxQuote.images)) fxQuote.images = [];
    if (params.overwrite === true || params.overwrite === 'true') {
      try { quotePdfMarkInactive_(quoteNo); } catch (e) {}
      try { if (params.prevPdfUrl) qpTrashByUrl_(params.prevPdfUrl); } catch (e) {}
      try { if (params.prevDocUrl) qpTrashByUrl_(params.prevDocUrl); } catch (e) {}
    }
    const fxBuilt = buildQuoteDoc_(fxQuote);
    try { quotePdfAppend_(quoteNo, fxBuilt.pdfUrl, fxBuilt.docUrl, fxBuilt.fileNameBase); } catch (e) {}
    return { ok: true, quoteNo: quoteNo, pdfUrl: fxBuilt.pdfUrl, docUrl: fxBuilt.docUrl, fileNameBase: fxBuilt.fileNameBase,
      pdfBase64: fxBuilt.pdfBase64, docxBase64: fxBuilt.docxBase64, fromFactory: true };
  }

  const quote = getQuoteWithItems_(quoteNo);
  if (!quote) return { ok: false, error: '找不到報價單：' + quoteNo };

  try { quote.images = loadQuoteImages_(quote.imageLinks); } catch (e) { quote.images = []; }
  const built = buildQuoteDoc_(quote);

  // 把連結寫回主表 pdfUrl / docUrl，供之後查詢/分享
  const ss = ssApp_();
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const lastRow = mainSheet.getLastRow();
  const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
  const rowIndex = data.findIndex(row => row[MAIN_COLS.quoteNo - 1] === quoteNo);
  if (rowIndex !== -1) {
    const sheetRow = rowIndex + 2;
    var _prevPdf = data[rowIndex][MAIN_COLS.pdfUrl - 1];
    var _prevDoc = data[rowIndex][MAIN_COLS.docUrl - 1];
    if (params.overwrite === true || params.overwrite === 'true') {
      try { quotePdfMarkInactive_(quoteNo); } catch (e) {}
      try { if (_prevPdf) qpTrashByUrl_(_prevPdf); } catch (e) {}
      try { if (_prevDoc) qpTrashByUrl_(_prevDoc); } catch (e) {}
    }
    try { quotePdfAppend_(quoteNo, built.pdfUrl, built.docUrl, built.fileNameBase); } catch (e) {}
    mainSheet.getRange(sheetRow, MAIN_COLS.pdfUrl).setValue(built.pdfUrl);
    mainSheet.getRange(sheetRow, MAIN_COLS.docUrl).setValue(built.docUrl);
    mainSheet.getRange(sheetRow, MAIN_COLS.updatedAt).setValue(tpeNow_());
  }

  return {
    ok: true,
    quoteNo: quoteNo,
    pdfUrl: built.pdfUrl,
    docUrl: built.docUrl,
    fileNameBase: built.fileNameBase,
    pdfBase64: built.pdfBase64,
    docxBase64: built.docxBase64
  };
}

// 與 handleGetQuoteById_ 邏輯類似但獨立一份，刻意不共用／不改動已驗證過的
// handleGetQuoteById_，降低改動既有已驗證功能的風險。
function getQuoteWithItems_(quoteNo) {
  const ss = ssApp_();
  const mainSheet = ss.getSheetByName(SHEET_MAIN);
  const lastRow = mainSheet.getLastRow();
  if (lastRow < 2) return null;

  const data = mainSheet.getRange(2, 1, lastRow - 1, effW_(mainSheet, MAIN_HEADERS)).getValues();
  const rowIndex = data.findIndex(row => row[MAIN_COLS.quoteNo - 1] === quoteNo);
  if (rowIndex === -1) return null;

  const quote = rowToQuoteObject_(data[rowIndex]);

  const itemSheet = ss.getSheetByName(SHEET_ITEMS);
  const itemLastRow = itemSheet.getLastRow();
  quote.items = [];
  if (itemLastRow >= 2) {
    const itemData = itemSheet.getRange(2, 1, itemLastRow - 1, effW_(itemSheet, ITEM_HEADERS)).getValues();
    quote.items = itemData
      .filter(row => row[ITEM_COLS.quoteNo - 1] === quoteNo)
      .map(row => ({
        itemType: row[ITEM_COLS.itemType - 1],
        name: row[ITEM_COLS.name - 1],
        lot: row[ITEM_COLS.lot - 1],
        volume: row[ITEM_COLS.volume - 1],
        unitPrice: row[ITEM_COLS.unitPrice - 1],
        deduction: row[ITEM_COLS.deduction - 1],
        logoFee: row[ITEM_COLS.logoFee - 1],
        qty: row[ITEM_COLS.qty - 1],
        unit: row[ITEM_COLS.unit - 1],
        subtotal: row[ITEM_COLS.subtotal - 1],
        flavorList: row[ITEM_COLS.flavorList - 1],
        is_oem: row[ITEM_COLS.isOem - 1],
        is_label: row[ITEM_COLS.isLabel - 1],
        listPrice: row[ITEM_COLS.listPrice - 1],
        discount: row[ITEM_COLS.discount - 1],
        noCharge: row[ITEM_COLS.noCharge - 1]
      }));
  }
  return quote;
}

/* ---- 2026-08-28 v64：正式文件套用 docopts 文件顯示設定（不顯示總計區／圖片大小／寄倉條款）---- */
function docOptsOf_(quote) {
  try {
    var it = ((quote && quote.items) || []).find(function (i) { return i && i.itemType === 'docopts'; });
    if (!it || !it.flavorList) return {};
    var o = JSON.parse(it.flavorList);
    return (o && typeof o === 'object') ? o : {};
  } catch (e) { return {}; }
}
/* 2026-08-28 v68：報價單稅金顯示（docopts.taxDisplay='excl'＝未稅價＋稅額另計）。
   含稅輸入（priceMode='inc'）時，正式文件品項金額 ÷(1+稅率) 換算成未稅；未稅輸入照印。 */
function taxDocInfo_(quote) {
  var dop = docOptsOf_(quote);
  var excl = (dop.taxDisplay === 'excl');
  var r = Number(quote && quote.taxRate) || 0;
  var f = (excl && quote && quote.priceMode === 'inc' && r > 0) ? (1 / (1 + r / 100)) : 1;
  return { excl: excl, f: f, rate: r };
}
/* 預設寄倉條款要跟前端 08_ownbrand.js 的 OB_STORAGE_DEFAULT 同步改 */
var STORAGE_TERMS_DEFAULT_ = '本單酒品可寄放乙方倉庫並分批提領，提領請於出貨前 3 個工作天通知安排；自成交日起免費寄倉一年，期滿未提領部分之倉儲費用由雙方另行議定。';   // 2026-08-28 Molly 定稿；改這裡要跟前端 OB_STORAGE_DEFAULT（08_ownbrand.js）一起改
function appendStorageSection_(body, quote) {
  var o = docOptsOf_(quote);
  if (!(o.storage && String(o.storage) !== '0' && String(o.storage) !== 'N')) return;
  var txt = (typeof o.storageTerms === 'string' && o.storageTerms.trim()) ? o.storageTerms.trim() : STORAGE_TERMS_DEFAULT_;
  body.appendParagraph('');
  body.appendParagraph('寄倉條款').editAsText().setBold(true).setForegroundColor('#7C5E32').setFontSize(11);
  String(txt).split('\n').forEach(function (line) {
    line = line.trim();
    if (!line) return;
    body.appendParagraph(line).editAsText().setFontSize(10);
  });
}
function appendImages_(body, quote) {
  var imgs = quote && quote.images;
  if (!imgs || !imgs.length) return;
  body.appendParagraph('附加圖片').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  /* 2026-08-28 v64：依 docopts 圖片大小排版（小＝一排三張／中＝一排兩張／大＝一排一張，
     每張可個別覆蓋，舊單沒設定＝中），跟預覽/匯出 PDF 一致；並排用無框線表格。
     內容寬約 532pt（Letter 612 − 左右邊界 40×2），扣掉儲存格內距後換算各尺寸寬度。 */
  var o = docOptsOf_(quote);
  /* setWidth 單位是像素（96dpi），轉成 PDF 時 ×0.75 變成點：216px→162pt、336px→252pt、613px→460pt */
  var SIZES = { s: { w: 216, f: 3 }, m: { w: 336, f: 2 }, l: { w: 613, f: 1 } };
  var defKey = SIZES[o.imgSize] ? o.imgSize : 'm';
  var perImg = (o.imgSizes && o.imgSizes.length) ? o.imgSizes : [];
  var rows = [], cur = [], fill = 0;
  for (var i = 0; i < imgs.length; i++) {
    var im = imgs[i];
    if (!im || !im.data) continue;
    var key = SIZES[perImg[i]] ? perImg[i] : defKey;
    var u = 1 / SIZES[key].f;
    if (cur.length && fill + u > 1.0001) { rows.push(cur); cur = []; fill = 0; }
    cur.push({ im: im, idx: i, key: key });
    fill += u;
  }
  if (cur.length) rows.push(cur);
  rows.forEach(function (row) {
    var table = body.appendTable([row.map(function () { return ''; })]);
    try { table.setBorderWidth(0); } catch (e) {}
    for (var c = 0; c < row.length; c++) {
      var it = row[c];
      var cell = table.getRow(0).getCell(c);
      try {
        var blob = Utilities.newBlob(Utilities.base64Decode(it.im.data), it.im.mime || 'image/jpeg', it.im.name || ('image_' + (it.idx + 1)));
        var inl = cell.appendImage(blob);
        var w = inl.getWidth(), h = inl.getHeight();
        var maxW = SIZES[it.key].w;
        if (w && w > maxW) { var sc = maxW / w; inl.setWidth(Math.round(w * sc)); inl.setHeight(Math.round(h * sc)); }
      } catch (e) {}
    }
  });
}

function setupItemPricingColumns() {
  var ss = ssApp_();
  var sh = ss.getSheetByName(SHEET_ITEMS);
  if (!sh) throw new Error('找不到報價單品項分頁');
  var need = 17;
  var maxCols = sh.getMaxColumns();
  if (maxCols < need) sh.insertColumnsAfter(maxCols, need - maxCols);
  sh.getRange(1, 15, 1, 3).setValues([['原價','折數','不計價']]);
  return '報價單品項欄位已補至 ' + need + ' 欄 (O原價/P折數/Q不計價)';
}

function buildQuoteDoc_(quote) {
  const baseName = sanitizeFileName_(
    (quote.clientName || '客戶') + '_' + quote.quoteNo + '_報價單_凱文南坡萬實業社'
  );

  const doc = DocumentApp.create(baseName);
  const body = doc.getBody();
  body.setMarginTop(28).setMarginBottom(28).setMarginLeft(40).setMarginRight(40);
  body.clear();

  appendHeader_(body, quote);
  appendClientInfo_(body, quote);
  /* 2026-08-28 v65：原本「不是 bottle 一律走宴會表」，但公版買斷/客製標/寄售月結單的品項
     itemType 是 bottle，宴會表挑不到 → 這些單型的正式文件品項表只剩表頭。改成只有宴會走宴會表。 */
  if (quote.quoteType === 'banquet') {
    appendBanquetTable_(body, quote);
  } else {
    appendBottleTable_(body, quote);
  }
  appendTotals_(body, quote);
  appendPaymentSection_(body, quote);
  appendStorageSection_(body, quote);   // 2026-08-28 v64：開放客戶寄倉的條款（docopts.storage）
  appendNotesSection_(body, quote);

  appendImages_(body, quote);

  doc.saveAndClose();

  const file = DriveApp.getFileById(doc.getId());
  const folder = getOrCreateOutputFolder_();
  folder.addFile(file);
  try { DriveApp.getRootFolder().removeFile(file); } catch (e) { /* 忽略：不影響主要流程 */ }

  const pdfBlob = file.getAs('application/pdf').setName(baseName + '.pdf');
  const pdfFile = folder.createFile(pdfBlob);
  pdfFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);

  // Google Doc 無法用 getAs() 轉成 .docx，需透過 Drive export endpoint 取得。
  const docxExportUrl = 'https://docs.google.com/document/d/' + file.getId() +
    '/export?format=docx';
  const docxResponse = UrlFetchApp.fetch(docxExportUrl, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (docxResponse.getResponseCode() !== 200) {
    throw new Error('Word 匯出失敗 HTTP ' + docxResponse.getResponseCode());
  }
  const docxBlob = docxResponse.getBlob().setName(baseName + '.docx');
  const docxFile = folder.createFile(docxBlob);
  docxFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);

  // 原始 Google Doc 僅為中繼產物，PDF/docx 都產出後即可刪除，避免 Drive 累積垃圾。
  try { file.setTrashed(true); } catch (e) { /* 忽略：不影響主要流程 */ }

  return {
    pdfUrl: 'https://drive.google.com/uc?export=download&id=' + pdfFile.getId(),
    docUrl: 'https://drive.google.com/uc?export=download&id=' + docxFile.getId(),
    fileNameBase: baseName,
    pdfBase64: Utilities.base64Encode(pdfBlob.getBytes()),
    docxBase64: Utilities.base64Encode(docxBlob.getBytes())
  };
}

function getOrCreateOutputFolder_() {
  const folders = DriveApp.getFoldersByName(DOC_OUTPUT_FOLDER_NAME);
  if (folders.hasNext()) return folders.next();
  return DriveApp.createFolder(DOC_OUTPUT_FOLDER_NAME);
}

function sanitizeFileName_(s) {
  return String(s).replace(/[\\/:*?"<>|]/g, '-');
}

function fmtMoney_(n) {
  n = Math.round(Number(n) || 0);
  const neg = n < 0;
  n = Math.abs(n);
  const s = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-$' : '$') + s;
}

function appendHeader_(body, quote) {
  const table = body.appendTable([['', '']]);
  table.setBorderWidth(0);
  const leftCell = table.getCell(0, 0);
  const rightCell = table.getCell(0, 1);
  leftCell.setWidth(330);
  rightCell.setWidth(190);

  leftCell.clear();
  let logoInserted = false;
  try {
    const imgBlob = UrlFetchApp.fetch(LOGO_URL).getBlob();
    const img = leftCell.appendImage(imgBlob);
    const ratio = img.getWidth() / img.getHeight();
    img.setHeight(26);
    img.setWidth(Math.round(26 * ratio));
    logoInserted = true;
  } catch (e) { /* 抓圖失敗就退回純文字標題 */ }
  if (!logoInserted) {
    leftCell.appendParagraph('凱文南坡萬實業社').editAsText().setBold(true).setFontSize(13);
  }
  leftCell.appendParagraph('KEVIN NUMBER 1 TAILORED.COCKTAIL')
    .editAsText().setFontSize(8).setForegroundColor('#A6824A');
  leftCell.appendParagraph('EST. 2023. TAIWAN')
    .editAsText().setFontSize(8).setForegroundColor('#A6824A');
  leftCell.appendParagraph('新北市新莊區化成路554巷37號　(02)8991-0068　統編 92719710')
    .editAsText().setFontSize(8).setForegroundColor('#A8A69C');

  rightCell.clear();
  const title = rightCell.appendParagraph('報　價　單');
  title.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
  title.editAsText().setBold(true).setFontSize(18);

  [
    '單號：' + (quote.quoteNo || '-'),
    '報價日：' + (quote.quoteDate || '-'),
    '有效至：' + (quote.expiryDate || '-')
  ].forEach(line => {
    const p = rightCell.appendParagraph(line);
    p.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
    p.editAsText().setFontSize(9).setForegroundColor('#6B6B63');
  });

  body.appendHorizontalRule();
}

function appendClientInfo_(body, quote) {
  // 批次標籤（前端存在 taglabel 特殊品項列）：與網頁預覽一致，印成客戶資料上方的一行小金字
  const tg = (quote.items || []).find(function (i) { return i.itemType === 'taglabel'; });
  if (tg && (tg.lot || tg.flavorList)) {
    const parts = [];
    if (tg.lot) parts.push(String(tg.lot));
    if (tg.flavorList) parts.push(String(tg.flavorList));
    body.appendParagraph(parts.join('　・　')).editAsText().setFontSize(9).setBold(true).setForegroundColor('#A6824A');
  }
  if (quote.quoteType === 'banquet' && quote.venue) {
    const line = '佈置地點：' + quote.venue + (quote.serviceTime ? '　供酒時間：' + quote.serviceTime : '');
    body.appendParagraph(line).editAsText().setFontSize(9).setForegroundColor('#6B6B63');
  }

  const fields = [
    ['客戶名稱', quote.clientName],
    ['聯絡人', quote.contactName],
    ['聯絡電話', quote.contactPhone],
    ['地址', quote.clientAddress],
    ['發票抬頭', quote.invoiceTitle],
    ['統一編號', quote.clientTaxId]
  ];
  fields.forEach(pair => {
    const label = pair[0], value = pair[1];
    if (value) {
      body.appendParagraph(label + '：' + value).editAsText().setFontSize(10);
    }
  });

  // v2.4：出貨地址與發票／聯絡地址不同時，才另外印一塊「出貨資訊」
  if (quote.shipAddress) {
    body.appendParagraph('');
    body.appendParagraph('出貨資訊（與聯絡地址不同）').editAsText().setBold(true).setForegroundColor('#7C5E32').setFontSize(10);
    const shipFields = [
      ['收件人', quote.shipContact],
      ['電話', quote.shipPhone],
      ['地址', quote.shipAddress]
    ];
    shipFields.forEach(pair => {
      const label = pair[0], value = pair[1];
      if (value) {
        body.appendParagraph(label + '：' + value).editAsText().setFontSize(10);
      }
    });
  }

  body.appendParagraph('');
}

/* 2026-12-04 單價打折（Molly：製程多產出的酒以 9 折賣給客戶）。前端「單價打折」欄存檔時：
   unitPrice＝折後單價（保留小數）、listPrice＝原單價、discount＝折數、docopts.pdisc=1。
   正式文件這一列的單價格印「原價（劃線）／N折 $折後價」，小計照存的 subtotal（已是折後價算的）。
   認定規則跟前端 loadQuoteIntoForm 一樣：有 pdisc 記號、不是公版單、原價>0、折數 1～9.9、原價×折數（小數 2 位）＝存的單價；
   廠務匯入的單（fxImportPricing_ 也會填 listPrice／discount，但沒有記號）照舊只印單價。回傳折數（0＝沒打折）。 */
function pdiscOfItem_(quote, it) {
  var dop = docOptsOf_(quote);
  if (!(dop.pdisc && String(dop.pdisc) !== '0' && String(dop.pdisc) !== 'N')) return 0;
  if (quote.quoteType === 'ownbrand' || quote.quoteType === 'ownlabel') return 0;
  var lp = Number(it.listPrice), n = Number(it.discount), up = Number(it.unitPrice) || 0;
  if (!(lp > 0) || !(n >= 1 && n < 10)) return 0;
  var calc = Math.round(lp * n / 10 * 100) / 100;
  return Math.abs(calc - up) < 0.005 ? n : 0;
}
/* 單價留到小數 2 位（225×9折＝202.5 印 $202.5，跟網頁預覽的 cvP 一樣；整數照舊 $450），千分位同 fmtMoney_ */
function fmtUnitPrice_(n) {
  n = Math.round((Number(n) || 0) * 100) / 100;
  var neg = n < 0; n = Math.abs(n);
  var parts = String(n).split('.');
  var s = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (parts[1] ? '.' + parts[1] : '');
  return (neg ? '-$' : '$') + s;
}

function appendBottleTable_(body, quote) {
  const items = quote.items || [];
  const _tx = taxDocInfo_(quote); const fm_ = function (n) { return fmtMoney_((Number(n) || 0) * _tx.f); };   // 2026-08-28 v68：未稅顯示金額換算
  const fmU_ = function (n) { return fmtUnitPrice_((Number(n) || 0) * _tx.f); };   // 2026-12-04：單價欄留小數（打折後 202.5 這種不能印成 $203）
  const bottleItems = items.filter(i => i.itemType === 'bottle');
  const extraItems = items.filter(i => i.itemType === 'extra');

  const hasLot = bottleItems.some(i => i.lot);
  const hasDed = bottleItems.some(i => Number(i.deduction));
  const hasLogo = bottleItems.some(i => Number(i.logoFee));

  const header = ['品名'];
  if (hasLot) header.push('批次');
  header.push('容量', '單價' + (_tx.excl ? '（未稅）' : ''));
  if (hasDed) header.push('前標費扣除');
  if (hasLogo) header.push('LOGO印刷費');
  header.push('瓶數', '小計');

  const rows = [header];
  const pdRows = [];   // 2026-12-04：[表格列索引, 原價字串長度]，建好表格後把原價劃線

  bottleItems.forEach(it => {
    const rowIdx = rows.length;
    const r = [it.name || '-'];
    if (hasLot) r.push(it.lot || '-');
    const pdN = pdiscOfItem_(quote, it);
    let priceCell = it.unitPrice ? fmU_(it.unitPrice) : '-';
    if (pdN > 0) { const orig = fmU_(it.listPrice); priceCell = orig + '\n' + pdN + '折 ' + fmU_(it.unitPrice); pdRows.push([rowIdx, orig.length]); }
    r.push(it.volume ? (it.volume + 'ml') : '-', priceCell);
    if (hasDed) r.push(Number(it.deduction) ? fm_(it.deduction) : '-');
    if (hasLogo) r.push(Number(it.logoFee) ? fm_(it.logoFee) : '-');
    r.push(String(it.qty || 0), fm_(it.subtotal));
    rows.push(r);
  });

  extraItems.forEach(it => {
    const r = new Array(header.length).fill('');
    r[0] = it.name || '-';
    r[header.length - 1] = fm_(it.subtotal);
    rows.push(r);
  });

  const table = body.appendTable(rows);
  styleItemsTable_(table);
  // 2026-12-04 單價打折：原價那一行劃線、灰字；「N折 $折後價」照常
  const priceCol = hasLot ? 3 : 2;
  pdRows.forEach(function (p) {
    try { table.getRow(p[0]).getCell(priceCol).editAsText().setStrikethrough(0, p[1] - 1, true).setForegroundColor(0, p[1] - 1, '#9A968C'); } catch (e) {}
  });
}

function appendBanquetTable_(body, quote) {
  const items = quote.items || [];
  const _tx = taxDocInfo_(quote); const fm_ = function (n) { return fmtMoney_((Number(n) || 0) * _tx.f); };   // 2026-08-28 v68：未稅顯示金額換算
  const header = ['項目', '數量', '單位', '單價' + (_tx.excl ? '（未稅）' : ''), '小計'];
  const rows = [header];

  items.filter(i => i.itemType === 'banquet_group').forEach(it => {
    const name = it.flavorList ? (it.name + '（' + it.flavorList + '）') : it.name;
    rows.push([
      name || '-', String(it.qty || 0), it.unit || '杯',
      it.unitPrice ? fm_(it.unitPrice) : '-', fm_(it.subtotal)
    ]);
  });

  items.filter(i => i.itemType === 'banquet_free').forEach(it => {
    // 免費列（noCharge='Y'）：與網頁預覽一致，印「免費（原價 $X）」而不是 $0；原價借放在 deduction 欄。
    // 備註借放在 flavorList 欄，接在品名下一行。
    const isFree = String(it.noCharge || '').toUpperCase() === 'Y';
    const orig = Number(it.deduction) || 0;
    const nameCell = (it.name || '-') + (it.flavorList ? ('\n' + it.flavorList) : '');
    rows.push([
      nameCell, String(it.qty || 0), it.unit || '-',
      it.unitPrice ? fm_(it.unitPrice) : '-',
      isFree ? ('免費' + (orig ? ('（原價 ' + fm_(orig) + '）') : '')) : fm_(it.subtotal)
    ]);
  });

  if (quote.svcMode) {
    // 服務費拆項（svcdetail 特殊列）：有存拆項就照「單價（調酒師費＋車馬費）× 人數」印，與網頁預覽一致；沒有就退回舊的一筆總額
    const label = SVC_LABEL_MAP_[quote.svcMode] || '調酒師服務費';
    const sd = items.find(function (i) { return i.itemType === 'svcdetail'; });
    if (sd) {
      const a1 = Number(sd.unitPrice) || 0, a2 = Number(sd.deduction) || 0, q = Number(sd.qty) || 1;
      const per = a1 + (quote.svcMode === 'travel' ? a2 : 0);
      rows.push([label, String(q), '位', fm_(per), fm_(quote.svcAmount)]);
    } else {
      rows.push([label, '1', '-', fm_(quote.svcAmount), fm_(quote.svcAmount)]);
    }
  }

  items.filter(i => i.itemType === 'banquet_addon').forEach(it => {
    rows.push([
      it.name || '-', String(it.qty || 0), it.unit || '-',
      it.unitPrice ? fm_(it.unitPrice) : '-', fm_(it.subtotal)
    ]);
  });

  styleItemsTable_(body.appendTable(rows));
}

function styleItemsTable_(table) {
  table.setBorderColor('#E5E2D8').setBorderWidth(1);
  const headerRow = table.getRow(0);
  for (let c = 0; c < headerRow.getNumCells(); c++) {
    const cell = headerRow.getCell(c);
    cell.setBackgroundColor('#22241F');
    cell.editAsText().setForegroundColor('#FFFFFF').setBold(true).setFontSize(9);
  }
  for (let r = 1; r < table.getNumRows(); r++) {
    const row = table.getRow(r);
    for (let c = 0; c < row.getNumCells(); c++) {
      row.getCell(c).editAsText().setFontSize(10);
    }
  }
}

function appendTotals_(body, quote) {
  /* 2026-08-28 v64：報價單勾了「不顯示總計區」（docopts.hideTotals）就整塊不印，品項表照印 */
  var _dop = docOptsOf_(quote);
  if (_dop.hideTotals && String(_dop.hideTotals) !== '0' && String(_dop.hideTotals) !== 'N') return;
  var _tx = taxDocInfo_(quote);   // 2026-08-28 v68：未稅顯示（docopts.taxDisplay='excl'）
  if (_tx.excl) {
    body.appendParagraph('');
    addTotalLine_(body, '合計（未稅）', quote.itemsSubtotal, true);
    var _fs = (quote.items || []).find(function (i) { return i.itemType === 'freeship'; });
    var _fsA = _fs ? (Number(_fs.deduction) || Number(_fs.unitPrice) || 0) : 0;
    if (_fsA > 0) {
      var _pf = body.appendParagraph('免運優惠：' + fmtMoney_(_fsA * _tx.f) + '（本次免收運費，不列入應付）');
      _pf.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
      _pf.editAsText().setFontSize(10).setForegroundColor('#A6824A');
    }
    var _pn = body.appendParagraph('以上金額為未稅價，營業稅' + (_tx.rate > 0 ? ('（' + _tx.rate + '%）') : '') + '另計。');
    _pn.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
    _pn.editAsText().setFontSize(10).setForegroundColor('#6B6B63');
    return;
  }
  body.appendParagraph('');
  const subLabel = quote.priceMode === 'inc' ? '品項合計（未稅，自動回算）' : '品項合計（未稅）';
  addTotalLine_(body, subLabel, quote.itemsSubtotal, false);

  if (Number(quote.taxRate) > 0) {
    const taxLabel = quote.priceMode === 'inc' ? '其中稅額' : ('加計稅額（' + quote.taxRate + '%）');
    addTotalLine_(body, taxLabel, quote.taxAmount, false);
  }

  if (Number(quote.extrasTotal)) {   // 原本只有 quoteType==='bottle' 會印，公版買斷/客製標/寄售單的額外費用合計會漏印
    addTotalLine_(body, '額外費用', quote.extrasTotal, false);
  }

  // 免運優惠（前端存在 freeship 特殊品項列，金額放 deduction）：顯示用、不計入總計，與網頁預覽一致
  const fs = (quote.items || []).find(function (i) { return i.itemType === 'freeship'; });
  const fsAmt = fs ? (Number(fs.deduction) || Number(fs.unitPrice) || 0) : 0;
  if (fsAmt > 0) {
    const p = body.appendParagraph('免運優惠：' + fmtMoney_(fsAmt) + '（本次免收運費，不列入應付）');
    p.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
    p.editAsText().setFontSize(10).setForegroundColor('#A6824A');
  }

  addTotalLine_(body, '總計', quote.grandTotal, true);
}

function addTotalLine_(body, label, amount, isGrand) {
  const p = body.appendParagraph(label + '：' + fmtMoney_(amount));
  p.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
  if (isGrand) {
    p.editAsText().setBold(true).setFontSize(13).setForegroundColor('#A6824A');
  } else {
    p.editAsText().setFontSize(10).setForegroundColor('#6B6B63');
  }
}

function appendPaymentSection_(body, quote) {
  const detail = quote.paymentDetail;
  if (!detail) return;
  body.appendParagraph('');
  body.appendParagraph('付款條件').editAsText().setBold(true).setForegroundColor('#7C5E32').setFontSize(11);
  /* 複檢 2026-08-06 #27：原本只 split('<br>') 這一種寫法。自訂條款（Tab3）或公司主檔的
     default_pay_terms 若手填了 <br/>、<BR>、<p> 之類，會照字面印進正式 PDF（網頁預覽走
     innerHTML 看不出來）。這裡改成容忍各種換行標籤，並把殘留的其他標籤與常見 HTML 實體
     清掉，正式文件不會出現裸標籤。 */
  String(detail)
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/?\s*(p|div|li)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .split('\n').forEach(line => {
      line = line.trim();
      if (!line) return;
      body.appendParagraph(line).editAsText().setFontSize(10);
    });
}

function appendNotesSection_(body, quote) {
  body.appendParagraph('');
  if (quote.remark) {
    body.appendParagraph(quote.remark).editAsText().setFontSize(9).setForegroundColor('#6B6B63');
  }
  [
    '以下客戶簡稱甲方，凱文南坡萬實業社簡稱乙方。雙方確認此報價單內容無誤並於雙方各執一份，以維雙方權利。',
    '匯款資訊：陽信銀行中興分行 (108)　02142-00230-91　凱文南坡萬實業社',
    '匯款完成後，敬請提供轉帳截圖或帳號後五碼，以便核對入帳，謝謝。'
  ].forEach(line => {
    body.appendParagraph(line).editAsText().setFontSize(9).setForegroundColor('#6B6B63');
  });
}

// ===================================================================
// 工具函式：手動在 Apps Script 編輯器執行，設定 PIN 碼
// 使用方式：把下面 'YOUR_PIN_HERE' 換成你自己的 PIN，執行此函式一次即可
// ===================================================================
function setPinCode() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('PIN_CODE', 'YOUR_PIN_HERE'); // <-- 在這裡填入你的 PIN，執行一次後可以把這行刪掉或改回佔位字
  return 'PIN code set.';
}

