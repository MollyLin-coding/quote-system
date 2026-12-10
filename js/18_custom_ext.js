/* ===================================================================
   2026-12-08 Molly：自訂報價單補齊標準單的功能
   ① 純報價（勾了就不進訂單追蹤／月報表）
   ② 預計出貨日（可選擇要不要印在報價單上；正式單會同步到訂單追蹤的出貨提醒）
   ③ 額外費用列（檢驗費、條碼費、運費折抵…；一併計稅，正數併入訂金、負數從尾款扣）
   ④ 付款條件（比例訂金＋尾款／不顯示／自訂文字），條款文字寫法與標準單相同，
      訂單追蹤的 ordPayFromQuote 讀得出訂金／尾款金額
   ⑤ 訂單追蹤進度（新單可順便填訂金日期／客戶批號／備註）
   ⑥ 這張是改版：存檔後取代舊單（老闆帳號；沿用標準單的 rqRun／replaceQuote）
   資料都放在自訂單既有的 client_json 欄位裡（quote_only／ship_est／ship_show／ext／pay／pay_detail），
   試算表不用加欄位；totals_json 另外記 wine（品項小計）與 ext（額外費用合計）。
   =================================================================== */
let CX_WAS_QO=false;      // 載入的單原本是不是純報價（存檔後判斷是轉入還是轉出）
let CX_EDITING=null;      // 目前載入編輯的自訂單號（null＝新單／複製出來的新單）
let CX_WINE=0;            // 品項小計（不含額外費用）——calcCustom 每次重算時寫入
let CX_PAY_TOUCHED=false;

const cxEl=id=>document.getElementById(id);
const cxVal=id=>{ const e=cxEl(id); return e?String(e.value==null?'':e.value).trim():''; };
const cxMoney=n=>{ const v=Math.round(n); return (v<0?'-$':'$')+Math.abs(v).toLocaleString(); };
const cxEsc=s=>(typeof escHtml==='function')?escHtml(String(s==null?'':s)):String(s==null?'':s);

/* ---------- ③ 額外費用 ---------- */
function addCxExt(prefill){
  prefill=prefill||{};
  const box=cxEl('c-ext-rows'); if(!box) return;
  const div=document.createElement('div');
  div.className='cx-ext-row';
  div.style.cssText='display:grid;grid-template-columns:2fr 140px 26px;gap:8px;margin-bottom:8px;align-items:center';
  div.innerHTML=`<input class="fi" data-f="n" placeholder="費用名稱（例：SGS 檢驗費、運費折抵）" value="${escAttr(prefill.n||'')}" oninput="calcCustom();FORM_DIRTY=true">
    <input class="fi" data-f="a" type="number" placeholder="金額（折抵填負數）" value="${prefill.a!=null&&prefill.a!==''?prefill.a:''}" style="text-align:right" oninput="calcCustom();FORM_DIRTY=true">
    <button class="del" onclick="this.parentNode.remove();calcCustom();FORM_DIRTY=true">✕</button>`;
  box.appendChild(div);
  calcCustom();
}
/* 目前填好的額外費用 [{n,a}]（名稱空白或金額 0 的忽略） */
function cxExtList(){
  const out=[];
  document.querySelectorAll('#c-ext-rows .cx-ext-row').forEach(r=>{
    const n=(r.querySelector('[data-f="n"]').value||'').trim();
    const a=parseFloat(r.querySelector('[data-f="a"]').value)||0;
    if(n && a!==0) out.push({n, a});
  });
  return out;
}

/* ---------- ④ 付款條件 ---------- */
function cxPayMode(){ return cxVal('cx-pay-mode')||'ratio'; }
function cxPayModeSync(){
  const m=cxPayMode();
  const set=(id,on)=>{ const e=cxEl(id); if(e) e.style.display=on?'':'none'; };
  set('cx-pay-ratio', m==='ratio'); set('cx-pay-text', m==='text');
  cxPayCalc();
}
function cxPayTouch(){ CX_PAY_TOUCHED=true; FORM_DIRTY=true; cxPayCalc(); }
/* 訂金／尾款金額：跟標準單 payBreakdown 同一套——訂金比例只算品項金額，正數額外費用 100% 併入訂金，
   負數額外費用從尾款扣，營業稅按比例分攤，訂金＋尾款＝總計。 */
