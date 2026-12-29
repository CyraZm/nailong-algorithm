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
    assert(await b.isVisible(),fmt+' unavailable');
    const [item]=await Promise.all([page.waitForEvent('download',{timeout:45000}),b.click()]);
    assert(item.suggestedFilename().startsWith('奶龙算法-'));await item.saveAs(out(name+'.'+fmt));await ready();
  }
  async function run(){
    await click('#runBtn');await ready();await click('#end');
  }
  async function collect(label,video=true){
    await ready();await click('#end');
    const data=await page.evaluate(()=>{
      function bytes(arr){let s='';for(let i=0;i<arr.length;i+=8000)s+=String.fromCharCode(...arr.subarray(i,i+8000));return btoa(s);}
      const describe=({name,x,y,zoom,w,h,sx,sy})=>({name,x,y,zoom,w,h,sx,sy});
      return {mode:state.mode,config:state.mode==='local'?localSettings():{mode:'full',quality:state.quality},n:state.n,
        source:describe(fitSource),target:describe(files[1]),a:bytes(state.start),b:bytes(state.target),
        active:state.engine.plan?.active.length??state.n**2,seconds:state.seconds,style:state.style,
        iterations:state.engine.plan?.iterations,earlyStopped:state.engine.plan?.earlyStopped,
        padding:paddingFraction(fitSource,state.n)};
    });
    for(const key of ['a','b']){
       fs.writeFileSync(out(label+'-'+key+'.rgba'),Buffer.from(data[key],'base64'));delete data[key];
    }
    fs.writeFileSync(out(label+'.json'),JSON.stringify(data,null,2)+'\n');
    console.log(label,data.source.zoom,data.mode,data.active);
    await shot('ui-'+label);
    await save('png',label+'-end');
    await click('#rewind');await save('png',label+'-start');await click('#end');
    if(video)await save('mp4',label);
  }
  await page.goto(pathToFileURL(path.join(base,process.env.VIDEO_MODE==='1'?'tools/奶龙算法-视频导出版.html':'奶龙算法.html')).href);await ready();
  assert.equal(await page.locator('h1').textContent(),'奶龙算法');
  for(const [i,name] of ['ginkgo','sunflower','coast','alpine'].entries()){
    const encoded=await page.evaluate(i=>{
      const a=sample(catalog[i],state.n);
      let s='';for(let j=0;j<a.length;j+=8000)s+=String.fromCharCode(...a.subarray(j,j+8000));
      return btoa(s);
    },i);
    fs.writeFileSync(out(name+'.rgba'),Buffer.from(encoded,'base64'));
  }
  await collect('ginkgo-local');await save('gif','ginkgo-local');
  const sameWeights=()=>page.evaluate(()=>weightEdit.cache.n===state.n&&
    weightEdit.map.field.every((v,i)=>v===state.engine.plan.field[i]));
  const range=async (id,v)=>page.locator('#'+id).evaluate((el,value)=>{
    el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
  },v);
  await click('#maskBtn');assert(await sameWeights());
  await page.locator('#weightCanvas').hover({position:{x:180,y:93}});
  assert.match(await page.locator('#maskReadout').textContent(),/目标 W .*原图 K/);
  await shot('ui-weights');
  await click('[data-view="preview"]');
  assert.match(await page.locator('#maskInfo').textContent(),/当前重排结果/);
  await shot('ui-draft');
  await click('[data-view="mask"]');
  assert.equal(await page.locator('#regionGrid input').count(),8);
  assert.equal(await page.locator('#region-rim').inputValue(),String(require('../src/pixels.js').regionDefaults.rim));
  await range('region-cheeks',35);
  await page.waitForFunction(()=>weightEdit.map.field.some((v,i)=>v!==state.engine.plan.field[i]));
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>tuning.regions.cheeks),100);
  await click('#traceBtn');
  assert.deepEqual(await page.evaluate(()=>[traceState.dst,state.engine.destination[traceState.src],traceState.src!==traceState.dst]),[9072,9072,true]);
  await shot('ui-trace');await page.keyboard.press('Escape');
  await click('[data-mode=full]');
  assert.equal(await page.locator('#smart,#fitStrength,#fitControl,#autoDetails').count(),0);
  await run();await collect('ginkgo-full');
  assert(await page.evaluate(()=>paddingFraction(fitSource,state.n)>.65));
  await click('#library');await click('#restore');await run();await collect('banana-full');
  assert.deepEqual(fs.readFileSync(out('banana-full-b.rgba')),fs.readFileSync(out('ginkgo-full-b.rgba')));
  await click('#library');await click('#libraryGrid button:nth-child(4)');
  const padding=await page.evaluate(()=>paddingFraction(fitSource,state.n));
  assert(padding>.73&&padding<.75);
  console.log('padding',padding);
  await page.selectOption('#quality','fine');
  await run();await collect('alpine-full',false);
  await click('[data-mode=local]');await click('[data-level=vivid]');
  await run();await collect('alpine-vivid',false);
  assert(await page.evaluate(()=>state.engine.plan.earlyStopped&&state.engine.plan.iterations<240));
  await click('#maskBtn');assert(await sameWeights());await page.keyboard.press('Escape');
  assert.deepEqual(fs.readFileSync(out('alpine-vivid-a.rgba')),fs.readFileSync(out('alpine.rgba')));
  await click('[data-mode=full]');await page.selectOption('#quality','standard');
  for(const [name,shape] of [['character','body'],['nailong','bust']]){
    await click('#portrait [data-portrait='+shape+']');
    await page.setInputFiles('#openFile',path.join(base,'assets',name+'.jpg'));
    await page.waitForFunction(name=>files[0].name===name+'.jpg'&&state.dirty,name);
    await run();
    const stats=await page.evaluate(()=>{
      const {engine,start,target,n}=state;
      const unchanged=engine.destination.every((v,i)=>v===i)&&start.every((v,i)=>v===target[i]);
      const rows=[];
      for(let i=0;i<n*n;i++)if(start[4*i+2]<150)rows.push((i/n)|0);
      return {unchanged,top:rows[0],bottom:rows.at(-1),n};
    });
    assert(stats.unchanged,name+' 自身重排移动了像素');
    if(shape==='body')assert(stats.top>0&&stats.bottom<stats.n-1&&stats.bottom-stats.top>stats.n*.85);
    await shot('ui-'+name);console.log(name,stats);
    if(shape==='body'){
      await click('#traceBtn');
      assert(await page.evaluate(()=>traceState.src===traceState.dst&&traceState.start[traceState.src*4+2]<150));
      await page.keyboard.press('Escape');
      await click('#cropBtn');await click('#fit');await click('#applyCrop');
      await run();
      assert(await page.evaluate(()=>state.engine.identical));
    }
  }
  await click('#library');await click('#snow');
  await page.selectOption('#quality','optimal');await run();
  assert.deepEqual(await page.evaluate(()=>[state.n,state.mode,state.quality]),[24,'local','optimal']);
  await click('[data-mode=full]');await run();assert.equal(await page.evaluate(()=>new Set(state.engine.destination).size),576);
  await click('[data-res="128"]');assert.equal(await page.locator('#quality').inputValue(),'standard');
  await click('[data-mode=local]');await click('[data-level=scenic]');
  await click('#maskBtn');await click('label[for=adaptive]');
  await click('#useWeights');await run();
  const scenic=require('../src/pixels.js').presets.scenic;
  assert.deepEqual(await page.evaluate(()=>[tuning.proximity,tuning.preserve,tuning.detail,tuning.adaptive]),[scenic.proximity,scenic.preserve,scenic.detail,false]);
  await page.setViewportSize({width:375,height:812});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'移动端溢出');
  assert(await page.locator('#toast').isHidden(),'切换图片后仍在显示先前的提示');
  await page.screenshot({path:out('ui-mobile.png'),fullPage:true});
  await click('#maskBtn');
  assert(await page.evaluate(()=>$('weightDialog').scrollWidth<=$('weightDialog').clientWidth));
  await range('region-body',45);await range('region-rim',115);
  await page.locator('#region-body').scrollIntoViewIfNeeded();
  await page.locator('#region-body').evaluate(el=>el.scrollIntoView({block:'center'}));
  await page.waitForFunction(()=>weightEdit.map.gain!==null);
  await shot('ui-weights-mobile');
  await click('#useWeights');await run();
  await click('#maskBtn');assert(await sameWeights());
  assert.deepEqual(await page.evaluate(()=>[tuning.regions.body,tuning.regions.rim]),[45,115]);
  await click('#resetRegions');
  assert.deepEqual(await page.evaluate(()=>weightEdit.config.regions),require('../src/pixels.js').regionDefaults);
  await click('[data-brush="-1"]');
  await page.locator('#weightCanvas').click();
  await page.waitForFunction(()=>weightEdit.map.locked[64*128+64]===1);
  await click('#undoMark');assert(await page.evaluate(()=>!weightEdit.map.locked.some(Boolean)));
  await page.keyboard.press('Escape');
  console.log('external requests',network.length,'page errors',errors.length,'Chrome',browser.version());
  assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(err=>{console.error(String(err.stack).slice(0,680));process.exitCode=1;});
