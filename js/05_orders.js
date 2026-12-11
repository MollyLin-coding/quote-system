/* ============================================================
   二、訂單追蹤
   ============================================================ */
const ORDER_STAGES=[['quoted','報價中'],['deposit','已收訂金'],['production','排產中'],['shipped','已出貨'],['invoiced','已開發票'],['paid','已收尾款'],['closed','結案'],['cancelled','已取消']];
function stageLabel(s){ const f=ORDER_STAGES.find(x=>x[0]===s); return f?f[1]:'報價中'; }
function stageIdx(s){ return {quoted:1,deposit:2,production:3,shipped:4,invoiced:5,paid:6,closed:7}[s]||1; }
/* 有效狀態：手動選的狀態 vs 依「實際填了什麼資料」推得的狀態，取比較後面的那個。
   規則：填了訂金日→至少排產中；填了實際出貨日→至少已出貨；填了發票→至少已開發票；
   填了尾款收款日→至少已收尾款（客戶跳過訂金直接付全款也適用）。
   「已取消」一律尊重手動設定。全站列表／篩選／月報表都用這個，
   所以就算忘了改狀態，只要日期有填，單子就不會卡在「報價中」。 */
/* 2026-12-03 Molly（拾山 20261102-01）：客戶預付全額＝訂金已收（有訂金收款日）且尾款明確記成 0 → 沒有尾款要收。
   不改進度（還沒出貨的照樣列待出貨），只讓「該催的尾款／未收尾款」不再把這種單列進去、尾款關卡算過關。 */
function ordNoFinalDue(st){
  st=st||{}; const has=v=>String(v==null?'':v).trim()!=='';
  return has(st.deposit_date) && has(st.final_amt) && Number(st.final_amt)===0;
}
function effOrdStatus(st){
  st=st||{}; const s=st.status||'quoted';
  if(s==='cancelled') return s;
  const has=v=>String(v==null?'':v).trim()!=='';
  let d='quoted';
  if(has(st.deposit_date)) d='production';
  if(has(st.ship_date_actual)) d='shipped';
  if(has(st.invoice_date)||has(st.invoice_no)) d='invoiced';
  if(has(st.final_date)) d='paid';
  return stageIdx(d)>stageIdx(s)?d:s;
}
/* 七關卡：報價→訂金→排產→出貨→發票→尾款→結案。以「有沒有填資料」或有效狀態判斷是否過關 */
function orderSteps(st){
  st=st||{}; const s=effOrdStatus(st);
  const ge=(arr)=>arr.includes(s);
  return [
    {key:'quote',   label:'報價', done:true,                                                              date:''},
    {key:'deposit', label:'訂金', done: !!st.deposit_date     || ge(['deposit','production','shipped','invoiced','paid','closed']), date: st.deposit_date||''},
    {key:'production', label:'排產', done: ge(['production','shipped','invoiced','paid','closed']) || !!st.ship_date_actual, date:''},
    {key:'ship',    label:'出貨', done: !!st.ship_date_actual || ge(['shipped','invoiced','paid','closed']),           date: st.ship_date_actual||''},
    {key:'invoice', label:'發票', done: !!st.invoice_date     || ge(['invoiced','paid','closed']),                     date: st.invoice_date||''},
    {key:'final',   label:'尾款', done: !!st.final_date       || ge(['paid','closed']) || ordNoFinalDue(st),          date: st.final_date||''},
    {key:'closed',  label:'結案', done: s==='closed'          || !!st.closed_at,                                       date: st.closed_at||''}
  ];
}
function orderTimelineHtml(o){
  const st=o.st||{}; const steps=orderSteps(st);
  steps[0].date=o.quoteDate||'';
  const _ship=steps.find(x=>x.key==='ship'), _final=steps.find(x=>x.key==='final');
  /* 2026-09-07 Molly：還沒出完時要看得到「出到哪了」，不用點進驗收單自己算。
     有留底才顯示；出完了那一關本來就會打勾，不再標數字。 */
  const _sp=(typeof ordShipProgress==='function')?ordShipProgress(o.no):null;
  if(!_ship.done && _sp) _ship.sub='已出 '+_sp.shipped+'/'+_sp.ordered;
  else if(!_ship.done && st.ship_date_est)   _ship.sub='預計 '+st.ship_date_est.slice(5);
  if(!_final.done && st.final_date_est) _final.sub='預計 '+st.final_date_est.slice(5);
  // 目前進行到的關卡＝最後一個已完成的下一關
  let curIdx=0; steps.forEach((sp,i)=>{ if(sp.done) curIdx=i; });
  if(curIdx<steps.length-1) curIdx++;
  if(st.status==='cancelled') return `<div class="otl-cancel" style="background:#F2F1EC;border-radius:8px;padding:10px 14px;color:#8A887E;font-size:12px;margin-bottom:14px">此訂單已取消</div>`;
  return `<div class="otl">`+steps.map((sp,i)=>`
    <div class="otl-node${sp.done?' done':''}${i===curIdx&&!sp.done?' cur':''}">
      <div class="otl-dot">${sp.done?'✓':(i+1)}</div>
      <div class="otl-lbl">${sp.label}</div>
      <div class="otl-date">${sp.done?(sp.date?sp.date.slice(5):'✓'):(sp.sub||'')}</div>
    </div>`).join('')+`</div>`;
}

/* 訂單追蹤：三份資料（報價單／自訂單／進度）都走讀取快取。
   有快取先秒開舊的、背景再更新；90 秒內重複進出完全不打後端。
   快取被寫入動作清掉時，這裡的衍生資料也要歸零（見檔尾 onCacheClear）。 */
/* 複檢 2026-08-11 #4：月報表要完整清單（累計型數字不能用裁切過的資料算）。
   ordSetLoadAll() 由 gotoPage('report') 呼叫；回傳 true 代表「這次要強制重抓」。
   一旦打開過月報表就維持完整模式，訂單追蹤與今日待辦 fallback 也一起受惠。 */
let ORD_LOAD_ALL=false;
function ordSetLoadAll(){ if(ORD_LOAD_ALL) return false; ORD_LOAD_ALL=true; return true; }
function ordPayloads(){
  const qp={action:'getQuotes', token:AUTH_TOKEN, filters:{}};
  return [ (ORD_LOAD_ALL||(typeof LIST_LOAD_ALL!=='undefined'&&LIST_LOAD_ALL))?qp:withLimit(qp),
           {action:'listCustomQuotes', token:AUTH_TOKEN},
           {action:'getOrderStatusList', token:AUTH_TOKEN} ];
}
function buildOrders(qs, cq, os){
  const stMap={}; ((os&&os.orders)||[]).forEach(o=>{ stMap[o.quote_no]=o; });
  const list=[];
  // 2026-08-28 純報價單（status='純報價'）不列入訂單追蹤／月報表
  ((qs&&qs.quotes)||[]).filter(q=>q.status!=='已刪除' && q.status!=='純報價' && q.quoteOnly!=='Y').forEach(q=>{
    list.push({ no:q.quoteNo, client:q.clientName||'—', type:q.quoteType==='banquet'?'宴會':'瓶裝',
      typeKey:q.quoteType, total:q.grandTotal||0, quoteDate:q.quoteDate||'', expiry:q.expiryDate||'',
      payDetail:q.paymentDetail||'',   // 複檢 #3：訂金/尾款要以報價單條款上的實際金額為準
      by:q.createdBy||'',              // v51 建立者（舊單沒有，空字串）
      st: stMap[q.quoteNo]||null, src:'std' });
  });
  ((cq&&cq.quotes)||[]).forEach(q=>{
    const tot=parseJsonSafe(q.totals_json,{}).total||0;
    const cj=parseJsonSafe(q.client_json,{});
    if(cj.quote_only) return;   // 2026-12-08 自訂單的純報價也不列入訂單追蹤／月報表
    list.push({ no:q.quote_no, client:(q.client||'—')+(q.tag?('｜'+q.tag):''), type:'自訂', typeKey:'custom',
      total:tot, quoteDate:q.quote_date||'', expiry:q.expiry||'', st:stMap[q.quote_no]||null, src:'custom', raw:q,
      payDetail:cj.pay_detail||'' });   // 2026-12-08 自訂單的付款條款（訂金／尾款金額以條款為準）
  });
  list.sort((a,b)=> (b.quoteDate||'').localeCompare(a.quoteDate||'') || (b.no||'').localeCompare(a.no||''));
  return list;
}
async function loadOrders(force){
  const body=document.getElementById('ord-body');
  const P=ordPayloads();
  const hits=P.map(p=>rcPeek(p));
  if(!force && hits.every(h=>h&&h.data)){
    ORDERS_CACHE=buildOrders(hits[0].data, hits[1].data, hits[2].data);
    renderOrders();
    if(currentPage==='report' && typeof renderReport==='function') renderReport();
    if(P.every(p=>rcFresh(p))){ ordSideBadges(); return ORDERS_CACHE; }   // 夠新就不重打
  }else if(body && !ORDERS_CACHE){ body.innerHTML=sklTableRows(6,5); }   // 畫面上已有列表就別鋪骨架屏蓋掉（存檔後的背景更新）
  try{
    const [qs, cq, os] = await Promise.all(P.map(p=>readCall(p, force)));
    ORDERS_CACHE=buildOrders(qs, cq, os);
    renderOrders();
    if(currentPage==='report' && typeof renderReport==='function') renderReport();
    ordSideBadges(force);
    return ORDERS_CACHE;
  }catch(e){
    if(body && !ORDERS_CACHE) body.innerHTML=`<tr><td colspan="6" class="rec-empty">${e.message||'載入失敗'}</td></tr>`;
    throw e;
  }
}
/* 徽章（驗收單／客訴／分批出貨）非同步補，不擋列表；也走快取所以不會重複打 */
function ordSideBadges(force){
  loadOrderVerifyBadges(force);
  loadShipmentBadges(force);
  // 2026-09-08 廠務連結：廠務狀態徽章＋開頁自動同步（13_factory.js；10 分鐘內不重打）
  if(typeof loadFactoryLinks==='function') loadFactoryLinks(force).then(()=>{ if(typeof fxAutoSync==='function') fxAutoSync(); });
}
/* ── 卡關天數（2026-08-11 優化建議 #3）─────────────────────────────
   「這張單停在〈排產中〉幾天了」。取「讓它進到目前這一關的那個日期」往今天算：
   報價中→報價日、已收訂金/排產中→訂金日、已出貨→實際出貨日、已開發票→發票日、已收尾款→尾款收款日。
   結案與取消不算（已經結束了，不需要催）。日期缺漏就回 null，畫面上不顯示。 */
