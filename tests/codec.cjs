// 可选的导出诊断，不改动磁盘上的应用。第一轮按原配置，第二轮只改为实时编码做对照。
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
     configure(cfg){const c=window.tryRealtime?{...cfg,latencyMode:'realtime'}:cfg;this.report.mode=c.latencyMode;return super.configure(c)}
   };
 });
 await page.goto(pathToFileURL(path.resolve(__dirname,'../奶龙算法.html')).href);
 await page.waitForFunction(()=>state.ready);
 await page.locator('[data-mode=full]').click();
 await page.locator('#runBtn').click();await page.waitForFunction(()=>state.ready);
 const result=await page.evaluate(async()=>{
   if(!window.trials||!await supportsVideo(256))return '当前浏览器未提供此编码器';
   for(const realtime of [false,true]){
    window.tryRealtime=realtime;const writer=makeMovie(256);
    try{for(let j=0;j<132;j++){
     const p=Math.max(0,Math.min(1,(j-11)/96));
     await writer.add(state.engine.frame(p,'particles'));if(j%2===0)await waitTick();
    }
    await writer.finish();window.trials.at(-1).result='PASS';
    }catch(e){window.trials.at(-1).result=e.message}finally{writer.dispose()}
   }
   return window.trials;
 });
 if(Array.isArray(result)&&result[0].result!=='PASS')process.exitCode=1;
 console.log(JSON.stringify({browser:browser.version(),result},null,2));
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1;});
