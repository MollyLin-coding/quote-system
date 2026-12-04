/* 2026-12-04 報價單「單價打折」欄（Molly：製程多產出的酒以 9 折賣給客戶，品項單價要可以設定打折）
   前端離線測試（playwright，本機 http://localhost:8899）
   ・開關：瓶裝單才有；表頭／列的欄寬一致；自有品牌（本來就有原價×折數）不顯示開關
   ・計價：單價×折數、保留小數（225×9折＝202.5）；前標費／LOGO 不打折；0.9 這種打錯的不套用並提示；10＝不打折
   ・存檔：unitPrice＝折後價、listPrice＝原單價、discount＝折數、docopts 記 pdisc:1；沒打折的列 listPrice／discount 照舊空白
   ・報價單預覽：原價劃線＋「9折 $450」、小計用折後價；未稅顯示時兩個價格都換算
   ・收起欄位＝不打折（折數留在快取），再打開回來；複製這一列帶折數；切自有品牌再切回來折數還在；新增／清除回預設
   ・重開：有 pdisc 記號、原價×折數＝存的單價才還原；廠務匯入的單（沒有記號）、對不上的列照存的單價，金額不變
*/
const { chromium } = require('/opt/node-tools/node_modules/playwright');

function respond(action){
  switch(action){
    case 'getQuotes':          return { ok:true, quotes:[] };
    case 'listCustomQuotes':   return { ok:true, quotes:[] };
    case 'getOrderStatusList': return { ok:true, orders:[] };
    case 'getVerifications':   return { ok:true, records:[], summary:{} };
    case 'listVerifyForms':    return { ok:true, records:[], summary:{} };
    case 'listShipments':      return { ok:true, shipments:[] };
    case 'listCalendarItems':  return { ok:true, items:[] };
    case 'getCompanyData':     return { ok:true, companies:[], products:[], rules:[] };
    case 'getOwnbrandProducts':return { ok:true, products:[] };
    case 'getOwnbrandTiers':   return { ok:true, tiers:[], terms:{} };
    case 'getTodayDigest':     return { ok:true, today:'2026-12-04', ship_due:[], final_due:[], no_scan:[], no_invoice:[], calendar:[], warnings:[] };
    case 'createQuote':        return { ok:true, quoteNo:'20261204-77' };
    case 'updateQuote':        return { ok:true, quoteNo:'20261204-77' };
    default:                   return { ok:true };
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || '/opt/pw-browsers/chromium' });
  const errors = [], results = [];
  const check = (name, cond, info) => results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : (info === undefined ? '' : JSON.stringify(info))]);
  const isNoise = t => /Failed to load resource|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|favicon|raw.githubusercontent/i.test(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !isNoise(m.text())) errors.push('CONSOLE: ' + m.text()); });
  await page.route('**/script.google.com/**', async route => {
    let body = {};
    try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) {}
    const payload = body.action === 'batch' ? { ok:true, results:(body.calls||[]).map(c => respond(c.action)) } : respond(body.action);
    await route.fulfill({ status:200, headers:{'Access-Control-Allow-Origin':'*'}, contentType:'application/json', body:JSON.stringify(payload) });
  });
  await page.goto('http://localhost:8899/index.html');
  await page.waitForFunction(() => { const s = document.getElementById('login-user'); return !s || !/載入中/.test(s.textContent || ''); }, null, { timeout: 60000 });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.getElementById('login-overlay').style.display = 'none';
    AUTH_TOKEN = 'test-token'; PREFETCH_DONE = true;
    window.confirm = () => true;
    gotoPage('new');
  });
  await page.waitForTimeout(300);

  /* 共用小工具（放進頁面） */
  await page.evaluate(() => {
    window.T = {
      ids: () => botItems.slice(),
      row: i => document.getElementById(`r-${botItems[i]}`),
      f: (i, k) => { const r = document.getElementById(`r-${botItems[i]}`); return r ? r.querySelector(`[data-f="${k}"]`) : null; },
      setPd: (i, v) => { const e = window.T.f(i, 'pdisc'); e.value = v; calc(); },
      rs: i => (document.getElementById(`rs-${botItems[i]}`) || {}).textContent || '',
      tot: () => document.getElementById('t-tot').textContent,
      items: () => collectQuote().items.filter(x => x.itemType === 'bottle'),
      dop: () => { const d = collectQuote().items.find(x => x.itemType === 'docopts'); return d ? JSON.parse(d.flavorList) : null; },
      grid: () => ({ head: document.getElementById('ith-bot').style.gridTemplateColumns, row: (document.querySelector('#itbody-bot .ir') || document.querySelector('#itbody-bot > div') || {}).style?.gridTemplateColumns })
    };
  });

  /* ── 1. 開關＋基本計價：500×250 ＋ 500@9折×5 ＝ 127,250 ── */
  let r = await page.evaluate(() => {
    resetAll(true); setType('bottle'); setTaxMode('inc');
    document.getElementById('f-cli').value = '測試客戶';
    const out = {};
    out.before = { on: document.getElementById('ctg-pdisc').classList.contains('on'), th: document.getElementById('th-pdisc').style.display, shown: document.getElementById('ctg-pdisc').style.display };
    document.getElementById('itbody-bot').innerHTML = ''; botItems = [];
    addBotRow({ name:'琴酒', vol:500, price:500, qty:250 });
    addBotRow({ name:'琴酒（製程多產出）', vol:500, price:500, qty:5 });
    out.inputsOff = document.querySelectorAll('#itbody-bot [data-f="pdisc"]').length;
    toggleCol('pdisc');
    out.after = { on: document.getElementById('ctg-pdisc').classList.contains('on'), th: document.getElementById('th-pdisc').style.display, inputs: document.querySelectorAll('#itbody-bot [data-f="pdisc"]').length };
    out.grid = T.grid();
    T.setPd(1, '9');
    out.tot = T.tot(); out.rs1 = T.rs(1); out.rs0 = T.rs(0);
    out.items = T.items().map(x => ({ u: x.unitPrice, lp: x.listPrice, d: x.discount, s: x.subtotal }));
    out.gt = collectQuote().grandTotal;
    out.dop = T.dop();
    return out;
  });
  check('1a 新單：單價打折欄預設關著、開關看得到', !r.before.on && r.before.th === 'none' && r.before.shown !== 'none', r.before);
  check('1b 沒開欄位時列上沒有折數格', r.inputsOff === 0, r.inputsOff);
  check('1c 打開：開關亮、表頭「折數」出現、每列都有折數格', r.after.on && r.after.th === '' && r.after.inputs === 2, r.after);
  check('1d 表頭與列的欄寬設定一致（含 58px 折數欄）', r.grid.head === r.grid.row && /58px/.test(r.grid.head), r.grid);
  check('1e 總計 500×250＋450×5＝127,250', r.tot === '$127,250' && r.gt === 127250, [r.tot, r.gt]);
  check('1f 打折那列小計 $2,250、下面標「9折 $450」', /^\$2,250/.test(r.rs1) && r.rs1.includes('9折 $450'), r.rs1);
  check('1g 沒打折那列小計照舊、沒有折數標記', r.rs0 === '$125,000', r.rs0);
  check('1h 存檔：沒打折的列 listPrice／discount 空白、unitPrice 500', r.items[0].u === 500 && r.items[0].lp === '' && r.items[0].d === '' && r.items[0].s === 125000, r.items[0]);
  check('1i 存檔：打折的列 unitPrice 450、listPrice 500、discount "9"、小計 2,250', r.items[1].u === 450 && r.items[1].lp === 500 && r.items[1].d === '9' && r.items[1].s === 2250, r.items[1]);
  check('1j 存檔：docopts 記 pdisc:1', r.dop && r.dop.pdisc === 1, r.dop);

  /* ── 2. 報價單預覽：原價劃線＋折後價 ── */
  r = await page.evaluate(() => {
    const html = buildStdPagesHtml('');
    return {
      strike: html.includes('<span style="text-decoration:line-through;color:#9a968c">$500</span>'),
      after: html.includes('9折</span> <span style="color:#22241F;font-weight:600">$450</span>'),
      sub: html.includes('$2,250'),
      strikeCount: (html.match(/line-through;color:#9a968c/g) || []).length,
      wide: html.includes('<col style="width:100px">')
    };
  });
  check('2a 預覽：打折列印原價 $500 劃線', r.strike, r);
  check('2b 預覽：接著印「9折 $450」', r.after, r);
  check('2c 預覽：只有打折那列劃線（1 處）', r.strikeCount === 1, r.strikeCount);
  check('2d 預覽：小計 $2,250、單價欄加寬', r.sub && r.wide, r);

  /* ── 3. 保留小數、其他折數、前標費不打折 ── */
  r = await page.evaluate(() => {
    const out = {};
    addBotRow({ name:'烏龍', vol:100, price:225, qty:44 });
    T.setPd(2, '9');
    out.rs2 = T.rs(2);
    out.it2 = T.items()[2];
    out.html = (() => { const h = buildStdPagesHtml(''); return { s: h.includes('line-through;color:#9a968c">$225</span>'), a: h.includes('>$202.5</span>') }; })();
    addBotRow({ name:'蜜香', vol:100, price:300, qty:3 }); T.setPd(3, '8.5');
    addBotRow({ name:'茉莉', vol:100, price:333, qty:4 }); T.setPd(4, '7.5');
    out.rs3 = T.rs(3); out.rs4 = T.rs(4);
    out.it4 = T.items()[4];
    // 前標費：開前標欄，-2／瓶 不打折
    toggleCol('ded');
    T.f(1, 'ded').value = '-2'; calc();
    out.it1 = T.items()[1];
    toggleCol('ded');   // 收回去（收起來＝不算）
    out.it1b = T.items()[1];
    return out;
  });
  check('3a 225×9折＝202.5（不四捨五入），44 瓶小計 8,910', /^\$8,910/.test(r.rs2) && r.rs2.includes('9折 $202.5') && r.it2.unitPrice === 202.5 && r.it2.subtotal === 8910, [r.rs2, r.it2]);
  check('3b 預覽：$225 劃線、$202.5', r.html.s && r.html.a, r.html);
  check('3c 300×85折＝255，3 瓶 765', /^\$765/.test(r.rs3) && r.rs3.includes('8.5折 $255'), r.rs3);
  check('3d 333×75折＝249.75，4 瓶 999（存 249.75）', /^\$999/.test(r.rs4) && r.it4.unitPrice === 249.75 && r.it4.subtotal === 999, [r.rs4, r.it4]);
  check('3e 前標費 -2 不打折：(450−2)×5＝2,240', r.it1.unitPrice === 450 && r.it1.deduction === -2 && r.it1.subtotal === 2240, r.it1);
  check('3f 收起前標欄後照舊只算折後單價', r.it1b.subtotal === 2250, r.it1b);

  /* ── 4. 打錯的折數 ── */
  r = await page.evaluate(() => {
    const out = {};
    T.setPd(2, '0.9');
    out.rs = T.rs(2); out.it = T.items()[2];
    T.setPd(2, '10'); out.rs10 = T.rs(2); out.it10 = T.items()[2];
    T.setPd(2, ''); out.rsE = T.rs(2);
    T.setPd(2, '9');
    return out;
  });
  check('4a 0.9：不套用（225×44＝9,900）、提示「折數請填 1～9.9」', /^\$9,900/.test(r.rs) && r.rs.includes('折數請填 1～9.9') && r.it.unitPrice === 225 && r.it.discount === '' && r.it.listPrice === '', [r.rs, r.it]);
  check('4b 10：等於不打折、不提示', r.rs10 === '$9,900' && r.it10.discount === '', [r.rs10, r.it10]);
  check('4c 留空：不打折', r.rsE === '$9,900', r.rsE);

  /* ── 5. 收起欄位＝不打折，再打開回來 ── */
  r = await page.evaluate(() => {
    const out = {};
    const totOn = T.tot();
    toggleCol('pdisc');
    out.off = { inputs: document.querySelectorAll('#itbody-bot [data-f="pdisc"]').length, tot: T.tot(), d: T.items().map(x => x.discount), dop: T.dop(), th: document.getElementById('th-pdisc').style.display };
    toggleCol('pdisc');
    out.on = { vals: T.ids().map((_, i) => T.f(i, 'pdisc').value), tot: T.tot(), totOn };
    return out;
  });
  check('5a 收起：折數格消失、表頭藏起來、全部照原單價算、存檔不帶折數與記號', r.off.inputs === 0 && r.off.th === 'none' && r.off.d.every(x => x === '') && !(r.off.dop && r.off.dop.pdisc), r.off);
  check('5b 再打開：折數回來（9、9、8.5、7.5）、總計回到原本', JSON.stringify(r.on.vals) === JSON.stringify(['', '9', '9', '8.5', '7.5']) && r.on.tot === r.on.totOn, r.on);

  /* ── 6. 複製這一列帶折數 ── */
  r = await page.evaluate(() => {
    copyBotRow(botItems[1]);
    const out = { n: botItems.length, name: T.f(2, 'name').value, pd: T.f(2, 'pdisc').value, qty: T.f(2, 'qty').value };
    T.f(2, 'qty').value = '2'; calc();
    out.rs = T.rs(2);
    return out;
  });
  check('6 複製：插在正下方、折數 9 帶過去、瓶數留空；填 2 瓶＝$900', r.n === 6 && r.name === '琴酒（製程多產出）' && r.pd === '9' && r.qty === '' && /^\$900/.test(r.rs), r);

  /* ── 7. 未稅顯示（含稅輸入）：兩個價格都換算 ── */
  r = await page.evaluate(() => {
    document.getElementById('f-taxdisplay').value = 'excl'; onTaxDisplayChange();
    const h = buildStdPagesHtml('');
    const out = { s: h.includes('line-through;color:#9a968c">$476.19</span>'), a: h.includes('>$428.57</span>') };
    document.getElementById('f-taxdisplay').value = ''; onTaxDisplayChange();
    return out;
  });
  check('7 未稅顯示：$500→$476.19 劃線、$450→$428.57', r.s && r.a, r);

  /* ── 8. 存檔再重開：金額、折數都一樣 ── */
  r = await page.evaluate(() => {
    const q = collectQuote();
    const before = { tot: T.tot(), items: JSON.stringify(T.items().map(x => [x.name, x.unitPrice, x.listPrice, x.discount, x.subtotal])) };
    // 模擬從後端讀回來（試算表都是字串）
    const back = Object.assign({}, q, { quoteNo:'20261204-77', quoteDate:'2026-12-04', images:[], priceMode:'inc', taxRate:5,
      items: q.items.map(it => { const o = {}; Object.keys(it).forEach(k => { o[k] = (it[k] === null || it[k] === undefined) ? '' : String(it[k]); }); return o; }) });
    resetAll(true);
    loadQuoteIntoForm(back);
    calc();
    return { before, after: { tot: T.tot(), items: JSON.stringify(T.items().map(x => [x.name, x.unitPrice, x.listPrice, x.discount, x.subtotal])) },
      on: colPDisc, chip: document.getElementById('ctg-pdisc').classList.contains('on'), price1: T.f(1, 'price').value, pd1: T.f(1, 'pdisc').value, pd0: T.f(0, 'pdisc').value };
  });
  check('8a 重開：單價打折欄自動打開', r.on && r.chip, r);
  check('8b 重開：單價欄放原單價 500、折數 9；沒打折的列折數空白', String(r.price1) === '500' && r.pd1 === '9' && r.pd0 === '', r);
  check('8c 重開：總計與每列金額都跟存檔前一樣', r.before.tot === r.after.tot && r.before.items === r.after.items, r);

  /* ── 9. 廠務匯入的單（沒有 pdisc 記號）照舊；記號在但對不上的列也照存的單價 ── */
  r = await page.evaluate(() => {
    const out = {};
    resetAll(true);
    loadQuoteIntoForm({ quoteNo:'20261201-01', quoteType:'bottle', clientName:'The BBQ House', quoteDate:'2026-12-01', priceMode:'inc', taxRate:5, images:[],
      items:[{ itemType:'bottle', name:'聖誕特調', volume:'500', unitPrice:'125', listPrice:'250', discount:'5', qty:'500', subtotal:'62500', noCharge:'N' }] });
    calc();
    out.imp = { on: colPDisc, price: T.f(0, 'price').value, pdInput: !!T.f(0, 'pdisc'), tot: T.tot(), it: T.items()[0] };
    resetAll(true);
    loadQuoteIntoForm({ quoteNo:'20261204-78', quoteType:'bottle', clientName:'混合', quoteDate:'2026-12-04', priceMode:'inc', taxRate:5, images:[],
      items:[{ itemType:'bottle', name:'A', volume:'500', unitPrice:'250', listPrice:'333', discount:'7.51', qty:'4', subtotal:'1000' },
             { itemType:'bottle', name:'B', volume:'500', unitPrice:'450', listPrice:'500', discount:'9', qty:'2', subtotal:'900' },
             { itemType:'docopts', name:'文件顯示設定', unitPrice:'0', qty:'1', subtotal:'0', flavorList:'{"hideTotals":0,"imgSize":"m","pdisc":1}' }] });
    calc();
    out.mix = { on: colPDisc, pA: T.f(0, 'price').value, dA: T.f(0, 'pdisc').value, pB: T.f(1, 'price').value, dB: T.f(1, 'pdisc').value, tot: T.tot(),
      it: T.items().map(x => [x.unitPrice, x.listPrice, x.discount, x.subtotal]) };
    return out;
  });
  check('9a 匯入單（BBQ 那種）：不自動打開打折欄、單價照存的 125、總計 62,500', !r.imp.on && String(r.imp.price) === '125' && !r.imp.pdInput && r.imp.tot === '$62,500', r.imp);
  check('9b 匯入單再存：listPrice／discount 不帶（跟改版前一樣）', r.imp.it.unitPrice === 125 && r.imp.it.listPrice === '' && r.imp.it.discount === '', r.imp.it);
  check('9c 有記號：對得上的列還原 9 折，對不上的列（333×7.51≠250）照 250 載入', r.mix.on && String(r.mix.pA) === '250' && r.mix.dA === '' && String(r.mix.pB) === '500' && r.mix.dB === '9', r.mix);
  check('9d 有記號的混合單：總計 1,900 不變', r.mix.tot === '$1,900' && JSON.stringify(r.mix.it) === JSON.stringify([[250, '', '', 1000], [450, 500, '9', 900]]), r.mix);

  /* ── 10. 自有品牌（公版）單：不顯示開關、照舊原價×折數 ── */
  r = await page.evaluate(() => {
    resetAll(true);
    loadQuoteIntoForm({ quoteNo:'20261204-79', quoteType:'ownbrand', clientName:'公版客', quoteDate:'2026-12-04', priceMode:'inc', taxRate:5, images:[],
      items:[{ itemType:'bottle', name:'公版A', volume:'100', unitPrice:'150', listPrice:'300', discount:'5', qty:'200', subtotal:'30000' },
             { itemType:'docopts', name:'文件顯示設定', unitPrice:'0', qty:'1', subtotal:'0', flavorList:'{"hideTotals":0,"imgSize":"m","pdisc":1}' }] });
    calc();
    const it = T.items()[0];
    return { own: colOwn, on: colPDisc, chip: document.getElementById('ctg-pdisc').style.display, th: document.getElementById('th-pdisc').style.display,
      lp: T.f(0, 'lp').value, disc: T.f(0, 'disc').value, price: T.f(0, 'price').value, pd: !!T.f(0, 'pdisc'),
      it: [it.unitPrice, it.listPrice, it.discount, it.subtotal], dop: T.dop() };
  });
  check('10a 公版單：打折開關藏起來、沒有折數格', r.own && !r.on && r.chip === 'none' && r.th === 'none' && !r.pd, r);
  check('10b 公版單：原價 300、折數 5、計價 150 照舊，存檔一樣', String(r.lp) === '300' && String(r.disc) === '5' && String(r.price) === '150' && JSON.stringify(r.it) === JSON.stringify([150, 300, '5', 30000]), r);
  check('10c 公版單存檔不記 pdisc', !(r.dop && r.dop.pdisc), r.dop);

  /* ── 11. 切到公版再切回瓶裝：折數還在 ── */
  r = await page.evaluate(() => {
    resetAll(true); setType('bottle');
    document.getElementById('itbody-bot').innerHTML = ''; botItems = [];
    addBotRow({ name:'X', vol:500, price:500, qty:10 });
    toggleCol('pdisc'); T.setPd(0, '9');
    const t1 = T.tot();
    setType('ownbrand');
    const mid = { chip: document.getElementById('ctg-pdisc').style.display, pd: !!T.f(0, 'pdisc') };
    setType('bottle');
    return { t1, mid, pd: T.f(0, 'pdisc') ? T.f(0, 'pdisc').value : null, chip: document.getElementById('ctg-pdisc').style.display, on: document.getElementById('ctg-pdisc').classList.contains('on') };
  });
  check('11a 瓶裝 500@9折×10＝4,500', r.t1 === '$4,500', r.t1);
  check('11b 切到公版：開關藏起來、沒有折數格', r.mid.chip === 'none' && !r.mid.pd, r.mid);
  check('11c 切回瓶裝：開關亮著、折數 9 還在', r.pd === '9' && r.chip !== 'none' && r.on, r);

  /* ── 12. 新增／清除回預設 ── */
  r = await page.evaluate(() => {
    resetAll(true);
    return { on: colPDisc, chip: document.getElementById('ctg-pdisc').classList.contains('on'), th: document.getElementById('th-pdisc').style.display,
      cache: Object.keys(botPDiscCache).length, inputs: document.querySelectorAll('#itbody-bot [data-f="pdisc"]').length };
  });
  check('12 清除：打折欄關掉、快取清空', !r.on && !r.chip && r.th === 'none' && r.cache === 0 && r.inputs === 0, r);

  /* ── 13. 贈品列也打折：劃線金額用折後價、不計入總計 ── */
  r = await page.evaluate(() => {
    resetAll(true); setType('bottle');
    document.getElementById('itbody-bot').innerHTML = ''; botItems = [];
    addBotRow({ name:'主酒', vol:500, price:500, qty:10 });
    addBotRow({ name:'贈酒', vol:500, price:500, qty:2 });
    toggleCol('pdisc'); toggleCol('gift');
    T.setPd(1, '9'); T.f(1, 'gift').checked = true; calc();
    return { tot: T.tot(), rs: T.rs(1), it: T.items()[1] };
  });
  check('13 贈品列打折：總計只算主酒 5,000；贈品列顯示 $900 劃線＋9折', r.tot === '$5,000' && r.rs.includes('$900') && r.rs.includes('贈') && r.rs.includes('9折 $450') && r.it.subtotal === 0 && r.it.noCharge === 'Y', r);

  /* ── 14. 存檔送出的 payload ── */
  const sent = [];
  page.on('request', req => { if (/script\.google\.com/.test(req.url()) && req.method() === 'POST') { try { const b = JSON.parse(req.postData() || '{}'); if (b.action === 'createQuote' || b.action === 'updateQuote') sent.push(b); } catch (e) {} } });
  await page.evaluate(async () => {
    resetAll(true); setType('bottle');
    document.getElementById('f-cli').value = '存檔客戶';
    document.getElementById('itbody-bot').innerHTML = ''; botItems = [];
    addBotRow({ name:'多產出', vol:500, price:400, qty:30 });
    toggleCol('pdisc'); T.setPd(0, '9');
    await saveQuote();
  });
  await page.waitForTimeout(800);
  {
    const b = sent[0] || {};
    const qd = b.quote || b.data || b;
    const its = (qd.items || []).filter(x => x.itemType === 'bottle');
    const dop = (qd.items || []).find(x => x.itemType === 'docopts');
    check('14 存檔 payload：unitPrice 360、listPrice 400、discount "9"、小計 10,800、總計 10,800、docopts pdisc', its.length === 1 && its[0].unitPrice === 360 && its[0].listPrice === 400 && its[0].discount === '9' && its[0].subtotal === 10800
      && Number(qd.grandTotal) === 10800 && !!dop && JSON.parse(dop.flavorList).pdisc === 1, { its, gt: qd.grandTotal, dop: dop && dop.flavorList, keys: Object.keys(b) });
  }

  check('沒有頁面錯誤', errors.length === 0, errors);
  results.forEach(x => console.log(x[0], x[1], x[2] ? '  ' + x[2] : ''));
  const fail = results.filter(x => x[0] === 'FAIL').length;
  console.log(`\n${results.length - fail}/${results.length} passed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
