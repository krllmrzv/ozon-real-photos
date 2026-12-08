(()=>{
let on=false, busy=false, pause=0, timer, clock=0;
const jobs=new Map(), targets=new Map();
const css=document.createElement('style');
css.textContent='img[data-buyer-cover]{content:var(--buyer-photo)!important;object-fit:contain!important;background:#f5f6fa!important}';
document.head.append(css);
function reset(img){
 img.removeAttribute('data-buyer-cover');
 img.style.removeProperty('--buyer-photo');
 targets.delete(img);
}
function paint(j){
 if(!j.ready)return;
 for(const img of j.visible){
  if(targets.get(img)!==j||!img.isConnected)continue;
  img.style.setProperty('--buyer-photo','url("'+j.ready.url+'")');
  img.dataset.buyerCover=String(j.ready.votes);
 }
}
function show(j,best){
 const test=new Image();
 test.onload=()=>{if(j.best===best){j.ready=best;paint(j)}};
 test.src=best.url;
}
function photo(p){
 try{
 const u=new URL(typeof p==='string'?p:p.url||p.previewUrl||p.image);
 if(u.protocol==='https:'&&/(^|\.)(ozone|ozon)\.ru$/.test(u.hostname)&&!u.href.includes('"'))return u.href;
 }catch{}
}
function parse(data,j){
 let next=data.nextPage, rows;
 for(const [key,value] of Object.entries(data.widgetStates||{})){
  if(!/^(webListReviews|paginator)/i.test(key))continue;
  const w=typeof value==='string'?JSON.parse(value):value;
  if(w.nextPage)next=w.nextPage;
  if(Array.isArray(w.reviews))rows=w.reviews;
 }
 if(!rows)throw Error('Нет списка отзывов');
 for(const r of rows){
  if(r.itemId&&String(r.itemId)!==j.id)continue;
  const votes=Number(r.usefulness?.useful??r.likesCount??r.likes??0);
  if(!Number.isFinite(votes)||votes<=(j.best?.votes??-1))continue;
  const url=(r.content?.photos||r.photos||[]).map(photo).find(Boolean);
  if(url)j.best={votes,url};
 }
 if(!next||!rows.length)return null;
 const u=new URL(next,location.origin);
 if(u.origin!==location.origin||!u.pathname.startsWith('/product/')||!u.pathname.includes(j.id))return null;
 return u.pathname+u.search;
}
async function pump(){
 if(busy||!on)return;
 clearTimeout(timer);
 if(Date.now()<pause){timer=setTimeout(pump,pause-Date.now());return}
 const j=[...jobs.values()].filter(x=>x.next&&x.visible.size).sort((a,b)=>a.turn-b.turn)[0];
 if(!j)return;
 busy=true;j.turn=++clock;
 try{
  const path=j.next;
  const res=await fetch('/api/entrypoint-api.bx/page/json/v2?url='+encodeURIComponent(path),{signal:AbortSignal.timeout(12000)});
  if([403,429].includes(res.status)){pause=Date.now()+90000;throw Error(res.status)}
  if(!res.ok)throw Error(res.status);
  if(!res.headers.get('content-type')?.includes('json')){pause=Date.now()+90000;throw Error('Проверка Ozon')}
  const prev=j.best;
  const next=parse(await res.json(),j);
  j.seen.add(path);
  j.next=j.seen.has(next)?null:next;
  if(prev!==j.best)show(j,j.best);
 }catch(e){
  console.debug('Фото Ozon',j.id,e.message);
  if(++j.errors>=2)j.next=null;
 }finally{busy=false;pause=Math.max(pause,Date.now()+650);timer=setTimeout(pump,pause-Date.now())}
}
const io=new IntersectionObserver(entries=>{
 for(const e of entries){
  const j=targets.get(e.target);if(!j)continue;
  if(e.isIntersecting){j.visible.add(e.target);paint(j)}
  else j.visible.delete(e.target);
 }
 pump();
});
function scan(){
 const found=new Map();
 if(on&&/^\/search(\/|$)/.test(location.pathname)){
 for(const a of document.querySelectorAll('a[href*="/product/"]')){
  const path=new URL(a.href).pathname;
  const id=path.match(/^\/product\/(?:[^/]+-)?(\d+)\/?$/)?.[1];
  if(!id)continue;
  for(const img of a.querySelectorAll('img')){
   if(img.width<85||img.height<85)continue;
   if(!jobs.has(id))jobs.set(id,{id,visible:new Set(),turn:0,errors:0,seen:new Set(),next:path.replace(/\/?$/,'/')+'reviews/'});
   found.set(img,jobs.get(id));
  }
 }
 }
 for(const [img,j] of targets)if(found.get(img)!==j){io.unobserve(img);j.visible.delete(img);reset(img)}
 for(const [img,j] of found)if(!targets.has(img)){targets.set(img,j);io.observe(img)}
 if(jobs.size>300){const live=new Set(found.values());for(const [id,j] of jobs)if(!live.has(j))jobs.delete(id)}
}
let scheduled=false;
function schedule(){if(!scheduled){scheduled=true;setTimeout(()=>{scheduled=false;scan()},180)}}
new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href','src']});
document.addEventListener('load',schedule,true);
window.addEventListener('popstate',schedule);
chrome.storage.onChanged.addListener(c=>{if(c.on){on=c.on.newValue;scan()}});
chrome.storage.local.get({on:true}).then(s=>{on=s.on;scan()});
})();
