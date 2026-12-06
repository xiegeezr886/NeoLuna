import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, statSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// The desktop shell (desktop/) is a Tauri app: its Rust tests run with `cargo
// test` there and its behaviour is proven by `pnpm check:desktop`. What is
// checked here needs no Rust: the vendored Axolotl sources, what the shell is
// allowed to expose, and the two pure pieces of the pages' logic.
const desktop=fileURLToPath(new URL('../desktop/',import.meta.url));
const read=(...parts)=>readFileSync(join(desktop,...parts),'utf8');
const json=(...parts)=>JSON.parse(read(...parts));
// The gateway's runtime tree (in WSL) carries src, scripts and test only, and an
// older copy of desktop/ would fail these checks for the boring reason that it is
// not the checkout. `tauri.conf.json` is the marker of the current shape.
const absent=existsSync(join(desktop,'src-tauri','tauri.conf.json'))?false
  :'the desktop shell is not part of this tree';
// Collect absolute paths first and slice once at the top: slicing inside the
// recursion stripped the prefix from an already-relative path, so every nested
// file came back as an empty string and the "nothing else is vendored" check
// silently passed on a list of blanks.
function files(dir, base = dir) {
  const walk = current => readdirSync(current, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(join(current, entry.name)) : [join(current, entry.name)]);
  return walk(dir).map(file => file.slice(base.length + 1).split('\\').join('/'));
}

test('the Axolotl files marked unchanged are so byte for byte, and nothing else is vendored silently',{skip:absent},()=>{
  const recorded=new Map([...read('src/vendor/axolotl/NOTICE.md').matchAll(/^\s{4}(\S+)\s+([0-9a-f]{64})$/gm)]
    .map(([,path,sha])=>[path,sha]));
  assert.equal(recorded.size,15);
  for(const [path,sha] of recorded)
    assert.equal(createHash('sha256').update(readFileSync(join(desktop,'src/vendor/axolotl',path))).digest('hex'),sha,path);
  // The adapted files name their source; everything else must be listed above.
  // WindowControls.vue joined them with the frameless main window (NOTICE.md §Adapted).
  assert.deepEqual(files(join(desktop,'src/vendor/axolotl')).filter(path=>!recorded.has(path)).sort(),
    ['HomeLaunchCard.vue','NOTICE.md','WindowControls.vue']);
  assert.match(read('src/vendor/axolotl/HomeLaunchCard.vue'),/Adapted from Axolotl HomeLaunchCard\.vue/);
  assert.match(read('src/vendor/axolotl/NOTICE.md'),/GPL-3\.0-only/);
  // The licence texts travel with the built pages: the settings page imports each
  // one with `?raw`, so they are bundled as strings instead of waiting at a URL
  // that a release script would have to remember to copy.
  const settings=read('src/console/pages/SettingsPage.vue');
  for(const name of ['Axolotl-GPL-3.0.txt','Axolotl-COPYING.md','Modrinth-UI-COPYING.md','Modrinth-ASSETS-COPYING.md','Lucide-LICENSE.txt']){
    assert.match(settings,new RegExp(`from '\\.\\./\\.\\./licenses/${name.replace(/\./g,'\\.')}\\?raw'`),name);
    assert.ok(statSync(join(desktop,'src/licenses',name)).size>100,name);
  }
});

