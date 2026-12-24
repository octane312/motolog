'use strict';
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let db,ride=null,pins=[],rides=[],fuel=[],last=null,prev=null,watch=null,follow=true,tab='rides',editing=null,lock=null,slowSince=0,fastHits=0,moving=false,tickAt=Date.now(),saveAt=0,finishing=false,currentSpeed=0;
const S={du:'km',su:'kmh',sens:'5',delay:'30',theme:'dark'};
try{Object.assign(S,JSON.parse(localStorage.getItem('motolog')||'{}'))}catch{}

/* storage */
const open=()=>new Promise((ok,no)=>{const r=indexedDB.open('motolog',2);r.onupgradeneeded=()=>['rides','pins','kv','fuel'].forEach(n=>{if(!r.result.objectStoreNames.contains(n))r.result.createObjectStore(n,{keyPath:'id'})});r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const tx=(store,mode,fn)=>new Promise((ok,no)=>{const t=db.transaction(store,mode),r=fn(t.objectStore(store));t.oncomplete=()=>ok(r.result);t.onerror=t.onabort=()=>no(t.error)});
const all=s=>tx(s,'readonly',o=>o.getAll()), put=(s,v)=>tx(s,'readwrite',o=>o.put(v)), del=(s,id)=>tx(s,'readwrite',o=>o.delete(id));
const persist=()=>{if(ride&&db&&!finishing){saveAt=Date.now();put('kv',ride).catch(()=>warn('Could not save the ride. Check free storage.'))}};

/* formatting */
const dv=m=>(m/(S.du==='km'?1000:1609.344)).toFixed(2), sv=ms=>Math.round(ms*(S.su==='kmh'?3.6:2.23694)), su=()=>S.su==='kmh'?'km/h':'mph';
function gaugeColor(speed){if(speed>75)return '#ef4444';if(speed<40)return '#ff7a1a';const t=(speed-40)/35,a=[255,122,26],b=[245,211,74];return '#'+a.map((v,i)=>Math.round(v+(b[i]-v)*t).toString(16).padStart(2,'0')).join('')}
function updateGauge(mps){const speed=sv(mps||0),pct=Math.max(0,Math.min(1,speed/110)),angle=pct*180,color=gaugeColor((mps||0)*3.6);const arc=$('gauge-progress'),needle=$('gauge-needle'),hub=$('gauge-hub');if(!arc||!needle||!hub)return;arc.style.stroke=color;arc.style.strokeDashoffset=String(352*(1-pct));arc.style.filter='drop-shadow(0 0 6px '+color+')';needle.style.transform='rotate('+angle+'deg)';hub.style.fill=color;$('speed-unit').textContent=su().toUpperCase();}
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

/* fuel management */
let editingFuel=null;
const localInputDate=t=>{const d=new Date(t),p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes())};
const money=n=>'₹'+Number(n||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
function fuelSheet(f=null){editingFuel=f;$('fuel-title').textContent=f?'Edit fuel refill':'Add fuel refill';$('fuel-date').value=localInputDate(f?.date||Date.now());$('fuel-odo').value=f?.odometer??'';$('fuel-litres').value=f?.litres??'';$('fuel-paid').value=f?.paid??'';$('fuel-station').value=f?.station||'';$('fuel-notes').value=f?.notes||'';$('fuel-full').checked=f?.fullTank!==false;$('fuel-delete').hidden=!f;$('fuel-sheet').showModal()}
$('fuel-add').onclick=()=>fuelSheet();
$('fuel-save').onclick=async()=>{const date=new Date($('fuel-date').value).getTime(),odometer=Number($('fuel-odo').value),litres=Number($('fuel-litres').value),paid=Number($('fuel-paid').value);if(!Number.isFinite(date)||!Number.isFinite(odometer)||odometer<0||!Number.isFinite(litres)||litres<=0||!Number.isFinite(paid)||paid<=0)return toast('Enter a valid date, odometer, litres and amount');const f={id:editingFuel?.id||crypto.randomUUID(),date,odometer,litres,paid,station:$('fuel-station').value.trim(),notes:$('fuel-notes').value.trim(),fullTank:$('fuel-full').checked};try{await put('fuel',f);fuel=await all('fuel');$('fuel-sheet').close();fuelList();toast('Fuel refill saved')}catch{toast('Could not save fuel refill')}};
$('fuel-delete').onclick=async()=>{if(!editingFuel||!confirm('Delete this fuel refill?'))return;await del('fuel',editingFuel.id);fuel=await all('fuel');$('fuel-sheet').close();fuelList();toast('Fuel refill deleted')};
function fuelIntervals(){
  const ordered=[...fuel].sort((a,b)=>a.date-b.date),intervals=[];
  let baseline=null,litresSinceFull=0,costSinceFull=0;
  for(const f of ordered){
    if(baseline===null){if(f.fullTank){baseline=f.odometer;litresSinceFull=0;costSinceFull=0}continue}
    litresSinceFull+=Number(f.litres||0);costSinceFull+=Number(f.paid||0);
    if(f.fullTank){
      const km=Number(f.odometer)-Number(baseline);
      if(km>0&&litresSinceFull>0)intervals.push({id:f.id,date:f.date,km,litres:litresSinceFull,cost:costSinceFull,mileage:km/litresSinceFull,costPerKm:costSinceFull/km});
      baseline=f.odometer;litresSinceFull=0;costSinceFull=0;
    }
  }
  return intervals;
}
function fuelDashboard(intervals){
  const host=$('fuel-dashboard'),spent=fuel.reduce((n,f)=>n+Number(f.paid||0),0),now=new Date();
  const monthSpend=fuel.filter(f=>{const d=new Date(f.date);return d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()}).reduce((n,f)=>n+Number(f.paid||0),0);
  const totalKm=intervals.reduce((n,x)=>n+x.km,0),totalLitres=intervals.reduce((n,x)=>n+x.litres,0),intervalCost=intervals.reduce((n,x)=>n+x.cost,0);
  const average=totalLitres?totalKm/totalLitres:null,last=intervals.at(-1),best=intervals.length?Math.max(...intervals.map(x=>x.mileage)):null,costPerKm=totalKm?intervalCost/totalKm:null;
  if(!fuel.length){host.innerHTML='<div class="fuel-empty">Your fuel economy and spending insights will appear here after you record refills.</div>';return}
  const metric=(label,value)=>'<div class="fuel-metric"><small>'+label+'</small><div class="big">'+value+'</div></div>';
  host.innerHTML='<div class="fuel-section-title">Fuel economy</div><div class="fuel-metrics">'+
    metric('Average mileage',average?average.toFixed(1)+' km/L':'—')+
    metric('Latest mileage',last?last.mileage.toFixed(1)+' km/L':'—')+
    metric('Best mileage',best?best.toFixed(1)+' km/L':'—')+
    metric('Fuel cost / km',costPerKm?money(costPerKm):'—')+
    metric('This month',money(monthSpend))+
    metric('Total distance tracked',totalKm?totalKm.toFixed(0)+' km':'—')+
    '</div>'+
    (intervals.length?'<div class="fuel-chart"><b>Recent mileage</b>'+intervals.slice(-6).reverse().map(x=>'<div class="fuel-chart-row"><span>'+new Date(x.date).toLocaleDateString([],{day:"2-digit",month:"short"})+'</span><div class="fuel-bar"><span style="width:'+Math.max(4,Math.min(100,(x.mileage/Math.max(...intervals.map(y=>y.mileage)))*100))+'%"></span></div><b>'+x.mileage.toFixed(1)+'</b></div>')+'</div>':'<div class="fuel-empty">Complete a full-tank-to-full-tank cycle to see accurate mileage and cost-per-kilometre figures.</div>');
}
function fuelList(){
  const host=$('fuel-list');if(!host)return;host.innerHTML='';
  const ordered=[...fuel].sort((a,b)=>a.date-b.date),intervals=fuelIntervals(),mileage=new Map(intervals.map(x=>[x.id,x.mileage]));
  const spent=fuel.reduce((n,f)=>n+Number(f.paid||0),0),litres=fuel.reduce((n,f)=>n+Number(f.litres||0),0);
  $('fuel-spent').textContent=money(spent);$('fuel-summary').textContent=fuel.length+' refill'+(fuel.length===1?'':'s')+' · '+litres.toFixed(2)+' L total';
  fuelDashboard(intervals);
  if(!ordered.length){host.textContent='No fuel refills yet. Add your first refill to start tracking fuel expenses and mileage.';return}
  ordered.reverse().forEach(f=>{const b=document.createElement('button');b.className='card fuel-entry';b.innerHTML='<b>'+when(f.date)+' · '+money(f.paid)+'</b><small>'+f.odometer.toLocaleString('en-IN')+' km odometer · '+f.litres.toFixed(2)+' L · '+money(f.paid/f.litres)+'/L</small><small>'+esc(f.station||'Station not specified')+' · '+(f.fullTank?'Full tank':'Partial refill')+(mileage.has(f.id)?' · '+mileage.get(f.id).toFixed(1)+' km/L':'')+'</small>'+(f.notes?'<small>'+esc(f.notes)+'</small>':'');b.onclick=()=>fuelSheet(f);host.append(b)})
}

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
  $('dbtn').innerHTML='';button('Delete ride',async()=>{if(!confirm('Delete this ride?'))return;await del('rides',r.id);rides=await all('rides');$('detail').close();list()},'bad');
}
function place(p){
  $('dinfo').innerHTML=`<h3>${esc(p.name)}</h3><p>${esc(p.note)}</p><small>${when(p.date)}, ${ll(p)}</small>`;showMap();dot([p.lat,p.lng],'#ff7a1a',esc(p.name)).addTo(dg);dmap.setView([p.lat,p.lng],16);
  $('dbtn').innerHTML='';button('Directions in Apple Maps',()=>location.href=`https://maps.apple.com/?daddr=${p.lat},${p.lng}&dirflg=d`,'go');button('Edit or delete',()=>{$('detail').close();sheet(p)});
}

/* full backup export and import */
async function save(name,type,content){const f=new File([content],name,{type});try{if(navigator.canShare?.({files:[f]}))return await navigator.share({files:[f]})}catch(e){if(e.name==='AbortError')return}const a=document.createElement('a');a.href=URL.createObjectURL(f);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500)}
$('backup-export').onclick=async()=>{try{const b={app:'MotoLog',version:1,exportedAt:new Date().toISOString(),settings:S,rides:await all('rides'),pins:await all('pins'),fuel:await all('fuel'),currentRide:await tx('kv','readonly',o=>o.get('current'))||null};await save('motolog-backup.json','application/json',JSON.stringify(b,null,2));toast('Backup exported')}catch(e){toast('Could not create backup')}};
$('backup-import').onclick=()=>$('backup-file').click();
$('backup-file').onchange=async e=>{const file=e.target.files?.[0];if(!file)return;try{const b=JSON.parse(await file.text());if(b.app!=='MotoLog'||b.version!==1||!Array.isArray(b.rides)||!Array.isArray(b.pins)||!Array.isArray(b.fuel)||![...b.rides,...b.pins,...b.fuel].every(x=>x&&typeof x==='object'&&x.id!==undefined))throw new Error('Invalid backup');if(!confirm('Import this MotoLog backup? This replaces rides, saved places, fuel records and the current ride on this device. Export a backup first if you want to keep current data.'))return;await new Promise((resolve,reject)=>{const t=db.transaction(['rides','pins','fuel','kv'],'readwrite');['rides','pins','fuel','kv'].forEach(n=>t.objectStore(n).clear());['rides','pins','fuel'].forEach(n=>b[n].forEach(x=>t.objectStore(n).put(x)));if(b.currentRide)t.objectStore('kv').put(b.currentRide);t.oncomplete=resolve;t.onerror=t.onabort=()=>reject(t.error)});rides=await all('rides');pins=await all('pins');fuel=await all('fuel');ride=b.currentRide||null;['du','su','sens','delay','theme'].forEach(k=>{if(b.settings&&b.settings[k]!==undefined)S[k]=b.settings[k];if($(k))$(k).value=S[k]});localStorage.setItem('motolog',JSON.stringify(S));theme();trail.clearLayers();if(ride){ride.gap=true;drawRoute(trail,ride)}drawPins();paint();list();fuelList();toast('Backup imported successfully')}catch(err){toast('Import failed: invalid or unreadable backup')}finally{e.target.value=''}};
$('clear').onclick=async()=>{if(!confirm('Delete ALL ride history? This cannot be undone.'))return;await tx('rides','readwrite',o=>o.clear());rides=[];list();toast('History cleared')};