function ordStageSince(o){
  const st=(o&&o.st)||{}; const s=effOrdStatus(st);
  if(s==='closed'||s==='cancelled') return null;
  const pick={quoted:o.quoteDate, deposit:st.deposit_date, production:st.deposit_date,
              shipped:st.ship_date_actual, invoiced:(st.invoice_date||st.ship_date_actual),
              paid:st.final_date}[s];
  const d=String(pick==null?'':pick).trim();
  if(!/^\d{4}-\d{2}-\d{2}/.test(d)) return null;
  const n=daysBetween(d.slice(0,10));
  return n==null?null:-n;   // daysBetween 是「還有幾天」，這裡要「過了幾天」
}
/* 幾天以上才顯示：7 天內是正常流程，不吵。14 天橘、30 天紅。 */
function ordStuckBadge(o){
  const n=ordStageSince(o);
  if(n==null||n<7) return '';
  const cls=n>=30?'red':(n>=14?'warn':'info');
  return `<span class="ob ${cls}">停在「${stageLabel(effOrdStatus(o.st))}」${n} 天</span>`;
}
function orderBadges(o){
  const s=effOrdStatus(o.st);
  let h=ordStuckBadge(o);
  // 2026-08-08 Molly：報價到期不需要提醒，這裡的「有效期剩 N 天／已過有效期」整段拿掉。
  if(o.st?.ship_date_est && !o.st?.ship_date_actual && ['deposit','production','quoted'].includes(s)){
    const d=daysBetween(o.st.ship_date_est);
    if(d!=null && d<0) h+='<span class="ob red">出貨已逾期</span>';
    else if(d!=null && d<=3) h+=`<span class="ob warn">出貨倒數 ${d} 天</span>`;
  }
  if(o.st?.final_date_est && !o.st?.final_date && ['shipped','invoiced'].includes(s)){
    const d=daysBetween(o.st.final_date_est);
    if(d!=null && d<0) h+='<span class="ob red">尾款已逾期</span>';
    else if(d!=null && d<=3) h+=`<span class="ob warn">尾款倒數 ${d} 天</span>`;
  }
  if(SHP_SUM && SHP_SUM[o.no]) h+=`<span class="ob info">分批×${SHP_SUM[o.no]}</span>`;
  if(typeof fxBadges==='function') h+=fxBadges(o);   // 2026-09-08 廠務狀態／金額不符
  return h;
}
/* 訂單列的驗收單／客訴徽章（資料來自 ORDER_VSUM，非同步載入後重繪） */
let ORDER_VSUM=null;
async function loadOrderVerifyBadges(force){
  try{
    if(!AUTH_TOKEN) return;
    const [lf,gv]=await Promise.all([
      readCall({action:'listVerifyForms', token:AUTH_TOKEN, filters:{}}, force).catch(()=>({})),
      readCall({action:'getVerifications', token:AUTH_TOKEN, filters:{}}, force).catch(()=>({}))
    ]);
    // 客戶批號備援：每張單取最新一張驗收單上填的客戶批號（records 已是新→舊）
    const lots={};
    ((lf&&lf.records)||[]).forEach(r=>{ if(r.no && String(r.lot||'').trim() && !(r.no in lots)) lots[r.no]=String(r.lot).trim(); });
    /* 2026-09-07 Molly 要「還沒出完時看得到出到哪」：這份 records 本來就抓進來了（只取了客戶批號），
       順手把每張單的「訂購總數／已出總數」算出來，編輯進度的出貨那一關就能標「已出 182/224」，
       不必再多打一次 API。⚠ 訂購數以**最新一張**驗收單上的 ordered 為準（改過數量以新的為準）；
       已出＝所有留底的 thisShip 加總。 */
    const ship={};
    ((lf&&lf.records)||[]).slice().sort((a,b)=>new Date(a.created_at||0)-new Date(b.created_at||0)).forEach(r=>{
      if(!r.no) return;
      const s=ship[r.no]||(ship[r.no]={ordered:null, shipped:0});
      let ord=0, hasOrd=false;
      (r.items||[]).forEach(it=>{
        const o=parseFloat(it.ordered), t=parseFloat(it.thisShip)||0;
        if(!isNaN(o)){ ord+=o; hasOrd=true; }
        s.shipped+=t;
      });
      if(hasOrd) s.ordered=ord;                 // 後面的覆蓋前面的＝取最新一張
    });
    ORDER_VSUM={ forms:(lf&&lf.summary)||{}, reps:(gv&&gv.summary)||{}, repList:(gv&&gv.records)||[], lots, ship };
    renderOrders();
    shpRerenderSide_();   // 2026-09-11：月曆／今日待辦的出貨標籤要用 ship 進度，資料到了要重畫
  }catch(_){}
}
function orderUnhandledCount(no){
  if(!ORDER_VSUM) return 0;
  const s=ORDER_VSUM.reps[no];
  if(s&&(s.unhandled!=null||s.pending!=null)) return (s.unhandled!=null?s.unhandled:s.pending)||0;
  return (ORDER_VSUM.repList||[]).filter(r=>r.no===no&&(typeof vmIsIssue==='function'?vmIsIssue(r):true)&&(typeof vmStatusNorm==='function'?vmStatusNorm(r.status)==='待處理':true)).length;
}
function orderVerifyBadge(o){
  if(!ORDER_VSUM) return '';
  let h=''; const f=ORDER_VSUM.forms[o.no];
  const cnt=f?(f.count||f.n||f.total):0;
  if(cnt){ const last=String(f.last_at||f.last||f.last_date||'').slice(5,10); h+=`<span class="ob info">驗收單×${cnt}${last?'·'+last:''}</span>`; }
  const unh=orderUnhandledCount(o.no);
  if(unh>0) h+=`<span class="ob red">客訴 ${unh} 待處理</span>`;
  return h;
}
/* 這張單「訂購總數／已出總數」（資料來自 ORDER_VSUM.ship，見 loadOrderVerifyBadges）。
   沒有留底、訂購數不明、或已經出完（shipped>=ordered）就回 null＝不顯示進度數字。 */
function ordShipProgress(no){
  const s=ORDER_VSUM&&ORDER_VSUM.ship&&ORDER_VSUM.ship[no];
  if(!s || s.ordered==null || !(s.ordered>0)) return null;
  if(s.shipped>=s.ordered) return null;
  return { shipped:s.shipped, ordered:s.ordered };
}
/* 訂單的客戶批號：編輯進度手動填的優先，沒填就帶最新驗收單上的 */
function ordCustLot(o){
  const manual=String(o.st?.cust_lot||'').trim();
  if(manual) return manual;
  return (ORDER_VSUM&&ORDER_VSUM.lots&&ORDER_VSUM.lots[o.no])||'';
}
function orderDots(o){
  const s=effOrdStatus(o.st);
  if(s==='cancelled') return '<span class="ost grey">已取消</span>';
  const steps=orderSteps(o.st||{});
  let dots=''; steps.forEach(sp=>{ dots+=`<span class="odot${sp.done?' f':''}"></span>`; });
  return `<span class="odots">${dots}</span><span class="ost">${stageLabel(s)}</span>`;
}
function passOrdFilter(o){
  const s=effOrdStatus(o.st);
  switch(ORD_FILTER){
    case 'all': return s!=='cancelled';
    case 'quoted': return s==='quoted';
    case 'production': return s==='production';
    case 'toship': return s==='deposit'||s==='production';
    case 'toinv': return s==='shipped';
    case 'tofinal': return s==='invoiced';
    case 'done': return s==='paid'||s==='closed';
    case 'cancelled': return s==='cancelled';
  }
  return true;
}
/* 2026-10-21 Molly：訂單追蹤要能依客戶找單。打客戶名、單號或批號（Lot）都比對，
   跟「報價紀錄」那個搜尋框同一套用法；篩選列上的筆數也跟著搜尋結果走，免得數字對不上看到的列。 */
function ordKw(){
  const el=document.getElementById('ord-search');
  return el ? el.value.trim().toLowerCase() : '';
}
function ordPassKw(o, k){
  if(!k) return true;
  const lot=(typeof ordCustLot==='function') ? ordCustLot(o) : '';
  return [o.no, o.client, lot].some(v=>String(v||'').toLowerCase().includes(k));
}
function setOrdFilter(f, el){
  ORD_FILTER=f;
  document.querySelectorAll('#ord-filters .fchip').forEach(b=>b.classList.remove('on'));
  if(el) el.classList.add('on');
  renderOrders();
}
/* ---- 表頭點擊排序：第一下↑、第二下↓、第三下回預設 ----
   2026-10-21 Molly：手機版是卡片式、看不到表頭沒得點 → 另外加一個「排序」下拉選單（#ord-sort），
   兩邊共用同一個 ORD_SORT，點表頭時選單也會跟著跳到對應的項目。 */
let ORD_SORT={key:'',dir:1};
function setOrdSort(key){
  if(ORD_SORT.key===key){ ORD_SORT = ORD_SORT.dir===1 ? {key,dir:-1} : {key:'',dir:1}; }
  else ORD_SORT={key,dir:1};
  renderOrders();
}
/* 下拉選單 → ORD_SORT（def＝預設的「未出貨在前」） */
function onOrdSortSel(){
  const v=(document.getElementById('ord-sort')||{}).value||'def';
  if(v==='def') ORD_SORT={key:'',dir:1};
  else { const i=v.lastIndexOf('_'); ORD_SORT={key:v.slice(0,i), dir:(v.slice(i+1)==='asc')?1:-1}; }
  renderOrders();
}
/* ORD_SORT → 下拉選單（點表頭排序時同步） */
function ordSyncSortSel(){
  const sel=document.getElementById('ord-sort'); if(!sel) return;
  const want=ORD_SORT.key ? (ORD_SORT.key+(ORD_SORT.dir===1?'_asc':'_desc')) : 'def';
  if([...sel.options].some(o=>o.value===want)) sel.value=want;
}
/* 預設排序（Molly 2026-10-21 選的「未出貨在前」）：
   ①還沒出貨、有填預計出貨日 → 依預計日由近到遠排最上面（快要出的先看到）
   ②已出貨（有實際出貨日）→ 排後面，最近出的在前
   ③兩個日期都沒填 → 最後，同組內維持報價日新→舊 */
function ordShipGroup(o){
  const act=String(o.st&&o.st.ship_date_actual||'').trim();
  const est=String(o.st&&o.st.ship_date_est||'').trim();
  if(act) return 1;
  return est ? 0 : 2;
}
function ordDefaultSort(rows){
  return rows.slice().sort((a,b)=>{
    const ga=ordShipGroup(a), gb=ordShipGroup(b);
    if(ga!==gb) return ga-gb;
    if(ga===0) return String(a.st.ship_date_est).localeCompare(String(b.st.ship_date_est));
    if(ga===1) return String(b.st.ship_date_actual).localeCompare(String(a.st.ship_date_actual));
    return String(b.quoteDate||'').localeCompare(String(a.quoteDate||'')) || String(b.no||'').localeCompare(String(a.no||''));
  });
}
function ordSortVal(o,key){
  switch(key){
    case 'no': return o.no||'';
    case 'stage': return stageIdx(effOrdStatus(o.st));
    case 'total': return parseFloat(o.total)||0;
    case 'ship': return o.st?.ship_date_actual||o.st?.ship_date_est||'';
  }
  return '';
}
function ordApplySort(rows){
  if(!ORD_SORT.key) return ordDefaultSort(rows);      // 預設順序＝未出貨在前（見 ordDefaultSort）
  const k=ORD_SORT.key, d=ORD_SORT.dir;
  return rows.slice().sort((a,b)=>{
    const va=ordSortVal(a,k), vb=ordSortVal(b,k);
    const ea=(va===''||va==null), eb=(vb===''||vb==null);
    if(ea&&eb) return 0; if(ea) return 1; if(eb) return -1;   // 空值永遠排最後
    if(typeof va==='number') return (va-vb)*d;
    return String(va).localeCompare(String(vb))*d;
  });
}
function ordPaintSortHeads(){
  document.querySelectorAll('#ord-thead th[data-sk]').forEach(th=>{
    const k=th.getAttribute('data-sk');
    const arrow=(ORD_SORT.key===k)?(ORD_SORT.dir===1?' ▲':' ▼'):'';
    th.innerHTML=escHtml(th.getAttribute('data-lbl')||'')+`<span style="color:#A6824A">${arrow}</span>`;
  });
}
function renderOrders(){
  const body=document.getElementById('ord-body'); if(!body||!ORDERS_CACHE) return;
  // 篩選計數
  const kw=ordKw();
  const cnt=k=>{ const old=ORD_FILTER; ORD_FILTER=k; const n=ORDERS_CACHE.filter(o=>passOrdFilter(o)&&ordPassKw(o,kw)).length; ORD_FILTER=old; return n; };
  const fs=[['all','全部'],['quoted','報價中'],['production','排產中'],['toship','待出貨'],['toinv','待開發票'],['tofinal','待收尾款'],['done','已結案'],['cancelled','已取消']];
  document.getElementById('ord-filters').innerHTML=fs.map(([k,l])=>
    `<button class="fchip${ORD_FILTER===k?' on':''}" onclick="setOrdFilter('${k}',this)">${l} <b>${cnt(k)}</b></button>`).join('');
  ordPaintSortHeads(); ordSyncSortSel();
  const rows=ordApplySort(ORDERS_CACHE.filter(o=>passOrdFilter(o)&&ordPassKw(o,kw)));
  if(!rows.length){ body.innerHTML='<tr><td colspan="6" class="rec-empty">'+(kw?'沒有符合「'+escHtml(kw)+'」的訂單':'沒有符合的訂單')+'</td></tr>'+(listMaybeMore(ORDERS_CACHE.length)?moreRowHtml(6):''); return; }
  body.innerHTML=rows.map(o=>{
    const note=(o.st?.track_note||'').split('\n')[0];
    const shipD=o.st?.ship_date_actual?`${o.st.ship_date_actual.slice(5)} ✓`:(o.st?.ship_date_est?o.st.ship_date_est.slice(5):'—');
    const lot=ordCustLot(o);
    return `<tr>
      <td class="mc-main"><b>${escHtml(o.no)}</b> <span class="rec-badge ${o.typeKey==='banquet'?'banquet':o.typeKey==='custom'?'custom':'bottle'}">${o.type}</span><br>
        <span style="color:#6B6B63;font-size:11.5px">${ordClientHtml(o)}</span>${lot?`<br><span style="color:#A6824A;font-size:11px">批號 ${escHtml(lot)}</span>`:''}${o.by?`<br><span style="color:#8A8880;font-size:11px">建立者 ${escHtml(o.by)}</span>`:''}</td>
      <td data-l="進度">${orderDots(o)}${note?`<br><span class="onote">📌 ${escHtml(note)}${(o.st.track_note.includes('\n'))?'…':''}</span>`:''}</td>
      <td data-l="總計" style="text-align:right;font-weight:600">${money(ordGrandTotal(o))}</td>
      <td data-l="出貨日" style="text-align:center">${shipD}</td>
      <td data-l="提醒">${orderBadges(o)}${orderVerifyBadge(o)}</td>
      <td class="rec-actions" data-l="操作">
        <button class="rec-act-btn primary" onclick="openOrdEdit('${escAttr(o.no)}')">編輯進度</button>
        <button class="rec-act-btn" data-no="${escAttr(o.no)}" data-src="${escAttr(o.src||'std')}" onclick="ordPreviewQuote(this.dataset.no,this.dataset.src)">預覽報價單</button>
        <button class="rec-act-btn" onclick="openChangeLog('${escAttr(o.no)}')">修改紀錄</button>
        ${['bottle','ownbrand','ownlabel','consign'].includes(o.typeKey)?`<button class="rec-act-btn" onclick="openVerifyForm('${escAttr(o.no)}')">驗收單</button>`:''}
        ${o.src==='custom'?`<button class="rec-act-btn" onclick="loadCustomFromOrders('${escAttr(o.no)}')">載入編輯</button>`:''}
        ${typeof fxActionBtn==='function'?fxActionBtn(o):''}
      </td>
    </tr>`;
  }).join('') + (listMaybeMore(ORDERS_CACHE.length) ? moreRowHtml(6) : '');
}

