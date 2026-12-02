/* ===================================================================
   2026-12-02 Molly：報價單填寫頁優化
   ① 右側小結（寬螢幕才出現，跟著捲動）：客戶・類型・品項數・金額・訂金尾款，加快速跳到各區
   ② 付款條件記住同客戶上一張：選客戶／選公司／打完客戶名稱時，帶入這位客戶最近一張報價單的
      付款方式與設定（訂金％、天數、尾款時間、備註…），金額照這張單重算。
      不動的情況：編輯既有單、複製舊單、這張單的付款條件已經自己動過。
      找不到上一張 → 維持原本的「客戶主檔付款習慣」帶入。
   =================================================================== */

/* ---------- ② 付款條件記住同客戶上一張 ---------- */
let QF_PAY_TOUCHED=false;      // 使用者這張單有沒有自己動過付款條件
let QF_PAY_FROM=null;          // 目前付款條件是沿用哪一張（單號），給小結顯示
let QF_PAY_SEQ=0;
function qfCusKey(s){ return String(s||'').toLowerCase().replace(/[\s　]+/g,''); }
function qfPayBlocked(){
  if(typeof editingQuoteNo!=='undefined' && editingQuoteNo) return true;                       // 編輯既有單
  if(typeof LOADED_PAY_DETAIL!=='undefined' && LOADED_PAY_DETAIL!=null) return true;           // 載入／複製的單沿用自己的條款
  return QF_PAY_TOUCHED;
}
async function qfApplyLastPay(client){
  const name=String(client||'').trim(); if(!name || qfPayBlocked()) return false;
  const seq=++QF_PAY_SEQ;
  try{
    const d=await readCall({ action:'getQuotes', token:AUTH_TOKEN, filters:{} });
    const k=qfCusKey(name);
    const list=((d&&d.quotes)||[]).filter(q=>q.status!=='已刪除' && (qfCusKey(q.clientName)===k || (q.invoiceTitle && qfCusKey(q.invoiceTitle)===k)))
      .sort((a,b)=>String(b.quoteNo||'').localeCompare(String(a.quoteNo||'')));
    for(const q of list.slice(0,5)){
      if(seq!==QF_PAY_SEQ || qfPayBlocked()) return false;
      const full=await readCall({ action:'getQuoteById', token:AUTH_TOKEN, quoteNo:q.quoteNo }).catch(()=>null);
      const fq=full&&full.quote; if(!fq) continue;
      const detail=String(fq.paymentDetail||'');
      let pt=parseInt(fq.paymentType); if(isNaN(pt)||pt<0||pt>4) continue;
      if(pt!==4 && !detail.trim()) continue;          // 沒存到條款文字的舊單跳過，往前找
      if(seq!==QF_PAY_SEQ || qfPayBlocked()) return false;
      if(pt===2) pt=0;                                 // 「隔月指定日」已併進比例訂金＋尾款
      setPay(pt);
      if(pt===3){ const e=document.getElementById('p3-txt'); if(e){ e.value=(typeof payHtmlToPlain==='function')?payHtmlToPlain(detail):detail; try{ PAY_TXT_AUTOFILL=e.value; }catch(_){} } }
      else if(pt!==4){ try{ restorePayFieldsFromText(detail); }catch(_){} }
      if(typeof calc==='function') calc();
      QF_PAY_FROM=fq.quoteNo;
      toast('付款條件已沿用「'+name+'」上一張（'+fq.quoteNo+'）的設定','ok');
      qsSideRender();
      return true;
    }
  }catch(_){}
  return false;
}
(function qfPayHooks(){
  const init=()=>{
    const card=document.getElementById('pp0')?.closest('.card');
    if(card){
      const mark=e=>{ if(e.isTrusted){ QF_PAY_TOUCHED=true; QF_PAY_FROM=null; } };
      card.addEventListener('input', mark); card.addEventListener('change', mark);
      card.querySelectorAll('.ptab').forEach(b=>b.addEventListener('click', mark));
    }
    const cli=document.getElementById('f-cli');
    if(cli) cli.addEventListener('change', e=>{ if(e.isTrusted) qfApplyLastPay(cli.value); });
  };
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', init); else init();
  if(typeof onHook==='function') onHook('afterReset', ()=>{ QF_PAY_TOUCHED=false; QF_PAY_FROM=null; QF_PAY_SEQ++; qsSideRender(); });
  // 選既有客戶／選公司 → 先跑原本的（含主檔付款習慣），再試著套上一張
  if(typeof pickQuoteCustomer==='function'){
    const _pick=pickQuoteCustomer;
    pickQuoteCustomer=function(){ const r=_pick.apply(this, arguments); const v=document.getElementById('f-cli')?.value; if(v) qfApplyLastPay(v); return r; };
  }
  if(typeof onSelectCompany==='function'){
    const _sel=onSelectCompany;
    onSelectCompany=function(){ const r=_sel.apply(this, arguments); setTimeout(()=>{ const v=document.getElementById('f-cli')?.value; if(v) qfApplyLastPay(v); }, 50); return r; };
  }
})();

