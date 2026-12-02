/* ===================================================================
   2026-12-02 Molly：合併出貨單
   同一位客戶這一趟的貨來自好幾張報價單（例：Babyface Lot15＋Lot19＋Lot20 一起叫黑貓）
   → 印「一張」出貨驗收單，但帳照樣分回每一張報價單：
     ・每張有出貨的報價單各存一筆驗收單留底（第 N 次出貨）→ 訂單追蹤的已出貨／待出貨、行事曆、出完自動推進「已出貨」都照舊
     ・本次出貨若有一部分是客戶寄倉裡的貨 → 自動登記「提領」（先扣寄倉）
     ・沒出完的餘量可以順手「轉入寄倉」（登記入倉、不出驗收單，跟 Lot18 那次的做法一樣）
   印出來那張：品項＋LOT＋容量＋本次出貨，頁尾每張報價單各一個驗收 QR（標 Lot）。
   =================================================================== */
let MS_DATA=null;   // { client, quotes:[{no, lot, hdrLot, prior, rows:[...]}] }

function msLotOfQuote(q, priorForms, listQ){
  /* 批次標籤：清單（getQuotes）帶 tagLot；單張（getQuoteById）放在 itemType=taglabel 的品項列 */
  const tl=(q.items||[]).find(it=>it && it.itemType==='taglabel' && String(it.lot||'').trim());
  const t=String((listQ&&listQ.tagLot)||q.tagLot||(tl&&tl.lot)||'').trim();
  if(t) return (typeof stLotFmt==='function')?stLotFmt(t):t;
  const f=(priorForms||[]).find(x=>x.lot!=null && String(x.lot).trim()!=='');
  return f ? ((typeof stLotFmt==='function')?stLotFmt(String(f.lot)):String(f.lot)) : '';
}
function msHdrLot(lot){ return String(lot||'').replace(/^lot\s*/i,'').trim(); }

function ensureMsOverlay(){
  if(document.getElementById('ms-overlay')) return;
  const ov=document.createElement('div');
  ov.className='v2ov'; ov.id='ms-overlay';
  ov.innerHTML=`<div class="v2box" style="max-width:1000px">
    <div class="v2h"><span>合併出貨單（多張報價單一起出貨）</span><button class="v2x" onclick="closeMultiShip()">✕</button></div>
    <div id="ms-body"></div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:16px">
      <button class="btn btn-g" onclick="closeMultiShip()">取消</button>
      <button class="btn btn-g" onclick="previewMultiShip()"><i class="ti ti-eye"></i>預覽</button>
      <button class="btn btn-gold" id="ms-go" onclick="generateMultiShip()"><i class="ti ti-file-download"></i>產生合併出貨單</button>
    </div>
  </div>`;
  document.body.appendChild(ov);
}
function closeMultiShip(){ const o=document.getElementById('ms-overlay'); if(o) o.style.display='none'; }

function msClientOptions(){
  const seen={}, out=[];
  const add=n=>{ const s=String(n||'').trim(); if(!s) return; const k=stCusKey(s); if(seen[k]) return; seen[k]=1; out.push(s); };
  try{ (ORDERS_CACHE||[]).forEach(o=>add(String(o.client||'').split('｜')[0])); }catch(_){}
  try{ stCustomers().forEach(add); }catch(_){}
  return out.sort((a,b)=>a.localeCompare(b,'zh-Hant'));
}

async function openMultiShip(client){
  ensureMsOverlay();
  MS_DATA=null;
  const body=document.getElementById('ms-body');
  const opts=msClientOptions().map(c=>`<option value="${escAttr(c)}">`).join('');
  body.innerHTML=`<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
      <div class="fl" style="flex:1;min-width:220px"><label>客戶</label>
        <input class="fi" id="ms-cli" list="ms-clilist" placeholder="選客戶（例：Babyface）" value="${escAttr(client||'')}" onchange="msLoad()">
        <datalist id="ms-clilist">${opts}</datalist></div>
      <button class="btn btn-dk" onclick="msLoad()"><i class="ti ti-search"></i>列出待出貨</button>
    </div>
    <div id="ms-list" style="margin-top:14px;font-size:13px;color:var(--sub)">選好客戶後，會列出這位客戶每張報價單還沒出貨的品項（含寄倉裡的）。</div>`;
  document.getElementById('ms-overlay').style.display='flex';
  if(client) msLoad();
}

