// Калькулятор заряду (/zaryad)
{
const SB="https://jrureicdkzyhpdebjvhp.supabase.co",KEY="sb_publishable_ZvDQRMTeX1jpebqrhQYn6w_OEeoAAGA";
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const store={get(k,d){try{const v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
const fmt=(x,d=0)=>(+x).toLocaleString("uk-UA",{maximumFractionDigits:d});
const dur=h=>{if(!isFinite(h))return "∞";const m=Math.round(h*60);return Math.floor(m/60)+" год"+(m%60?" "+(m%60)+" хв":"")};

/* typical devices: w — average draw, peak — starting surge, dc — can run from USB/12 V directly, h — hours per outage (null = whole outage) */
const DEV=[
 {id:"router",n:"Wi-Fi роутер",w:10,dc:1,on:1},
 {id:"ont",n:"Термінал провайдера (ONT)",w:6,dc:1},
 {id:"phone",n:"Заряд телефону",w:15,dc:1,h:1,on:1,note:"одна повна зарядка ≈ 15 Вт·год"},
 {id:"led",n:"LED-лампа",w:8,dc:1,on:1},
 {id:"laptop",n:"Ноутбук",w:60,h:4},
 {id:"tv",n:"Телевізор",w:80,h:3},
 {id:"fridge",n:"Холодильник",w:60,peak:600,note:"пуск компресора до ~600 Вт"},
 {id:"boiler",n:"Газовий котел (автоматика, насос)",w:100,peak:300},
 {id:"pump",n:"Циркуляційний насос",w:50,peak:150},
 {id:"star",n:"Starlink",w:75},
 {id:"pc",n:"Комп'ютер з монітором",w:250,h:3},
 {id:"fan",n:"Вентилятор",w:40,h:2},
 {id:"kettle",n:"Електрочайник",w:2000,h:0.1,note:"6 хв"},
 {id:"micro",n:"Мікрохвильовка",w:1200,h:0.1,note:"6 хв"}
];
const SIZES={pb:[10000,20000,30000,50000],st:[256,512,1024,2048,3072],ac:[60,100,200]};
const DEF={t:"st",h:4,hAuto:true,list:DEV.map(d=>({id:d.id,on:!!d.on,w:d.w,q:1,h:d.h??null})),cust:[],pb:{mah:20000,inp:20},st:{wh:1024,out:1800,inp:800},ac:{ah:100,v:12,chem:"lfp",out:1000,inp:200}};
let S=Object.assign(structuredClone(DEF),store.get("svitlo-zaryad",{}));
for(const d of DEV)if(!S.list.find(x=>x.id===d.id))S.list.push({id:d.id,on:false,w:d.w,q:1,h:d.h??null});
const save=()=>store.set("svitlo-zaryad",S);
let win=null; /* schedule info for the saved address */

/* devices */
function items(){
  return [...S.list.map(x=>{const d=DEV.find(v=>v.id===x.id);return d&&{...x,n:d.n,note:d.note,peak:d.peak,dc:d.dc,cust:false}}).filter(Boolean),...S.cust.map((x,i)=>({...x,id:"c"+i,cust:true,dc:false}))];
}
function drawList(){
  $("list").innerHTML=items().map(x=>`<div class="row${x.on?"":" off"}" data-id="${x.id}">
    <input type="checkbox" ${x.on?"checked":""} aria-label="Увімкнути: ${esc(x.n)}" data-f="on">
    <div class="nm">${x.cust?`<input type="text" value="${esc(x.n)}" data-f="n" aria-label="Назва приладу" maxlength="40">`:`<b>${esc(x.n)}</b>`}${x.note?`<small>${esc(x.note)}</small>`:""}</div>
    <label>Вт<input type="number" min="1" max="5000" step="1" inputmode="numeric" value="${x.w}" data-f="w"></label>
    <label>Шт.<input type="number" min="1" max="20" step="1" inputmode="numeric" value="${x.q}" data-f="q"></label>
    <label>Год<input type="number" min="0.1" max="48" step="0.1" inputmode="decimal" value="${x.h??""}" placeholder="${S.h}" data-f="h"></label>
    ${x.cust?`<button type="button" class="del" data-f="del" aria-label="Видалити">×</button>`:"<span></span>"}
  </div>`).join("");
}
function rec(id){return id[0]==="c"&&!DEV.find(d=>d.id===id)?S.cust[+id.slice(1)]:S.list.find(x=>x.id===id)}
$("list").addEventListener("input",e=>{
  const r=e.target.closest(".row"),f=e.target.dataset.f;if(!r||!f)return;const o=rec(r.dataset.id);if(!o)return;
  if(f==="on"){o.on=e.target.checked;r.classList.toggle("off",!o.on)}
  else if(f==="n")o.n=e.target.value;
  else if(f==="h")o.h=e.target.value===""?null:Math.max(0,+e.target.value);
  else o[f]=Math.max(f==="q"?1:0,+e.target.value||0);
  save();calc();
});
$("list").addEventListener("click",e=>{const b=e.target.closest('[data-f=del]');if(!b)return;S.cust.splice(+b.closest(".row").dataset.id.slice(1),1);save();drawList();calc()});
$("add").addEventListener("click",()=>{S.cust.push({n:"Мій прилад",w:50,q:1,h:null,on:true});save();drawList();calc();const ins=$("list").querySelectorAll('[data-f=n]');ins[ins.length-1]?.select()});

/* battery fields */
function drawBat(){
  document.querySelectorAll("#types button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.t===S.t));
  const f=(k,l,v,a)=>`<label>${l}<input type="number" data-k="${k}" value="${v}" inputmode="decimal" ${a}></label>`;
  const b=S[S.t];
  $("flds").innerHTML=S.t==="pb"?
    f("mah","Ємність, мА·год",b.mah,'min="1000" step="1000"')+f("inp","Швидкість заряду павербанка, Вт",b.inp,'min="5" step="1"'):
   S.t==="st"?
    f("wh","Ємність, Вт·год",b.wh,'min="100" step="1"')+f("out","Вихід інвертора, Вт",b.out,'min="100" step="50"')+f("inp","Заряд від мережі, Вт",b.inp,'min="50" step="50"'):
    f("ah","Ємність, А·год",b.ah,'min="10" step="5"')+`<label>Напруга<select data-k="v">${[12,24,48].map(v=>`<option ${b.v==v?"selected":""}>${v}</option>`).join("")}</select></label><label>Тип<select data-k="chem"><option value="lfp" ${b.chem==="lfp"?"selected":""}>LiFePO4</option><option value="pb" ${b.chem==="pb"?"selected":""}>Свинцевий (AGM, гелевий)</option></select></label>`+f("out","Потужність інвертора, Вт",b.out,'min="100" step="50"')+f("inp","Зарядний струм × напруга, Вт",b.inp,'min="20" step="10"');
  const u=S.t==="pb"?" мА·год":S.t==="st"?" Вт·год":" А·год";
  $("sizes").innerHTML=`<span style="align-self:center;color:var(--mute);font-size:14px">Популярні:</span>`+SIZES[S.t].map(v=>`<button type="button" data-s="${v}">${fmt(v)}${u}</button>`).join("");
}
$("types").addEventListener("click",e=>{const b=e.target.closest("[data-t]");if(!b)return;S.t=b.dataset.t;save();drawBat();calc()});
$("flds").addEventListener("input",e=>{const k=e.target.dataset.k;if(!k)return;S[S.t][k]=k==="chem"?e.target.value:+e.target.value;save();calc()});
$("sizes").addEventListener("click",e=>{const b=e.target.closest("[data-s]");if(!b)return;const k=S.t==="pb"?"mah":S.t==="st"?"wh":"ah";S[S.t][k]=+b.dataset.s;save();drawBat();calc()});

/* outage length */
function drawHrs(){
  const pre=[2,4,6,8,12];
  $("hrs").querySelectorAll(".chip").forEach(c=>c.remove());
  $("hrs").insertAdjacentHTML("afterbegin",pre.map(v=>`<button type="button" class="chip" data-h="${v}" aria-pressed="${S.h===v}">${v} год</button>`).join(""));
  $("h").value=S.h;
}
$("hrs").addEventListener("click",e=>{const b=e.target.closest("[data-h]");if(!b)return;S.h=+b.dataset.h;S.hAuto=false;save();drawHrs();drawList();calc()});
$("h").addEventListener("input",e=>{const v=+e.target.value;if(v>0){S.h=v;S.hAuto=false;save();$("hrs").querySelectorAll(".chip").forEach(c=>c.setAttribute("aria-pressed",+c.dataset.h===v));drawList();calc()}});

/* main calculation */
function calc(){
  const it=items().filter(x=>x.on&&x.w>0);
  const ac=it.filter(x=>!x.dc),need=it.reduce((s,x)=>s+x.w*x.q*Math.min(x.h??S.h,S.h),0);
  const needAC=ac.reduce((s,x)=>s+x.w*x.q*Math.min(x.h??S.h,S.h),0),needDC=need-needAC;
  const draw=it.reduce((s,x)=>s+x.w*x.q,0);
  const surge=Math.max(0,...it.map(x=>x.peak?(x.peak-x.w):0));
  const peak=draw+surge;
  const b=S[S.t];let nominal,out=Infinity,inp,warn=[];
  if(S.t==="pb"){nominal=b.mah*3.7/1000;inp=b.inp;
    if(ac.length)warn.push("Павербанк не живить прилади від розетки: "+ac.map(x=>x.n).join(", ")+". Для них потрібна зарядна станція або інвертор.");}
  else if(S.t==="st"){nominal=b.wh;out=b.out;inp=b.inp}
  else{nominal=b.ah*b.v;out=b.out;inp=b.inp}
  /* energy taken from the battery's nominal capacity for this load (conversion losses and depth of discharge included) */
  const fromBat=S.t==="st"?needAC/.85+needDC/.9:S.t==="pb"?needDC/.65:need/((b.chem==="lfp"?.9:.5)*.85);
  const share=fromBat>0?Math.min(1,nominal/fromBat):1;
  const avgW=need/Math.max(.1,S.h);
  const lasts=fromBat>0?S.h*nominal/fromBat:Infinity;
  const recNom=fromBat*1.2;
  const recTxt=S.t==="pb"?fmt(Math.ceil(recNom/3.7)*1000)+" мА·год":S.t==="st"?fmt(Math.ceil(recNom/50)*50)+" Вт·год":fmt(Math.ceil(recNom/b.v/10)*10)+" А·год";
  const chargeH=nominal/(inp*(S.t==="pb"?.8:.9));
  if(peak>out)warn.push(`Пікове навантаження ${fmt(peak)} Вт більше за вихід інвертора ${fmt(out)} Вт: не вмикайте все одночасно${surge?" (особливо під час пуску компресора)":""}.`);
  if(S.t==="ac"&&b.chem==="pb")warn.push("Свинцевий акумулятор не можна розряджати глибше 50%: інакше він швидко втрачає ємність.");
  const enough=lasts>=S.h;
  const winTxt=win&&win.minOn!=null?(chargeH<=win.minOn?`<small>встигне між вимкненнями (світло мінімум ${dur(win.minOn)})</small>`:`<small>між вимкненнями світло лише ${dur(win.minOn)}: повністю не зарядиться</small>`):"";
  $("res").innerHTML=!it.length?`<div class="k"><span>Оберіть прилади нижче</span><b class="y">0 Вт·год</b></div>`:
   `<div class="k"><span>Ваш носій протримає</span><b class="${enough?"g":"r"}">${dur(lasts)}</b><small>${enough?`вимкнення на ${dur(S.h)} вистачить із запасом ${dur(lasts-S.h)}`:`вистачить на ${fmt(share*100)}% вимкнення`}</small><div class="meter"><i style="width:${Math.min(100,share*100)}%"></i></div></div>`+
   `<div class="k"><span>Прилади з'їдять за ${dur(S.h)}</span><b class="y">${fmt(need)} Вт·год</b><small>у середньому ${fmt(avgW)} Вт, з втратами ${fmt(fromBat)} Вт·год з акумулятора</small></div>`+
   `<div class="k"><span>Рекомендована ємність</span><b class="y">${recTxt}</b><small>із запасом 20%</small></div>`+
   `<div class="k"><span>Пікова потужність</span><b class="${peak>out?"r":"y"}">${fmt(peak)} Вт</b><small>${isFinite(out)?`інвертор ${fmt(out)} Вт`:"павербанк: до 100 Вт на USB-C"}</small></div>`+
   `<div class="k"><span>Повна зарядка носія</span><b class="y">${dur(chargeH)}</b>${winTxt}</div>`+
   `<p class="warn">${warn.map(esc).join(" ")}</p>`;
}

/* schedule of the saved address: longest outage and shortest window with power */
async function mySched(){
  const st=store.get("svitlo-live",{});if(!st.gid)return;
  const p=st.places?.[st.act],region=st.region||"kyiv-region";
  const pt=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Kyiv",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());
  const g=t=>pt.find(x=>x.type===t).value,today=`${g("year")}-${g("month")}-${g("day")}`,nowH=+g("hour")+ +g("minute")/60;
  let rows;try{const r=await fetch(`${SB}/rest/v1/schedule_days?region=eq.${encodeURIComponent(region)}&group_id=eq.${encodeURIComponent(st.gid)}&day=gte.${today}&select=group_name,day,hours&order=day`,{headers:{apikey:KEY,Authorization:"Bearer "+KEY}});if(!r.ok)return;rows=await r.json()}catch(e){return}
  if(!rows.length)return;
  const HALF={yes:[0,0],no:[1,1],maybe:[2,2],first:[1,0],second:[0,1],mfirst:[2,0],msecond:[0,2]};
  const hv=[];rows.slice(0,2).forEach(r=>r.hours.forEach(s=>hv.push(...(HALF[s]||[0,0]))));
  const start=Math.floor(nowH*2),seq=hv.slice(start);
  /* runs: off = 1 or 2 (worst case), on = 0 */
  const runs=[];seq.forEach(s=>{const o=s?1:0,l=runs[runs.length-1];if(l&&l.o===o)l.n++;else runs.push({o,n:1})});
  const offs=runs.filter(r=>r.o).map(r=>r.n/2);
  const ons=runs.filter((r,i)=>!r.o&&i>0&&i<runs.length-1).map(r=>r.n/2);
  const maxOff=offs.length?Math.max(...offs):0,minOn=ons.length?Math.min(...ons):null;
  win={maxOff,minOn};
  const name=esc(p?.n||[st.street,st.house].filter(Boolean).join(", ")||"ваша адреса");
  $("mine").innerHTML=maxOff?`${name}, ${esc(rows[0].group_name)}: найдовше вимкнення найближчим часом — ${dur(maxOff)}${minOn!=null?`, світло між вимкненнями мінімум ${dur(minOn)}`:""}<small>За графіком ДТЕК на сьогодні й завтра, можливі вимкнення пораховано як вимкнення. Аварійні вимкнення можуть бути довшими.</small>`:
    `${name}, ${esc(rows[0].group_name)}: найближчим часом вимкнень за графіком немає<small>Розрахунок нижче — для вибраної тривалості.</small>`;
  if(maxOff&&S.hAuto){S.h=maxOff;drawHrs();drawList()}
  calc();
}

drawHrs();drawList();drawBat();calc();mySched();
}