/* 2026-09-03：客戶名稱空白的單，清單上標紅提示（不是顯示「—」，那看起來像正常資料）。
   buildOrders 對沒填客戶的單一律塞 '—'，所以兩種情況都要判。 */
function ordClientHtml(o){
  const c=String((o&&o.client)||'').trim();
  if(!c || c==='—') return '<span style="color:#C0453F;font-weight:600">⚠ 未填客戶名稱</span>';
  return escHtml(c);
}

/* ---- 2026-09-03：訂單追蹤直接預覽這張報價單 ----
   標準單走報價紀錄同一支 previewRecordQuote（會把單載進表單再開預覽），
   自訂單走 recPreviewCustom；兩邊都帶 backPage='orders'，關掉預覽自動回訂單追蹤。 */
function ordPreviewQuote(no, src, backPage){
  // backPage＝關掉預覽要回哪一頁；不指定就回訂單追蹤（從月報表點進來時要傳 'report'）
  const back=backPage||'orders';
  if(src==='custom'){
    if(typeof recPreviewCustom==='function') recPreviewCustom(no,back);
    else toast('找不到自訂報價單預覽','err');
  }else{
    if(typeof previewRecordQuote==='function') previewRecordQuote(no,back);
    else toast('找不到報價單預覽','err');
  }
}

/* ---- 單筆進度編輯 ---- */
let ORD_EDITING=null;
function openOrdEdit(no){
  /* 2026-09-23 複檢：任何寫入 API 都會清掉讀取快取、ORDERS_CACHE 變 null（畫面上的清單還是舊的）→ 這時按「編輯進度」
     原本直接 TypeError 沒反應。改成提示＋背景重抓。 */
  if(!ORDERS_CACHE){ toast('訂單資料重新整理中，請再按一次','err'); if(typeof loadOrders==='function') loadOrders(true).catch(()=>{}); return; }
  const o=ORDERS_CACHE.find(x=>x.no===no); if(!o) return;
  ORD_EDITING=no;
  const st=o.st||{};
  const g=(k)=>st[k]||'';
  document.getElementById('oe-title').textContent=`編輯進度 — ${no}（${o.client}）`;
  document.getElementById('oe-timeline').innerHTML=orderTimelineHtml(o);
  document.getElementById('oe-status').value=st.status||'quoted';
  ['cust_lot','deposit_amt','deposit_date','ship_date_est','ship_date_actual','invoice_no','invoice_date',
   'invoice_last5','invoice_detail','invoice_photos','final_amt','final_date_est','final_date'].forEach(k=>{
    document.getElementById('oe-'+k).value=g(k);
  });
  // 客戶批號沒手動填、但驗收單上有 → 用 placeholder 提示（存檔仍以手動填的為準）
  const _vlot=(ORDER_VSUM&&ORDER_VSUM.lots&&ORDER_VSUM.lots[no])||'';
  document.getElementById('oe-cust_lot').placeholder=_vlot?`驗收單上填的是「${_vlot}」，沒填就顯示它`:'客戶自己的批號／貨號（選填）';
  // 訂單總額：沒存過就先帶報價單總額，讓後端據此算訂金/尾款各半
  document.getElementById('oe-grand_total').value = st.grand_total || (o.total?Math.round(o.total):'') || '';
  // 這張單從沒存過進度（新單）→ 訂金/尾款依付款規則自動帶入（預設各半；
  // 客戶主檔「付款習慣」寫「訂金30%」就帶 30/70）。存過的單一律不動，避免蓋掉手改值。
  if(!st.updated_at && !String(g('deposit_amt')).trim() && !String(g('final_amt')).trim()){
    const _gt=Math.round(parseFloat(document.getElementById('oe-grand_total').value)||0);
    if(_gt>0){
      /* 複檢 #3：先用報價單條款上的實際金額（2026-08-11 起也認得「全額型」條款：
         Tab1 驗收後付 100%／Tab2 月結全額 → 訂金 0、尾款全額）。
         讀不出來才退回客戶主檔的訂金比例——這條退路留著沒關係，因為這裡是「填在畫面上
         給 Molly 過目、要按儲存才會進資料庫」；真正危險的是後端在背景自動建列時亂猜，
         那邊已改成讀不出來就留空（見 v2_extensions.gs 的 orderPayFromQuote_ 呼叫端）。 */
      const _fromQuote=ordPayFromQuote(o,_gt);
      const _dep=_fromQuote?_fromQuote.dep:Math.round(_gt*ordDepositPct(o.client)/100);
      document.getElementById('oe-deposit_amt').value=_dep;
      document.getElementById('oe-final_amt').value=_fromQuote?_fromQuote.bal:(_gt-_dep);
    }
  }
  document.getElementById('oe-closed_at').value = g('closed_at');
  document.getElementById('oe-track_note').value=g('track_note');
  // v31 發票照片：顯示既有資料夾/照片連結
  renderInvPhotoLinks(g('invoice_photos'));
  document.getElementById('oe-invphoto-prev').innerHTML='';
  document.getElementById('oe-invphoto-hint').textContent='';
  // v31 分批出貨：每次開單重置為收合、未載入
  shpReset();
  // 2026-09-24 其他發票（第②張起）：每次開單重置為收合、未載入
  if(typeof invReset==='function') invReset();
  document.getElementById('oe-overlay').style.display='flex';
  ORD_EDIT_SNAP=ordEditSnapshot();   // 2026-09-01 #25：記下開啟當下的內容，關閉前比對有沒有改過
}
/* ── 複檢 2026-08-06 #3：訂金/尾款以「報價單條款上實際印的金額」為準 ──────────────
   2026-08-05 付款條件改版後，訂金＝酒款×比例＋其他費用全額（不再是總計×比例），
   但訂單追蹤一直還在用總計×比例，兩邊對不上（例：報價單印訂金 $50,500、這裡帶 $47,750）。
   報價單存檔時已經把算好的條款文字存進 paymentDetail，直接從那段文字把金額讀回來最準——
   不管付款方式怎麼改、將來條款算法再變，這裡都會跟著對。
   讀不到（自訂條款、舊單沒存、金額對不上總額）就退回原本的比例算法。 */
function ordPayFromQuote(o, gt){
  let s=String((o&&o.payDetail)||'').replace(/<br\s*\/?>/gi,'\n');
  if(!s) return null;
  /* 2026-10-01：Tab0 勾「同時列出未稅／含稅」時金額寫成「$126,750 元（未稅）／$133,088 元（含稅）」。
     訂單追蹤記的是實際要收的含稅金額 → 先把這種寫法換回「$133,088 元整」，下面照原規則讀。
     後端 orderPayFromQuote_（v2_extensions）與 fxParsePay_（v5_factory）是同一條規則，三邊要一起改。 */
  s=s.replace(/\$?[\d,]+(?:\.\d+)?\s*元（未稅）／\s*(\$?[\d,]+(?:\.\d+)?)\s*元（含稅）/g,'$1 元整');
  const num=m=>m?Math.round(parseFloat(String(m[1]).replace(/[$,]/g,''))||0):null;
  /* 複檢 2026-08-11 #3：全額型條款（Tab1 驗收後付 100%／Tab2 月結全額）沒有「訂金」這個字，
     原本一律解不出來就退回「總額×比例」，尾款被算成一半、還多掛一筆不會收的訂金。
     這裡先認全額型：訂金 0、尾款＝全額。Tab3 自訂文字仍回 null（呼叫端留空不猜）。 */
  if(!/支付訂金/.test(s)){
    const full=num(s.match(/支付(?:全額)?款項新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/));
    if(full==null) return null;
    const mPct=s.match(/元整\s*之\s*(\d+(?:\.\d+)?)\s*%/);
    if(mPct && Math.round(parseFloat(mPct[1]))!==100) return null;   // 只付部分比例：語意不明確，不猜
    if(gt>0 && full!==Math.round(gt)) return null;
    return {dep:0, bal:full};
  }
  const dep=num(s.match(/支付訂金(?:總計)?新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/));
  if(dep==null) return null;
  let bal=num(s.match(/支付尾款新台幣\s*\$?([\d,]+(?:\.\d+)?)\s*元整/));
  if(bal==null && /無須另付尾款/.test(s)) bal=0;   // 折抵把尾款抵光的情況（複檢 #12 的條款寫法）
  if(bal==null) return null;
  if(gt>0 && dep+bal!==Math.round(gt)) return null;   // 跟訂單總額對不上就不要硬套
  return {dep, bal};
}
/* 訂金比例（%）：預設 50；客戶主檔「付款習慣」寫「訂金30%」之類就用那個數字。
   2026-09-22：也看得懂「無訂金／不收訂金／免訂金／訂金 0%」＝回 0（尾款 100%），
   例如 Babyface 的「無訂金；驗收後 7 天內付尾款 100%」。
   用客戶名稱（或發票抬頭）比對客戶主檔；主檔還沒載入就從讀取快取拿。 */
function ordDepositPct(clientName){
  const nm=String(clientName||'').split('｜')[0].trim();
  if(!nm) return 50;
  let list=(typeof CUS_MASTER!=='undefined'&&Array.isArray(CUS_MASTER)&&CUS_MASTER.length)?CUS_MASTER:null;
  if(!list){
    try{
      const hit=(typeof rcPeek==='function'&&AUTH_TOKEN)?rcPeek({action:'getCustomers', token:AUTH_TOKEN}):null;
      if(hit&&hit.data&&Array.isArray(hit.data.customers)) list=hit.data.customers;
    }catch(_){}
  }
  if(!list) return 50;
  const key=s=>String(s||'').replace(/\s+/g,'').toLowerCase();
  const m=list.find(c=>key(c.name)===key(nm))||list.find(c=>c.invoice_title&&key(c.invoice_title)===key(nm));
  if(!m) return 50;
  const hb=String(m.pay_habit||'');
  if(/(無|免|不收|不付|不需)\s*訂金/.test(hb) || /訂金\s*0+\s*%/.test(hb)) return 0;
  const mt=hb.match(/訂金\s*(\d{1,3})\s*%/);
  const p=mt?parseInt(mt[1],10):50;
  return (p>0&&p<100)?p:50;
}
/* 依訂單總額＋付款規則帶入訂金/尾款（可再手改）；規則同上，預設各半 */
function fillHalf(){
  const gt=Math.round(parseFloat(document.getElementById('oe-grand_total').value)||0);
  if(!gt){ toast('請先填訂單總額','err'); return; }
  const o=(typeof ORDERS_CACHE!=='undefined'&&ORDERS_CACHE)?ORDERS_CACHE.find(x=>x.no===ORD_EDITING):null;
  const fromQuote=o?ordPayFromQuote(o,gt):null;   // 複檢 #3：優先用報價單條款上的實際金額
  if(fromQuote){
    document.getElementById('oe-deposit_amt').value=fromQuote.dep;
    document.getElementById('oe-final_amt').value=fromQuote.bal;
    toast(`已依報價單付款條件帶入：訂金 ${money(fromQuote.dep)}／尾款 ${money(fromQuote.bal)}`,'ok');
    return;
  }
  const pct=ordDepositPct(o?o.client:'');
  const dep=Math.round(gt*pct/100);
  document.getElementById('oe-deposit_amt').value=dep;
  document.getElementById('oe-final_amt').value=gt-dep;
  toast(pct===0 ? `已依付款規則帶入（無訂金）：尾款 ${money(gt-dep)}` : `已依付款規則帶入（訂金 ${pct}%）：訂金 ${money(dep)}／尾款 ${money(gt-dep)}`,'ok');
}
/* 2026-09-01 複檢 #25：這是欄位最多的視窗（發票四段、訂金、尾款、七個日期），
   原本按「取消」或 ✕ 會靜默把剛填的全部丟掉。關閉前先比對有沒有改過。 */
function ordEditSnapshot(){
  const ks=['status','cust_lot','grand_total','deposit_amt','deposit_date','ship_date_est','ship_date_actual',
    'invoice_no','invoice_date','invoice_last5','invoice_detail','final_amt','final_date_est','final_date','track_note'];
  return ks.map(k=>{ const e=document.getElementById('oe-'+k); return e?String(e.value||''):''; }).join('\u241F');
}
let ORD_EDIT_SNAP='';
function closeOrdEdit(force){
  if(force!==true && ORD_EDITING && ORD_EDIT_SNAP && ordEditSnapshot()!==ORD_EDIT_SNAP){
    if(!confirm('這個視窗有改過但還沒儲存，關掉就會不見。\n\n按「確定」＝不儲存，直接關閉\n按「取消」＝回去繼續編輯')) return;
  }
  document.getElementById('oe-overlay').style.display='none'; ORD_EDITING=null; ORD_EDIT_SNAP='';
}
/* 2026-09-03：從「編輯進度」視窗直接預覽這張報價單。
   月報表、今日待辦、客戶管理、行事曆都是走 openOrdEdit 進來的，補這一顆等於一次補完所有下游入口。
   關掉預覽會回到「打開這個視窗時所在的那一頁」，不會固定被丟到訂單追蹤。 */
