/* 2026-12-01 報價系統複檢（重複單／金額不正確）—— 前端（playwright，本機 http://localhost:8899）
   A) 報價單表單「這張是改版：存檔後取代舊單」：老闆才看得到、跟純報價互斥、單號沒填好不存、存好才問、確認視窗列出要搬什麼、
      驗收單另外問、取消就不做、失敗講明；複製帶好舊單號（不勾）；一般帳號藏起來也不會誤觸
   B) 訂單追蹤上方「廠務有單、還沒對到報價單」：老闆才顯示、連到既有報價單（候選只列可連的單、同客戶在前）、建立報價單後打開、
      同步時提醒清單變多才講一聲
   C) 驗收單「取代舊留底」改走 replaceVerifyForm：不再分兩次叫；有取代＝成功提示；沒找到舊的＝警告；失敗＝講明原本那筆還在
*/
const { chromium } = require('/opt/node-tools/node_modules/playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  const isNoise = t => /Failed to load resource|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|favicon/i.test(t);
  page.on('console', m => { if (m.type() === 'error' && !isNoise(m.text())) errors.push('CONSOLE: ' + m.text()); });
  page.route('**/script.google.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, users: [], list: [] }) }));
  await page.goto('http://localhost:8899/index.html');
  await page.waitForFunction(() => { const s = document.getElementById('login-user'); return !s || !/載入中/.test(s.innerHTML); }, { timeout: 15000 }).catch(() => {});
  const results = []; const check = (n, c, info) => results.push([c ? 'PASS' : 'FAIL', n, c ? '' : (info || '')]);

  // ── A 取代舊單 ──
  const a = await page.evaluate(async () => {
    document.getElementById('login-overlay').style.display = 'none';
    AUTH_TOKEN = 't'; USER_ROLE = 'owner';
    const out = {};
    window.CALLS = []; window.TOASTS = []; window.ALERTS = []; window.CONFIRMS = []; window.CF = [];
    window.toast = (m, t) => window.TOASTS.push([String(m), t || '']);
    window.alert = m => window.ALERTS.push(String(m));
    window.confirm = m => { window.CONFIRMS.push(String(m)); return window.CF.length ? window.CF.shift() : true; };
    window.loadOrders = async () => [];
    const QUOTES = [{ quoteNo: '20261027-01', clientName: 'babyface', grandTotal: 61200, status: '草稿', createdBy: 'Vic' }, { quoteNo: '20261109-03', clientName: 'babyface', grandTotal: 57560, status: '草稿', createdBy: 'Kevin' }, { quoteNo: '20261101-01', clientName: '別家', grandTotal: 1000, status: '純報價' }];
    window.DRY = null; window.REAL = null;
    window.apiCall = async (p) => {
      window.CALLS.push(JSON.parse(JSON.stringify(p)));
      if (p.action === 'createQuote') return { ok: true, quoteNo: '20261201-09' };
      if (p.action === 'updateQuote') return { ok: true, quoteNo: p.quoteNo };
      if (p.action === 'getQuotes') return { ok: true, quotes: QUOTES };
      if (p.action === 'getQuoteById') return { ok: true, quote: { quoteNo: p.quoteNo, quoteType: 'bottle', clientName: 'babyface', items: [], quoteDate: '2026-10-27' } };
      if (p.action === 'replaceQuote') return p.dry === '1' ? window.DRY : window.REAL;
      return { ok: true, orders: [], quotes: [], records: [], customers: [] };
    };
    const blk = document.getElementById('replace-block');
    out.ownerVisible = !!blk && getComputedStyle(blk).display !== 'none';
    gotoPage('new');
    document.getElementById('f-cli').value = 'babyface';
    // 純報價 ↔ 取代 互斥
    const qo = document.getElementById('f-quoteonly'), rp = document.getElementById('f-replace');
    qo.checked = true; onQuoteOnlyChange();
    rp.checked = true; onReplaceChange(true);
    await new Promise(r => setTimeout(r, 50));
    out.mutex1 = { qo: qo.checked, rowShown: document.getElementById('f-replace-row').style.display === 'flex', toast: window.TOASTS.map(t => t[0]).join('|') };
    out.list = [...document.querySelectorAll('#f-replace-list option')].map(o => o.value);
    qo.checked = true; onQuoteOnlyChange();
    out.mutex2 = { rp: rp.checked };
    rp.checked = true; onReplaceChange(true); qo.checked = false;
    // 單號沒填 → 不存
    window.CALLS = []; window.TOASTS = [];
    document.getElementById('f-replace-no').value = '';
    await saveQuote();
    out.noNo = { create: window.CALLS.some(c => c.action === 'createQuote'), toast: window.TOASTS.map(t => t[0]).join('|') };
    // 正常：存好 → 預覽 → 確認 → 驗收單問「不搬」→ 正式執行
    document.getElementById('f-replace-no').value = '20261027-01'; onReplaceChange(false);
    out.info = document.getElementById('f-replace-info').textContent;
    window.DRY = { ok: true, dry: true, old: { no: '20261027-01', client: 'babyface', gt: 61200, by: 'Vic', status: '草稿' }, 'new': { no: '20261201-09', client: 'babyface', gt: 57560 }, to_order: false,
      os: { carry: [{ field: 'deposit_amt', label: '訂金', value: '29800' }, { field: 'deposit_date', label: '訂金收款日', value: '2026-11-02' }, { field: 'status', label: '進度', value: 'production' }], create: true, grand_total: 57560 },
      link: { factory_order_no: '261027-002', factory_ai: '20261027-01' }, ship_move: 1, inv_move: 0, vf: { count: 2, qty: 128, move: false, new_count: 0 },
      warn: ['訂金 29800＋尾款 27760＝57560，跟新單總計 57000 不一樣，請到「訂單追蹤」確認', '舊單有 2 張驗收單留底（共 128 瓶）沒有搬：跟著舊單作廢，新單的「已出貨」不會算到'] };
    window.REAL = Object.assign({}, window.DRY, { dry: false, done: ['訂單追蹤', '廠務連結 261027-002', '出貨紀錄 1 筆', '舊單作廢'], link_result: { factory_order_no: '261027-002', factory_ai: '20261027-01', factory_updated: false },
      warn: window.DRY.warn.concat(['廠務訂單 261027-002 的「對應報價單號」還是 20261027-01（廠務那邊改不了），報價系統這邊已經改認 20261201-09，同步、更新廠務訂單都照常']) });
    window.CALLS = []; window.TOASTS = []; window.CONFIRMS = []; window.ALERTS = []; window.CF = [true, false];
    await saveQuote();
    const rq = window.CALLS.filter(c => c.action === 'replaceQuote');
    const ci = window.CALLS.findIndex(c => c.action === 'createQuote'), di = window.CALLS.findIndex(c => c.action === 'replaceQuote');
    out.run = { n: rq.length, dry: rq[0] && rq[0].dry, old: rq[0] && rq[0].old_no, neu: rq[0] && rq[0].new_no, moveVf: rq[1] && rq[1].move_vf, order: ci >= 0 && di > ci,
      c1: window.CONFIRMS[0] || '', c2: window.CONFIRMS[1] || '', alert: window.ALERTS.join('||'), toast: window.TOASTS.map(t => t[0]).join('|'),
      reset: !rp.checked && document.getElementById('f-replace-no').value === '' };
    // 第一個確認按取消 → 不執行
    rp.checked = true; onReplaceChange(false); document.getElementById('f-replace-no').value = '20261027-01';
    window.CALLS = []; window.TOASTS = []; window.CONFIRMS = []; window.CF = [false];
    await saveQuote();
    out.cancel = { n: window.CALLS.filter(c => c.action === 'replaceQuote').length, toast: window.TOASTS.map(t => t[0]).join('|'), saved: window.CALLS.some(c => c.action === 'updateQuote') };
    // 預覽就失敗 → 講明、不執行
    window.DRY = { ok: false, error: '新單 20261201-09 已經連著廠務訂單 261130-009，舊單連的是 261027-002：一張報價單只能連一張廠務訂單' };
    window.CALLS = []; window.ALERTS = [];
    await saveQuote();
    out.dryFail = { n: window.CALLS.filter(c => c.action === 'replaceQuote').length, alert: window.ALERTS[0] || '' };
    // 正式執行失敗 → 講明
    window.DRY = Object.assign({}, window.REAL, { dry: true, vf: { count: 0, qty: 0, move: false }, warn: [] }); window.REAL = { ok: false, error: '做到一半失敗：鎖逾時。已完成：（還沒動到資料）；舊單還沒作廢，可以再按一次' };
    window.CALLS = []; window.ALERTS = []; window.CF = [true];
    await saveQuote();
    out.realFail = { alert: window.ALERTS[0] || '', kept: rp.checked };
    // 自己取代自己 → 擋
    rp.checked = true; onReplaceChange(false); document.getElementById('f-replace-no').value = '20261201-09'; window.TOASTS = []; window.CALLS = [];
    await saveQuote();
    out.self = { saved: window.CALLS.some(c => /Quote$/.test(c.action) && c.action !== 'getQuotes'), toast: window.TOASTS.map(t => t[0]).join('|') };
    // 複製 → 舊單號帶好、不勾
    FORM_DIRTY = false;
    await recCopyQuote('20261027-01');
    out.copy = { no: document.getElementById('f-replace-no').value, checked: document.getElementById('f-replace').checked };
    // 一般帳號：藏起來；就算勾著也不會取代
    rp.checked = true; document.getElementById('f-replace-no').value = '20261027-01';
    setUser('general', '阿軒'); applyRoleUI();
    await new Promise(r => setTimeout(r, 200));
    updateOrdProgVisibility();
    out.general = { hidden: getComputedStyle(blk).display === 'none', want: rqWanted(), checked: rp.checked };
    setUser('owner', 'Molly');
    return out;
  });
  check('A1 老闆帳號看得到「取代舊單」區塊', a.ownerVisible);
  check('A2 先勾純報價再勾取代 → 純報價自動取消、單號列出現、有提示；舊單下拉同客戶在前、不含自己', a.mutex1.qo === false && a.mutex1.rowShown && /純報價單」的勾已經取消/.test(a.mutex1.toast) && a.list[0] === '20261109-03' && a.list.indexOf('20261027-01') >= 0, JSON.stringify(a.mutex1) + JSON.stringify(a.list));
  check('A3 勾著取代再勾純報價 → 取代自動取消', a.mutex2.rp === false);
  check('A4 勾了取代、舊單號沒填 → 不存、提示', !a.noNo.create && /請填要取代的舊單單號/.test(a.noNo.toast), JSON.stringify(a.noNo));
  check('A5 輸入舊單號 → 顯示客戶／金額／誰開的', /babyface/.test(a.info) && /61,200/.test(a.info) && /Vic/.test(a.info), a.info);
  check('A6 先存報價單、再預覽（dry）、確認後正式執行（同一組單號）', a.run.n === 2 && a.run.dry === '1' && a.run.old === '20261027-01' && a.run.neu === '20261201-09' && a.run.order, JSON.stringify(a.run));
  check('A7 確認視窗列出：舊單作廢可救回、帶過來的訂單追蹤欄位（金額／日期／進度）、廠務訂單改連、出貨紀錄、金額提醒；驗收單不在這裡講', /舊單 20261027-01 作廢/.test(a.run.c1) && /可救回|要救回/.test(a.run.c1) && /訂金 \$29,800/.test(a.run.c1) && /訂金收款日 2026-11-02/.test(a.run.c1) && /進度/.test(a.run.c1) && /廠務訂單 261027-002 改連到 20261201-09（含 1 筆出貨紀錄）/.test(a.run.c1) && /跟新單總計 57000 不一樣/.test(a.run.c1) && !/驗收單留底/.test(a.run.c1), a.run.c1);
  check('A8 驗收單另外問（講明重複算的風險）；按取消＝不搬', /2 張驗收單留底（共 128 瓶）/.test(a.run.c2) && /重複算/.test(a.run.c2) && a.run.moveVf === '', a.run.c2);
  check('A9 成功：提示、只把確認視窗沒列過的提醒（廠務對應報價單號改不了）跳出來；勾選與單號清掉', /已取代：20261027-01 作廢/.test(a.run.toast) && /改不了/.test(a.run.alert) && !/57000/.test(a.run.alert) && a.run.reset, a.run.alert + ' | ' + a.run.toast);
  check('A10 第一個確認按取消 → 報價單照存、不執行取代、講明舊單沒動', a.cancel.saved && a.cancel.n === 1 && /沒有取代/.test(a.cancel.toast), JSON.stringify(a.cancel));
  check('A11 預覽就失敗（例：新單已連另一張廠務單）→ 跳出原因、說舊單沒動、不執行', a.dryFail.n === 1 && /一張報價單只能連一張廠務訂單/.test(a.dryFail.alert) && /舊單沒有動/.test(a.dryFail.alert), JSON.stringify(a.dryFail));
  check('A12 正式執行失敗 → 跳出原因（舊單還沒作廢）', /取代舊單失敗/.test(a.realFail.alert) && /舊單還沒作廢/.test(a.realFail.alert), a.realFail.alert);
  check('A13 舊單號填成這張自己 → 不存、提示', !a.self.saved && /不能是這張自己/.test(a.self.toast), JSON.stringify(a.self));
  check('A14 報價紀錄「複製」→ 舊單號先填好、但不幫她勾', a.copy.no === '20261027-01' && a.copy.checked === false, JSON.stringify(a.copy));
  check('A15 一般帳號：區塊藏起來、勾選清掉、存檔不會取代', a.general.hidden && a.general.want === null && a.general.checked === false, JSON.stringify(a.general));

  // ── B 廠務提醒清單 ──
  const b = await page.evaluate(async () => {
    const out = {};
    AUTH_TOKEN = 't'; USER_ROLE = 'owner';
    window.CALLS = []; window.TOASTS = []; window.CONFIRMS = []; window.CF = [];
    window.confirm = m => { window.CONFIRMS.push(String(m)); return window.CF.length ? window.CF.shift() : true; };
    let opened = null; window.openRecord = async (no) => { opened = no; };
    let lo = 0; window.loadOrders = async () => { lo++; return []; };
    const UNL = { list: [{ orderNo: '261201-002', client: 'OEM-好野吧', orderType: '代工訂單(全客製/換前標)', status: '待製作', total: 30000, deliveryDate: '2026-12-20', createdAt: '2026-12-01 10:00', creator: 'Kevin', items: '桂花烏龍 500ml×60' },
                         { orderNo: '261201-001', client: '樂樂', status: '待製作', total: '', createdAt: '2026-12-01 09:00', creator: 'Vic', items: 'A×5' }], total: 2, at: '2026-12-01T10:05:00+08:00' };
    let links = [{ quote_no: '20261122-01', factory_order_no: '261122-003', factory_status: '製作中' }];
    window.readCall = async (p) => { window.CALLS.push(p); if (p.action === 'getFactoryLinks') return { ok: true, configured: true, links, lastSync: '2026-12-01T10:05:00+08:00', unlinked: window.UNL_NOW || UNL }; return { ok: true }; };
    ORDERS_CACHE = [
      { no: '20261201-05', client: '好野吧', typeKey: 'bottle', src: 'std', total: 30000, quoteDate: '2026-12-01', by: 'Vic', st: {} },
      { no: '20261120-01', client: '別人', typeKey: 'ownbrand', src: 'std', total: 5000, quoteDate: '2026-11-20', st: {} },
      { no: '20261121-01', client: '好野吧', typeKey: 'banquet', src: 'std', total: 9000, quoteDate: '2026-11-21', st: {} },
      { no: '20261122-01', client: '好野吧', typeKey: 'bottle', src: 'std', total: 1000, quoteDate: '2026-11-22', st: {} },
      { no: 'C-1', client: '好野吧', typeKey: 'custom', src: 'custom', total: 1, quoteDate: '2026-11-23', st: {} }];
    await loadFactoryLinks(true);
    const bar = document.getElementById('fx-unlinked-bar');
    out.bar = bar.textContent; out.btns = bar.querySelectorAll('button').length;
    fxUnlinkedPick('261201-002');
    const body = document.getElementById('fx-pick-body');
    const sameSec = body.innerHTML.split('<details')[0];
    out.pick = { shown: document.getElementById('fx-pick-overlay').style.display === 'flex', same: [...body.querySelectorAll('input[name="fx-pick-q"]')].map(x => x.value), sameFirst: sameSec.indexOf('20261201-05') >= 0 && sameSec.indexOf('20261120-01') < 0, text: body.textContent };
    window.apiCall = async (p) => { window.CALLS.push(JSON.parse(JSON.stringify(p))); if (p.action === 'factoryLinkExisting') return { ok: true, quote_no: p.quote_no, factory_order_no: p.factory_order_no }; if (p.action === 'factorySync') return { ok: true, synced: 1, imported: [], mismatches: [], paused: [], gone: [], healed: [], errors: [], unlinked: 1 }; if (p.action === 'factoryImportOne') return { ok: true, quote_no: 'QI-9', client: '樂樂', factory_order_no: p.factory_order_no, warn: '' }; return { ok: true }; };
    window.CALLS = [];
    // 沒勾就按 → 擋
    window.TOASTS = []; await fxUnlinkedLink(); out.noPick = window.TOASTS.map(t => t[0]).join('|');
    document.querySelector('input[name="fx-pick-q"][value="20261201-05"]').checked = true;
    await fxUnlinkedLink();
    await new Promise(r => setTimeout(r, 1700));
    const lk = window.CALLS.find(c => c.action === 'factoryLinkExisting');
    out.link = { qn: lk && lk.quote_no, fx: lk && lk.factory_order_no, closed: document.getElementById('fx-pick-overlay').style.display === 'none', bar: document.getElementById('fx-unlinked-bar').textContent, sync: window.CALLS.some(c => c.action === 'factorySync'), confirm: window.CONFIRMS[0] || '' };
    // 建立報價單
    window.CALLS = []; window.CONFIRMS = []; window.TOASTS = [];
    window.UNL_NOW = { list: [UNL.list[1]], total: 1, at: UNL.at };
    await loadFactoryLinks(true);
    await fxUnlinkedCreate('261201-001', document.getElementById('fx-unl-c-261201-001'));
    out.create = { call: window.CALLS.find(c => c.action === 'factoryImportOne'), opened, confirm: window.CONFIRMS[0] || '', bar: document.getElementById('fx-unlinked-bar').innerHTML, toast: window.TOASTS.map(t => t[0]).join('|') };
    // 取消 → 不建
    window.UNL_NOW = UNL; await loadFactoryLinks(true);
    window.CALLS = []; window.CF = [false];
    await fxUnlinkedCreate('261201-002', null);
    out.createCancel = window.CALLS.filter(c => c.action === 'factoryImportOne').length;
    // 同步：清單變多（2 → 3）背景也講一聲；一樣多不講
    let syncResp = { ok: true, synced: 3, imported: [], mismatches: [], shipChanged: 0, shipRemoved: 0, osChanged: 0, linkChanged: 0, paused: [], gone: [], healed: [], errors: [], at: 'x', unlinked: 3 };
    window.apiCall = async (p) => { if (p.action === 'factorySync') return syncResp; return { ok: true }; };
    window.TOASTS = []; await fxSyncNow(null, true); out.syncMore = window.TOASTS.map(t => t[0]).join('|');
    window.UNL_NOW = { list: UNL.list, total: 3, at: 'y' }; await loadFactoryLinks(true);
    window.TOASTS = []; await fxSyncNow(null, true); out.syncSame = window.TOASTS.length;
    // 一般帳號看不到
    USER_ROLE = 'general'; fxRenderUnlinked(); out.general = document.getElementById('fx-unlinked-bar').innerHTML; USER_ROLE = 'owner';
    return out;
  });
  check('B1 訂單追蹤上方：2 張還沒對到（單號、客戶、金額／還沒填金額、品項、誰建的），每張兩顆鈕', /廠務有 2 張有金流的訂單，還沒對到報價單/.test(b.bar) && /261201-002/.test(b.bar) && /NT\$30,000/.test(b.bar) && /廠務還沒填金額/.test(b.bar) && /桂花烏龍 500ml×60/.test(b.bar) && /Kevin 建於/.test(b.bar) && b.btns === 4, b.bar);
  check('B2 連到既有報價單：候選只列可連的（排除宴會、已連廠務的、自訂單），同客戶在前', b.pick.shown && JSON.stringify(b.pick.same) === JSON.stringify(['20261201-05', '20261120-01']) && b.pick.sameFirst && /純報價單」的勾取消/.test(b.pick.text), JSON.stringify(b.pick));
  check('B3 沒勾就按連結 → 擋', /請先勾選一張報價單/.test(b.noPick));
  check('B4 連結：問過才送（quote_no／factory_order_no 對）、視窗關、清單拿掉那張、接著背景同步', b.link.qn === '20261201-05' && b.link.fx === '261201-002' && b.link.closed && !/261201-002/.test(b.link.bar) && /261201-001/.test(b.link.bar) && b.link.sync && /把廠務訂單 261201-002 連到報價單 20261201-05/.test(b.link.confirm), JSON.stringify(b.link));
  check('B5 建立報價單：問過（提醒同仁已開過就別建）、送 factoryImportOne、清單拿掉、打開新單給她確認單價', b.create.call && b.create.call.factory_order_no === '261201-001' && b.create.opened === 'QI-9' && /連到既有報價單/.test(b.create.confirm) && /廠務還沒填金額/.test(b.create.confirm) && b.create.bar === '' && /已建立報價單 QI-9/.test(b.create.toast), JSON.stringify(b.create));
  check('B6 建立按取消 → 不建', b.createCancel === 0);
  check('B7 背景同步：提醒清單變多才講一聲，一樣多不吵', /廠務有 3 張有金流的訂單還沒對到報價單/.test(b.syncMore) && b.syncSame === 0, b.syncMore + ' / ' + b.syncSame);
  check('B8 一般帳號看不到提醒清單', b.general === '');

  // ── C 驗收單取代 ──
  const c = await page.evaluate(async () => {
    const out = {};
    AUTH_TOKEN = 't'; USER_ROLE = 'owner';
    let resp = null;
    window.apiCall = async (p) => { window.CALLS.push(JSON.parse(JSON.stringify(p))); if (p.action === 'replaceVerifyForm' || p.action === 'saveVerifyForm') return resp; return { ok: true, records: [], summary: {} }; };
    const d = { no: 'T1', lot: 'L1', shipDate: '2026-07-20', shipper: '小華', boxes: 3, rows: [{ name: 'A', lot: 'L1', vol: '500', mfg: '2026-07-15', thisShip: 60, ordered: 100, shipped: 0 }] };
    const run = async (r, edit) => { window.CALLS = []; window.TOASTS = []; resp = r; VF_EDIT_ID = edit; saveVerifyFormRecord(d); await new Promise(x => setTimeout(x, 80)); return { calls: window.CALLS.map(c => c.action + (c.replace_id ? ':' + c.replace_id : '')), rec: (window.CALLS[0] || {}).record, toast: window.TOASTS.map(t => t[1] + ':' + t[0]).join('|'), edit: VF_EDIT_ID }; };
    out.ok = await run({ ok: true, id: 'VFN', replaced: true, old_id: 'VF1' }, 'VF1');
    out.warn = await run({ ok: true, id: 'VFN', replaced: false, warn: '找不到要取代的那筆舊留底（可能已經被取代或刪除），這次存成新的一筆；請到「驗收單留底」看一下單號 T1 有沒有重複' }, 'VF1');
    out.fail = await run({ ok: false, error: '舊留底刪除失敗（x），這次沒有存' }, 'VF1');
    out.plain = await run({ ok: true, id: 'VFN' }, null);
    return out;
  });
  check('C1 編輯模式產生 → 只叫一次 replaceVerifyForm（帶 replace_id、改過的內容），不再分開 save＋delete；成功提示、編輯狀態清掉', JSON.stringify(c.ok.calls.filter(x => /^(save|delete|replace)VerifyForm/.test(x))) === JSON.stringify(['replaceVerifyForm:VF1']) && c.ok.rec.pm === '小華' && c.ok.rec.items[0].mfg === '2026-07-15' && /ok:驗收單留底已更新/.test(c.ok.toast) && c.ok.edit === null, JSON.stringify(c.ok));
  check('C2 後端說沒找到舊的 → 用警告（不說「已更新」）', /^err:⚠ 找不到要取代的那筆舊留底/.test(c.warn.toast) && !/已更新/.test(c.warn.toast), c.warn.toast);
  check('C3 取代失敗 → 講明原因、原本那筆還在', /err:⚠ 驗收單留底沒有更新：舊留底刪除失敗/.test(c.fail.toast) && /原本那筆還在/.test(c.fail.toast), c.fail.toast);
  check('C4 一般新開 → 照舊 saveVerifyForm', JSON.stringify(c.plain.calls.filter(x => /^(save|delete|replace)VerifyForm/.test(x))) === JSON.stringify(['saveVerifyForm']) && c.plain.toast === '', JSON.stringify(c.plain));

  check('00 零 JS 例外／console error', errors.length === 0, errors.slice(0, 3).join(' | '));
  results.forEach(r => console.log(r[0], r[1], r[2] ? '  ← ' + r[2] : ''));
  const fails = results.filter(r => r[0] === 'FAIL').length;
  console.log(`\n${results.length - fails}/${results.length} PASS${fails ? ' — ' + fails + ' FAIL' : ''}`);
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
