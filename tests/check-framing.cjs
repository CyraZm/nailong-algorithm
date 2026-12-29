// 实际上传项目角色原图，检查取景、目标和最终像素。只把网页运行结果写入 generated。
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright'),{pathToFileURL}=require('node:url');
const {root}=require('../scripts/samples.cjs'),{png}=require('../scripts/render.cjs');
const out=path.resolve(process.argv[2]||path.join(root,'generated/framing'));
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const browser=await chromium.launch({channel:process.env.PW_CHANNEL||'chrome',headless:true});
  const report={browser:browser.version(),prior:null,tests:[]},images=[];
  try{
    const page=await browser.newPage({reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('外部请求 '+req.url())});
    const ready=()=>page.waitForFunction(()=>state.ready&&!state.dirty);
    for(const [version,file] of [['3.0','archive/v3/奶龙算法.html'],['4.1','奶龙算法.html'],['4.1-video','tools/奶龙算法-视频导出版.html']]){
      const old=version==='3.0';
      await page.goto(pathToFileURL(path.join(root,file)).href);
      await ready();await page.click('[data-mode=full]');
      if(old)assert(await page.isChecked('#smart'));
      else{
        assert.equal(await page.locator('#smart, #fitStrength, #smartHelp').count(),0);
        assert.equal(await page.getAttribute('#portrait [data-portrait=body]','aria-pressed'),'true');
      }
      for(const asset of old?['character']:['character','nailong']){
        if(asset==='nailong')await page.click('#portrait [data-portrait=bust]');
        await page.setInputFiles('#openFile',path.join(root,'assets',asset+'.jpg'));
        await page.waitForFunction(asset=>files[0].name===asset+'.jpg'&&state.dirty,asset);
        for(const n of version==='4.1'?[256,24,64,96,128,160,384]:[256]){
          await page.click('[data-res="'+n+'"]');
          await page.click('#runBtn');await ready();await page.click('#end');
          const row=await page.evaluate(({asset,version})=>{
            const {start,target,n,engine}=state;
            const result=document.getElementById('screen').getContext('2d').getImageData(0,0,n,n).data;
            const moved=engine.destination.reduce((sum,j,i)=>sum+(j!==i),0);
            let top=n,bottom=-1;
            for(let i=0;i<n*n;i++)if(start[4*i+2]<150){
              top=Math.min(top,(i/n)|0);bottom=Math.max(bottom,(i/n)|0);
            }
            const encode=a=>{
              let s='';for(let i=0;i<a.length;i+=8000)s+=String.fromCharCode(...a.subarray(i,i+8000));
              return btoa(s);
            };
            const frames=n===256&&asset==='character'&&version!=='4.1-video'?
              (version==='3.0'?[start,result]:[result]).map(encode):[];
            return {version,asset,n,source:[files[0].w,files[0].h],target:[files[1].w,files[1].h],zoom:fitSource.zoom,top,bottom,moved,
              equalInputTarget:start.every((v,i)=>v===target[i]),equalOutputTarget:result.every((v,i)=>v===target[i]),frames};
          },{asset,version});
          images.push(...row.frames.map(s=>Buffer.from(s,'base64')));delete row.frames;
          assert.equal(row.n,n);
          if(old){
            assert(!row.equalInputTarget&&!row.equalOutputTarget);
            report.prior=row;
          }else{
            assert(row.equalInputTarget&&row.equalOutputTarget&&row.moved===0,JSON.stringify(row));
            if(asset==='character')assert(row.top>0&&row.bottom<n-1&&row.bottom-row.top>=n*.8,JSON.stringify(row));
            report.tests.push(row);
          }
        }
      }
    }
    assert.deepEqual(errors,[]);
    const n=256,w=n*3+8,buf=Buffer.alloc(4*n*w,239);
    assert.equal(images.length,3);
    for(let j=3;j<buf.length;j+=4)buf[j]=255;
    images.forEach((image,k)=>{
      for(let y=0;y<n;y++)image.copy(buf,4*(y*w+(n+4)*k),4*y*n,4*(y+1)*n);
    });
    fs.writeFileSync(path.join(out,'framing.png'),png(buf,w,n));
    report.result='PASS';
    fs.writeFileSync(path.join(out,'framing.json'),JSON.stringify(report,null,2)+'\n');
    console.log('PASS',report.prior,report.tests.length,'次同图测试');
  }finally{await browser.close();}
})().catch(e=>{console.error(e.stack.slice(0,1200));process.exitCode=1});
