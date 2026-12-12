const $ = id => document.getElementById(id);
async function api(url, options={}) {
  const res = await fetch(url, { credentials:'same-origin', headers:{'Content-Type':'application/json',...(options.headers||{})}, ...options });
  const data = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function message(id,text,error=false){const el=$(id);el.textContent=text;el.classList.remove('hidden','error');if(error)el.classList.add('error');}
function fmtDate(v){return v?new Date(v).toLocaleString('en-GB',{timeZone:'Asia/Dhaka'}):'—'}
function card(p){const el=document.createElement('article');el.className='post';const top=document.createElement('div');top.className='post-top';const left=document.createElement('div');const h=document.createElement('h4');h.textContent=p.title||p.category;const meta=document.createElement('p');meta.textContent=`${p.category} · ${fmtDate(p.published_at||p.created_at)}${p.pair?' · '+p.pair+' Perp':''}`;left.append(h,meta);const badge=document.createElement('span');badge.className='status '+p.status;badge.textContent=p.status;top.append(left,badge);const body=document.createElement('p');body.textContent=(p.body||'').slice(0,360);el.append(top,body);if(p.post_url){const a=document.createElement('a');a.href=p.post_url;a.target='_blank';a.rel='noopener';a.textContent='Open Binance Square post ↗';el.append(a)}if(p.error){const e=document.createElement('p');e.textContent='Error: '+p.error;e.style.color='var(--red)';el.append(e)}return el;}
async function refresh(){
  const [stats,posts]=await Promise.all([api('/api/stats'),api('/api/posts?limit=50')]);
  $('today').textContent=stats.today||0;$('published').textContent=stats.published||0;$('failed').textContent=stats.failed||0;$('scheduled').textContent=stats.scheduled||3;
  $('automationText').textContent=stats.automation?'Running':'Paused';$('autoToggle').checked=stats.automation;
  $('latestText').textContent=stats.latest?`${stats.latest.title} · ${stats.latest.status}`:'No posts yet.';
  $('latestList').replaceChildren(...posts.slice(0,5).map(card));$('historyList').replaceChildren(...posts.map(card));
}
async function loadSettings(){
 const s=await api('/api/settings');
 for(const id of ['geminiModel','imageModel','dailyMax','affiliateUrl'])$(id).value=s[id]??'';
 $('imageEnabled').checked=s.imageEnabled;
 $('binanceSquareKey').placeholder=s.binanceConnected?`Saved: ${s.binanceSquareKey} (leave blank to keep)`:'Paste Square posting key';
 $('geminiApiKey').placeholder=s.geminiConnected?`Saved: ${s.geminiApiKey} (leave blank to keep)`:'Paste Gemini API key';
}
async function boot(){
 try{await api('/api/stats');$('login').classList.add('hidden');$('app').classList.remove('hidden');await refresh();await loadSettings();}
 catch{$('login').classList.remove('hidden');$('app').classList.add('hidden');}
}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/login',{method:'POST',body:JSON.stringify({password:$('password').value})});$('password').value='';$('loginError').textContent='';await boot()}catch(err){$('loginError').textContent=err.message}});
$('logout').onclick=async()=>{await api('/api/logout',{method:'POST'});location.reload()};
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x===b));['overview','history','settings'].forEach(id=>$(id).classList.toggle('hidden',id!==b.dataset.tab));});
$('autoToggle').onchange=async e=>{try{await api('/api/automation',{method:'POST',body:JSON.stringify({enabled:e.target.checked})});await refresh()}catch(err){message('actionMessage',err.message,true)}};
document.querySelectorAll('[data-category]').forEach(b=>b.onclick=async()=>{b.disabled=true;b.textContent='Generating & publishing…';try{const r=await api('/api/run-now',{method:'POST',body:JSON.stringify({category:b.dataset.category})});message('actionMessage',r.skipped?r.reason:`Published: ${r.title||'Post created'}`);await refresh()}catch(err){message('actionMessage',err.message,true)}finally{b.disabled=false;b.textContent=b.dataset.category}});
$('refresh').onclick=$('refreshHistory').onclick=refresh;
$('settingsForm').onsubmit=async e=>{e.preventDefault();const data={};for(const id of ['binanceSquareKey','geminiApiKey'])if($(id).value)data[id]=$(id).value;for(const id of ['geminiModel','imageModel','dailyMax','affiliateUrl'])data[id]=$(id).value;data.imageEnabled=$('imageEnabled').checked;try{await api('/api/settings',{method:'POST',body:JSON.stringify(data)});$('binanceSquareKey').value='';$('geminiApiKey').value='';await loadSettings();message('settingsMessage','Settings saved securely.')}catch(err){message('settingsMessage',err.message,true)}};
$('testGemini').onclick=async()=>{try{const r=await api('/api/test-gemini',{method:'POST',body:'{}'});message('settingsMessage',r.result)}catch(e){message('settingsMessage',e.message,true)}};
$('testBinance').onclick=async()=>{try{const r=await api('/api/test-binance',{method:'POST',body:'{}'});message('settingsMessage',r.result)}catch(e){message('settingsMessage',e.message,true)}};
if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
boot();