test('the embedded console is a remote page that no capability reaches, and the shell carries no path or secret of a machine',{skip:absent},()=>{
  const config=json('src-tauri/tauri.conf.json');
  assert.equal(config.app.withGlobalTauri,false);
  // Windows are made in Rust, where their first page is decided.
  assert.deepEqual(config.app.windows,[]);
  const csp=config.app.security.csp;
  assert.match(csp,/connect-src ipc: http:\/\/ipc\.localhost/);
  assert.doesNotMatch(csp,/\*|unsafe-eval/);
  assert.deepEqual(config.app.security.capabilities,['local-pages']);
  assert.deepEqual(readdirSync(join(desktop,'src-tauri/capabilities')),['local-pages.json']);
  const capability=json('src-tauri/capabilities/local-pages.json');
  assert.equal(capability.local,true);
  assert.equal(capability.remote,undefined,'a remote URL in a capability would hand the console the shell');
  assert.deepEqual([...capability.windows].sort(),['main','qr']);
  // The main window is frameless, so its own pages minimize, maximize/restore,
  // close and drag it; the QR window uses close and drag. Every entry is a window
  // operation on local pages — anything reaching the filesystem, the shell, the
  // http plugin or the console port must fail this list.
  assert.deepEqual(capability.permissions,['core:default','core:window:allow-close','core:window:allow-minimize',
    'core:window:allow-toggle-maximize','core:window:allow-start-dragging']);
  const sources=['main','shell','tray','server','console','qr','settings','selftest']
    .map(name=>read('src-tauri/src',name+'.rs')).join('\n');
  // No path of the machine the shell was written on.
  assert.doesNotMatch(sources,/\bOMEN\b/);
  assert.doesNotMatch(sources,/password|bearer /i);
  // The console server is asked on the literal origin it accepts, with its header.
  assert.match(sources,/"GET \{path\} HTTP\/1\.1\\r\\nHost: 127\.0\.0\.1:\{\}\\r\\nX-NeoLuna-Console: 1\\r\\n/);
});

test('a QR is drawn at a whole number of image pixels per device pixel, or shrunk smoothly when it cannot be',{skip:absent},async()=>{
  const {fitQr}=await import(new URL('../desktop/src/qr-scale.ts',import.meta.url));
  // 300 px in a 320 px box: one image pixel per device pixel, not stretched to 320.
  assert.deepEqual(fitQr(300,300,320,1),{width:300,height:300,pixelated:true});
  // At 150 % the box holds 480 device pixels, still only one image pixel each: 200 CSS px.
  assert.deepEqual(fitQr(300,300,320,1.5),{width:200,height:200,pixelated:true});
  // A small QR grows by a whole factor: 640 device pixels over 100 is six.
  assert.deepEqual(fitQr(100,100,320,2),{width:300,height:300,pixelated:true});
  // Too large for the box: shrunk, smoothly, onto the box's larger side.
  assert.deepEqual(fitQr(640,640,320,1),{width:320,height:320,pixelated:false});
  assert.deepEqual(fitQr(400,200,320,1),{width:320,height:160,pixelated:false});
  // Not square: the larger side decides the factor.
  assert.deepEqual(fitQr(200,300,320,1),{width:200,height:300,pixelated:true});
});

test('the pages speak the three languages the tray speaks, and every message exists in each',{skip:absent},async()=>{
  const {detectLocale,translate,messageKeys}=await import(new URL('../desktop/src/i18n.ts',import.meta.url));
  const cases={'zh-CN':'zh-CN','zh-Hans-CN':'zh-CN','zh':'zh-CN','zh-TW':'zh-TW','zh-Hant-TW':'zh-TW','zh-HK':'zh-TW','en-US':'en','ja-JP':'en'};
  for(const [language,locale] of Object.entries(cases)) assert.equal(detectLocale(language),locale,language);
  assert.ok(messageKeys.length>=20);
  // A word that exists in both scripts reads the same in both (最小化, 通知,
  // 其他事件 …). Those keys are listed here so the check below keeps catching a
  // new key that copies the simplified column instead of being translated.
  const scriptIdentical=new Set(['window.minimize','window.maximize','filter.notice','filter.other','ev.notice','set.refresh.every']);
  for(const key of messageKeys){
    const texts=['zh-CN','zh-TW','en'].map(locale=>translate(locale,key,{n:7,name:'X',time:'12:00',id:1}));
    for(const text of texts) assert.ok(text.length>0,`${key} is empty somewhere`);
    assert.notEqual(texts[0],texts[2],`${key} is not translated`);
    if(scriptIdentical.has(key)) assert.equal(texts[0],texts[1],`${key} should read the same in both Chinese scripts`);
    else assert.notEqual(texts[0],texts[1],`${key} has no Traditional Chinese`);
  }
  assert.equal(translate('en','qr.remaining',{n:12}),'12 s left');
  assert.equal(translate('zh-CN','qr.remaining',{n:12}),'剩余 12 秒');
  assert.equal(translate('en','qr.remaining'),'{n} s left','a missing value stays visible rather than blanked');
  // Every phase the shell can report has words of its own.
  for(const phase of ['connecting','starting','up','failed','no-home','no-node'])
    assert.ok(messageKeys.includes(`phase.${phase}`),phase);
});