async function msLoad(){
  const cli=(document.getElementById('ms-cli')||{}).value||'';
  const box=document.getElementById('ms-list');
  if(!cli.trim()){ box.innerHTML='請先選客戶'; return; }
  box.innerHTML='讀取中…';
  try{
    const ck=stCusKey(cli);
    const [ql, vf]=await Promise.all([
      readCall({action:'getQuotes', token:AUTH_TOKEN, filters:{}}),
      readCall({action:'listVerifyForms', token:AUTH_TOKEN, filters:{}}).catch(()=>null),
      (typeof loadStorage==='function'?loadStorage(true).catch(()=>{}):Promise.resolve())
    ]);
    const quotes=((ql&&ql.quotes)||(ql&&ql.data)||[]).filter(q=>stCusKey(q.clientName)===ck
      && !/純報價|已刪除|刪除|取消/.test(String(q.status||'')));
    const forms=(vf&&vf.ok&&Array.isArray(vf.records))?vf.records:[];
    const moves=(ST_MOVES||[]).filter(m=>!stVoided(m) && stCusKey(m.customer)===ck);
    const keyOf=(n,v)=>stNm(n)+'|'+stVol(v);
    const out=[];
    for(const q of quotes.sort((a,b)=>String(a.quoteNo).localeCompare(String(b.quoteNo)))){
      const full=await readCall({action:'getQuoteById', token:AUTH_TOKEN, quoteNo:q.quoteNo}).catch(()=>null);
      const fq=full&&full.quote; if(!fq) continue;
      const items=(fq.items||[]).filter(it=>it.itemType==='bottle');
      if(!items.length) continue;
      const prior=forms.filter(r=>String(r.no||'').trim()===String(q.quoteNo).trim());
      const shippedSum={};
      prior.forEach(f=>{ const its=Array.isArray(f.items)?f.items:parseJsonSafe(f.items_json,[]);
        (its||[]).forEach(pi=>{ const k=keyOf(pi.name,pi.vol); shippedSum[k]=(shippedSum[k]||0)+(parseFloat(pi.thisShip)||0); }); });
      const stSum={};
      moves.filter(m=>String(m.quote_no||'').trim()===String(q.quoteNo).trim()).forEach(m=>{
        const k=keyOf(m.name,m.volume); stSum[k]=(stSum[k]||0)+(String(m.direction)==='out'?-1:1)*(parseFloat(m.qty)||0); });
      const lot=msLotOfQuote(fq, prior, q);
      const rows=items.map(it=>{
        const k=keyOf(it.name,it.volume), ordered=parseFloat(it.qty)||0;
        const avail=shippedSum[k]||0, shipped=Math.min(avail, ordered); shippedSum[k]=avail-shipped;
        const remain=Math.max(0, ordered-shipped);
        const sb=Math.max(0, stSum[k]||0), stBal=Math.min(sb, remain); stSum[k]=sb-stBal;
        return { name:it.name||'', vol:it.volume||'', lot:it.lot?((typeof stLotFmt==='function')?stLotFmt(it.lot):it.lot):lot,
                 ordered, shipped, remain, stBal, ship:0, toSt:0 };
      });
      if(!rows.some(r=>r.remain>0)) continue;
      out.push({ no:fq.quoteNo, client:fq.clientName||cli, lot, prior:prior.length, rows });
    }
    MS_DATA={ client:cli.trim(), quotes:out };
    msRender();
  }catch(e){ box.innerHTML=escHtml(e.message||'讀取失敗'); }
}