function cxPayBreakdown(){
  const raw=parseFloat(cxEl('cx-pct')?.value);
  const pctNum=Math.min(100,Math.max(0,isNaN(raw)?50:raw));
  const wine=CX_WINE||0;
  const ext=cxExtList();
  const pos=ext.filter(e=>e.a>0), neg=ext.filter(e=>e.a<0);
  const posTotal=pos.reduce((s,e)=>s+e.a,0);
  const extSum=ext.reduce((s,e)=>s+e.a,0);
  const base=wine+extSum;
  const grand=Math.round(parseMoney((cxEl('c-t-tot')||{}).textContent||'0'));
  const depBase=wine*pctNum/100+posTotal;
  let dep=0, bal=0;
  if(base!==0){ dep=Math.round(grand*(depBase/base)); bal=grand-dep; }
  const clamped=(bal<0);
  if(clamped){ dep=grand; bal=0; }
  const scale=n=>base!==0?Math.round(grand*(n/base)):0;
  const cleanName=n=>(typeof cleanFeeName==='function')?cleanFeeName(n):n;
  const posShown=pos.map(e=>({n:cleanName(e.n), a:scale(e.a)}));
  const negShown=neg.map(e=>({n:cleanName(e.n), a:scale(Math.abs(e.a))}));
  const depWineShown=dep-posShown.reduce((s,e)=>s+e.a,0);
  return { pctNum, dep, bal, grand, clamped, posShown, negShown, depWineShown };
}
function cxPayCalc(){
  const m=cxPayMode();
  const d=cxEl('cx-dep-amt'), b=cxEl('cx-bal-amt');
  if(m!=='ratio'){ if(d) d.textContent='—'; if(b) b.textContent='—'; return; }
  const p=cxPayBreakdown();
  if(d) d.textContent=cxMoney(p.dep);
  if(b) b.textContent=cxMoney(p.bal);
}
/* 條款文字（寫法與標準單 Tab0 一致，訂單追蹤認得「支付訂金…元整」「支付尾款…元整」「支付全額款項…元整」） */
function cxPayText(){
  const m=cxPayMode();
  if(m==='hide') return '';
  if(m==='text'){
    const t=cxVal('cx-pay-txt'); if(!t) return '';
    return cxEsc(t).replace(/\n/g,'<br>');
  }
  const b=cxPayBreakdown();
  const money=cxMoney;
  const d1=cxVal('cx-d1')||'15', vd=cxVal('cx-vd')||'3', fd=cxVal('cx-fd')||'7';
  const when=` ${fd} 日內`;
  const note=cxEsc(cxVal('cx-pnote'));
  const pct=Math.round(b.pctNum*100)/100;
  const feeList=arr=>arr.map(e=>`${cxEsc(e.n)} ${money(e.a)}`).join('、');
  const fees=b.posShown.length?`內含${feeList(b.posShown)}，及`:'';
  if(b.grand<=0) return '';
  if(b.clamped){
    const ded=b.negShown.length?feeList(b.negShown):'折抵項目';
    let t=`訂金支付：甲方於乙方製造前 ${d1} 日內，支付訂金總計新台幣 ${money(b.dep)} 元整（${fees}酒水款項 ${money(b.depWineShown)} 元整），作為乙方啟動生產之依據。`;
    t+=`<br>驗收與尾款：乙方完成商品製作並全數交付後，甲方應於到貨後 ${vd} 日內完成驗收。驗收無誤後無須另付尾款（酒水總價剩餘款項已由${ded}全數抵銷）。`;
    if(note) t+=`<br>付款條件備註：${note}`;
    return t;
  }
  if(b.dep===0){   // 不收訂金＝全額型
    let t=`驗收與付款：乙方完成商品製作並全數交付後，甲方應於到貨後 ${vd} 日內完成驗收。驗收無誤後，甲方應於${when}支付全額款項新台幣 ${money(b.bal)} 元整`;
    if(b.negShown.length) t+=`（已減去${feeList(b.negShown)}）`;
    t+='。';
    if(note) t+=`<br>付款條件備註：${note}`;
    return t;
  }
  let t=`訂金支付：甲方於乙方製造前 ${d1} 日內，支付訂金總計新台幣 ${money(b.dep)} 元整（${fees}酒水總價 ${pct}% 之訂金 ${money(b.depWineShown)} 元整），作為乙方啟動生產之依據。`;
  if(b.bal===0){
    t+=`<br>驗收與尾款：乙方完成商品製作並全數交付後，甲方應於到貨後 ${vd} 日內完成驗收，驗收無誤後無須另付尾款。`;
  }else{
    t+=`<br>驗收與尾款：乙方完成商品製作並全數交付後，甲方應於到貨後 ${vd} 日內完成驗收。驗收無誤後，甲方應於${when}支付尾款新台幣 ${money(b.bal)} 元整（即酒水總價剩餘之 ${Math.round((100-pct)*100)/100}%`;
    if(b.negShown.length) t+=`，減去${feeList(b.negShown)}`;
    t+='）。';
  }
  if(note) t+=`<br>付款條件備註：${note}`;
  return t;
}

