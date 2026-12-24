'use strict';
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let db,ride=null,pins=[],rides=[],last=null,prev=null,watch=null,follow=true,tab='rides',editing=null,lock=null,slowSince=0,fastHits=0,moving=false,tickAt=Date.now(),saveAt=0,finishing=false,currentSpeed=0;
const S={du:'km',su:'kmh',sens:'5',delay:'30',theme:'dark'};
try{Object.assign(S,JSON.parse(localStorage.getItem('motolog')||'{}'))}catch{}

/* storage */
const open=()=>new Promise((ok,no)=>{const r=indexedDB.open('motolog',1);r.onupgradeneeded=()=>['rides','pins','kv'].forEach(n=>r.result.createObjectStore(n,{keyPath:'id'}));r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const tx=(store,mode,fn)=>new Promise((ok,no)=>{const t=db.transaction(store,mode),r=fn(t.objectStore(store));t.oncomplete=()=>ok(r.result);t.onerror=t.onabort=()=>no(t.error)});
const all=s=>tx(s,'readonly',o=>o.getAll()), put=(s,v)=>tx(s,'readwrite',o=>o.put(v)), del=(s,id)=>tx(s,'readwrite',o=>o.delete(id));
const persist=()=>{if(ride&&db&&!finishing){saveAt=Date.now();put('kv',ride).catch(()=>warn('Could not save the ride. Check free storage.'))}};

/* formatting */
const dv=m=>(m/(S.du==='km'?1000:1609.344)).toFixed(2), sv=ms=>Math.round(ms*(S.su==='kmh'?3.6:2.23694)), su=()=>S.su==='kmh'?'km/h':'mph';
function gaugeColor(speed){if(speed>=75)return '#ef4444';if(speed<40)return '#ff7a1a';const t=(speed-40)/35,a=[255,122,26],b=[245,211,74];return '#'+a.map((v,i)=>Math.round(v+(b[i]-v)*t).toString(16).padStart(2,'0')).join('')}
function updateGauge(mps){const speed=sv(mps||0),pct=Math.max(0,Math.min(1,speed/180)),angle=-90+pct*180,color=gaugeColor((mps||0)*3.6);const arc=$('gauge-progress'),needle=$('gauge-needle'),hub=$('gauge-hub');if(!arc||!needle||!hub)return;arc.style.stroke=color;arc.style.strokeDashoffset=String(352*(1-pct));arc.style.filter='drop-shadow(0 0 6px '+color+')';needle.style.transform='rotate('+angle+'deg)';hub.style.fill=color;$('speed-unit').textContent=su().toUpperCase();}
const hms=ms=>{const s=Math.floor(ms/1000);return `${Math.floor(s/3600)}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`};
const ll=p=>`${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`, when=t=>new Date(t).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});
function toast(m){const t=$('toast');($('sheet').open?$('sheet'):document.body).append(t);t.textContent=m;t.style.display='block';clearTimeout(t.h);t.h=setTimeout(()=>t.style.display='none',3000)}
const warn=m=>$('warn').textContent=m;
const dist=(a,b)=>L.latLng(a.lat,a.lng).distanceTo([b.lat,b.lng]);
async function placeName(p){try{const c=new AbortController();setTimeout(()=>c.abort(),6000);const j=await(await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=${p.lat}&lon=${p.lng}`,{signal:c.signal})).json();return j.display_name.split(',').slice(0,2).join(',')}catch{return ll(p)}}

/* maps */
const tiles=m=>L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(m);
const mapEl=$('map');
const map=L.map(mapEl).setView([20.6,78.9],5);tiles(map);
const trail=L.layerGroup().addTo(map), pinLayer=L.layerGroup().addTo(map), me=L.circleMarker([0,0],{radius:8,color:'#fff',fillColor:'#2f8cff',fillOpacity:1});
map.on('dragstart',()=>follow=false);
const dot=(p,c,t)=>L.circleMarker(p,{radius:7,color:'#fff',fillColor:c,fillOpacity:1}).bindTooltip(t);
function drawRoute(g,r){g.clearLayers();r.segs.forEach(s=>L.polyline(s,{color:'#ff7a1a',weight:5}).addTo(g));const pts=r.segs.flat();if(pts.length)dot(pts[0],'#1f9d57','Start').addTo(g);return pts}
function drawPins(){pinLayer.clearLayers();pins.forEach(p=>L.marker([p.lat,p.lng],{icon:L.divIcon({className:'',html:'<div style="font-size:28px">📍</div>',iconSize:[28,32],iconAnchor:[14,30]})}).on('click',()=>sheet(p)).bindTooltip(esc(p.name)).addTo(pinLayer))}

/* GPS */
const toPos=g=>({lat:g.coords.latitude,lng:g.coords.longitude,acc:g.coords.accuracy,speed:g.coords.speed,t:g.timestamp});
function gpsError(e){warn(e.code===1?'Location denied. Allow it in iPhone Settings, Privacy & Security, Location Services.':'GPS signal unavailable. Tracking is interrupted.');if(e.code===1)$('perm').textContent='denied';moving=false}
function startWatch(){if(!navigator.geolocation)return warn('This browser has no GPS support.');if(watch!==null)navigator.geolocation.clearWatch(watch);watch=navigator.geolocation.watchPosition(onFix,gpsError,{enableHighAccuracy:true,maximumAge:0,timeout:20000})}
function onFix(g){
  const p=toPos(g);$('perm').textContent='granted';
  if(p.acc>35){warn(`Weak GPS (±${Math.round(p.acc)} m). Point ignored.`);return}
  let v=p.speed>=0&&p.speed!==null?p.speed:null;
  if(prev){const dt=(p.t-prev.t)/1000;if(dt<=0)return;const d=dist(prev,p);
    if(d/dt>70&&dt<30){warn('GPS jump ignored.');return}
    if(v===null)v=d>Math.max(5,p.acc/2)?d/dt:0;
    if(dt>30&&ride)ride.gap=true}
  v=v||0;currentSpeed=v;prev=last=p;warn('');
  me.setLatLng(p).addTo(map);if(follow)map.setView(p,Math.max(map.getZoom(),16));
  $('pos').textContent=`${ll(p)} (±${Math.round(p.acc)} m)`;$('spd').textContent=sv(v);updateGauge(v);
  if(!ride)return;
  if(!ride.start_p){ride.start_p=p;const r=ride;placeName(p).then(n=>{r.startPlace=n;persist();paint()})}
  const th=S.sens/3.6;
  if(v>=th){slowSince=0;if(++fastHits>=2)moving=true}else{fastHits=0;if(v<th*.6){slowSince||=Date.now();if(Date.now()-slowSince>=S.delay*1000)moving=false}}
  if(ride.manual)ride.gap=true;
  else{
    let a=ride.anchor;
    if(!a||ride.gap){ride.segs.push([[p.lat,p.lng,p.t]]);ride.anchor=p;ride.gap=false}
    else{const d=dist(a,p);if(v>=th*.6&&d>Math.max(6,p.acc/2)){ride.dist+=d;ride.segs.at(-1).push([p.lat,p.lng,p.t]);ride.anchor=p;drawRoute(trail,ride)}}
    if(moving)ride.max=Math.max(ride.max,v);
  }
  if(Date.now()-saveAt>3000)persist();paint();
}
setInterval(()=>{const now=Date.now(),dt=now-tickAt;tickAt=now;
  if(last&&now-last.t>Math.max(15000,S.delay*1000)){moving=false;fastHits=0;$('spd').textContent=0;currentSpeed=0;updateGauge(0);if(ride)warn('No recent GPS fix. Moving timer paused.')}
  if(ride&&moving&&!ride.manual&&dt<5000)ride.moving+=dt;
  if(ride&&now-saveAt>5000)persist();paint()},1000);

/* ride controls */
function paint(){
  const st=$('status'),on=ride&&moving&&!ride.manual;st.className=ride?(on?'active':'paused'):'';
  st.textContent=!ride?'Ready to ride':on?'RIDE ACTIVE':ride.manual?'RIDE PAUSED (manual)':'RIDE PAUSED';
  $('dl').textContent=`Distance (${S.du})`;$('sl').textContent=`Speed (${su()})`;
  $('dist').textContent=dv(ride?.dist||0);$('mov').textContent=hms(ride?.moving||0);updateGauge(currentSpeed);$('tot').textContent=hms(ride?Date.now()-ride.start:0);
  $('main').textContent=ride?'FINISH RIDE':'START RIDE';$('pause').hidden=!ride;$('pause').textContent=ride?.manual?'Resume':'Pause';
  $('startinfo').textContent=ride?`${when(ride.start)}, ${ride.startPlace||'locating…'}`:'Not started';
}
async function wake(){try{if(ride&&!document.hidden)lock=await navigator.wakeLock.request('screen')}catch{toast('Screen may sleep. Set Auto-Lock to Never while riding.')}}
$('main').onclick=async()=>{
  if(!ride){ride={id:'current',start:Date.now(),moving:0,dist:0,max:0,segs:[],manual:false};moving=false;fastHits=0;prev=null;follow=true;trail.clearLayers();persist();startWatch();wake();paint();return}
  if(finishing||!confirm('Finish this ride?'))return;finishing=true;
  const r={...ride,id:Date.now(),end:Date.now()};delete r.anchor;delete r.gap;delete r.manual;
  const pts=r.segs.flat(),e=pts.at(-1);r.endPlace=e?await placeName({lat:e[0],lng:e[1]}):'No GPS data';r.startPlace||=pts[0]?ll({lat:pts[0][0],lng:pts[0][1]}):'No GPS data';delete r.start_p;
  try{await put('rides',r);await del('kv','current');rides.push(r);ride=null;moving=false;lock?.release();trail.clearLayers();toast('Ride saved');detail(r)}catch{warn('Ride not saved. Free some storage and try again.')}
  finishing=false;paint();
};
$('pause').onclick=()=>{ride.manual=!ride.manual;ride.gap=true;persist();paint()};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){if(ride){ride.hiddenAt=Date.now();persist()}return}
  if(ride){if(ride.hiddenAt){const s=Math.round((Date.now()-ride.hiddenAt)/1000);toast(`Tracking was interrupted for about ${s} s`);delete ride.hiddenAt}ride.gap=true}
  moving=false;fastHits=0;prev=null;tickAt=Date.now();startWatch();wake()});

/* saved places */
function sheet(p){editing=p;$('pc').textContent=ll(p);$('pname').value=p.name||'';$('pnote').value=p.note||'';$('pdel').hidden=!p.id;$('sheet').showModal()}
function pinHere(){if(last&&Date.now()-last.t<10000)return sheet({lat:last.lat,lng:last.lng});toast('Getting your position…');navigator.geolocation.getCurrentPosition(g=>{const p=toPos(g);sheet({lat:p.lat,lng:p.lng});if(p.acc>35)toast(`Low accuracy: ±${Math.round(p.acc)} m`)},gpsError,{enableHighAccuracy:true,timeout:15000,maximumAge:0})}
$('pin').onclick=$('pin2').onclick=pinHere;
$('psave').onclick=async()=>{const name=$('pname').value.trim();if(!name)return toast('Enter a name');const p={...editing,id:editing.id||Date.now(),date:editing.date||Date.now(),name,note:$('pnote').value.trim()};await put('pins',p);pins=await all('pins');$('sheet').close();drawPins();list();toast('Location saved')};
$('pdel').onclick=async()=>{if(!confirm('Delete this location?'))return;await del('pins',editing.id);pins=await all('pins');$('sheet').close();drawPins();list()};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());

/* history */
const avg=r=>r.moving?r.dist/(r.moving/1000):0;
function item(html,fn){const b=document.createElement('button');b.className='card';b.style.cssText='text-align:left;margin-bottom:10px';b.innerHTML=html;b.onclick=fn;$('list').append(b)}
function list(){
  $('list').innerHTML='';$('search').hidden=tab!=='places';$('tr').style.color=tab==='rides'?'var(--acc)':'';$('tp').style.color=tab==='places'?'var(--acc)':'';
  if(tab==='rides')[...rides].reverse().forEach(r=>item(`<b>${when(r.start)}</b><small>${esc(r.startPlace)} to ${esc(r.endPlace)}</small>${dv(r.dist)} ${S.du}, ${hms(r.moving)} moving, ${hms(r.end-r.start)} total<small>Average ${sv(avg(r))} ${su()}, maximum ${sv(r.max)} ${su()}</small>`,()=>detail(r)));
  else pins.filter(p=>p.name.toLowerCase().includes($('search').value.toLowerCase())).forEach(p=>item(`<b>📍 ${esc(p.name)}</b><small>${when(p.date)}, ${ll(p)}</small>${esc(p.note)}`,()=>place(p)));
  if(!$('list').children.length)$('list').textContent=tab==='rides'?'No rides yet. Start one from Home.':'No places found. Pin one from Home or Map.';
}
$('tr').onclick=()=>{tab='rides';list()};$('tp').onclick=()=>{tab='places';list()};$('search').oninput=list;
let dmap,dg;
function showMap(){$('detail').showModal();if(!dmap){dmap=L.map('dmap');tiles(dmap);dg=L.layerGroup().addTo(dmap)}dg.clearLayers();dmap.invalidateSize()}
function button(text,fn,cls=''){const b=document.createElement('button');b.textContent=text;b.className=cls;b.style.marginBottom='8px';b.onclick=fn;$('dbtn').append(b)}
function detail(r){
  $('dinfo').innerHTML=`<h3>${when(r.start)}</h3><p>${esc(r.startPlace)} to ${esc(r.endPlace)}</p><p>${dv(r.dist)} ${S.du}. Moving ${hms(r.moving)}, total ${hms(r.end-r.start)}. Average ${sv(avg(r))}, maximum ${sv(r.max)} ${su()}.</p>`;
  showMap();const pts=drawRoute(dg,r);if(pts.length){dot(pts.at(-1),'#d63b3b','End').addTo(dg);dmap.fitBounds(L.latLngBounds(pts.map(p=>[p[0],p[1]])),{padding:[20,20],maxZoom:17})}else dmap.setView(map.getCenter(),5);
  $('dbtn').innerHTML='';button('Export GPX',()=>gpx([r]));button('Delete ride',async()=>{if(!confirm('Delete this ride?'))return;await del('rides',r.id);rides=await all('rides');$('detail').close();list()},'bad');
}
function place(p){
  $('dinfo').innerHTML=`<h3>${esc(p.name)}</h3><p>${esc(p.note)}</p><small>${when(p.date)}, ${ll(p)}</small>`;showMap();dot([p.lat,p.lng],'#ff7a1a',esc(p.name)).addTo(dg);dmap.setView([p.lat,p.lng],16);
  $('dbtn').innerHTML='';button('Directions in Apple Maps',()=>location.href=`https://maps.apple.com/?daddr=${p.lat},${p.lng}&dirflg=d`,'go');button('Edit or delete',()=>{$('detail').close();sheet(p)});
}

/* export */
async function save(name,type,text){const f=new File([text],name,{type});try{if(navigator.canShare?.({files:[f]}))return await navigator.share({files:[f]})}catch(e){if(e.name==='AbortError')return}const a=document.createElement('a');a.href=URL.createObjectURL(f);a.download=name;a.click()}
const gpx=rs=>save('motolog.gpx','application/gpx+xml',`<?xml version="1.0"?><gpx version="1.1" creator="MotoLog" xmlns="http://www.topografix.com/GPX/1/1">${rs.map(r=>`<trk><name>${esc(when(r.start))}</name>${r.segs.map(s=>`<trkseg>${s.map(p=>`<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('')}</trkseg>`).join('')}</trk>`).join('')}</gpx>`);
$('gpx').onclick=()=>rides.length?gpx(rides):toast('No rides to export');
$('csv').onclick=()=>{if(!rides.length)return toast('No rides to export');const q=v=>`"${String(v).replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')}"`;save('motolog.csv','text/csv',[['start','end','from','to','km','moving_s','total_s','avg_kmh','max_kmh'],...rides.map(r=>[new Date(r.start).toISOString(),new Date(r.end).toISOString(),r.startPlace,r.endPlace,(r.dist/1000).toFixed(2),Math.round(r.moving/1000),Math.round((r.end-r.start)/1000),(avg(r)*3.6).toFixed(1),(r.max*3.6).toFixed(1)])].map(x=>x.map(q).join(',')).join('\n'))};
$('clear').onclick=async()=>{if(!confirm('Delete ALL ride history? This cannot be undone.'))return;await tx('rides','readwrite',o=>o.clear());rides=[];list();toast('History cleared')};

/* settings and navigation */
const theme=()=>document.documentElement.className=S.theme;
Object.keys(S).forEach(k=>{$(k).value=S[k];$(k).onchange=e=>{S[k]=e.target.value;try{localStorage.setItem('motolog',JSON.stringify(S))}catch{}theme();paint();list()}});
$('ask').onclick=()=>navigator.geolocation.getCurrentPosition(g=>{$('perm').textContent='granted';onFix(g)},gpsError,{enableHighAccuracy:true});
navigator.permissions?.query({name:'geolocation'}).then(s=>{$('perm').textContent=s.state;s.onchange=()=>$('perm').textContent=s.state}).catch(()=>{});
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{const v=b.dataset.v;document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('on',x===b));document.querySelectorAll('section').forEach(s=>s.classList.toggle('on',s.id==='view-'+v));
  if(v==='home')$('view-home').append(mapEl);if(v==='map')$('view-map').prepend(mapEl);if(v==='history')list();setTimeout(()=>map.invalidateSize(),50)});
$('recentre').onclick=()=>{follow=true;last?map.setView(last,17):startWatch()};
(async()=>{theme();$('main').disabled=true;
  try{db=await open();rides=await all('rides');pins=await all('pins');ride=await tx('kv','readonly',o=>o.get('current'))||null}catch{return warn('Storage unavailable. Leave Private Browsing and reload.')}
  $('main').disabled=false;navigator.storage?.persist?.();
  if(ride){ride.gap=true;drawRoute(trail,ride);toast('Ride restored. Distance during the gap was not recorded.');wake()}
  drawPins();paint();list();startWatch();
  navigator.serviceWorker?.register('sw.js').catch(()=>{});
})();