function msRender(){
  const box=document.getElementById('ms-list'); if(!box||!MS_DATA) return;
  if(!MS_DATA.quotes.length){ box.innerHTML='這位客戶目前沒有待出貨的報價單。'; return; }
  /* 重畫（例：按「本張全部出貨」）時保留已經填好的配送日期／PM／箱數 */
  const _o=(document.getElementById('ms-date')?msHeader():null);
  const today=(_o&&_o.shipDate)||((typeof todayStr==='function')?todayStr():new Date().toISOString().slice(0,10));
  const pm=_o?_o.pm:((typeof VF_LAST_PM!=='undefined')?VF_LAST_PM:'');
  const boxes=_o?_o.boxes:'';
  let h=`<div class="fg fg2" style="grid-template-columns:repeat(3,1fr)">
      <div class="fl"><label>配送日期</label><input class="fi" type="date" id="ms-date" value="${escAttr(today)}"></div>
      <div class="fl"><label>專案經理（PM）</label><input class="fi" id="ms-pm" value="${escAttr(pm)}"></div>
      <div class="fl"><label>配送總箱數</label><input class="fi" type="number" min="0" id="ms-boxes" value="${escAttr(boxes)}"></div>
    </div>
    <div style="font-size:11.5px;color:var(--hint);margin:8px 0 4px;line-height:1.7">「本次出貨」＝這趟交給客戶的數量（有寄倉庫存的會先扣寄倉、自動登記提領）；「轉入寄倉」＝還沒出、先放我方倉庫的量（登記入倉、不印在出貨單上）。</div>`;
  MS_DATA.quotes.forEach((q,qi)=>{
    h+=`<div style="margin-top:12px;border:1px solid var(--bd);border-radius:8px;padding:10px 12px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <div style="font-weight:700;color:var(--ink)">${escHtml(q.lot||'（未填 Lot）')}　<span style="font-weight:500;color:var(--sub)">報價單 ${escHtml(q.no)}・已出貨 ${q.prior} 次</span></div>
        <div style="display:flex;gap:6px">
          <button class="rec-act-btn" onclick="msFillAll(${qi},'ship')">本張全部出貨</button>
          <button class="rec-act-btn" onclick="msFillAll(${qi},'toSt')">其餘轉入寄倉</button>
        </div></div>
      <table class="rec-table" style="width:100%;margin-top:6px;font-size:13px"><thead><tr>
        <th style="text-align:left">品項</th><th>容量</th><th>訂購</th><th>已出貨</th><th>待出貨</th><th>其中在寄倉</th><th>本次出貨</th><th>轉入寄倉</th></tr></thead><tbody>
      ${q.rows.map((r,ri)=>r.remain>0?`<tr>
        <td style="text-align:left">${escHtml(r.name)}</td><td>${escHtml(String(r.vol))}</td><td>${r.ordered}</td><td>${r.shipped}</td>
        <td><b>${r.remain}</b></td><td>${r.stBal||'—'}</td>
        <td><input class="fi" type="number" min="0" max="${r.remain}" style="width:80px;padding:4px 6px" value="${r.ship||''}" oninput="msSet(${qi},${ri},'ship',this.value)"></td>
        <td><input class="fi" type="number" min="0" style="width:80px;padding:4px 6px" value="${r.toSt||''}" oninput="msSet(${qi},${ri},'toSt',this.value)"></td></tr>`:'').join('')}
      </tbody></table></div>`;
  });
  h+=`<div id="ms-sum" style="margin-top:10px;font-size:13px;color:var(--ink)"></div>`;
  box.innerHTML=h;
  msSum();
}
/* 轉入寄倉的上限＝待出貨 − 本次出貨 − 寄倉裡沒被這次提走的（那些本來就在倉庫，不能再入一次） */
function msMaxToSt(r){ const out=Math.min(r.ship, r.stBal); return Math.max(0, r.remain - r.ship - (r.stBal-out)); }
function msSet(qi,ri,f,v){
  const r=MS_DATA.quotes[qi].rows[ri]; let n=Math.max(0, Math.floor(parseFloat(v)||0));
  if(f==='ship' && n>r.remain){ n=r.remain; toast(`${r.name} ${r.vol} 待出貨只有 ${r.remain}`,'err'); }
  r[f]=n;
  if(r.toSt>msMaxToSt(r)){ r.toSt=msMaxToSt(r); if(f==='toSt') toast(`${r.name} ${r.vol} 最多只能再轉入寄倉 ${r.toSt}`,'err'); }
  msSum();
}
function msFillAll(qi,f){
  MS_DATA.quotes[qi].rows.forEach(r=>{ if(f==='ship'){ r.ship=r.remain; r.toSt=0; } else { r.toSt=msMaxToSt(r); } });
  msRender();
}
function msSum(){
  const el=document.getElementById('ms-sum'); if(!el) return;
  let s=0,o=0,i=0; MS_DATA.quotes.forEach(q=>q.rows.forEach(r=>{ s+=r.ship; o+=Math.min(r.ship,r.stBal); i+=r.toSt; }));
  el.innerHTML=`本次出貨合計 <b>${s}</b> 瓶${o?`（其中 ${o} 瓶從寄倉提領）`:''}${i?`；轉入寄倉 <b>${i}</b> 瓶`:''}`;
}