/* ---------- ① 純報價／⑤ 訂單追蹤進度／⑥ 取代舊單 的畫面連動 ---------- */
function cxQo(){ return !!(cxEl('c-quoteonly') && cxEl('c-quoteonly').checked); }
function cxUpdateVis(){
  const qo=cxQo();
  const box=cxEl('c-ordprog-block');
  // 訂單追蹤進度只在新單、而且不是純報價時顯示（編輯既有單不會動到已存的進度）
  if(box) box.style.display=(CX_EDITING||qo)?'none':'block';
  const rep=cxEl('c-replace-block');
  if(rep && qo){ const c=cxEl('c-replace'); if(c&&c.checked){ c.checked=false; cxReplaceChange(false); } }
}
function onCxQuoteOnlyChange(){
  FORM_DIRTY=true;
  const rp=cxEl('c-replace');
  if(cxQo() && rp && rp.checked){ rp.checked=false; cxReplaceChange(false); toast('純報價單不能取代舊單（取代＝接手訂單），「取代舊單」的勾已經取消','ok'); }
  cxUpdateVis();
}
function cxReplaceChange(fromBox){
  const c=cxEl('c-replace'); const on=!!(c&&c.checked);
  const row=cxEl('c-replace-row'); if(row) row.style.display=on?'flex':'none';
  if(fromBox){
    FORM_DIRTY=true;
    if(on){
      const qo=cxEl('c-quoteonly');
      if(qo&&qo.checked){ qo.checked=false; cxUpdateVis(); toast('取代舊單＝這張要當正式訂單，「純報價單」的勾已經取消','ok'); }
      cxFillReplaceList();
    }
  }
  const info=cxEl('c-replace-info'); if(!info) return;
  const no=cxVal('c-replace-no');
  if(!on||!no){ info.textContent=''; return; }
  const std=(typeof REC_QUOTES!=='undefined'&&REC_QUOTES||[]).find(x=>String(x.quoteNo)===no);
  const cus=(typeof REC_CUSTOM!=='undefined'&&REC_CUSTOM||[]).find(x=>String(x.quote_no)===no);
  if(std) info.textContent=`${std.clientName||''}｜${money(std.grandTotal||0)}${std.createdBy?'｜'+std.createdBy:''}${std.status==='純報價'?'｜純報價':''}`;
  else if(cus) info.textContent=`${cus.client||''}｜${money((parseJsonSafe(cus.totals_json,{}).total)||0)}｜自訂單`;
  else info.textContent=/^\d{8}-\d{2,3}$/.test(no)?'（清單裡沒看到這張，存檔時會再確認）':'單號格式：20261027-01';
}
async function cxFillReplaceList(){
  const dl=cxEl('c-replace-list'); if(!dl) return;
  try{ if(typeof REC_QUOTES!=='undefined' && !REC_QUOTES){ const d=await readCall({action:'getQuotes', token:AUTH_TOKEN, filters:{}}); if(d&&d.ok) REC_QUOTES=d.quotes||[]; } }catch(_){}
  try{ if(typeof REC_CUSTOM!=='undefined' && !REC_CUSTOM){ const d=await readCall({action:'listCustomQuotes', token:AUTH_TOKEN}); if(d&&d.ok) REC_CUSTOM=d.quotes||[]; } }catch(_){}
  const key=s=>String(s||'').replace(/[\s　]+/g,'').toLowerCase();
  const cli=key(cxVal('c-cli')).slice(0,4);
  const cur=String(CX_EDITING||cxVal('c-no')||'');
  const list=[];
  (REC_QUOTES||[]).filter(q=>q&&q.status!=='已刪除').forEach(q=>list.push({no:String(q.quoteNo), cli:q.clientName||'', tot:q.grandTotal||0, qo:q.status==='純報價', cus:false}));
  (REC_CUSTOM||[]).forEach(q=>{ const j=parseJsonSafe(q.client_json,{}); list.push({no:String(q.quote_no), cli:q.client||'', tot:(parseJsonSafe(q.totals_json,{}).total)||0, qo:!!j.quote_only, cus:true}); });
  const rows=list.filter(x=>x.no&&x.no!==cur);
  const same=x=>(cli && key(x.cli).indexOf(cli)>=0)?0:1;
  rows.sort((a,b)=>same(a)-same(b) || b.no.localeCompare(a.no));
  dl.innerHTML=rows.slice(0,80).map(x=>`<option value="${escAttr(x.no)}">${escHtml(x.cli+'｜'+money(x.tot)+(x.cus?'｜自訂單':'')+(x.qo?'｜純報價':''))}</option>`).join('');
  cxReplaceChange(false);
}
/* 存檔前：勾了取代就要有像樣的舊單號；回 {old}／null（沒勾）／false（擋下） */
function cxReplaceWanted(){
  const c=cxEl('c-replace');
  if(!c||!c.checked||!(typeof isOwner==='function'&&isOwner())) return null;
  const no=cxVal('c-replace-no');
  if(!/^\d{8}-\d{2,3}$/.test(no)){ toast('請填要取代的舊單單號（例：20261027-01），或把「取代舊單」的勾取消','err'); try{ cxEl('c-replace-no').focus(); }catch(_){} return false; }
  if((CX_EDITING && no===String(CX_EDITING)) || no===cxVal('c-no')){ toast('舊單單號不能是這張自己','err'); return false; }
  return { old:no };
}
function cxReplaceReset(){
  const c=cxEl('c-replace'); if(c) c.checked=false;
  const n=cxEl('c-replace-no'); if(n) n.value='';
  const row=cxEl('c-replace-row'); if(row) row.style.display='none';
  const info=cxEl('c-replace-info'); if(info) info.textContent='';
}
/* 取代舊單做完（rqRun 呼叫）：新單原本是純報價就轉成正式單 */
function cxAfterReplace(r){
  cxReplaceReset();
  if(r&&r.to_order){ const qo=cxEl('c-quoteonly'); if(qo) qo.checked=false; CX_WAS_QO=false; cxUpdateVis(); }
}
function cxOwnerOnlyBlocks(){
  const rep=cxEl('c-replace-block');
  if(rep && typeof isOwner==='function' && !isOwner()){ rep.style.display='none'; cxReplaceReset(); }
}

