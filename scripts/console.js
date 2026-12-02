import http from 'node:http';
import { connect } from 'node:net';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshot, sourceConfig, actionCatalog } from '../src/console-data.js';

const assets = new Map(Object.entries({
  '/':['index.html','text/html; charset=utf-8'], '/ui.css':['ui.css','text/css; charset=utf-8'],
  '/ui.js':['ui.js','text/javascript; charset=utf-8'], '/orbit.svg':['orbit.svg','image/svg+xml'],
  '/mark.svg':['mark.svg','image/svg+xml']
}));
// A local build can replace the presentation. Expose only its named public files,
// never the build directory itself, source maps, configurations or neighbouring data.
function privateAssets(directory) {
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
  const local=uiDirectory?privateAssets(uiDirectory):null;
  let cached, diagnostic, lastProbe=0;
  return http.createServer(async (req,res)=>{
    const host = '127.0.0.1:'+res.socket.localPort;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    const styles=local?"style-src 'self' 'unsafe-inline'; img-src 'self' data:":"style-src 'self'; img-src 'self'";
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; "+styles+"; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    function send(code,body='',type='text/plain; charset=utf-8'){res.writeHead(code,{'Content-Type':type});res.end(body);}
    if (req.headers.host!==host || req.headers.origin && req.headers.origin!=='http://'+host || req.headers['sec-fetch-site']==='cross-site') return send(403);
    if (req.method!=='GET') return send(405);
    try {
      if (local?.has(req.url)) {
        const {body,type}=local.get(req.url);
        return send(200,body,type);
      }
      if (!local && assets.has(req.url)) {
        const [file,type] = assets.get(req.url);
        return send(200,readFileSync(new URL('../console/'+file,import.meta.url)),type);
      }
      if (!['/api/overview','/api/actions','/api/check'].includes(req.url)) return send(404);
      if (req.headers['x-neoluna-console']!=='1') return send(403);
      if (req.url==='/api/actions') return send(200,JSON.stringify(actionCatalog()),'application/json');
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
    const {values}=parseArgs({options:{port:{type:'string',default:'6712'},config:{type:'string'},'ui-dir':{type:'string'},builtin:{type:'boolean'}}});
    const port=Number(values.port);
    if (!Number.isInteger(port)||port<1||port>65535) throw Error();
    const root=fileURLToPath(new URL('../',import.meta.url));
    const source=sourceConfig(root,values.config ? resolve(values.config):undefined);
    let uiDir=values['ui-dir']?resolve(values['ui-dir']):undefined;
    const preference=resolve(root,'config.console-ui.local.json');
    if (!values.builtin && !uiDir && existsSync(preference)) {
      const {directory}=JSON.parse(readFileSync(preference,'utf8'));
      if (typeof directory!=='string'||!directory.trim()) throw Error('Invalid UI directory');
      uiDir=resolve(root,directory);
    }
    const server=createConsole(source,values.builtin?undefined:uiDir);
    server.once('error',e=>{console.error('Console listener failed:',e.code??'ERROR');process.exitCode=1;});
    server.listen(port,'127.0.0.1',()=>console.log('NeoLuna console: http://127.0.0.1:'+port+'/'));
  } catch {console.error('Cannot start console. Check --port, --config and the local UI build (or use --builtin).');process.exitCode=1;}
}
