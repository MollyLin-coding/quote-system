/* 客戶管理（2026-12-10 改版：階段 1b 客戶主檔改由廠務供應，報價系統這邊只能看）前端離線測試
   ・主檔優先合併（主檔有填蓋掉報價單推算、主檔沒填用報價單補）；主檔有、沒開過單的客戶也要出現
   ・廠務寫法對照（aliases）：舊名的報價單歸到同一個客戶（例：享天地有限公司 → KKBar）
   ・編輯／新增／停用／從報價單匯入 → 一律改開廠務系統，不送任何寫入
   ・報價單填寫頁「選既有客戶」下拉帶入照舊
   ・存單後不再跳主檔比對提醒
   ・後端舊版（不認得 getCustomers）也不能壞
   檔案用 Playwright route 直接從本機讀，不用開測試伺服器。 */
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const fs = require('fs'), path = require('path');
const ROOT = __dirname;
const MIME = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml', '.json':'application/json' };

const QUOTES = [
  { quoteNo:'20260701-01', quoteType:'bottle', clientName:'滿枝枒', contactName:'王小明', contactPhone:'0912-111-111',
    clientTaxId:'12345678', clientAddress:'台中市舊地址', invoiceTitle:'滿枝枒有限公司',
    quoteDate:'2026-07-01', grandTotal:12000, status:'', createdAt:'2026-07-01' },
  { quoteNo:'20260702-01', quoteType:'banquet', clientName:'有趣市集', contactName:'李小華', contactPhone:'0922-222-222',
    quoteDate:'2026-07-02', grandTotal:16800, status:'', createdAt:'2026-07-02' },
  { quoteNo:'20260703-01', quoteType:'bottle', clientName:'享天地有限公司', contactName:'小六', contactPhone:'0911-000-000',
    quoteDate:'2026-07-03', grandTotal:16000, status:'', createdAt:'2026-07-03' },
];
let CUSTOMERS = [
  { customer_id:'CU-001', name:'滿枝枒', contact:'王大明', phone:'0912-000-000', email:'mz@example.com',
    tax_id:'12345678', invoice_title:'', address:'', ship_contact:'', ship_phone:'', ship_address:'',
    pay_habit:'30/70', tags:'通路,婚宴', note:'開發票前先確認抬頭', active:'Y' },
  { customer_id:'CU-002', name:'新朋友酒吧', contact:'陳老闆', phone:'0933-333-333', email:'', tax_id:'',
    invoice_title:'', address:'台北市新生南路', ship_contact:'', ship_phone:'', ship_address:'',
    pay_habit:'', tags:'餐廳', note:'', active:'Y' },
  { customer_id:'CU-8f28aa44', name:'KKBar', contact:'小六', phone:'0911-000-000', email:'', tax_id:'90495806',
    invoice_title:'享天地有限公司', address:'', ship_contact:'', ship_phone:'', ship_address:'',
    pay_habit:'', tags:'', note:'', active:'Y' },
];
const ALIASES = [ { alias:'享天地有限公司', customer_id:'CU-8f28aa44', source:'廠務寫法對照' } ];