/* ---------- 收集／載入／重設（collectCustomQuote、loadCustomQuoteByNo、resetCustom 呼叫） ---------- */
function cxCollect(){
  const ext=cxExtList();
  const mode=cxPayMode();
  const client={
    quote_only: cxQo(),
    ship_est: cxVal('c-shipdate'),
    ship_show: cxEl('c-shipdate-show') ? cxEl('c-shipdate-show').checked : true,
    ext,
    pay: { mode, pct: cxVal('cx-pct'), d1: cxVal('cx-d1'), vd: cxVal('cx-vd'), fd: cxVal('cx-fd'), note: cxVal('cx-pnote'), text: cxVal('cx-pay-txt') },
    pay_detail: cxPayText()
  };
  const extSum=ext.reduce((s,e)=>s+e.a,0);
  return { client, totals:{ wine: Math.round(CX_WINE||0), ext: Math.round(extSum) } };
}
function cxLoad(ci, asCopy){
  ci=ci||{};
  const set=(id,v)=>{ const e=cxEl(id); if(e) e.value=v==null?'':v; };
  const qo=cxEl('c-quoteonly'); if(qo) qo.checked=asCopy?false:!!ci.quote_only;
  CX_WAS_QO=asCopy?false:!!ci.quote_only;
  set('c-shipdate', asCopy?'':(ci.ship_est||''));
  { const sh=cxEl('c-shipdate-show'); if(sh) sh.checked=(ci.ship_show!==false); }
  const box=cxEl('c-ext-rows'); if(box) box.innerHTML='';
  (Array.isArray(ci.ext)?ci.ext:[]).forEach(e=>addCxExt(e));
  const p=ci.pay||{};
  set('cx-pay-mode', p.mode||(ci.pay_detail?'ratio':'ratio'));
  set('cx-pct', p.pct!==undefined&&p.pct!==''?p.pct:'50'); set('cx-d1', p.d1||'15'); set('cx-vd', p.vd||'3'); set('cx-fd', p.fd||'7');
  set('cx-pnote', p.note||''); set('cx-pay-txt', p.text||'');
  // 舊的自訂單沒有存過付款條件：載入後維持「不顯示」，免得舊報價單印出來平白多一段新條款
  if(!ci.pay) set('cx-pay-mode','hide');
  CX_PAY_TOUCHED=false;
  cxPayModeSync();
  ['c-ord-depdate','c-ord-lot','c-ord-note'].forEach(id=>set(id,''));
  cxReplaceReset();
}
function cxReset(){
  CX_EDITING=null; CX_WAS_QO=false; CX_PAY_TOUCHED=false;
  const set=(id,v)=>{ const e=cxEl(id); if(e) e.value=v; };
  const qo=cxEl('c-quoteonly'); if(qo) qo.checked=false;
  set('c-shipdate',''); { const sh=cxEl('c-shipdate-show'); if(sh) sh.checked=true; }
  const box=cxEl('c-ext-rows'); if(box) box.innerHTML='';
  set('cx-pay-mode','ratio'); set('cx-pct','50'); set('cx-d1','15'); set('cx-vd','3'); set('cx-fd','7'); set('cx-pnote',''); set('cx-pay-txt','');
  ['c-ord-depdate','c-ord-lot','c-ord-note'].forEach(id=>set(id,''));
  cxReplaceReset();
  cxPayModeSync(); cxUpdateVis();
}

