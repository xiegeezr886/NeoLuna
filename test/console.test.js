import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {get as httpGet} from 'node:http';
import {createServer as createListener} from 'node:net';
import {mkdirSync,writeFileSync,utimesSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {Store} from '../src/store.js';
import {temporary} from './helpers.js';
import {snapshot,observation,qrState} from '../src/console-data.js';
import {createConsole} from '../scripts/console.js';

test('console accounts, hourly counts, pending state and event metadata stay isolated', t=>{
  const dir=temporary(t),src={dir,backend:'acidify',account:'10001',heartbeat:15000},now=Date.UTC(2026,11,2,4,5);
  assert.equal(snapshot(src,now).totals,null);
  const path=join(dir,'messages.sqlite'),s=new Store(path,'acidify:10001');
  const ref={scene:'private',peer:'1234567',sender:'1234567',sequence:'9',time:now/1000,message:[{type:'text',data:{text:'secret-sentinel'}}]};
  s.receive(ref,id=>({post_type:'message',message_type:'private',message_id:id,time:ref.time,message:ref.message}));
  s.enqueueEvent({post_type:'notice',time:ref.time,comment:'secret-notice'});
  s.markSent(s.pending().id);
  s.saveMessage({...ref,sequence:'10'}); // local outbound snapshots do not count as received
  s.close();
  const other=new Store(path,'acidify:99999');other.receive(ref,id=>({message_id:id,time:ref.time}));other.close();
  const view=snapshot(src,now);
  assert.deepEqual(view.totals,{received:1,pending:1,actions:0,requests:0});
  assert.equal(view.buckets.length,24);assert.equal(view.buckets.at(-1).count,1);
  assert.equal(view.events.find(e=>e.type==='message').written,true);
  assert.doesNotMatch(JSON.stringify(view),/secret-|1234567|99999/);
});

test('old or unrelated log writes never turn an old heartbeat into an online state',t=>{
  const dir=temporary(t),s={dir,backend:'acidify',heartbeat:1000},f=join(dir,'live-test.log'),now=Date.now();
  const beat='{"type":"status","online":true}';
  writeFileSync(f,'\ufeff'+beat+'\r\n','utf16le');utimesSync(f,new Date(now-60000),new Date(now-60000));
  assert.equal(observation(s,now).state,'unknown');
  utimesSync(f,new Date(now-500),new Date(now-500));assert.equal(observation(s,now).state,'online');
  writeFileSync(f,beat+'\n{"type":"message_received"}\n');
  assert.equal(observation(s,Date.now()).state,'unknown');
  writeFileSync(f,beat+'\n{"type":"disconnected"}\n');
  assert.equal(observation(s,Date.now()).state,'offline');
});

// A front-end build in the exact shape the console exposes, plus one file it must never serve.
function uiBuild(t){
  const root=temporary(t);mkdirSync(join(root,'assets'));
  for(const file of ['index.html','assets/app.js','assets/index.css','logo.png','favicon.svg','LICENSE.txt','assets/private.json'])
    writeFileSync(join(root,file),'fixture: '+file);
  return root;
}

test('console serves only the front-end\'s public files and same-origin local read APIs',async t=>{
  const srv=createConsole({dir:temporary(t),backend:'acidify',account:'10001'},uiBuild(t));srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>new Promise(done=>srv.close(done)));const base='http://127.0.0.1:'+srv.address().port;
  const api='/api/overview',h={'X-NeoLuna-Console':'1'};
  for(const [path,file,type] of [['/','index.html',/html/],['/assets/app.js','assets/app.js',/javascript/],['/assets/index.css','assets/index.css',/text\/css/],['/logo.png','logo.png',/image\/png/],['/favicon.svg','favicon.svg',/svg/],['/LICENSE.txt','LICENSE.txt',/text\/plain/]]){
    const res=await fetch(base+path);assert.equal(res.status,200);assert.equal(await res.text(),'fixture: '+file);assert.match(res.headers.get('Content-Type'),type);
  }
  for(const path of ['/assets/private.json','/assets/app.js.map','/ui.js','/credentials.sqlite'])assert.equal((await fetch(base+path)).status,404);
  assert.equal((await fetch(base+api)).status,403);
  assert.equal((await fetch(base+api,{headers:{...h,Origin:'https://example.org'}})).status,403);
  // fetch normalizes Host; use a raw HTTP client to exercise the actual wire header.
  const wrongHost = await new Promise((done,fail)=>httpGet(base+api,{headers:{...h,Host:'other.invalid'}},res=>{res.resume();done(res.statusCode);}).on('error',fail));
  assert.equal(wrongHost,403);
  assert.equal((await fetch(base+api,{method:'POST',headers:h})).status,405);
  assert.equal((await(await fetch(base+api,{headers:h})).json()).observation.state,'unknown');
  assert.ok((await(await fetch(base+'/api/actions',{headers:h})).json()).some(x=>x.name==='get_group_info'));
  const check=await(await fetch(base+'/api/check',{headers:h})).json();
  assert.equal(check.tcp,'skipped');assert.equal(check.storage,'missing');
});