function ordPreviewFromEdit(){
  const no=ORD_EDITING; if(!no) return;
  const o=(ORDERS_CACHE||[]).find(x=>x.no===no);
  const back=(typeof currentPage!=='undefined' && currentPage) ? currentPage : 'orders';
  closeOrdEdit(true);
  ordPreviewQuote(no, (o&&o.src)||'std', back);
}
/* 2026-09-01 複檢 #20：從「編輯進度」直接開這張單的驗收單 */
function ordOpenVerifyForm(){
  const no=ORD_EDITING; if(!no) return;
  if(typeof openVerifyForm!=='function'){ toast('驗收單功能還沒載入完成，請稍候再試','err'); return; }
  closeOrdEdit(true);
  openVerifyForm(no);
}
async function saveOrdEdit(){
  if(!ORD_EDITING) return;
  if(typeof needOwner==='function' && !needOwner('修改訂單進度')) return;   // 2026-09-01：第二道防線
  if(_busy.ordEdit) return; _busy.ordEdit=true;
  const fields={ status:document.getElementById('oe-status').value };
  ['cust_lot','grand_total','deposit_amt','deposit_date','ship_date_est','ship_date_actual','invoice_no','invoice_date',
   'invoice_last5','invoice_detail','invoice_photos','final_amt','final_date_est','final_date','track_note']
    .forEach(k=>{ fields[k]=document.getElementById('oe-'+k).value; });
  // 自動推進：填了訂金日→排產中、實際出貨日→已出貨、發票→已開發票、尾款收款日→已收尾款。
  // 手動選了更後面的（含結案）或已取消就不動。
  let bumped='';
  if(fields.status!=='cancelled'){
    const eff=effOrdStatus(fields);
    if(eff!==fields.status){ bumped=stageLabel(eff); fields.status=eff; }
  }
  const no=ORD_EDITING, snap=ORDERS_CACHE;   // apiCall（寫入類）會把 ORDERS_CACHE 清空，先留一份
  const btn=document.getElementById('oe-save');
  if(btn){ btn.disabled=true; btn.textContent='儲存中…'; }
  try{
    const d=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:no, fields });
    if(!d.ok){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(d.error||'儲存失敗','err'); return; }   // 失敗要把快照放回去，不然清單會卡死在空狀態
    // 先把改好的值直接更新到畫面（0 秒），背景再跟後端要最新的
    if(snap){
      ORDERS_CACHE=snap;
      const o=ORDERS_CACHE.find(x=>x.no===no);
      if(o) o.st=Object.assign({}, o.st||{}, fields, { quote_no:no, updated_at:new Date().toISOString() });
      renderOrders();
      if(typeof renderReport==='function' && currentPage==='report') renderReport();
    }
    toast(bumped?`進度已儲存，狀態自動更新為「${bumped}」`:'進度已儲存','ok'); closeOrdEdit(true);
    loadOrders().catch(()=>{});
    // 2026-08-24 Molly 回報：改出貨日期行事曆沒跟著改——之前只靠每小時排程或手動按「⟳ 同步」才會推到
    // 真正的 Google 日曆。這裡存檔成功後背景補打一次 syncCalendarNow，讓異動立即反映，不擋存檔流程、失敗也不打擾。
    if(typeof apiCall==='function' && AUTH_TOKEN) apiCall({ action:'syncCalendarNow', token:AUTH_TOKEN }).catch(()=>{});
  }catch(e){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(e.message||'儲存失敗','err'); }
  finally{ _busy.ordEdit=false; if(btn){ btn.disabled=false; btn.textContent='儲存進度'; } }
}

