// 可选的导出诊断，不改动磁盘上的应用。第一轮按原配置，第二轮只更改 latencyMode 做对照。
const {chromium}=require('playwright');
const path=require('node:path'),{pathToFileURL}=require('node:url');
(async()=>{
 const browser=await chromium.launch({channel:process.env.PW_CHANNEL||'chrome',headless:true});
 try{
 const page=await browser.newPage({reducedMotion:'reduce'});
 await page.addInitScript(()=>{
   const Native=window.VideoEncoder;
   if(!Native)return;
   window.trials=[];
   window.VideoEncoder=class extends Native{
     constructor(opts){
       const report={sent:0,received:0,orderOK:true,metadata:false};let last=-1;
       super({...opts,output(c,meta){
         report.received++;report.metadata||=!!meta.decoderConfig?.description;
         if(c.timestamp<=last)report.orderOK=false;last=c.timestamp;opts.output(c,meta);
       }});
       this.report=report;window.trials.push(report);
     }
     encode(...args){this.report.sent++;return super.encode(...args)}
     configure(cfg){const c=window.tryQuality?{...cfg,latencyMode:'quality'}:cfg;this.report.mode=c.latencyMode;return super.configure(c)}
   };
 });
 await page.goto(pathToFileURL(path.resolve(__dirname,'../奶龙算法.html')).href);
 await page.waitForFunction(()=>state.ready);
 await page.locator('[data-mode=full]').click();await page.waitForFunction(()=>state.ready);
 await page.locator('#smart').click();await page.waitForFunction(()=>state.ready);
 const result=await page.evaluate(async()=>{
   if(!window.trials||!await supportsVideo(256))return '当前浏览器未提供此编码器';
   for(const quality of [false,true]){
    window.tryQuality=quality;const writer=makeMovie(256);
    try{for(let j=0;j<108;j++){
     const p=Math.max(0,Math.min(1,(j-11)/72));
     await writer.add(state.engine.frame(p,'flow'));if(j%2===0)await waitTick();
    }
    await writer.finish();window.trials.at(-1).result='PASS';
    }catch(e){window.trials.at(-1).result=e.message}finally{writer.dispose()}
   }
   return window.trials;
 });
 console.log(JSON.stringify({browser:browser.version(),result},null,2));
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1;});