test('console self-test measures local port availability independently of account status',async t=>{
  const listener=createListener(socket=>socket.end());
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const source={dir:temporary(t),backend:'acidify',account:'10001',localWsPort:listener.address().port},ui=uiBuild(t);
  t.after(()=>listener.listening?new Promise(done=>listener.close(done)):undefined);
  async function probe(){
    const srv=createConsole(source,ui);srv.listen(0,'127.0.0.1');await once(srv,'listening');
    try {
      const res=await fetch('http://127.0.0.1:'+srv.address().port+'/api/check',{headers:{'X-NeoLuna-Console':'1'}});
      assert.equal(res.status,200);return await res.json();
    } finally { await new Promise(done=>srv.close(done)); }
  }
  const up=await probe();assert.equal(up.tcp,'reachable');assert.equal(up.state,'unknown');
  await new Promise(done=>listener.close(done));
  assert.equal((await probe()).tcp,'unreachable');
});

test('console serves its interfaces without a front-end build, and refuses an incomplete one',async t=>{
  const source={dir:temporary(t),backend:'acidify',account:'10001'},partial=temporary(t);
  writeFileSync(join(partial,'index.html'),'fixture: index.html');
  assert.throws(()=>createConsole(source,partial),'a directory that is not a complete build is refused');
  // The desktop app draws its own console and needs only the interfaces.
  const srv=createConsole(source);srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>new Promise(done=>srv.close(done)));
  const base='http://127.0.0.1:'+srv.address().port,h={'X-NeoLuna-Console':'1'};
  assert.equal((await fetch(base+'/')).status,404,'there is no page without a front-end build');
  assert.equal((await(await fetch(base+'/api/overview',{headers:h})).json()).account,'•••• 0001');
});

// The desktop app learns about a QR from the file the worker writes and the
// snapshot that says what kind of QR it is; the gateway learns from the same
// server whether that app is listening.
test('console reports the QR a human has to scan, and whether the desktop app is listening',async t=>{
  const dir=temporary(t),source={dir,backend:'acidify',account:'10001'},now=Date.now();
  assert.deepEqual(qrState(source,now),{present:false,since:null,challenge:false,deadline_at:null,image:null});
  const png=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
  const qr=join(dir,'login-qr.png');
  writeFileSync(qr,png);
  const login=qrState(source,now);
  assert.equal(login.present,true);assert.equal(login.challenge,false);assert.equal(login.deadline_at,null);
  assert.equal(login.image,'data:image/png;base64,'+png.toString('base64'));
  assert.ok(Number.isFinite(login.since));
  // An earlier run's snapshot may still say "blocking"; a deadline in the past is not a live challenge.
  writeFileSync(join(dir,'session-health.json'),JSON.stringify({verification:{blocking:true,deadline_at:now-1000}}));
  assert.equal(qrState(source,now).challenge,false);assert.equal(qrState(source,now).deadline_at,null);
  writeFileSync(join(dir,'session-health.json'),JSON.stringify({verification:{blocking:true,deadline_at:now+180000}}));
  const demand=qrState(source,now);
  assert.equal(demand.challenge,true);assert.equal(demand.deadline_at,now+180000);
  // JSON never carries the file path, only the image.
  assert.doesNotMatch(JSON.stringify(demand),/login-qr|\\\\|\/tmp|Users/);
  writeFileSync(qr,'');   // a half-written or emptied file is not a QR
  assert.equal(qrState(source,now).present,false);
  writeFileSync(qr,png);rmSync(qr);
  assert.equal(qrState(source,now).present,false);

  writeFileSync(qr,png);  // a live challenge again
  const srv=createConsole(source,uiBuild(t));srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>new Promise(done=>srv.close(done)));
  const base='http://127.0.0.1:'+srv.address().port,h={'X-NeoLuna-Console':'1'};
  const get=async path=>(await fetch(base+path,{headers:h})).json();
  assert.equal((await get('/api/desktop')).listening,false,'nothing has polled yet');
  assert.equal((await get('/api/qr')).present,true);
  assert.equal((await get('/api/desktop')).listening,true,'a poll is how the app says it is there');
  assert.equal((await fetch(base+'/api/qr')).status,403,'the header is still required');
  writeFileSync(join(dir,'login-qr.png'),png);
  const served=await get('/api/qr');
  assert.equal(served.challenge,true);assert.match(served.image,/^data:image\/png;base64,/);
});