/* ---- v31 發票照片上傳（saveInvoicePhotos：存 Drive「發票照片/inv_單號」，資料夾連結回填 order_status.invoice_photos）---- */
function renderInvPhotoLinks(v){
  const box=document.getElementById('oe-invphoto-links'); if(!box) return;
  const links=String(v||'').split(',').map(s=>s.trim()).filter(s=>/^https?:\/\//.test(s));
  box.innerHTML=links.map((u,i)=>{
    const lbl=/\/folders\//.test(u) ? '📁 照片資料夾' : ('📷 發票照片'+(links.length>1?' '+(i+1):''));
    return `<a class="rec-act-btn" href="${escHtml(u)}" target="_blank" rel="noopener" style="margin:0 6px 4px 0">${lbl}</a>`;
  }).join('');
}
async function invPhotosPicked(ev){
  const files=Array.from(ev.target.files||[]);
  ev.target.value='';                       // 清空讓同一檔可再選
  if(!files.length) return;
  if(!ORD_EDITING){ toast('請先開啟訂單','err'); return; }
  if(_busy.invUpload){ toast('照片上傳中，請稍候','err'); return; }
  const arr=[];
  for(const f of files){
    if(!/^image\//.test(f.type||'')){ toast(`「${f.name}」不是圖片檔，略過`,'err'); continue; }
    try{ arr.push(await imgFileToData_(f)); }   // 沿用 B4 縮圖轉 base64（1600px/JPEG 0.85）
    catch(e){ toast(`「${f.name}」處理失敗，略過`,'err'); }
  }
  if(!arr.length) return;
  _busy.invUpload=true;
  const hint=document.getElementById('oe-invphoto-hint');
  const prev=document.getElementById('oe-invphoto-prev');
  prev.innerHTML=arr.map(i=>`<img src="${i.url}" style="width:52px;height:52px;object-fit:cover;border-radius:6px;border:1px solid var(--bd);opacity:.6">`).join('');
  hint.textContent=`上傳中…（${arr.length} 張）`;
  const snap=ORDERS_CACHE;   // 寫入會清空 ORDERS_CACHE，留一份
  try{
    const d=await apiCall({ action:'saveInvoicePhotos', token:AUTH_TOKEN, quote_no:ORD_EDITING,
      images: arr.map(i=>({name:i.name, mime:i.mime, data:i.data})) });
    if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap;
    if(!d.ok){ toast(d.error||'上傳失敗','err'); hint.textContent='上傳失敗，請再試一次'; return; }
    toast(`已上傳 ${arr.length} 張發票照片`,'ok');
    hint.textContent=''; prev.innerHTML='';
    await refreshInvPhotoLinks();             // 重新讀 order_status，避免之後儲存進度用舊值蓋掉
  }catch(e){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(e.message||'上傳失敗','err'); hint.textContent='上傳失敗，請再試一次'; }
  finally{ _busy.invUpload=false; }
}
async function refreshInvPhotoLinks(){
  try{
    const os=await apiCall({ action:'getOrderStatusList', token:AUTH_TOKEN });
    const row=(os.orders||[]).find(x=>x.quote_no===ORD_EDITING);
    if(row){
      document.getElementById('oe-invoice_photos').value=row.invoice_photos||'';
      renderInvPhotoLinks(row.invoice_photos||'');
      const o=(ORDERS_CACHE||[]).find(x=>x.no===ORD_EDITING); if(o) o.st=row;
    }
  }catch(_){}
}

/* ---- v31 分批出貨子紀錄（order_shipments：addShipment/listShipments/updateShipment）----
   主線 order_status 出貨欄位不動；約一成例外單才用，預設收合。
   日期讀回一律過 vmLocalYmd()：純日期字串原樣通過、時間戳轉台北日期，兩種後端行為都安全。 */
let SHP_LOADED=false, SHP_LIST=[], SHP_SUM=null;
/* 2026-09-03：全部分批紀錄（不分單）。loadShipmentBadges 本來就會一次抓全部來算「分批×N」徽章，
   這裡順手留一份，行事曆／今日焦點／今日待辦才有辦法把每一批各自畫出來——不用多打任何一次後端。
   登入後的 prefetchCommon 也已經把 listShipments 放進讀取快取，所以 rcPeek 也拿得到。 */
let SHP_ALL=null;
function shpAllList(){
  if(Array.isArray(SHP_ALL)) return SHP_ALL;
  try{
    const hit=(typeof rcPeek==='function')?rcPeek({ action:'listShipments', token:AUTH_TOKEN }):null;
    const arr=hit&&hit.data&&(hit.data.shipments||hit.data.list);
    if(Array.isArray(arr)){ SHP_ALL=arr; return arr; }
  }catch(e){}
  return [];
}
/* 某張單的分批紀錄（依批次序號排好）。沒有分批就回空陣列。 */
function shpBatchesOf(no){
  const n=String(no||'').trim(); if(!n) return [];
  return shpAllList().filter(s=>String(s.quote_no||'')===n)
    .slice().sort((a,b)=>(Number(a.seq)||0)-(Number(b.seq)||0));
}
/* ⚠⚠ 「這張單的出貨要在哪幾天顯示」只有這一份規則——行事曆月曆、今日焦點、今日待辦共用，別再各寫一份。
   有分批 → 每一批各一筆（主線那筆就不再出現，避免同一張單同時看到兩種日期，這是 Molly 2026-09-03 選的）；
   沒分批 → 主線那一筆（維持原本行為）。
   單筆的日期＝有實際出貨日就用實際的（並標 done），否則用預計出貨日。 */
function orderShipPoints(o){
  const st=(o&&o.st)||{};
  const ymd=v=>(typeof vmLocalYmd==='function')?(vmLocalYmd(v)||''):String(v||'');
  const no=o&&o.no;
  const bs=shpBatchesOf(no);
  if(bs.length){
    /* 2026-09-11 複檢：兩個日期都空白的分批列（只填金額／備註）不會畫成點，
       但「共 N 批」若用過濾前的筆數算，最新那批的 seq≠total → 「已出 N/M」標籤消失。先過濾再算。 */
    const bsOk=bs.filter(b=>ymd(b.ship_date_est)||ymd(b.ship_date_actual));
    const pts=bsOk.map((b,i)=>{
      const est=ymd(b.ship_date_est), act=ymd(b.ship_date_actual);
      return { date:act||est, est, act, done:!!act, batch:true, no,
               seq:i+1, total:bsOk.length, id:b.id||'', note:b.note||'' };
    });
    /* 2026-09-11 Molly：「好野吧昨天是分批出貨，行事曆卻沒有正確顯示」。
       查證：那張單只出了第 1 批（46/126），order_shipments 只有一筆 → total=1 → 沒有批次標籤，
       月曆上看起來像整張出完；而主線的預計出貨日又因為「有分批就收起主線那顆」整個消失，
       剩下的 80 瓶在月曆／今日焦點／今日待辦上全部不見。
       補法：每一批都貼上 sp.no，標籤那邊拿 ordShipProgress() 判斷「還沒出完」；
       還沒出完＋主線有預計出貨日＋主線還沒填實際出貨日 → 多長一顆「尚餘 N 待出貨」的待辦點掛在預計日，
       出完（ordSyncShippedFromVerify 填了主線實際日）就自動消失。 */
    const prog=(typeof ordShipProgress==='function')?ordShipProgress(no):null;
    const mEst=ymd(st.ship_date_est), mAct=ymd(st.ship_date_actual);
    /* 2026-09-23：已結案／已取消（或填了結案日）的單不再長「尚餘 N 待出貨」——
       20260701-01 Babyface 8/18 就結案了，但出貨紀錄沒補齊，今日待辦一直掛著「逾期 58 天」。 */
    const ended=['closed','cancelled'].indexOf(String(st.status||''))>=0 || !!ymd(st.closed_at);
    if(prog && mEst && !mAct && !ended && pts.every(x=>x.done)){
      const last=pts[pts.length-1];
      const lot=(last&&typeof shpLotOf==='function')?shpLotOf(last):'';
      pts.push({ date:mEst, est:mEst, act:'', done:false, batch:true, pending:true, no,
                 remain:prog.ordered-prog.shipped, seq:pts.length+1, total:pts.length, id:'', note:lot });
    }
    return pts;
  }
  const est=ymd(st.ship_date_est), act=ymd(st.ship_date_actual);
  if(!est && !act) return [];
  return [{ date:act||est, est, act, done:!!act, batch:false, no, seq:0, total:0, id:'', note:'' }];
}
/* 分批的批次標籤：「（第2批/共3批）」；不是分批、或這張單其實只出過一次貨（total<=1，
   單純用「產生驗收單」記一次出貨日）就回空字串，別讓沒真的拆分的單也被貼「第1批/共1批」。
   2026-09-11：還沒出完的單，最新那一批多標「已出 46/126」（只出過一批也要標，不然跟整張出完分不出來）；
   「尚餘 N 待出貨」的待辦點（sp.pending）另有一種標籤。 */
function shpPointLabel(sp){
  if(!sp||!sp.batch) return '';
  if(sp.pending) return `（尚餘 ${sp.remain} 待出貨）`;
  let s=(sp.total>1)?`第${sp.seq}批/共${sp.total}批`:'';
  const p=(sp.seq===sp.total && sp.no && typeof ordShipProgress==='function')?ordShipProgress(sp.no):null;
  if(p) s=(s||`第${sp.seq}批`)+`，已出 ${p.shipped}/${p.ordered}`;
  return s?`（${s}）`:'';
}
/* ⚠ 出貨事件「出貨」後面要接的整串標示（批次＋Lot），月曆、今日焦點、今日待辦共用一份，別再各寫一份。
   例：「（第2批/共3批） Lot 3」／只有 Lot 時「 Lot 3」／兩者都沒有時回空字串。 */
function shpPointSuffix(sp){
  const lot=shpLotOf(sp);
  return shpPointLabel(sp)+(lot?(' '+lot):'');
}
/* ⚠⚠ 2026-09-07 Molly：「我已經產出過出貨單且完成出貨了，訂單進度卻沒有跟著更改」。
   查證：訂單進度那七關（orderSteps／effOrdStatus）**只看主線的 `st.ship_date_actual`**，
   而「產生Lot驗收單」從頭到尾沒有人去寫那個欄位（9/7 補的 shpSyncFromVerify 只寫 order_shipments），
   所以就算驗收單開好開滿、貨全出光，進度還是卡在「排產中」，
   連帶「已出貨未開發票」「該催的尾款」這些報表也永遠不會把這張單算進去。
   照設計主軸（輸入一次、全部同步）補上：驗收單這次出完之後**如果每一項的待出貨都歸零**，
   就把主線的實際出貨日填成這次的配送日 → effOrdStatus 自動推進成「已出貨」。
   ⚠ 還沒出完（remain>0）就不動主線——部分出貨不該被當成整張單出完。 */
function vfRemainOf(rows){
  const arr=Array.isArray(rows)?rows:[];
  let total=0, any=false;
  arr.forEach(r=>{
    const ordered=parseFloat(r&&r.ordered), shipped=parseFloat(r&&r.shipped)||0, ship=parseFloat(r&&r.thisShip)||0;
    if(isNaN(ordered)) return;          // 訂購數不明的列（例如附加費用列）不列入判斷
    any=true;
    const rest=ordered-shipped-ship;
    total+=(rest>0?rest:0);
  });
  return any?total:null;                // null＝沒有任何可判斷的品項，不要亂推進度
}
async function ordSyncShippedFromVerify(d){
  try{
    if(typeof fxOn==='function' && fxOn()) return;   // 2026-12-11 廠務模式：出貨、訂單進度都在廠務記，這裡不再另記一筆
    if(!d || !d.no || !d.shipDate || !AUTH_TOKEN) return;
    const remain=vfRemainOf(d.rows);
    if(remain===null || remain>0) return;                     // 還沒出完 → 主線不動
    const o=(typeof ORDERS_CACHE!=='undefined'&&ORDERS_CACHE)?ORDERS_CACHE.find(x=>x.no===d.no):null;
    const cur=String((o&&o.st&&o.st.ship_date_actual)||'').slice(0,10);
    if(cur===String(d.shipDate).slice(0,10)) return;          // 已經是這個日期了，重印不必再打一次
    const r=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:d.no,
                            fields:{ ship_date_actual:d.shipDate } });
    if(!r || !r.ok) throw new Error((r&&r.error)||'儲存失敗');
    if(o) o.st=Object.assign({}, o.st||{}, { ship_date_actual:d.shipDate });
    if(typeof loadOrders==='function') loadOrders().catch(()=>{});
    // 比照 calFocusShipSave：標了出貨就背景補一次日曆同步，不用等每小時排程
    apiCall({ action:'syncCalendarNow', token:AUTH_TOKEN }).catch(()=>{});
    toast('這張單已全部出貨完畢，訂單進度已推進到「已出貨」（實際出貨日 '+d.shipDate+'）','ok');
  }catch(e){
    toast('⚠ 訂單進度沒能自動推進到「已出貨」，請到「訂單追蹤→編輯進度」把實際出貨日填一下','err');
  }
}
/* 只有單號、拿不到 ORDERS_CACHE 時（例如今日待辦首頁）也要查得到客戶名 */
function shpClientOf(no){
  const n=String(no||'').trim(); if(!n) return '';
  try{
    if(typeof ORDERS_CACHE!=='undefined' && ORDERS_CACHE){
      const o=ORDERS_CACHE.find(x=>x.no===n);
      if(o){ const c=String(o.client||'').split('｜')[0].trim(); if(c && c!=='—') return c; }
    }
  }catch(e){}
  try{
    const hit=(typeof rcPeek==='function')?rcPeek(ordPayloads()[0]):null;   // 用同一份 payload 當 key 才命中得到
    const q=((hit&&hit.data&&hit.data.quotes)||[]).find(x=>x.quoteNo===n);
    if(q) return String(q.clientName||'').trim();
  }catch(e){}
  return '';
}
function shpReset(){
  SHP_LOADED=false; SHP_LIST=[];
  const box=document.getElementById('shp-box'); if(box) box.style.display='none';
  const btn=document.getElementById('shp-toggle'); if(btn) btn.textContent='▸ 分批出貨（例外時才用）';
  const body=document.getElementById('shp-body'); if(body) body.innerHTML=sklTableRows(7,2);
}
function shpToggle(){
  const box=document.getElementById('shp-box');
  const btn=document.getElementById('shp-toggle');
  const open=box.style.display==='none';
  box.style.display=open?'block':'none';
  if(btn) btn.textContent=(open?'▾':'▸')+' 分批出貨（例外時才用）';
  if(open && !SHP_LOADED) loadShipments();
}
async function loadShipments(){
  const body=document.getElementById('shp-body');
  body.innerHTML=sklTableRows(7,2);
  try{
    const d=await apiCall({ action:'listShipments', token:AUTH_TOKEN, quote_no:ORD_EDITING });
    if(!d.ok){ body.innerHTML=`<tr><td colspan="7" class="rec-empty">${d.error||'載入失敗'}</td></tr>`; return; }
    SHP_LIST=d.shipments||d.list||[];
    SHP_LOADED=true;
    renderShipments();
    SHP_SUM=SHP_SUM||{}; SHP_SUM[ORD_EDITING]=SHP_LIST.length;   // 順手更新徽章快取
  }catch(e){ body.innerHTML=`<tr><td colspan="7" class="rec-empty">${e.message||'載入失敗'}</td></tr>`; }
}
function shpRowHtml(s, idx){
  return `<tr data-shpid="${escHtml(s.id||'')}">
    <td style="text-align:center;font-weight:600">${escHtml(String(s.seq||idx+1))}</td>
    <td><input class="fi" type="date" data-f="ship_date_est" value="${escHtml(vmLocalYmd(s.ship_date_est))}" style="min-width:132px"></td>
    <td><input class="fi" type="date" data-f="ship_date_actual" value="${escHtml(vmLocalYmd(s.ship_date_actual))}" style="min-width:132px"></td>
    <td><input class="fi" type="number" data-f="amount" value="${(s.amount!=null&&s.amount!=='')?escHtml(String(s.amount)):''}" style="min-width:92px;text-align:right"></td>
    <td><input class="fi" data-f="invoice_last5" maxlength="5" inputmode="numeric" value="${escHtml(s.invoice_last5||'')}" style="min-width:72px"></td>
    <td><input class="fi" data-f="note" value="${escHtml(s.note||'')}" style="min-width:120px"></td>
    <td style="white-space:nowrap"><button type="button" class="rec-act-btn" onclick="shpSaveRow(this)">儲存</button> <button type="button" class="rec-act-btn del" onclick="shpDelRow(this)">刪除</button></td>
  </tr>`;
}
function renderShipments(){
  const body=document.getElementById('shp-body');
  if(!SHP_LIST.length){ body.innerHTML='<tr><td colspan="7" class="rec-empty">此單尚無分批紀錄，按「＋新增一批」開始</td></tr>'; return; }
  body.innerHTML=SHP_LIST.map((s,i)=>shpRowHtml(s,i)).join('');
}
function shpAddRow(){
  const box=document.getElementById('shp-box');
  if(box.style.display==='none') shpToggle();
  const body=document.getElementById('shp-body');
  if(body.querySelector('tr[data-shpid=""]')){ toast('先儲存這一批，再新增下一批','err'); return; }
  if(!SHP_LIST.length) body.innerHTML='';
  body.insertAdjacentHTML('beforeend', shpRowHtml({id:'', seq:SHP_LIST.length+1}, SHP_LIST.length));
}
async function shpSaveRow(btn){
  const tr=btn.closest('tr'); if(!tr) return;
  if(_busy.shpSave) return; _busy.shpSave=true;
  const id=tr.getAttribute('data-shpid');
  const fields={};
  tr.querySelectorAll('input[data-f]').forEach(inp=>{ fields[inp.getAttribute('data-f')]=inp.value; });
  /* 2026-09-03：擋全空白列。原本按「＋新增一批」再直接按「儲存」就會存出一列什麼都沒有的紀錄，
     訂單列上照樣長出「分批×1」徽章，點進去卻看不出是哪一批。 */
  if(!Object.keys(fields).some(k=>String(fields[k]||'').trim())){ toast('這一批還沒填任何內容，先填出貨日或數量再儲存','err'); _busy.shpSave=false; return; }
  if(fields.invoice_last5 && !/^\d{5}$/.test(fields.invoice_last5)){ toast('發票末五碼需為 5 位數字','err'); _busy.shpSave=false; return; }
  btn.disabled=true; btn.textContent='…';
  const snap=ORDERS_CACHE;   // 寫入會清空 ORDERS_CACHE，留一份，避免關窗後訂單列表卡死在空狀態
  try{
    let d;
    if(id){ d=await apiCall({ action:'updateShipment', token:AUTH_TOKEN, id, fields }); }
    else  { d=await apiCall(Object.assign({ action:'addShipment', token:AUTH_TOKEN, quote_no:ORD_EDITING, fields }, fields)); }  // 扁平＋fields 都給，相容兩種後端寫法
    if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap;
    if(!d.ok){ toast(d.error||'儲存失敗','err'); return; }
    toast(id?'這一批已更新':'已新增一批','ok');
    await loadShipments();
    loadOrders().catch(()=>{});   // 背景刷新訂單彙總
  }catch(e){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(e.message||'儲存失敗','err'); }
  finally{ btn.disabled=false; btn.textContent='儲存'; _busy.shpSave=false; }
}
async function shpDelRow(btn){
  const tr=btn.closest('tr'); if(!tr) return;
  const id=tr.getAttribute('data-shpid');
  if(!id){                                   // 還沒存進後端的新列：直接把這一列移掉就好
    tr.remove();
    if(!document.getElementById('shp-body').children.length) renderShipments();
    return;
  }
  if(!confirm('確定刪除這一批出貨紀錄？\n只刪這筆分批紀錄，訂單本身的出貨資料不受影響。刪除後無法復原。')) return;
  if(_busy.shpDel) return; _busy.shpDel=true;
  btn.disabled=true; btn.textContent='…';
  const snap=ORDERS_CACHE;   // 寫入會清空 ORDERS_CACHE，留一份
  try{
    const d=await apiCall({ action:'deleteShipment', token:AUTH_TOKEN, id });
    if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap;
    if(!d.ok){ toast(d.error||'刪除失敗','err'); return; }
    toast('已刪除這一批','ok');
    await loadShipments();
    loadShipmentBadges();                    // 順手刷新訂單列的「分批×N」徽章
  }catch(e){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(e.message||'刪除失敗','err'); }
  finally{ btn.disabled=false; btn.textContent='刪除'; _busy.shpDel=false; }
}
/* ---- 2026-09-24 其他發票（第②張起）：一張訂單有時不只開一張發票（Molly 提出）。
   上面「③ 發票」原本那組欄位（oe-invoice_no 等）維持不動，當作「發票①」——效期推進／今日待辦／
   月報表都繼續讀那幾欄，不受影響。這裡另開一個子表只記「發票②起」，跟分批出貨（shp*）同一套寫法。
   照片先只給貼連結（不像發票①有上傳按鈕）：每張發票各開一個 Drive 資料夾比較複雜，先簡單處理，
   有需要再加。 ---- */
