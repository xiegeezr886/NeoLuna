'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const paths={panel:'M3 5h18v14H3z M9 5v14',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',logs:'M4 4h16v16H4z M7 8l3 3-3 3 M12 15h5',box:'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9',sliders:'M4 7h8m5 0h3M4 17h3m5 0h8 M12 5h5v4h-5z M7 15h5v4H7z',refresh:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5 M4 14a8 8 0 0 0 14 4l3-3m0 5v-5h-5',moon:'M20 15a8.5 8.5 0 0 1-11-11A9 9 0 1 0 20 15z',sun:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',radio:'M5 5a10 10 0 0 0 0 14M8 8a6 6 0 0 0 0 8m11-11a10 10 0 0 1 0 14m-3-11a6 6 0 0 1 0 8 M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z',arrow:'M4 12h15m-5-5 5 5-5 5',menu:'M3 5h18M3 12h18M3 19h18',message:'M4 4h16v12H9l-5 4z M8 9h8',pulse:'M2 12h5l3-7 4 14 3-7h5',queue:'M3 5h16v5H3z M3 14h16v5H3z M6 7.5h2m-2 9h2',user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M4 21v-2a8 8 0 0 1 16 0v2',server:'M3 4h18v6H3z M3 14h18v6H3z M6 7h2m-2 10h2',download:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',x:'M5 5l14 14M5 19L19 5',bell:'M4 16l2-3V9a6 6 0 0 1 12 0v4l2 3z M10 20h4',info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 11v5m0-9v1'};
const icon=n=>'<svg aria-hidden="true" class="ico" viewBox="0 0 24 24"><path d="'+paths[n]+'"/></svg>';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const routes={overview:['总览','grid'],events:['事件日志','logs'],actions:['动作目录','box'],settings:['控制台设置','sliders']};
const stateNames={online:'账号在线',offline:'观测离线',unknown:'无近期心跳',mock:'模拟模式'};
let data=null,catalog=null,fetching=false,catPending=false,failed=false,timer,route='overview',selected=null;
function pref(k,f){try{return localStorage.getItem('nlconsole.'+k)??f;}catch{return f;}}
function save(k,v){try{localStorage.setItem('nlconsole.'+k,v);}catch{}}
const choose=(v,allowed,f)=>allowed.includes(v)?v:f;
let range=Number(choose(pref('range','24'),['6','12','24'],'24'));
let appearance=choose(pref('theme','light'),['light','dark','system'],'light');
let interval=Number(choose(pref('interval','5'),['0','5','15','30'],'5'));
const media=matchMedia('(prefers-color-scheme:dark)');
const time=(ms,opts)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',...opts}).format(new Date(ms));
const short=ms=>time(ms,{hour:'2-digit',minute:'2-digit'});
function skin(){const dark=appearance==='dark'||(appearance==='system'&&media.matches);document.documentElement.dataset.theme=dark?'dark':'light';$('#theme').innerHTML=icon(dark?'sun':'moon');$('#appearance').value=appearance;}
function useTheme(v){appearance=v;save('theme',v);skin();}
function menu(show){
 const wasOpen=document.body.classList.contains('menuopen');
 document.body.classList.toggle('menuopen',show);$('#veil').hidden=!show;$('#menu').setAttribute('aria-expanded',String(show));
 if(show)$('#nav [aria-current="page"]')?.focus();
 else if(wasOpen)$('#menu').focus();
}
function navigate(){const key=location.hash.slice(1);route=Object.hasOwn(routes,key)?key:'overview';for(const el of $$('.page'))el.hidden=el.id!=='page-'+route;
 for(const el of $$('.navbtn')){if(el.dataset.route===route)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');}
 $('#crumb').textContent=routes[route][0];document.title=routes[route][0]+' · NeoLuna';menu(false);
 if(route==='actions')void loadCatalog();if(route==='events')renderEvents();window.scrollTo(0,0);}
function renderOverview(){
 const t=data?.totals,obs=data?.observation?.state??'unknown',status=failed?'读取中断':stateNames[obs]??stateNames.unknown;
 $('#status').textContent=status;$('#status').className='badge '+(!failed&&obs==='online'?'online':'');
 $('#backend').textContent=data?.backend==='mock'?'模拟网关':'外置网关';
 $('#build').textContent=data?'Gateway · v'+data.version:'NeoLuna Gateway';
 const kv=[['累计收信',t?.received,'message','本地已记录的接收消息'],['动作记录',t?.actions,'pulse','已记入操作日志'],['待投递事件',t?.pending,'queue','等待写入 OneBot 连接'],['待处理申请',t?.requests,'user','待处理的好友或群申请']];
 $('#metrics').innerHTML=kv.map(([label,val,ico,sub])=>'<article class="metric"><div class="mhead">'+label+'<i>'+icon(ico)+'</i></div><strong>'+esc(val?.toLocaleString('zh-CN')??'—')+'</strong><small>'+sub+'</small></article>').join('');
 const facts=[['运行后端',data?.backend==='mock'?'Mock · 模拟':data?.backend==='acidify'?'Acidify · 外置':'—'],['当前账号',data?.account??'—'],['协议标准','OneBot v11'],['本地存储',({ready:'可读取',missing:'尚无数据库',unavailable:'暂不可读'})[data?.storage]??'—']];
 $('#nodefacts').innerHTML=facts.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v)+'</dd></div>').join('');
 $('#updated').textContent=data?'上次读取 '+time(data.at,{hour:'2-digit',minute:'2-digit',second:'2-digit'})+' · 北京时间':'尚未取得数据';
 $('#alert').textContent=failed?'无法连接控制台服务。当前保留上次读取的统计，可点击刷新重试。':data?.storage==='missing'?'此配置还没有消息数据库。启动对应网关后即可查看统计。':data?.storage==='unavailable'?'消息数据库暂时不可读，请稍后刷新。':'';
 drawChart();$('#recent').innerHTML=eventList((data?.events??[]).slice(0,4));}