function msHeader(){
  const g=id=>{ const e=document.getElementById(id); return e?String(e.value).trim():''; };
  return { shipDate:g('ms-date'), pm:g('ms-pm'), boxes:g('ms-boxes') };
}
function msShipQuotes(){ return (MS_DATA&&MS_DATA.quotes||[]).filter(q=>q.rows.some(r=>r.ship>0)); }

function buildMultiShipDocHtml(hd, opts){
  const isPreview=!!(opts&&opts.preview);
  const qs=msShipQuotes();
  const rows=[]; qs.forEach(q=>q.rows.forEach(r=>{ if(r.ship>0) rows.push(Object.assign({no:q.no}, r)); }));
  const volMl=v=>{ const m=String(v||'').match(/([\d.]+)/); return m?parseFloat(m[1]):0; };
  const unitOf=r=>volMl(r.vol)>=4000?'桶':'瓶';
  const volTxt=v=>{ const s=String(v||''); return /^\d+(\.\d+)?$/.test(s)?(s+'ml'):s; };
  let tot=0;
  const rowsHtml=rows.map(r=>{ tot+=r.ship; return `<tr><td class="l">${escHtml(r.name)}</td><td class="mut">${escHtml(r.lot||'—')}</td><td class="mut">${escHtml(volTxt(r.vol))}</td><td>${r.ship} ${unitOf(r)}</td></tr>`; });
  const pad=Math.max(0,(typeof VERIFY_MIN_ROWS!=='undefined'?VERIFY_MIN_ROWS:3)-rows.length);
  for(let k=0;k<pad;k++) rowsHtml.push('<tr><td class="l">&nbsp;</td><td></td><td></td><td></td></tr>');
  const units=[...new Set(rows.map(unitOf))];
  rowsHtml.push(`<tr class="sum"><td class="l">合計</td><td></td><td></td><td>${tot}${units.length===1?(' '+units[0]):''}</td></tr>`);
  const theadCols=`<th class="l" style="width:40%">品項</th><th style="width:14%">LOT</th><th style="width:14%">容量</th><th>出貨數量</th>`;
  const nos=qs.map(q=>escHtml(q.no)).join('、');
  const lots=qs.map(q=>escHtml(msHdrLot(q.lot)||'—')).join('、');
  const headerBlockHtml=`
  <div class="hd">
    <div class="hl"><img src="${VERIFY_LOGO}" alt="凱文南坡萬實業社"></div>
    <div class="hr">
      <div class="ttl">客戶驗收單<span class="tag">合併出貨・${qs.length} 張訂單</span></div>
      <div class="nos">單號 <b>${nos}</b><span class="sp"></span>客戶批號 <b>${lots}</b></div>
    </div>
  </div>
  <div class="meta">
    <div><span>配送日期</span><b>${vfDate(hd.shipDate)||'—'}</b></div>
    <div><span>專案經理</span><b>${escHtml(hd.pm||'')||'—'}</b></div>
    <div><span>客戶</span><b>${escHtml(MS_DATA.client||'')||'—'}</b></div>
    <div><span>配送總箱數</span><b>${hd.boxes?escHtml(hd.boxes)+' 箱':'—'}</b></div>
  </div>`;
  const qrs=qs.map(q=>`<div class="qr" style="margin-left:10px">${verifyQrSvg(verifyQrUrl(q.no, msHdrLot(q.lot)),3)||''}<div class="cap">${escHtml(q.lot||q.no)}</div><div class="cap2">${escHtml(q.no)}</div></div>`).join('');
  const footBlockHtml=`
  <div class="ft">
    <div class="fl2">
      <div class="notes">
        <div class="nh">驗收與品質說明</div>
        <div class="nb"><b>驗收回報</b>　為保障您的權益，請於收到商品後 <b>7 日內</b>掃描右側 QR Code 完成線上驗收（本趟合併 ${qs.length} 張訂單，請依 LOT 各掃一個）。若逾期未填寫，將視同驗收合格。如商品有任何問題，請隨時回報，我們將第一時間為您處理。</div>
        <div class="nb"><b>品質保證</b>　本產品採用<b>天然水果原料</b>製成，若瓶內出現果肉纖維或微量沉澱，均屬自然現象，請安心飲用。</div>
      </div>
    </div>
    <div style="display:flex;align-items:flex-end">${qrs}</div>
  </div>`;
  const pages=buildVerifyPages({headerBlockHtml, theadCols, rowsHtml, footBlockHtml});
  const fn=v=>String(v==null?'':v).trim().replace(/[\\/:*?"<>|]/g,'-').replace(/\s+/g,'').slice(0,30);
  const title=`驗收單_合併出貨_${fn(MS_DATA.client)}_${qs.map(q=>fn(q.lot||q.no)).join('+')}_${String(hd.shipDate||'').replace(/-/g,'')}`;
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${escHtml(title)}</title>
<style>${verifyDocStyleBlock()}</style></head><body>
<div class="noprint">${isPreview?'<span class="pvtag">預覽・尚未留底</span>':''}<button onclick="window.print()">列印 / 另存 PDF</button></div>
${pages}
${isPreview?'':'<script>window.onload=function(){setTimeout(function(){try{window.print()}catch(e){}},350)}<\/script>'}
</body></html>`;
}

function msValidate(){
  if(!MS_DATA||!MS_DATA.quotes.length){ toast('沒有可出貨的報價單','err'); return null; }
  const hd=msHeader();
  if(!hd.shipDate){ toast('請填配送日期','err'); return null; }
  const anyShip=msShipQuotes().length, anySt=MS_DATA.quotes.some(q=>q.rows.some(r=>r.toSt>0));
  if(!anyShip && !anySt){ toast('還沒填任何「本次出貨」或「轉入寄倉」數量','err'); return null; }
  return hd;
}
async function previewMultiShip(){
  const hd=msValidate(); if(!hd) return;
  if(!msShipQuotes().length){ toast('沒有本次出貨的品項，不會印出貨單（只會登記寄倉）','ok'); return; }
  const w=window.open('','_blank'); if(!w){ toast('請允許彈出視窗，才能預覽','err'); return; }
  await Promise.all(msShipQuotes().map(q=>vfKeyFor(q.no)));
  w.document.open(); w.document.write(buildMultiShipDocHtml(hd,{preview:true})); w.document.close();
}

async function generateMultiShip(){
  const hd=msValidate(); if(!hd) return;
  if(!AUTH_TOKEN){ toast('目前沒有登入，請重新登入後再產生','err'); return; }
  const shipQs=msShipQuotes();
  const stQs=MS_DATA.quotes.filter(q=>q.rows.some(r=>r.toSt>0));
  const summary=shipQs.map(q=>`${q.lot||q.no}：出貨 ${q.rows.reduce((t,r)=>t+r.ship,0)} 瓶`).concat(
    stQs.map(q=>`${q.lot||q.no}：轉入寄倉 ${q.rows.reduce((t,r)=>t+r.toSt,0)} 瓶`)).join('\n');
  if(!confirm('確定產生？\n\n'+summary+'\n\n每張有出貨的報價單會各存一筆驗收單留底，寄倉自動登記。')) return;
  const w=shipQs.length?window.open('','_blank'):null;
  if(shipQs.length && !w){ toast('瀏覽器擋住了列印視窗，請允許彈出視窗後再按一次（還沒存任何資料）','err'); return; }
  try{ if(w) w.document.write('<p style="font-family:sans-serif;padding:40px;color:#555">出貨單產生中，請稍候…</p>'); }catch(_){}
  const btn=document.getElementById('ms-go'); if(btn) btn.disabled=true;
  const errs=[];
  try{ if(typeof vfRememberPm==='function') vfRememberPm(hd.pm); }catch(_){}
  await Promise.all(shipQs.map(q=>vfKeyFor(q.no)));
  for(const q of shipQs){
    const seq=q.prior+1;
    const d={ no:q.no, client:q.client, lot:msHdrLot(q.lot), shipDate:hd.shipDate, shipper:hd.pm, boxes:'', shipSeq:seq, mode:'partial',
      rows:q.rows.map(r=>({ name:r.name, lot:r.lot, vol:r.vol, mfg:'', thisShip:r.ship, ordered:r.ordered, shipped:r.shipped })) };
    try{
      const res=await apiCall({action:'saveVerifyForm', token:AUTH_TOKEN, record:{ no:d.no, lot:d.lot, shipDate:d.shipDate, pm:d.shipper, boxes:d.boxes,
        items:d.rows.map(r=>({ name:r.name, lot:r.lot, vol:r.vol, mfg:r.mfg, thisShip:r.thisShip, ordered:r.ordered, shipped:r.shipped })) }});
      if(!(res&&res.ok)) throw new Error((res&&res.error)||'留底沒存成功');
    }catch(e){ errs.push(`${q.no} 驗收單留底：${e.message}`); continue; }
    try{ if(typeof shpSyncFromVerify==='function') await shpSyncFromVerify(d); }catch(_){}
    try{ if(typeof ordSyncShippedFromVerify==='function') await ordSyncShippedFromVerify(d); }catch(_){}
    const outRows=q.rows.filter(r=>Math.min(r.ship,r.stBal)>0).map(r=>({ name:r.name, lot:r.lot, vol:r.vol, thisShip:Math.min(r.ship,r.stBal) }));
    if(outRows.length){
      try{ await stSyncFromVerify({ no:q.no, client:q.client, lot:d.lot, shipDate:hd.shipDate, rows:outRows }, 'out', seq); }
      catch(e){ errs.push(`${q.no} 寄倉提領：${e.message||'失敗'}`); }
    }
  }
  for(const q of stQs){
    const tag=q.prior+(shipQs.indexOf(q)>=0?1:0);
    const moves=q.rows.filter(r=>r.toSt>0).map(r=>({ customer:stCusCanon(q.client), sku_id:'', name:r.name,
      volume:(r.vol?String(r.vol).replace(/ml$/i,'')+'ml':''), direction:'in', qty:r.toSt, date:hd.shipDate, quote_no:q.no,
      lot:stLotFmt(r.lot), note:'合併出貨單：未出貨餘量轉寄倉（不出驗收單）', src:'MS:'+q.no+':'+tag+':'+r.name+':'+(r.vol||'') }));
    try{
      const r=await apiCall({action:'addStorageMoves', token:AUTH_TOKEN, moves});
      if(!r.ok) throw new Error(r.error||'寄倉登記失敗');
      if((r.skipped||[]).length) errs.push(`${q.no} 轉寄倉有 ${r.skipped.length} 筆沒登記：`+(r.skipped||[]).map(x=>x.reason).join('；'));
    }catch(e){ errs.push(`${q.no} 轉寄倉：${e.message}`); }
  }
  ST_MOVES=null;
  try{ if(typeof loadOrders==='function') loadOrders(true).catch(()=>{}); }catch(_){}
  if(btn) btn.disabled=false;
  if(w){ w.document.open(); w.document.write(buildMultiShipDocHtml(hd)); w.document.close(); }
  closeMultiShip();
  if(errs.length) toast('⚠ 有部分沒完成：'+errs.join('｜'),'err');
  else toast(`已完成：${shipQs.length} 張報價單各存驗收單留底${stQs.length?`、${stQs.length} 張的餘量已轉入寄倉`:''}`,'ok');
}