/* ---------- ① 右側小結 ---------- */
function qsTxt(id){ const e=document.getElementById(id); return e?String(e.textContent||'').trim():''; }
function qsVis(id){ const e=document.getElementById(id); return !!(e && e.offsetParent!==null && getComputedStyle(e).display!=='none'); }
function qsGo(sel){ const e=document.querySelector(sel); if(e) e.scrollIntoView({behavior:'smooth', block:'start'}); }
let QS_RAF=0;
function qsSideRender(){
  if(QS_RAF) return;
  QS_RAF=requestAnimationFrame(()=>{ QS_RAF=0; qsSideDraw(); });
}
function qsSideDraw(){
  const box=document.getElementById('qs-side'); if(!box) return;
  const cli=(document.getElementById('f-cli')?.value||'').trim();
  const type=(document.querySelector('#page-new .tc.on .tc-name')?.textContent||'').trim();
  const lot=(document.getElementById('f-tag-lot')?.value||'').trim();
  // 品項：瓶裝品項列（div#r-N）有填品名的才算
  let nItems=0;
  document.querySelectorAll('#page-new div[id^="r-"]').forEach(r=>{
    if(r.offsetParent===null) return;
    const nm=r.querySelector('input,textarea'); if(nm && String(nm.value||'').trim()) nItems++;
  });
  const rows=[];
  const row=(l,v,cls)=>rows.push(`<div class="qs-r${cls?' '+cls:''}"><span>${l}</span><b>${v}</b></div>`);
  row(qsTxt('lb-sub')||'合計', qsTxt('t-sub')||'$0');
  if(qsVis('tr-tax')) row(qsTxt('lb-tax')||'營業稅', qsTxt('t-tax'));
  if(qsTxt('t-ext') && qsTxt('t-ext')!=='$0') row('額外費用', qsTxt('t-ext'));
  row('總計', qsTxt('t-tot')||'$0', 'qs-tot');
  const pt=(typeof payTab!=='undefined')?payTab:0;
  const payName=['比例訂金＋尾款','到貨驗收後付款','隔月指定日付款','自訂','不顯示'][pt]||'';
  let pay=`<div class="qs-pay-h">付款條件<span>${escHtml(payName)}</span></div>`;
  if(pt===0) pay+=`<div class="qs-r"><span>訂金</span><b>${qsTxt('dep-amt')||'$0'}</b></div><div class="qs-r"><span>尾款</span><b>${qsTxt('dep-bal')||'$0'}</b></div>`;
  if(QF_PAY_FROM) pay+=`<div class="qs-note">沿用上一張 ${escHtml(QF_PAY_FROM)} 的設定</div>`;
  const ed=(typeof editingQuoteNo!=='undefined' && editingQuoteNo)?`<span class="qs-tag">編輯中 ${escHtml(editingQuoteNo)}</span>`:'<span class="qs-tag new">新單</span>';
  box.innerHTML=`
    <div class="qs-card">
      <div class="qs-h">${ed}${lot?`<span class="qs-lot">${escHtml(lot)}</span>`:''}</div>
      <div class="qs-cli">${cli?escHtml(cli):'<span class="qs-empty">尚未填客戶</span>'}</div>
      <div class="qs-sub">${escHtml(type)}${nItems?`・${nItems} 項品項`:''}</div>
      <div class="qs-sec">${rows.join('')}</div>
      <div class="qs-sec">${pay}</div>
      <div class="qs-btns">
        <button class="btn btn-dk" onclick="openPreview()"><i class="ti ti-eye"></i>預覽</button>
        <button class="btn btn-gold" onclick="saveQuote()"><i class="ti ti-device-floppy"></i>儲存</button>
      </div>
    </div>
    <div class="qs-nav">
      <a onclick="qsGo('#page-new .tsw')">類型</a><a onclick="qsGo('#f-cli')">客戶</a><a onclick="qsGo('#f-no')">報價單資訊</a>
      <a onclick="qsGo('#page-new .card:has(.col-toggle-bar), #banquet-items-card')">品項</a><a onclick="qsGo('#t-tot')">金額</a><a onclick="qsGo('#pp0')">付款</a><a onclick="qsGo('#f-note')">備註</a>
    </div>`;
}
(function qsInit(){
  const init=()=>{
    const pg=document.getElementById('page-new'); if(!pg || document.getElementById('qs-side')) return;
    const side=document.createElement('aside'); side.id='qs-side'; pg.appendChild(side);
    pg.addEventListener('input', qsSideRender); pg.addEventListener('change', qsSideRender); pg.addEventListener('click', ()=>setTimeout(qsSideRender,0));
    const mo=new MutationObserver(qsSideRender);
    ['t-tot','t-sub','t-tax','dep-amt','dep-bal','pl-no'].forEach(id=>{ const e=document.getElementById(id); if(e) mo.observe(e,{childList:true,characterData:true,subtree:true}); });
    qsSideDraw();
  };
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', init); else init();
  if(typeof onHook==='function'){ onHook('afterReset', qsSideRender); onHook('afterGotoPage', p=>{ if(p==='new') qsSideRender(); }); }
})();