/* ---------- 預覽／列印用：額外費用列、預計出貨日、付款條款 ---------- */
function cxDocExtRows(GREY, GREY2, INK, LINE, GOLD){
  return cxExtList().map(e=>{
    const sub=(e.a<0?'-$':'$')+Math.abs(Math.round(e.a)).toLocaleString();
    return `<tr style="border-bottom:1px solid ${LINE}">
      <td style="padding:11px 12px;color:${INK}"><div style="font-weight:600">${escHtml(e.n)}</div><div style="font-size:10.5px;color:${GREY2};margin-top:2px">額外費用</div></td>
      <td style="padding:11px 8px;text-align:center;color:${GREY}">—</td>
      <td style="padding:11px 8px;text-align:center;color:${GREY}">—</td>
      <td style="padding:11px 8px;text-align:right;color:${GREY}">—</td>
      <td style="padding:11px 8px;text-align:right;font-weight:700;color:${e.a<0?GOLD:INK}">${sub}</td>
    </tr>`;
  });
}
function cxDocShipLine(GREY2, INK){
  const d=cxVal('c-shipdate');
  if(!d || !(cxEl('c-shipdate-show')?cxEl('c-shipdate-show').checked:true)) return '';
  return `<div style="font-size:11.5px;color:${GREY2};line-height:1.9">預計出貨日：<span style="color:${INK}">${escHtml(d)}</span></div>`;
}
function cxDocPayHtml(GREY){
  const t=cxPayText();
  return t?`<p style="margin:0 0 6px">${t}</p>`:'';
}