function drawChart(){
 const a=data?.buckets?.slice(-range)??[];$('#ranges').innerHTML=[6,12,24].map(h=>'<button aria-label="最近 '+h+' 小时" aria-pressed="'+(h===range)+'" data-range="'+h+'">'+h+'h</button>').join('');
 $('#periodCount').textContent=a.length?a.reduce((s,v)=>s+v.count,0):'—';
 if(!a.length){$('#chart').innerHTML='<div class="empty">暂无流量数据</div>';return;}
 const W=550,H=142,left=30,right=532,top=9,base=115,max=Math.max(2,...a.map(v=>v.count)), ceiling=max+(max%2);
 const xp=i=>left+i*(right-left)/(a.length-1),yp=n=>base-n/ceiling*(base-top);
 const pts=a.map((v,i)=>xp(i).toFixed(1)+','+yp(v.count).toFixed(1)),axis=[0,ceiling/2,ceiling].map(n=>'<line class="guide" x1="'+left+'" x2="'+right+'" y1="'+yp(n)+'" y2="'+yp(n)+'"/><text x="0" y="'+(yp(n)+3)+'">'+n+'</text>').join('');
 const ticks=[0,Math.round((a.length-1)/3),Math.round(2*(a.length-1)/3),a.length-1].map(i=>'<text x="'+xp(i)+'" text-anchor="middle" y="137">'+short(a[i].at)+'</text>').join('');
 const dots=a.map((v,i)=>'<circle cx="'+xp(i)+'" cy="'+yp(v.count)+'" r="'+(v.count?'3.4':'1.7')+'"><title>'+short(v.at)+'：'+v.count+' 条</title></circle>').join('');
 $('#chart').innerHTML='<svg class="plot" viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" role="img" aria-label="最近 '+range+' 小时逐小时接收量，共 '+a.reduce((s,v)=>s+v.count,0)+' 条"><defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#39a6d4" stop-opacity=".27"/><stop offset="1" stop-color="#39a6d4" stop-opacity=".02"/></linearGradient></defs>'+axis+'<polygon fill="url(#area)" points="'+left+','+base+' '+pts.join(' ')+' '+right+','+base+'"/><polyline class="trace" points="'+pts.join(' ')+'"/>'+dots+ticks+'</svg>';
}
function label(e){return e.type==='message'?({private:'收到私聊消息',group:'收到群消息'})[e.scene]??'收到消息':({notice:'通知事件',request:'申请事件',diagnostic:'网关诊断',event:'网关事件'})[e.type]??'网关事件';}
function eventList(arr){if(!arr.length)return '<div class="empty">'+(data?.storage==='ready'?'此范围内没有已记录的事件':'暂无可用事件记录')+'</div>';
 return '<div class="events">'+arr.map(e=>'<div class="event"><span class="eicon">'+icon(({message:'message',notice:'bell',request:'user',diagnostic:'info'})[e.type]??'pulse')+'</span><div><strong>'+esc(label(e))+'</strong><small>'+esc([e.messageId!=null?'消息 #'+e.messageId:null,e.written===true?'已写入 OneBot':e.written===false?'待投递':'诊断记录'].filter(Boolean).join(' · '))+'</small></div><time>'+esc(time(e.time*1000,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}))+'</time></div>').join('')+'</div>';}
