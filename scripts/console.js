import http from 'node:http';
import { connect } from 'node:net';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshot, sourceConfig, actionCatalog, qrState } from '../src/console-data.js';

// The console ships no page of its own: it serves one pre-built front-end.
// Expose only its named public files, never the build directory itself,
// source maps, configurations or neighbouring data.
function uiAssets(directory) {
  const root=realpathSync(directory), result=new Map();
  for (const [url,file,type] of [
    ['/','index.html','text/html; charset=utf-8'],
    ['/assets/app.js','assets/app.js','text/javascript; charset=utf-8'],
    ['/assets/index.css','assets/index.css','text/css; charset=utf-8'],
    ['/logo.png','logo.png','image/png'],['/favicon.svg','favicon.svg','image/svg+xml'],
    ['/LICENSE.txt','LICENSE.txt','text/plain; charset=utf-8']
  ]) {
    const path=realpathSync(resolve(root,file)), rel=relative(root,path);
    if (isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)) throw Error('Invalid UI asset');
    result.set(url,{body:readFileSync(path),type});
  }
  return result;
}
export function createConsole(source, uiDirectory) {
  // Without a front-end build only the interfaces are served: the desktop app
  // draws its own console and asks for those.
  const pages=uiDirectory===undefined?new Map():uiAssets(uiDirectory);
  let cached, diagnostic, lastProbe=0, desktopSeen=0;
  return http.createServer(async (req,res)=>{
    const host = '127.0.0.1:'+res.socket.localPort;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    function send(code,body='',type='text/plain; charset=utf-8'){res.writeHead(code,{'Content-Type':type});res.end(body);}
    if (req.headers.host!==host || req.headers.origin && req.headers.origin!=='http://'+host || req.headers['sec-fetch-site']==='cross-site') return send(403);
    if (req.method!=='GET') return send(405);
    try {
      if (pages.has(req.url)) {
        const {body,type}=pages.get(req.url);
        return send(200,body,type);
      }
      if (!['/api/overview','/api/actions','/api/check','/api/qr','/api/desktop'].includes(req.url)) return send(404);
      if (req.headers['x-neoluna-console']!=='1') return send(403);
      if (req.url==='/api/actions') return send(200,JSON.stringify(actionCatalog()),'application/json');
      // The desktop app polls this once a second; a poll is also how it says it is there.
      if (req.url==='/api/qr') { desktopSeen=Date.now(); return send(200,JSON.stringify(qrState(source)),'application/json'); }
      // The gateway asks before opening a QR window of its own, so one QR opens one window.
      if (req.url==='/api/desktop') return send(200,JSON.stringify({listening:Date.now()-desktopSeen<3000}),'application/json');
      if (req.url==='/api/check') {
        if (!diagnostic || Date.now()-lastProbe>5000) {
          lastProbe=Date.now();
          diagnostic=(async()=>{
            let tcp='skipped';
            if (source.localWsPort) tcp=await new Promise(done=>{
              const conn=connect({host:'127.0.0.1',port:source.localWsPort});
              const finish=v=>{conn.destroy();done(v);};
              conn.setTimeout(1000,()=>finish('unreachable'));
              conn.once('connect',()=>finish('reachable'));conn.once('error',()=>finish('unreachable'));
            });
            const view=snapshot(source);
            return {tcp,storage:view.storage,state:view.observation.state,at:view.at};
          })();
        }
        return send(200,JSON.stringify(await diagnostic),'application/json');
      }
      if (!cached || Date.now()-cached.at>2000) cached=snapshot(source);
      return send(200,JSON.stringify(cached),'application/json');
    } catch { return send(500,'Console data unavailable'); }
  });
}
if (resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)) {
  try {
    const {values}=parseArgs({options:{port:{type:'string',default:'6712'},config:{type:'string'},'ui-dir':{type:'string'},'ui-optional':{type:'boolean',default:false}}});
    const port=Number(values.port);
    if (!Number.isInteger(port)||port<1||port>65535) throw Error();
    const root=fileURLToPath(new URL('../',import.meta.url));
    const source=sourceConfig(root,values.config ? resolve(values.config):undefined);
    let uiDir=values['ui-dir']?resolve(values['ui-dir']):undefined;
    const preference=resolve(root,'config.console-ui.local.json');
    if (!uiDir && existsSync(preference)) {
      const {directory}=JSON.parse(readFileSync(preference,'utf8'));
      if (typeof directory!=='string'||!directory.trim()) throw Error('Invalid UI directory');
      uiDir=resolve(root,directory);
    }
    const conventional=resolve(root,'data/console-ui/dist');
    if (!uiDir && existsSync(conventional)) uiDir=conventional;
    if (!uiDir && !values['ui-optional']) throw Error('No UI directory');
    const server=createConsole(source,uiDir);
    server.once('error',e=>{console.error('Console listener failed:',e.code??'ERROR');process.exitCode=1;});
    server.listen(port,'127.0.0.1',()=>console.log('NeoLuna console: http://127.0.0.1:'+port+'/'));
  } catch {console.error('Cannot start console. Check --port, --config and the front-end build directory (--ui-dir or config.console-ui.local.json).');process.exitCode=1;}
}