let INV_LOADED=false, INV_LIST=[];
function invReset(){
  INV_LOADED=false; INV_LIST=[];
  const box=document.getElementById('inv-box'); if(box) box.style.display='none';
  const btn=document.getElementById('inv-toggle'); if(btn) btn.textContent='▸ 其他發票（不只一張時才用）';
  const body=document.getElementById('inv-body'); if(body) body.innerHTML=sklTableRows(6,2);
}
function invToggle(){
  const box=document.getElementById('inv-box');
  const btn=document.getElementById('inv-toggle');
  const open=box.style.display==='none';
  box.style.display=open?'block':'none';
  if(btn) btn.textContent=(open?'▾':'▸')+' 其他發票（不只一張時才用）';
  if(open && !INV_LOADED) loadInvoices();
}
async function loadInvoices(){
  const body=document.getElementById('inv-body');
  body.innerHTML=sklTableRows(6,2);
  try{
    const d=await apiCall({ action:'listInvoices', token:AUTH_TOKEN, quote_no:ORD_EDITING });
    if(!d.ok){ body.innerHTML=`<tr><td colspan="6" class="rec-empty">${d.error||'載入失敗'}</td></tr>`; return; }
    INV_LIST=d.invoices||d.list||[];
    INV_LOADED=true;
    renderInvoicesList();
  }catch(e){ body.innerHTML=`<tr><td colspan="6" class="rec-empty">${e.message||'載入失敗'}</td></tr>`; }
}
function invRowHtml(s, idx){
  return `<tr data-invid="${escHtml(s.id||'')}">
    <td style="text-align:center;font-weight:600">${escHtml(String(s.seq||idx+2))}</td>
    <td><input class="fi" data-f="invoice_no" value="${escHtml(s.invoice_no||'')}" style="min-width:110px"></td>
    <td><input class="fi" type="date" data-f="invoice_date" value="${escHtml(vmLocalYmd(s.invoice_date))}" style="min-width:132px"></td>
    <td><input class="fi" data-f="invoice_last5" maxlength="5" inputmode="numeric" value="${escHtml(s.invoice_last5||'')}" style="min-width:72px"></td>
    <td><input class="fi" data-f="invoice_detail" value="${escHtml(s.invoice_detail||'')}" style="min-width:120px" placeholder="例 果醋禮盒 ×20"></td>
    <td><input class="fi" data-f="photos" value="${escHtml(s.photos||'')}" style="min-width:140px" placeholder="雲端連結（選填）"></td>
    <td style="white-space:nowrap"><button type="button" class="rec-act-btn" onclick="invSaveRow(this)">儲存</button> <button type="button" class="rec-act-btn del" onclick="invDelRow(this)">刪除</button></td>
  </tr>`;
}
function renderInvoicesList(){
  const body=document.getElementById('inv-body');
  if(!INV_LIST.length){ body.innerHTML='<tr><td colspan="6" class="rec-empty">還沒有其他發票，按「＋新增一張」開始</td></tr>'; return; }
  body.innerHTML=INV_LIST.map((s,i)=>invRowHtml(s,i)).join('');
}
function invAddRow(){
  const box=document.getElementById('inv-box');
  if(box.style.display==='none') invToggle();
  const body=document.getElementById('inv-body');
  if(body.querySelector('tr[data-invid=""]')){ toast('先儲存這一張，再新增下一張','err'); return; }
  if(!INV_LIST.length) body.innerHTML='';
  body.insertAdjacentHTML('beforeend', invRowHtml({id:'', seq:INV_LIST.length+2}, INV_LIST.length));
}
async function invSaveRow(btn){
  const tr=btn.closest('tr'); if(!tr) return;
  if(_busy.invSave) return; _busy.invSave=true;
  const id=tr.getAttribute('data-invid');
  const fields={};
  tr.querySelectorAll('input[data-f]').forEach(inp=>{ fields[inp.getAttribute('data-f')]=inp.value; });
  if(!Object.keys(fields).some(k=>String(fields[k]||'').trim())){ toast('這一張還沒填任何內容，先填發票號碼再儲存','err'); _busy.invSave=false; return; }
  if(fields.invoice_last5 && !/^\d{5}$/.test(fields.invoice_last5)){ toast('發票末五碼需為 5 位數字','err'); _busy.invSave=false; return; }
  btn.disabled=true; btn.textContent='…';
  const snap=ORDERS_CACHE;   // 寫入會清空 ORDERS_CACHE，留一份
  try{
    let d;
    if(id){ d=await apiCall({ action:'updateInvoice', token:AUTH_TOKEN, id, fields }); }
    else  { d=await apiCall(Object.assign({ action:'addInvoice', token:AUTH_TOKEN, quote_no:ORD_EDITING, fields }, fields)); }   // 扁平＋fields 都給，相容兩種後端寫法
    if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap;
    if(!d.ok){ toast(d.error||'儲存失敗','err'); return; }
    toast(id?'這張發票已更新':'已新增一張發票','ok');
    await loadInvoices();
  }catch(e){ if(snap&&!ORDERS_CACHE) ORDERS_CACHE=snap; toast(e.message||'儲存失敗','err'); }
  finally{ btn.disabled=false; btn.textContent='儲存'; _busy.invSave=false; }
}
async function invDelRow(btn){
  const tr=btn.closest('tr'); if(!tr) return;
  const id=tr.getAttribute('data-invid');
  if(!id){                                   // 還沒存進後端的新列：直接把這一列移掉就好
    tr.remove();
    if(!document.getElementById('inv-body').children.length) renderInvoicesList();
    return;
  }
  if(!confirm('確定刪除這張發票紀錄？刪除後無法復原。')) return;
  if(_busy.invDel) return; _busy.invDel=true;
  btn.disabled=true; btn.textContent='…';
  try{
    const d=await apiCall({ action:'deleteInvoice', token:AUTH_TOKEN, id });
    if(!d.ok){ toast(d.error||'刪除失敗','err'); return; }
    toast('已刪除','ok');
    await loadInvoices();
  }catch(e){ toast(e.message||'刪除失敗','err'); }
  finally{ btn.disabled=false; btn.textContent='刪除'; _busy.invDel=false; }
}
/* 2026-09-07 Molly 回報「酒肉朋友分了好幾天出貨但行事曆都沒顯示」→ 查證發現：她每次分批出貨
   用的是「產生Lot驗收單」（09_verify_form.js），配送日期只存進驗收單留底；行事曆／今日焦點／
   今日待辦看的分批出貨（上面這整組 shp*／order_shipments）是另一個藏在「編輯進度」裡、標「例外
   時才用」的獨立區塊，她從沒填過，全系統因此一直是 0 筆分批紀錄。
   照設計主軸（輸入一次、全部同步）補上：產生 Lot 驗收單時，順便把這次的配送日期同步寫一筆
   分批出貨，行事曆／今日焦點／今日待辦就會自動看得到，不用她另外去點那個「例外」區塊。
   冪等做法：用 note 裡的 [VF:單號:第幾次出貨] 當標記——同一張單同一次出貨重印／編輯（改了配送
   日期或箱數再按一次「產生」），找得到舊的那筆就用 updateShipment 蓋掉，不會越印越多筆分批。 */
function shpVfTag(no, seq){ return '[VF:'+String(no||'').trim()+':'+String(seq||'1')+']'; }
/* 2026-09-07 Molly：「出貨要顯示 Lot 號」。⚠ `order_shipments` 表沒有 lot 欄位，Lot 是存在驗收單留底裡的，
   所以改成同步時把 Lot 一起寫進 `note`（格式「[VF:單號:第幾次] Lot 3 · 配送 5 箱，PM Vic」），
   顯示時再從 note 解析出來。這樣手動在「分批出貨」那個區塊自己打的備註若寫了 Lot，一樣認得出來。
   ⚠ 留底裡的 lot 有時是字串「Lot 17」、有時是純數字 1／15（Molly 兩種都打過），所以要正規化。 */
function shpLotText(v){
  const s=String(v==null?'':v).trim();
  if(!s) return '';
  // 2026-09-15：「Lot11」（Lot 跟數字之間沒空格）\b 不成立，原本會變成「Lot Lot11」，改成只認開頭 lot
  return /^lot/i.test(s) ? s.replace(/^lot\s*/i,'Lot ').trim() : ('Lot '+s);
}
function shpLotOf(sp){
  const m=String((sp&&sp.note)||'').match(/\bLot\s*([^\s·，,、]+)/i);
  return m ? ('Lot '+m[1]) : '';
}
async function shpSyncFromVerify(d){
  try{
    if(typeof fxOn==='function' && fxOn()) return;   // 2026-12-11 廠務模式：出貨、訂單進度都在廠務記，這裡不再另記一筆
    if(!d || !d.no || !d.shipDate) return;
    const tag=shpVfTag(d.no, d.shipSeq||1);
    // 通常這張單的分批資料早就在讀取快取裡（prefetchCommon／loadShipmentBadges 已經抓過），
    // 找不到才強制打一次，避免快取沒更新時誤判成「沒有舊紀錄」而重複新增。
    let list=shpAllList().filter(s=>String(s.quote_no||'')===String(d.no).trim());
    if(!list.some(s=>String(s.note||'').indexOf(tag)>=0)){
      const fresh=await apiCall({ action:'listShipments', token:AUTH_TOKEN, quote_no:d.no }).catch(()=>null);
      if(fresh && fresh.ok){ const arr=fresh.shipments||fresh.list; if(Array.isArray(arr)) list=arr; }
    }
    let hit=list.find(s=>String(s.note||'').indexOf(tag)>=0);
    /* 2026-09-23 複檢：廠務同步已經先寫了這一趟（note 開頭 [FX:廠務單號:第幾次]）→ 接在那筆後面，不另長一筆
       （原本要看先後：驗收單先印→同步會接管；同步先寫→再印驗收單就變成同一趟兩筆、行事曆重複）。
       對法：驗收單是從「帶入廠務第 N 次出貨」來的就認那一趟；不然找同一天、還沒接過驗收單的那筆。 */
    const isFx=s=>String((s&&s.note)||'').indexOf('[FX:')===0;
    if(!hit){
      const fxRows=list.filter(s=>isFx(s) && String(s.note||'').indexOf(' [VF:')<0);
      if(d.fxShipSeq && d.fxOrderNo) hit=fxRows.find(s=>String(s.note||'').indexOf('[FX:'+d.fxOrderNo+':'+d.fxShipSeq+']')===0)||null;
      if(!hit) hit=fxRows.find(s=>String(s.ship_date_actual||'').slice(0,10)===String(d.shipDate).slice(0,10))||null;
    }
    const lot=shpLotText(d.lot);   // 2026-09-07：Lot 要寫進 note，行事曆才顯示得出來（見 shpLotOf）
    const note=tag+(lot?(' '+lot):'')+(d.boxes?(' · 配送 '+d.boxes+' 箱'):'')+(d.shipper?('，PM '+d.shipper):'');
    const fields={ ship_date_actual:d.shipDate, note };
    if(hit && isFx(hit)){
      // 同步寫的那筆：日期以廠務為主（不改）、FX 段留在最前面（同步靠它認），驗收單那段接在後面
      const cur=String(hit.note||''), p=cur.indexOf(' [VF:');
      await apiCall({ action:'updateShipment', token:AUTH_TOKEN, id:hit.id, fields:{ note:(p>0?cur.slice(0,p):cur)+' '+note } });
    }
    else if(hit) await apiCall({ action:'updateShipment', token:AUTH_TOKEN, id:hit.id, fields });
    else await apiCall(Object.assign({ action:'addShipment', token:AUTH_TOKEN, quote_no:d.no, fields }, fields));
    SHP_ALL=null;   // apiCall 的 rcClear() 只洗 RC_STORE，SHP_ALL 是另存的本地快照，要自己清掉才會重抓
    if(typeof loadShipmentBadges==='function') loadShipmentBadges(true);
  }catch(e){
    toast('⚠ 這批出貨沒能同步到行事曆，請到「訂單追蹤→編輯進度→分批出貨」手動補一列','err');
  }
}
/* 訂單列「分批×N」徽章：試打不帶 quote_no 的 listShipments，後端若回全部就能顯示；不支援就靜默略過 */
async function loadShipmentBadges(force){
  try{
    if(!AUTH_TOKEN) return;
    const d=await readCall({ action:'listShipments', token:AUTH_TOKEN }, force).catch(()=>null);
    if(!d||!d.ok) return;
    const arr=d.shipments||d.list||[];
    if(!Array.isArray(arr)) return;
    SHP_ALL=arr;                                   // 2026-09-03：留一份給行事曆／今日焦點／今日待辦畫每一批
    const m={}; arr.forEach(s=>{ if(s.quote_no) m[s.quote_no]=(m[s.quote_no]||0)+1; });
    SHP_SUM=m;
    renderOrders();
    shpRerenderSide_();
  }catch(_){}
}
/* 分批資料／驗收單進度是背景補進來的；人正停在月曆或今日待辦時要順手重畫，不然要換頁才看得到 */
function shpRerenderSide_(){
  try{
    if(typeof currentPage==='undefined') return;
    if(currentPage==='cal' && typeof renderCalendar==='function'){
      /* 2026-09-11 複檢：某支寫入 API 的 rcClear() 會把 CAL_ITEMS 清成 []，這時直接重畫月曆
         備忘／重複行程會整批消失。空的就先（走讀取快取）把備忘抓回來再畫；不呼叫 loadCalendar
         是因為它會再叫 loadOrders → 又回到這裡，會繞圈。 */
      if((!CAL_ITEMS || !CAL_ITEMS.length) && AUTH_TOKEN && typeof readCall==='function'){
        readCall({ action:'listCalendarItems', token:AUTH_TOKEN })
          .then(d=>{ if(d && d.ok) CAL_ITEMS=d.items||[]; renderCalendar(); })
          .catch(()=>renderCalendar());
      } else renderCalendar();
    }
    if(currentPage==='today' && typeof renderToday==='function') renderToday();
  }catch(_){}
}
/* 2026-09-11 複檢：今日待辦是登入後的預設頁，ORDERS_CACHE／ORDER_VSUM 都沒載 → 分批出貨的
   「已出 N/M」「尚餘 N 待出貨」在那一頁長不出來。prefetchCommon 抓完後這兩份都在讀取快取裡
   （0 次額外 API），順手建起來再重畫一次。 */
async function shpEnsureSideData_(){
  try{
    if(!AUTH_TOKEN) return;
    // ⚠ 只在讀取快取都在手上時才建（不准為了這個多打後端：今日待辦「只打一趟 getTodayDigest」是鐵則）
    const need=ordPayloads().concat([{action:'listVerifyForms', token:AUTH_TOKEN, filters:{}},{action:'getVerifications', token:AUTH_TOKEN, filters:{}}]);
    if(!need.every(p=>{ const h=rcPeek(p); return h && h.data; })) return;
    const jobs=[];
    if(!ORDERS_CACHE && typeof loadOrders==='function') jobs.push(loadOrders().catch(()=>{}));
    if((typeof ORDER_VSUM==='undefined' || !ORDER_VSUM) && typeof loadOrderVerifyBadges==='function') jobs.push(loadOrderVerifyBadges());
    if(jobs.length){ await Promise.all(jobs); shpRerenderSide_(); }
  }catch(_){}
}

