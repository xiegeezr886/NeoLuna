import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {get as httpGet} from 'node:http';
import {createServer as createListener} from 'node:net';
import {mkdirSync,writeFileSync,utimesSync} from 'node:fs';
import {join} from 'node:path';
import {Store} from '../src/store.js';
import {temporary} from './helpers.js';
import {snapshot,observation} from '../src/console-data.js';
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

test('console serves only bundled pages and same-origin local read APIs',async t=>{
  const srv=createConsole({dir:temporary(t),backend:'mock',account:'10001'});srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>new Promise(done=>srv.close(done)));const base='http://127.0.0.1:'+srv.address().port;
  const api='/api/overview',h={'X-NeoLuna-Console':'1'};
  for(const path of ['/','/ui.css','/ui.js','/mark.svg','/orbit.svg'])assert.equal((await fetch(base+path)).status,200);
  assert.equal((await fetch(base+'/credentials.sqlite')).status,404);
  assert.equal((await fetch(base+api)).status,403);
  assert.equal((await fetch(base+api,{headers:{...h,Origin:'https://example.org'}})).status,403);
  // fetch normalizes Host; use a raw HTTP client to exercise the actual wire header.
  const wrongHost = await new Promise((done,fail)=>httpGet(base+api,{headers:{...h,Host:'other.invalid'}},res=>{res.resume();done(res.statusCode);}).on('error',fail));
  assert.equal(wrongHost,403);
  assert.equal((await fetch(base+api,{method:'POST',headers:h})).status,405);
  assert.equal((await(await fetch(base+api,{headers:h})).json()).observation.state,'mock');
  assert.ok((await(await fetch(base+'/api/actions',{headers:h})).json()).some(x=>x.name==='get_group_info'));
  const check=await(await fetch(base+'/api/check',{headers:h})).json();
  assert.equal(check.tcp,'skipped');assert.equal(check.storage,'missing');
});

test('console self-test measures local port availability independently of account status',async t=>{
  const listener=createListener(socket=>socket.end());
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const source={dir:temporary(t),backend:'acidify',account:'10001',localWsPort:listener.address().port};
  t.after(()=>listener.listening?new Promise(done=>listener.close(done)):undefined);
  async function probe(){
    const srv=createConsole(source);srv.listen(0,'127.0.0.1');await once(srv,'listening');
    try {
      const res=await fetch('http://127.0.0.1:'+srv.address().port+'/api/check',{headers:{'X-NeoLuna-Console':'1'}});
      assert.equal(res.status,200);return await res.json();
    } finally { await new Promise(done=>srv.close(done)); }
  }
  const up=await probe();assert.equal(up.tcp,'reachable');assert.equal(up.state,'unknown');
  await new Promise(done=>listener.close(done));
  assert.equal((await probe()).tcp,'unreachable');
});

test('local console build replaces the page without exposing its source or adding API permissions',async t=>{
  const root=temporary(t);mkdirSync(join(root,'assets'));
  for(const file of ['index.html','assets/app.js','assets/index.css','logo.png','favicon.svg','LICENSE.txt','assets/private.json'])
    writeFileSync(join(root,file),'fixture: '+file);
  const srv=createConsole({dir:root,account:'10001',backend:'mock'},root);
  srv.listen(0,'127.0.0.1');await once(srv,'listening');t.after(()=>new Promise(done=>srv.close(done)));
  const base='http://127.0.0.1:'+srv.address().port;
  assert.equal(await (await fetch(base+'/')).text(),'fixture: index.html');
  assert.match((await fetch(base+'/assets/app.js')).headers.get('Content-Type'),/javascript/);
  for(const p of ['/ui.js','/assets/private.json','/api/inject','/src/main.tsx'])assert.equal((await fetch(base+p)).status,404);
  assert.equal((await fetch(base+'/api/overview')).status,403);
  assert.equal((await fetch(base+'/api/overview',{method:'POST'})).status,405);
});