const filteredEvents=()=> (data?.events??[]).filter(e=>$('#eventFilter').value==='all'||e.type===$('#eventFilter').value);
function renderEvents(){const a=filteredEvents();$('#eventRows').innerHTML=eventList(a);$('#export').disabled=!a.length;}
async function json(url){const response=await fetch(url,{headers:{'X-NeoLuna-Console':'1'},cache:'no-store',signal:AbortSignal.timeout(6000)});if(!response.ok)throw Error();return response.json();}
async function refresh(){if(fetching)return;fetching=true;$('#refresh').classList.add('spin');try{data=await json('/api/overview');failed=false;}catch{failed=true;}finally{fetching=false;$('#refresh').classList.remove('spin');renderOverview();renderEvents();if(route==='actions'&&!catalog)void loadCatalog();}}
function schedule(){clearInterval(timer);if(interval)timer=setInterval(()=>{if(!document.hidden)void refresh();},interval*1000);}
async function loadCatalog(){if(catPending)return;if(!catalog){catPending=true;try{catalog=await json('/api/actions');}catch{$('#library').innerHTML='<div class="empty">动作目录暂不可用，点击顶部刷新重试。</div>';return;}finally{catPending=false;}}renderActions();}
function renderActions(){if(!catalog)return;const q=$('#search').value.trim().toLowerCase(),mode=$('#mode').value;
 const rows=catalog.filter(a=>(mode==='all'||a.mode===mode)&&[a.name,...a.params.map(p=>p.name)].some(s=>s.toLowerCase().includes(q)));
 $('#count').textContent='显示 '+rows.length+' / '+catalog.length+' 个扩展动作';
 $('#library').innerHTML=rows.map(a=>'<button class="actionrow" data-action="'+esc(a.name)+'"><code>'+esc(a.name)+'</code><span class="pill '+a.mode+'">'+(a.mode==='write'?'写入':'读取')+' ›</span></button>').join('')||'<div class="empty">没有匹配的动作</div>';}
function details(name){selected=catalog?.find(a=>a.name===name);if(!selected)return;$('#detailName').textContent=selected.name;$('#params').textContent=selected.params.length?selected.params.map(p=>p.name+'（'+(p.required?'必填':'可选')+'）').join('、'):'此动作无需参数。';$('#sample').textContent=JSON.stringify({action:selected.name,params:Object.fromEntries(selected.params.filter(p=>p.required).map(p=>[p.name,'<'+p.name+'>']))},null,2);$('#copy').textContent='复制请求模板';$('#detail').showModal();}
$$('[data-icon]').forEach(e=>{e.innerHTML=icon(e.dataset.icon);});
$('#nav').innerHTML=Object.entries(routes).map(([id,[label,ico]])=>'<a class="navbtn" data-route="'+id+'" href="#'+id+'">'+icon(ico)+label+'</a>').join('');
$('#theme').onclick=()=>useTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');
$('#appearance').onchange=e=>useTheme(e.target.value);
media.addEventListener('change',skin);skin();$('#interval').value=interval;$('#interval').onchange=e=>{interval=Number(e.target.value);save('interval',interval);schedule();if(interval)void refresh();};
$('#menu').onclick=()=>menu(!document.body.classList.contains('menuopen'));$('#veil').onclick=()=>menu(false);
$('#nav').addEventListener('click',e=>{if(e.target.closest('a'))menu(false);});
$('.skip').onclick=e=>{e.preventDefault();$('#main').focus();};
matchMedia('(max-width:780px)').addEventListener('change',()=>menu(false));
document.addEventListener('keydown',e=>{if(e.key==='Escape')menu(false);});
document.addEventListener('click',e=>{const go=e.target.closest('[data-go]'),r=e.target.closest('[data-range]'),a=e.target.closest('[data-action]');if(go)location.hash=go.dataset.go;if(r){range=Number(r.dataset.range);save('range',range);drawChart();$('#ranges [aria-pressed="true"]').focus();}if(a)details(a.dataset.action);});
$('#search').oninput=renderActions;$('#mode').onchange=renderActions;$('#eventFilter').onchange=renderEvents;
$('#export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(filteredEvents(),null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='neoluna-events.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('#close').onclick=()=>$('#detail').close();$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText($('#sample').textContent);$('#copy').textContent='已复制';}catch{const r=document.createRange();r.selectNodeContents($('#sample'));getSelection().removeAllRanges();getSelection().addRange(r);$('#copy').textContent='已选中，可按 Ctrl+C';}};
$('#refresh').onclick=refresh;window.addEventListener('hashchange',navigate);document.addEventListener('visibilitychange',()=>{if(!document.hidden&&interval)void refresh();});
$('#check').onclick=async()=>{const b=$('#check');b.disabled=true;$('#probeResult').textContent='正在检查本地节点…';$('#probe').showModal();try{const r=await json('/api/check');const list=[['OneBot 本地端口',({reachable:'可连接',unreachable:'未连接',skipped:'未配置回环端点'})[r.tcp]],['消息存储',({ready:'可读取',missing:'尚无数据库',unavailable:'暂不可读'})[r.storage]],['账号观测',stateNames[r.state]]];$('#probeResult').innerHTML='<dl class="facts">'+list.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';}catch{$('#probeResult').textContent='自检失败，请检查控制台服务。';}finally{b.disabled=false;}};
$('#probeClose').onclick=()=>$('#probe').close();
navigate();renderOverview();schedule();void refresh();