/* ---------- 存檔後：訂單追蹤進度／出貨提醒／取代舊單 ---------- */
async function cxAfterSave(saved, ctx){
  const no=saved.quote_no;
  const cj=parseJsonSafe(saved.client_json,{});
  const qo=!!cj.quote_only;
  const gt=Math.round((parseJsonSafe(saved.totals_json,{}).total)||0);
  const payDetail=cj.pay_detail||'';
  const isOwn=(typeof isOwner==='function')&&isOwner();
  if(!qo && !(typeof fxOn==='function' && fxOn())){   // 廠務模式不建報價系統的訂單追蹤
    if(ctx.wasNew){
      // 新單：三格（訂金日期／客戶批號／備註）有填才建進度；預計出貨日一併帶進去
      const depDate=cxVal('c-ord-depdate'), lot=cxVal('c-ord-lot'), note=cxVal('c-ord-note');
      const fields={};
      if(gt>0) fields.grand_total=gt;
      if(lot) fields.cust_lot=lot;
      if(note) fields.track_note=note;
      if(cj.ship_est) fields.ship_date_est=cj.ship_est;
      let amtUnknown=false;
      if(depDate){
        fields.deposit_date=depDate;
        if(gt>0){
          const fq=(typeof ordPayFromQuote==='function')?ordPayFromQuote({payDetail}, gt):null;
          if(fq){ fields.deposit_amt=fq.dep; fields.final_amt=fq.bal; } else amtUnknown=true;
        }
      }
      if(depDate||lot||note||cj.ship_est){
        if(typeof effOrdStatus==='function'){ const eff=effOrdStatus(fields); if(eff) fields.status=eff; }
        try{
          const d=await apiCall({ action:'updateOrderStatus', token:AUTH_TOKEN, quote_no:no, fields });
          if(d&&d.ok){
            if(amtUnknown) toast('已建立訂單追蹤進度。⚠ 付款條件讀不出訂金／尾款金額，兩欄先留空（不亂猜），請到「訂單追蹤」自行填寫','err');
            else toast('已同時建立訂單追蹤進度','ok');
            if(cj.ship_est && isOwn){ try{ apiCall({action:'syncCalendarNow', token:AUTH_TOKEN}).catch(()=>{}); }catch(_){} }
          }else toast('自訂單已存，但訂單追蹤進度建立失敗：'+((d&&d.error)||'請到「訂單追蹤」手動補上'),'err');
        }catch(e){ toast('自訂單已存，但訂單追蹤進度建立失敗，請到「訂單追蹤」手動補上','err'); }
      }
    }else{
      // 編輯既有單：金額有改就同步訂單追蹤（沿用標準單的規則：已收訂金的進度不動訂金／尾款）
      if(typeof maybeSyncOrderProgressOnEdit==='function'){ try{ await maybeSyncOrderProgressOnEdit(no, { grandTotal:gt, paymentDetail:payDetail }); }catch(_){} }
    }
  }
  // 純報價 ↔ 正式單：行事曆出貨提醒的處理（跟標準單同一份）
  if(!ctx.wasNew && typeof qoShipCalendarOnSave==='function'){
    try{ await qoShipCalendarOnSave(no, { expectedShipDate: cj.ship_est||'' }, qo, ctx.wasQo); }catch(_){}
  }
}