/* settings and navigation */
const theme=()=>document.documentElement.className=S.theme;
Object.keys(S).forEach(k=>{$(k).value=S[k];$(k).onchange=e=>{S[k]=e.target.value;try{localStorage.setItem('motolog',JSON.stringify(S))}catch{}theme();paint();list()}});
$('ask').onclick=()=>navigator.geolocation.getCurrentPosition(g=>{$('perm').textContent='granted';onFix(g)},gpsError,{enableHighAccuracy:true});
navigator.permissions?.query({name:'geolocation'}).then(s=>{$('perm').textContent=s.state;s.onchange=()=>$('perm').textContent=s.state}).catch(()=>{});
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{const v=b.dataset.v;document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('on',x===b));document.querySelectorAll('section').forEach(s=>s.classList.toggle('on',s.id==='view-'+v));
  if(v==='home')$('view-home').append(mapEl);if(v==='map')$('view-map').prepend(mapEl);if(v==='history')list();if(v==='fuel')fuelList();setTimeout(()=>map.invalidateSize(),50)});
$('recentre').onclick=()=>{follow=true;last?map.setView(last,17):startWatch()};
(async()=>{theme();$('main').disabled=true;
  try{db=await open();rides=await all('rides');pins=await all('pins');fuel=await all('fuel');ride=await tx('kv','readonly',o=>o.get('current'))||null}catch{return warn('Storage unavailable. Leave Private Browsing and reload.')}
  $('main').disabled=false;navigator.storage?.persist?.();
  if(ride){ride.gap=true;drawRoute(trail,ride);toast('Ride restored. Distance during the gap was not recorded.');wake()}
  drawPins();paint();list();fuelList();startWatch();
  navigator.serviceWorker?.register('sw.js').catch(()=>{});
})();