/* ---- 複製舊單（新單號，避免沿用舊號重複建單）---- */
async function copyOrder(no, src){
  try{
    if(src==='custom'){
      await loadCustomQuoteByNo(no, true);
      return;
    }
    const d=await readCall({ action:'getQuoteById', token:AUTH_TOKEN, quoteNo:no });
    if(!d.ok){ toast(d.error||'讀取失敗','err'); return; }
    loadQuoteIntoForm(d.quote);
    editingQuoteNo=null;                       // 關鍵：複製＝新單，不沿用舊單號
    const today=fmtD(new Date());
    document.getElementById('f-dt').value=today;
    // 找出今天已用過的最大流水號 +1，避免複製出來的單號與現有單撞號
    // （改用讀取快取：正常情況 0 秒，不用每次複製都多等一趟後端）
    let nextSer=1;
    try{
      const base=today.replace(/-/g,'');
      const lst=await readCall(withLimit({ action:'getQuotes', token:AUTH_TOKEN, filters:{} }));
      if(lst.ok && Array.isArray(lst.quotes)){
        lst.quotes.forEach(x=>{ const m=String(x.quoteNo||'').match(new RegExp('^'+base+'-(\\d+)$')); if(m){ const n=parseInt(m[1],10); if(n>=nextSer) nextSer=n+1; } });
      }
    }catch(_){}
    document.getElementById('f-ser').value=nextSer;
    if(typeof onDate==='function') onDate();
    if(typeof upNo==='function') upNo();       // 依今天日期＋新流水號產生單號
    gotoPage('new');
    toast('已複製 '+no+' 為新單，單號：'+document.getElementById('f-no').value+'（存檔前可再調整流水號）','ok');
  }catch(e){ toast(e.message||'複製失敗','err'); }
}

/* ---- 修改紀錄 ---- */
async function openChangeLog(no){
  const box=document.getElementById('cl-body');
  document.getElementById('cl-title').textContent=`修改紀錄 — ${no}`;
  box.innerHTML=sklBlock(5);
  document.getElementById('cl-overlay').style.display='flex';
  try{
    const d=await apiCall({ action:'getChangeLog', token:AUTH_TOKEN, ref_no:no });
    if(!d.ok){ box.innerHTML=`<div class="rec-empty">${d.error||'載入失敗'}</div>`; return; }
    const logs=d.logs||[];
    if(!logs.length){ box.innerHTML='<div class="rec-empty">此單尚無異動紀錄（異動日誌自 2026-07-16 起記錄）</div>'; return; }
    box.innerHTML=logs.map((l,i)=>{
      const p=parseJsonSafe(l.payload_json,{});
      const q=p.quote||p.fields||p;
      const hints=[];
      if(q.clientName||q.client) hints.push('客戶 '+(q.clientName||q.client));
      if(q.grandTotal!=null) hints.push('總計 '+money(q.grandTotal));
      if(q.status) hints.push('狀態 '+stageLabel(q.status));
      if(q.track_note) hints.push('📌 '+String(q.track_note).split('\n')[0]);
      return `<div class="cl-row">
        <div class="cl-head" onclick="const x=document.getElementById('clp-${i}');x.style.display=x.style.display==='none'?'block':'none'">
          <b>${new Date(l.ts).toLocaleString('zh-TW',{hour12:false})}</b>　<span class="cl-act">${escHtml(l.action)}</span>
          <span style="color:#6B6B63;font-size:12px">${hints.map(escHtml).join('　·　')}</span>
          <span style="float:right;color:#A6824A;font-size:11px">展開▾</span>
        </div>
        <pre id="clp-${i}" style="display:none">${escHtml(JSON.stringify(p,null,2))}</pre>
      </div>`;
    }).join('');
  }catch(e){ box.innerHTML=`<div class="rec-empty">${e.message||'載入失敗'}</div>`; }
}
function closeChangeLog(){ document.getElementById('cl-overlay').style.display='none'; }

/* ---- 月報表（對帳視角） ---- */
let RPT_Y=new Date().getFullYear(), RPT_M=new Date().getMonth()+1;
function rptShift(d){ RPT_M+=d; if(RPT_M<1){RPT_M=12;RPT_Y--;} if(RPT_M>12){RPT_M=1;RPT_Y++;} renderReport(); }
/* 尾款金額：s.final_amt 有填就用，沒填就用 grand_total（沒有就退回 o.total）減 deposit_amt 推估，並標示為推估（只顯示，不寫回後端） */
function rptFinalAmt(o){
  const s=o.st||{};
  if(s.final_amt!=null && s.final_amt!==''){ return {amt:parseFloat(s.final_amt)||0, est:false}; }
  const gt=(s.grand_total!=null && s.grand_total!=='') ? (parseFloat(s.grand_total)||0) : (parseFloat(o.total)||0);
  const dep=parseFloat(s.deposit_amt)||0;
  return {amt:gt-dep, est:true};
}
/* 訂單金額：訂單追蹤裡手改過的「訂單總額」(grand_total) 優先，沒填才用報價單的總計。
   複檢 2026-08-13 #3-10：原本列表與月報表成交金額固定讀報價單總計，客戶追加後手改的金額不會反映，
   但同一頁的尾款推估卻是用 grand_total —— 同一張單在同一頁出現兩套基準。 */
function ordGrandTotal(o){
  const s=(o&&o.st)||{};
  if(s.grand_total!=null && String(s.grand_total)!=='') return parseFloat(s.grand_total)||0;
  return parseFloat(o&&o.total)||0;
}
/* 訂金金額：s.deposit_amt 有填就用；沒填但尾款有填 → 用總額－尾款推估；兩欄都空白 → 回 missing（不計入合計，另外標示筆數）。
   複檢 2026-08-13 #1-4：原本月報表的「本月已收訂金／已收尾款」是 parseFloat(...)||0，空白直接當 0，
   但同一頁的「還沒收的尾款」卻會推估 —— 同一筆錢在報表上兩邊都看不到。 */
function rptDepositAmt(o){
  const s=o.st||{};
  if(s.deposit_amt!=null && s.deposit_amt!==''){ return {amt:parseFloat(s.deposit_amt)||0, est:false}; }
  const gt=(s.grand_total!=null && s.grand_total!=='') ? (parseFloat(s.grand_total)||0) : (parseFloat(o.total)||0);
  if(s.final_amt!=null && s.final_amt!==''){ return {amt:Math.max(0, gt-(parseFloat(s.final_amt)||0)), est:true}; }
  return {amt:0, est:true, missing:true};
}
/* 帳齡天數：這筆應收「掛在帳上幾天了」。優先用發票日（開了票才真的算應收），
   沒開票就用實際出貨日；兩個都沒有才退回預計尾款日、再退回報價日。都沒有回 null。 */
function rptAgeDays(o){
  const s=o.st||{};
  const cand=[s.invoice_date, s.ship_date_actual, s.final_date_est, o.quoteDate];
  for(const c of cand){
    const d=String(c==null?'':c).trim();
    if(/^\d{4}-\d{2}-\d{2}/.test(d)){ const n=daysBetween(d.slice(0,10)); if(n!=null) return -n; }
  }
  return null;
}
function rptUnpaidList(){
  if(!ORDERS_CACHE) return [];
  return ORDERS_CACHE.filter(o=>{
    const s=effOrdStatus(o.st);
    return (s==='shipped'||s==='invoiced') && !(o.st&&o.st.final_date) && !ordNoFinalDue(o.st);
  });
}
function rptUnbilledList(){
  if(!ORDERS_CACHE) return [];
  // 已出貨（含尾款先收了）但發票還沒開；結案／取消的不追
  return ORDERS_CACHE.filter(o=>{ const s=effOrdStatus(o.st); return (s==='shipped'||(s==='paid'&&o.st&&o.st.ship_date_actual)) && !(o.st&&o.st.invoice_no); });
}
/* 成交日：訂金日／實際出貨日／尾款收款日中「最早的實際發生日」。
   三個都沒填、但狀態有手動推進（不是報價中/已取消）→ 退回報價日。
   先出貨、隔月才請款的單：沒收過訂金就算在「出貨那個月」；有訂金就算在收訂金那個月。 */
