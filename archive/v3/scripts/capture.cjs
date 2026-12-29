// 可选的浏览器复测。使用已安装的 Playwright 和 Chrome，默认只写 generated/browser。
'use strict';
const {chromium}=require('playwright');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const base=path.resolve(__dirname,'..'),target=path.resolve(process.argv[2]||path.join(base,'generated/browser'));
fs.mkdirSync(target,{recursive:true});
const out=name=>path.join(target,name);
(async()=>{
 const browser=await chromium.launch({channel:process.env.PW_CHANNEL||'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1360,height:850},acceptDownloads:true,reducedMotion:'reduce'});
  page.on('console',msg=>{if(msg.type()==='error')console.warn(msg.text().slice(0,350))});
  const errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url());});
  const click=s=>page.locator(s).click(),ready=()=>page.waitForFunction(()=>state.ready&&!document.querySelector('dialog[open]'));
  const shot=async name=>{await page.mouse.move(0,0);await page.screenshot({path:out(name+'.png')})};
  async function save(fmt,name){
    await click('#exportBtn');
    await page.waitForFunction(()=>!document.querySelector('[data-fmt=mp4]').disabled);
    const b=page.locator('[data-fmt='+fmt+']');
    if(!await b.isVisible()){await page.keyboard.press('Escape');console.warn(fmt+' unavailable');return}
    const wait=page.waitForEvent('download',{timeout:60000});await b.click();
    const item=await Promise.race([wait,page.waitForFunction(()=>!writing&&$('exportDialog').open&&$('encoding').hidden&&$('videoNote').textContent.includes('失败'),undefined,{timeout:60000}).then(()=>null)]);
    if(!item){console.warn('Encoding failed',name,fmt);await page.keyboard.press('Escape');return;}
    assert(item.suggestedFilename().startsWith('奶龙算法-'));await item.saveAs(out(name+'.'+fmt));await ready();
  }
  async function collect(label){
    await ready();await click('#end');
    const data=await page.evaluate(()=>{
      function bytes(arr){let s='';for(let i=0;i<arr.length;i+=8000)s+=String.fromCharCode(...arr.subarray(i,i+8000));return btoa(s);}
      const describe=({name,x,y,zoom,w,h,sx,sy})=>({name,x,y,zoom,w,h,sx,sy});
      return {mode:state.mode,config:state.mode==='local'?localSettings():{mode:'full',quality:state.quality},n:state.n,
        source:describe(fitSource),target:describe(files[1]),a:bytes(state.start),b:bytes(state.target),
        active:state.engine.plan?.active.length??state.n**2,seconds:state.seconds,style:state.style};
    });
    for(const key of ['a','b']){
       fs.writeFileSync(out(label+'-'+key+'.rgba'),Buffer.from(data[key],'base64'));delete data[key];
    }
    fs.writeFileSync(out(label+'.json'),JSON.stringify(data,null,2)+'\n');
    console.log(label,data.source.zoom,data.mode,data.active);
    await shot('ui-'+label);
    await save('png',label+'-end');
    await click('#rewind');await save('png',label+'-start');await click('#end');
    await save('mp4',label);
  }
  await page.goto(pathToFileURL(path.join(base,process.env.VIDEO_MODE==='1'?'tools/奶龙算法-视频导出版.html':'奶龙算法.html')).href);await ready();
  assert.equal(await page.locator('h1').textContent(),'奶龙算法');
  await collect('snow-local');await save('gif','snow-local');await click('#maskBtn');await shot('ui-weights');
  await click('[data-view="preview"]');await shot('ui-draft');await page.keyboard.press('Escape');
  await click('[data-mode=full]');await ready();await click('#smart');await ready();
  assert.equal(await page.locator('#smart').isChecked(),false);await collect('snow-full');
  assert.deepEqual(fs.readFileSync(out('snow-local-a.rgba')),fs.readFileSync(out('snow-full-a.rgba')));
  await click('#library');await click('#restore');await collect('banana-full');
  assert.equal(await page.locator('#smart').isChecked(),true);
  for(const s of ['banana-full','snow-full'])assert.deepEqual(fs.readFileSync(out(s+'-b.rgba')),fs.readFileSync(out('snow-local-b.rgba')));
  console.log('external requests',network.length,'page errors',errors.length,'Chrome',browser.version());
  assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(err=>{console.error(String(err.stack).slice(0,680));process.exitCode=1;});