function respond(action, body){
  switch(action){
    case 'getQuotes':          return { ok:true, quotes:QUOTES };
    case 'listCustomQuotes':   return { ok:true, quotes:[] };
    case 'getOrderStatusList': return { ok:true, orders:[] };
    case 'getVerifications':   return { ok:true, records:[], summary:{} };
    case 'listVerifyForms':    return { ok:true, records:[], summary:{} };
    case 'listShipments':      return { ok:true, shipments:[] };
    case 'listCalendarItems':  return { ok:true, items:[] };
    case 'getCompanyData':     return { ok:true, companies:[], products:[], rules:[] };
    case 'getOwnbrandProducts':return { ok:true, products:[] };
    case 'getOwnbrandTiers':   return { ok:true, tiers:[], terms:{} };
    case 'getTodayDigest':     return { ok:true, today:'2026-07-26', ship_due:[], final_due:[], no_scan:[], no_invoice:[], calendar:[], warnings:[] };
    case 'getCustomers':       return { ok:true, customers:CUSTOMERS.filter(c=>String(c.active).toUpperCase()!=='N'), aliases:ALIASES };
    case 'saveCustomer': {
      const c = body.customer || {};
      let row = c.customer_id ? CUSTOMERS.find(x=>x.customer_id===c.customer_id) : null;
      if(!row) row = CUSTOMERS.find(x=>String(x.name).replace(/\s/g,'')===String(c.name||'').replace(/\s/g,''));
      if(!row){ row={ customer_id:'CU-NEW', name:'', active:'Y' }; CUSTOMERS.push(row); }
      Object.keys(c).forEach(k=>{ if(k!=='customer_id') row[k]=c[k]; });
      return { ok:true, customer:row };
    }
    case 'deleteCustomer': {
      const row = CUSTOMERS.find(x=>x.customer_id===body.customer_id);
      if(row) row.active='N';
      return { ok:true, deleted:'soft' };
    }
    case 'seedCustomersFromQuotes': {
      CUSTOMERS.push({ customer_id:'CU-003', name:'有趣市集', contact:'李小華', phone:'0922-222-222',
        email:'', tax_id:'', invoice_title:'', address:'', ship_contact:'', ship_phone:'', ship_address:'',
        pay_habit:'', tags:'', note:'（由既有報價單自動建立）', active:'Y' });
      return { ok:true, added:1, skipped:2, names:['有趣市集'] };
    }
    case 'createQuote':        return { ok:true, quoteNo:'20260726-01' };
    case 'updateQuote':        return { ok:true, quoteNo:'20260701-01' };
    case 'getQuoteById':       return { ok:true, quote:QUOTES[0], items:[] };
    default:                   return { ok:true };
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
  const errors = [], results = [];
  const check = (name, cond) => results.push([cond ? 'PASS' : 'FAIL', name]);
  const isNoise = t => /Failed to load resource|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|favicon/i.test(t);
  let LOG = [], SENT = [];
  const reset = () => { LOG = []; SENT = []; };
  const sentOf = a => SENT.filter(x => x.action === a);
  const WRITES = ['saveCustomer','deleteCustomer','seedCustomersFromQuotes'];

  async function setup(page, respondFn){
    await page.route('http://localhost:8899/**', async route => {
      const u = new URL(route.request().url());
      const f = path.join(ROOT, decodeURIComponent(u.pathname));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return route.fulfill({ status:404, body:'' });
      await route.fulfill({ status:200, contentType: MIME[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    });
    await page.route('**/script.google.com/**', async route => {
      let b = {}; try { b = JSON.parse(route.request().postData() || '{}'); } catch (e) {}
      LOG.push(b.action); SENT.push(b);
      if (b.action === 'batch') (b.calls || []).forEach(c => { LOG.push(c.action); SENT.push(c); });
      const payload = b.action === 'batch' ? { ok:true, results:(b.calls||[]).map(c => respondFn(c.action, c)) } : respondFn(b.action, b);
      await route.fulfill({ status:200, headers:{'Access-Control-Allow-Origin':'*'}, contentType:'application/json', body:JSON.stringify(payload) });
    });
    await page.addInitScript(() => { window.__OPENED = []; window.open = (u) => { window.__OPENED.push(String(u)); return null; }; });
    await page.goto('http://localhost:8899/index.html');
    await page.evaluate(() => { document.getElementById('login-overlay').style.display = 'none'; AUTH_TOKEN = 'test-token'; PREFETCH_DONE = true; window.confirm = () => true; });
  }

  const page = await browser.newPage();
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !isNoise(m.text())) errors.push('CONSOLE: ' + m.text()); });
  await setup(page, respond);

  /* ---------- 1. 主檔優先合併 ＋ 寫法對照 ---------- */
  await page.evaluate(() => gotoPage('customer'));
  await page.waitForTimeout(700);
  const d = await page.evaluate(() => CUS_DATA.map(c => ({ name:c.name, hasMaster:!!c.master, id:c.id, contact:c.contact, phone:c.phone,
    email:c.email, address:c.address, invoiceTitle:c.invoiceTitle, payHabit:c.payHabit, tags:c.tags, note:c.note, count:c.count })));
  const by = n => d.find(c => c.name === n);
  check('客戶數＝4（滿枝枒、有趣市集、KKBar、新朋友酒吧）', d.length === 4);
  check('主檔的電話蓋掉報價單那組', by('滿枝枒') && by('滿枝枒').phone === '0912-000-000');
  check('主檔沒填的地址用報價單補', by('滿枝枒') && by('滿枝枒').address === '台中市舊地址');
  check('主檔專屬欄位讀得到（付款習慣、標籤、備註）', by('滿枝枒') && by('滿枝枒').payHabit === '30/70' && by('滿枝枒').tags === '通路,婚宴' && by('滿枝枒').note === '開發票前先確認抬頭');
  check('沒主檔的客戶 hasMaster＝false', by('有趣市集') && by('有趣市集').hasMaster === false);
  check('只有主檔、沒開過單的客戶也在清單', by('新朋友酒吧') && by('新朋友酒吧').count === 0);
  check('舊名「享天地有限公司」的報價單歸到 KKBar', by('KKBar') && by('KKBar').hasMaster && by('KKBar').count === 1);
  check('清單不會另外多出「享天地有限公司」', !by('享天地有限公司'));
  check('清單列數＝4', await page.evaluate(() => document.querySelectorAll('#cus-body tr').length === 4));

  /* ---------- 2. 畫面上的按鈕都改成到廠務修改 ---------- */
  const bodyHtml = await page.evaluate(() => document.getElementById('cus-body').innerHTML);
  check('清單每列有「到廠務修改」', (bodyHtml.match(/到廠務修改/g) || []).length === 4);
  check('清單不再有「編輯」鈕', !/>編輯</.test(bodyHtml));
  check('頁首按鈕是「到廠務新增／修改客戶」', await page.evaluate(() => document.body.innerHTML.includes('到廠務新增／修改客戶')));
  check('頁首不再有「從報價單匯入」', await page.evaluate(() => !document.body.innerHTML.includes('從報價單匯入')));
  await page.evaluate(() => cusOpen(cusKey('滿枝枒')));
  await page.waitForTimeout(150);
  const det = await page.evaluate(() => document.getElementById('cus-detail').textContent);
  check('明細顯示主檔資料（Email、付款習慣）', det.includes('mz@example.com') && det.includes('30/70'));
  check('明細鈕是「到廠務修改客戶資料」', det.includes('到廠務修改客戶資料'));
  check('明細不再有「編輯客戶資料／建立客戶主檔」', !det.includes('編輯客戶資料') && !det.includes('建立客戶主檔'));
  await page.evaluate(() => cusCloseDetail());

  /* ---------- 3. 編輯／新增／停用／匯入 → 開廠務，不送寫入 ---------- */
  reset();
  await page.evaluate(async () => { window.__OPENED = []; openCusEdit(cusKey('滿枝枒')); openCusEdit(''); await cusSeedFromQuotes(); cusGoFactory(); });
  await page.waitForTimeout(400);
  const opened = await page.evaluate(() => window.__OPENED);
  check('每個入口都開廠務系統（4 次）', opened.length === 4 && opened.every(u => u === 'https://mollylin-coding.github.io/recipe/'));
  check('編輯視窗不會打開', await page.evaluate(() => { const o = document.getElementById('cus-edit-overlay'); return !o || o.style.display !== 'flex'; }));
  check('沒有送出任何客戶寫入', WRITES.every(a => sentOf(a).length === 0));

  /* ---------- 4. 報價單填寫頁的選客戶下拉 ---------- */
  await page.evaluate(() => gotoPage('new'));
  await page.waitForTimeout(300);
  const opts = await page.evaluate(() => Array.from(document.getElementById('f-cuspick').options).map(o => o.value + '|' + o.textContent));
  check('下拉有主檔客戶（滿枝枒、KKBar）', opts.some(o => o.includes('滿枝枒')) && opts.some(o => o.includes('KKBar')));
  check('下拉第一項是不帶入', opts[0].startsWith('|'));
  reset();
  await page.evaluate(() => { document.getElementById('f-cuspick').value='CU-001'; pickQuoteCustomer(); });
  await page.waitForTimeout(150);
  check('選客戶帶入名稱、主檔電話、聯絡人、統編', await page.evaluate(() =>
    document.getElementById('f-cli').value === '滿枝枒' && document.getElementById('f-ph').value === '0912-000-000' &&
    document.getElementById('f-con').value === '王大明' && document.getElementById('f-tax').value === '12345678'));
  /* 12/2 起選客戶會讀這位客戶最近一張報價單（沿用付款條件，17_quote_ux.js），所以只會有讀取、不會有寫入 */
  check('選客戶只讀（getQuotes／getQuoteById），不送任何寫入', LOG.every(a => ['getQuotes','getQuoteById'].includes(a)));
  await page.evaluate(() => { newQuote(); });
  await page.waitForTimeout(200);
  check('開新單後下拉歸零', await page.evaluate(() => document.getElementById('f-cuspick').value === ''));

  /* ---------- 5. 存單後不再跳主檔比對提醒 ---------- */
  await page.evaluate(() => { gotoPage('new'); document.getElementById('f-cli').value='滿枝枒'; document.getElementById('f-ph').value='0911-555-666'; });
  reset();
  await page.evaluate(async () => { await saveQuote(); });
  await page.waitForTimeout(800);
  check('存單有送 createQuote／updateQuote', LOG.includes('createQuote') || LOG.includes('updateQuote'));
  check('存單後不跳主檔比對提醒', await page.evaluate(() => { const o = document.getElementById('cus-sync-overlay'); return !o || o.style.display !== 'flex'; }));
  check('存單不會送 saveCustomer', sentOf('saveCustomer').length === 0);
  await page.evaluate(() => cusSyncPrompt({ clientName:'路過酒吧', contactPhone:'0955-000-111' }));
  check('直接呼叫 cusSyncPrompt 也不會跳提醒', await page.evaluate(() => { const o = document.getElementById('cus-sync-overlay'); return !o || o.style.display !== 'flex'; }));

  /* ---------- 6. 後端還沒有客戶主檔（舊版）也不能壞 ---------- */
  const p2 = await browser.newPage();
  p2.on('pageerror', e => errors.push('PAGEERROR(p2): ' + e.message));
  await setup(p2, (a, b) => a === 'getCustomers' ? { ok:false, error:'Unknown action: getCustomers' } : respond(a, b));
  await p2.evaluate(async () => { gotoPage('customer'); await loadCustomers(); });
  await p2.waitForTimeout(400);
  check('後端不認得 getCustomers 時客戶頁照樣有資料（3 位，只有報價單）', await p2.evaluate(() => CUS_DATA && CUS_DATA.length === 3));
  check('後端不認得 getCustomers 時全部顯示未建主檔', await p2.evaluate(() => CUS_DATA.every(c => !c.master)));

  console.log('\n=== 測試結果 ===');
  results.forEach(r => console.log(r[0], r[1]));
  const fails = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n共 ${results.length} 項，${fails} 項失敗`);
  console.log(errors.length ? 'JS ERRORS:\n' + errors.join('\n') : 'NO JS ERRORS');
  await browser.close();
  process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
})();