function rptDealDate(o){
  const s=effOrdStatus(o.st);
  if(s==='quoted'||s==='cancelled') return '';
  const st=o.st||{};
  const ds=[st.deposit_date, st.ship_date_actual, st.final_date]
    .map(v=>String(v||'').trim()).filter(v=>/^\d{4}-\d{2}/.test(v)).sort();
  return ds[0]||o.quoteDate||'';
}
function renderReport(){
  const el=document.getElementById('rpt-box'); if(!el||!ORDERS_CACHE) return;
  const mm=`${RPT_Y}-${String(RPT_M).padStart(2,'0')}`;
  const inMonth=ORDERS_CACHE.filter(o=>(o.quoteDate||'').startsWith(mm));
  // 成交＝以「成交日」歸屬月份（訂金→出貨→收款中最早的實際日期），不再看報價日、
  // 也不再被手動狀態卡住：只要有填收款/出貨日期，就算狀態忘了改也會列入
  const dealt=ORDERS_CACHE.filter(o=>rptDealDate(o).startsWith(mm));
  const sum=dealt.reduce((s,o)=>s+ordGrandTotal(o),0);
  /* 2026-09-10 Molly：南坡萬自付的運費（廠務「運費支付方」＝南坡萬付運費）是成本，不進營收；
     報價單本身不動，只在這裡扣出「成交淨額」。資料來自廠務同步（13_factory.js fxShipCost），沒連廠務的單就是 0 */
  const shipCostOf=(o)=>(typeof fxShipCost==='function'?fxShipCost(o.no):0);
  const shipCost=dealt.reduce((s,o)=>s+shipCostOf(o),0);
  const shipCostN=dealt.filter(o=>shipCostOf(o)>0).length;
  const byC={}; dealt.forEach(o=>{ const k=o.client.split('｜')[0]; byC[k]=byC[k]||{n:0,a:0}; byC[k].n++; byC[k].a+=ordGrandTotal(o); });
  const rows=Object.entries(byC).sort((a,b)=>b[1].a-a[1].a);

  // 對帳視角：本月已收訂金／已收尾款（存量以外的月份篩選），未收尾款（存量、不分月）
  const depositedThisMonth=ORDERS_CACHE.filter(o=>effOrdStatus(o.st)!=='cancelled' && (o.st?.deposit_date||'').startsWith(mm));
  const depRows=depositedThisMonth.map(o=>rptDepositAmt(o));
  const depositSum=depRows.reduce((s,r)=>s+r.amt,0);
  const depEst=depRows.filter(r=>r.est&&!r.missing).length, depMiss=depRows.filter(r=>r.missing).length;
  const paidThisMonth=ORDERS_CACHE.filter(o=>effOrdStatus(o.st)!=='cancelled' && (o.st?.final_date||'').startsWith(mm));
  const paidRows=paidThisMonth.map(o=>rptFinalAmt(o));
  const paidSum=paidRows.reduce((s,r)=>s+r.amt,0);
  const paidEst=paidRows.filter(r=>r.est).length;
  const amtHint=(est,miss)=>{
    const p=[]; if(est) p.push('含推估 '+est+' 筆'); if(miss) p.push(miss+' 筆未填金額未計入');
    return p.length?'<div style="font-size:10px;color:#B5541F;margin-top:2px">'+p.join('、')+'</div>':'';
  };
  const unpaidList=rptUnpaidList();
  /* 帳齡（2026-08-11 優化建議 #3）：從「這筆錢開始能收」那天算起——
     有開發票就從發票日，沒開就從實際出貨日；都沒有才退回預計尾款日／報價日。
     排序改成帳齡由大到小＝欠最久的排最前面，才知道要先催誰。 */
  const unpaidRows=unpaidList.map(o=>({o, age:rptAgeDays(o), ...rptFinalAmt(o)}))
    .sort((a,b)=>(b.age==null?-1:b.age)-(a.age==null?-1:a.age));
  const unpaidSum=unpaidRows.reduce((s,r)=>s+r.amt,0);
  const ageBuckets=[
    {k:'≤30 天',   hit:n=>n!=null&&n<=30,            col:'#5A5850'},
    {k:'31–60 天', hit:n=>n!=null&&n>30&&n<=60,      col:'#B5541F'},
    {k:'61–90 天', hit:n=>n!=null&&n>60&&n<=90,      col:'#B03A2E'},
    {k:'超過 90 天',hit:n=>n!=null&&n>90,            col:'#B03A2E'},
    {k:'無日期',    hit:n=>n==null,                   col:'#A8A69C'}
  ].map(b=>{ const rs=unpaidRows.filter(r=>b.hit(r.age)); return {...b, n:rs.length, a:rs.reduce((s,r)=>s+r.amt,0)}; })
   .filter(b=>b.n>0);
  const unbilledList=rptUnbilledList().slice().sort((a,b)=>(a.st?.ship_date_actual||'').localeCompare(b.st?.ship_date_actual||''));

  el.innerHTML=`
    <div class="rpt-head">月報表　<span class="qf-chip act" onclick="rptShift(-1)">◀ 上月</span> <b>${RPT_Y} 年 ${RPT_M} 月</b> <span class="qf-chip act" onclick="rptShift(1)">下月 ▶</span>
      <button class="rec-act-btn" style="float:right" onclick="exportReport()">匯出 CSV</button></div>
    <div class="rpt-stats">
      <div class="rpt-stat"><div class="k">成交筆數</div><div class="v">${dealt.length} 筆</div></div>
      <div class="rpt-stat"><div class="k">成交金額</div><div class="v" style="color:#A6824A">${money(sum)}</div></div>
      ${shipCost>0?`<div class="rpt-stat"><div class="k">本月公司付運費（成本）</div><div class="v" style="color:#B5541F">−${money(shipCost)}</div><div style="font-size:10px;color:#A8A69C;margin-top:2px">${shipCostN} 筆，來自廠務「南坡萬付運費」</div></div>
      <div class="rpt-stat"><div class="k">成交淨額</div><div class="v" style="color:#A6824A">${money(sum-shipCost)}</div></div>`:''}
      <div class="rpt-stat"><div class="k">本月報價</div><div class="v">${inMonth.length} 筆</div></div>
      <div class="rpt-stat"><div class="k">本月已收訂金</div><div class="v" style="color:#2E7D4F">${money(depositSum)}</div>${amtHint(depEst,depMiss)}</div>
      <div class="rpt-stat"><div class="k">本月已收尾款</div><div class="v" style="color:#2E7D4F">${money(paidSum)}</div>${amtHint(paidEst,0)}</div>
      <div class="rpt-stat"><div class="k">還沒收的尾款（累計）</div><div class="v" style="color:#B03A2E">${money(unpaidSum)}</div></div>
    </div>
    ${rows.length?`<div class="tbl-scroll"><table class="rec-table mcard" style="margin-top:10px"><thead><tr><th>客戶</th><th style="text-align:center">筆數</th><th style="text-align:right">金額</th></tr></thead><tbody>
      ${rows.map(([k,v])=>`<tr><td class="mc-main">${escHtml(k)}</td><td data-l="筆數" style="text-align:center">${v.n}</td><td data-l="金額" style="text-align:right">${money(v.a)}</td></tr>`).join('')}
    </tbody></table></div>`:'<div class="rec-empty">本月尚無成交（有填訂金日／出貨日／收款日其中一個，就會列入該月）</div>'}
    <div style="font-size:11px;color:#A8A69C;margin-top:8px">※ 成交以「最早的實際往來日」歸屬月份：有收訂金→算收訂金那個月；先出貨後請款→算出貨那個月；直接付全款→算收款那個月。「本月報價」則照報價日計算。</div>

    <div class="rpt-head" style="margin-top:22px">還沒收的尾款　<span style="font-size:11px;color:#A8A69C;font-weight:400">已出貨或已開發票、但還沒收尾款的單（不分月份，欠最久的排最前面，點列可開編輯進度）</span></div>
    ${ageBuckets.length?`<div class="rpt-age">${ageBuckets.map(b=>
      `<div class="rpt-age-box"><div class="k">帳齡 ${b.k}</div><div class="v" style="color:${b.col}">${money(b.a)}</div><div class="n">${b.n} 筆</div></div>`).join('')}</div>`:''}
    ${unpaidRows.length?`<div class="tbl-scroll"><table class="rec-table mcard" style="margin-top:8px"><thead><tr><th>單號</th><th>客戶</th><th style="text-align:right">尾款金額</th><th style="text-align:center">預計尾款日</th><th style="text-align:center">發票</th><th style="text-align:center">帳齡</th></tr></thead><tbody>
      ${unpaidRows.map(r=>{
        const o=r.o, s=o.st||{};
        const fde=s.final_date_est;
        let fdeTxt='—';
        if(fde){ const d=daysBetween(fde); fdeTxt=(d!=null&&d<0)?`<span style="color:#B03A2E;font-weight:600">${escHtml(fde.slice(5))}（逾期${-d}天）</span>`:escHtml(fde.slice(5)); }
        return `<tr style="cursor:pointer" onclick="openOrdEdit(decodeURIComponent('${encodeURIComponent(o.no)}'))">
          <td class="mc-main"><b>${escHtml(o.no)}</b></td>
          <td data-l="客戶">${escHtml(o.client.split('｜')[0])}</td>
          <td data-l="尾款金額" style="text-align:right">${money(r.amt)}${r.est?'<span style="color:#B5541F;font-size:10.5px;margin-left:4px">推估</span>':''}</td>
          <td data-l="預計尾款日" style="text-align:center">${fdeTxt}</td>
          <td data-l="發票" style="text-align:center">${s.invoice_no?'✓':'未開'}</td>
          <td data-l="帳齡" style="text-align:center">${r.age==null?'—':`<span class="ob ${r.age>90?'red':(r.age>60?'red':(r.age>30?'warn':'info'))}">${r.age} 天</span>`}</td>
        </tr>`;
      }).join('')}
    </tbody><tfoot><tr><td colspan="2" style="text-align:right;font-weight:700">合計</td><td style="text-align:right;font-weight:700">${money(unpaidSum)}</td><td colspan="3"></td></tr></tfoot></table></div>`
      :'<div class="rec-empty">目前沒有還沒收的尾款 🎉</div>'}

    <div class="rpt-head" style="margin-top:22px">已出貨未開發票　<span style="font-size:11px;color:#A8A69C;font-weight:400">出貨超過 7 天標橘提醒</span></div>
    ${unbilledList.length?`<div class="tbl-scroll"><table class="rec-table mcard" style="margin-top:8px"><thead><tr><th>單號</th><th>客戶</th><th style="text-align:center">實際出貨日</th><th style="text-align:center">出貨後天數</th></tr></thead><tbody>
      ${unbilledList.map(o=>{
        const sd=o.st?.ship_date_actual;
        const d=sd?daysBetween(sd):null;
        const days=d==null?null:-d;
        return `<tr style="cursor:pointer" onclick="openOrdEdit(decodeURIComponent('${encodeURIComponent(o.no)}'))">
          <td class="mc-main"><b>${escHtml(o.no)}</b></td>
          <td data-l="客戶">${escHtml(o.client.split('｜')[0])}</td>
          <td data-l="實際出貨日" style="text-align:center">${sd?escHtml(sd.slice(5)):'—'}</td>
          <td data-l="出貨天數" style="text-align:center">${days==null?'—':`<span class="ob ${days>7?'warn':''}">${days} 天</span>`}</td>
        </tr>`;
      }).join('')}
    </tbody></table></div>`:'<div class="rec-empty">目前沒有已出貨未開發票的單 🎉</div>'}

    <div style="margin-top:16px"><span class="qf-chip act" onclick="gotoPage('consign')">寄售月結請款 → 前往寄售管理</span></div>`;
}
function exportReport(){
  if(!ORDERS_CACHE) return;
  const mm=`${RPT_Y}-${String(RPT_M).padStart(2,'0')}`;
  // 匯出範圍＝報價日或成交日落在本月的單（跟畫面上的成交統計對得起來）
  const rows=ORDERS_CACHE.filter(o=>(o.quoteDate||'').startsWith(mm) || rptDealDate(o).startsWith(mm));
  const head=['單號','類型','客戶','客戶批號','報價日','成交日','總計','狀態','訂金','訂金日','預計出貨','實際出貨','發票號碼','發票開立日','發票後五碼','尾款','預計尾款日','尾款收款日','備註'];
  const csv=[head.join(',')].concat(rows.map(o=>{
    const s=o.st||{};
    const esc=v=>'"'+String(v==null?'':v).replace(/"/g,'""').replace(/\n/g,' ')+'"';
    /* 2026-09-01 複檢：畫面用 ordGrandTotal（訂單追蹤可手改的成交金額），匯出卻用報價單原始金額，
       客戶追加酒款後兩邊對不起來。改成跟畫面同一個來源。 */
    return [o.no,o.type,o.client,ordCustLot(o),o.quoteDate,rptDealDate(o),Math.round(ordGrandTotal(o)),stageLabel(effOrdStatus(s)),s.deposit_amt||'',s.deposit_date||'',s.ship_date_est||'',s.ship_date_actual||'',s.invoice_no||'',s.invoice_date||'',s.invoice_last5||'',s.final_amt||'',s.final_date_est||'',s.final_date||'',s.track_note||''].map(esc).join(',');
  })).join('\r\n');
  const blob=new Blob(['﻿'+csv],{type:'text/csv'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download=`訂單報表_${mm}.csv`; document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}

/* ⚠ 純報價單 ↔ 正式單 切換時的「行事曆出貨提醒」處理（只有這一份，saveQuote 存檔後呼叫）
   2026-10-07 Molly：「福寶寶報價單轉純報價後行事曆沒有移除 10/31 的出貨紀錄」。
   查證 20260909-03：報價單主表已經是「純報價」，但訂單追蹤進度列還留著 ship_date_est=2026-10-31，
   Google 日曆「南坡萬」上那顆 🚚 事件（qs_key:ship:20260909-03）就是後端照這一欄推的。
   前端原本在存純報價時整個「跳過 syncCalendarNow」，連修正的機會都沒有，事件就一直掛在 10/31。
   規則（只動出貨日，總額／訂金／發票／備註一概不碰）：
   - 存成純報價 → 清掉進度列的「預計出貨日」，再補一次 syncCalendarNow，Google 日曆那顆會被收走。
     進度列有「實際出貨日」＝這張單真的出過貨，不清掉、改成明確提醒（純報價＋已出貨是矛盾狀態）。
   - 從純報價改回正式單 → 把報價單上的「預計出貨日」寫回進度列，行事曆提醒跟著回來（不是只能靠手填）。
   - 從沒建過訂單追蹤進度列 → 行事曆本來就沒有這張單，什麼都不做。
   出貨日不會憑空消失：報價單上的「預計出貨日」欄位完全沒被動到。 */
async function qoShipCalendarOnSave(quoteNo, quote, qOnly, wasQo){
  if(typeof fxOn==='function' && fxOn()) return;   // 廠務模式不動報價系統的訂單追蹤／行事曆
  const no=String(quoteNo||'').trim();
  if(!no || !AUTH_TOKEN || typeof readCall!=='function') return;
  if(typeof isOwner==='function' && !isOwner()) return;   // updateOrderStatus 是 owner-only，一般使用者不要跳一堆錯誤提示
  if(!qOnly && !wasQo) return;                            // 一直都是正式單 → 維持原本行為，不插手
  try{
    const d=await readCall({ action:'getOrderStatusList', token:AUTH_TOKEN }, true);
    const st=((d&&d.orders)||[]).find(o=>String(o.quote_no)===no);
    if(!st) return;
    const ymd=v=>(typeof vmLocalYmd==='function')?(vmLocalYmd(v)||''):String(v||'').trim();
    const est=ymd(st.ship_date_est), act=ymd(st.ship_date_actual);
    if(qOnly){
      if(act){ toast('⚠ 已存成純報價，但訂單追蹤裡有「實際出貨日」'+act+'（這張單真的出過貨）→ 行事曆上的出貨紀錄保留沒動，請確認是不是不該勾純報價','err'); return; }
      if(!est) return;                                    // 進度列沒有出貨日 → 行事曆上本來就沒有
      const r=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:no, fields:{ ship_date_est:'' } });
      if(r&&r.ok){
        toast('已改為純報價：行事曆上 '+est+' 的出貨提醒已移除（報價單的預計出貨日還在，改回正式單就會回來）','ok');
        apiCall({ action:'syncCalendarNow', token:AUTH_TOKEN }).catch(()=>{});   // Google 日曆上那顆也要收走
      }
      /* 失敗時一定要講「怎麼自己救」：這張單已經是純報價，在「訂單追蹤」清單裡看不到，
         不能只叫她去訂單追蹤——得先取消純報價勾選才找得到那一列。 */
      else toast('⚠ 已存成純報價，但行事曆上 '+est+' 的出貨提醒沒移除掉（'+((r&&r.error)||'後台沒有回應')+'）→ 請先取消「純報價」勾選存檔，到「訂單追蹤」把預計出貨日清掉，再勾回純報價','err');
      return;
    }
    /* 純報價 → 正式單：把報價單上的預計出貨日補回進度列（進度列已經有出貨日就不覆蓋） */
    const want=ymd(quote&&quote.expectedShipDate);
    if(!want || est || act) return;
    const r2=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:no, fields:{ ship_date_est:want } });
    if(r2&&r2.ok){
      toast('已改回正式單：行事曆上 '+want+' 的出貨提醒已恢復','ok');
      apiCall({ action:'syncCalendarNow', token:AUTH_TOKEN }).catch(()=>{});
    }
    else toast('⚠ 已改回正式單，但行事曆的出貨提醒（'+want+'）沒補回去（'+((r2&&r2.error)||'後台沒有回應')+'）→ 請到「訂單追蹤」把預計出貨日填上','err');
  }catch(e){
    toast('⚠ 報價單已存，但行事曆的出貨提醒沒處理到，請到「訂單追蹤」確認這張單的預計出貨日','err');
  }
}

/* 寫入類動作清掉讀取快取時，訂單頁的衍生資料也一併歸零，
   免得下一次進來先畫出「存檔前」的舊列表。 */
onCacheClear(function(){ ORDERS_CACHE=null; ORDER_VSUM=null; SHP_SUM=null; });
