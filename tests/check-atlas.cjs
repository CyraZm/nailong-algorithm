// 直接使用网页的导入、自动取景和匹配流程。每个格子按图集实际分界取样，去掉分界线。
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),out=path.resolve(process.argv[2]||path.join(root,'generated/纯色背景'));
const atlas='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'fixtures/solid-atlas.png')).toString('base64');
const samples=['白兔','狐狸','企鹅','红杯','相机','黄梨','机器人','仙人掌','闹钟'];
const styles=['particles','flow','burst','line'];
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const browser=await chromium.launch({channel:process.env.PW_CHANNEL||'chrome',headless:true});
  const errors=[],report=[];
  try{
    const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1360,height:860}});
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())});
    await page.goto(pathToFileURL(path.join(root,'奶龙算法.html')).href);
    await page.waitForFunction(()=>state.ready&&!state.dirty);
    assert.deepEqual(await page.locator('#style button').evaluateAll(items=>items.map(b=>b.dataset.style)),styles);
    assert.equal(await page.locator('[data-mode=local]').textContent(),'局部浮现');
    assert.equal(await page.locator('#smart,#fitStrength').count(),0);
    assert(!await page.isChecked('#keepBackground'));
    await page.evaluate(async({atlas,samples})=>{
      const image=await decode(atlas),rows=[0,418,810,1254];
      window.cases=[];
      for(let k=0;k<samples.length;k++){
        const canvas=document.createElement('canvas'),row=k/3|0;
        canvas.width=412;canvas.height=rows[row+1]-rows[row]-6;
        canvas.getContext('2d').drawImage(image,-(k%3*418+3),-rows[row]-3);
        const data=await new Promise(resolve=>canvas.toBlob(resolve));
        window.cases.push(new File([data],samples[k]+'.png',{type:'image/png'}));
      }
    },{atlas,samples});
    await page.click('[data-mode=full]');
    await page.check('#keepBackground');
    for(const mode of ['full','obamify']){
      if(mode==='obamify'){
        await page.click('[data-mode=obamify]');
        await page.click('[data-res="96"]');
      }
      // 模拟一张横向合照，最外侧两列完全处于居中裁方的范围外。
      const columns=await page.evaluate(async()=>{
        const canvas=document.createElement('canvas');
        canvas.width=800;canvas.height=450;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#fff';ctx.fillRect(0,0,800,450);
        ctx.fillStyle='#db9931';
        for(let x=80;x<800;x+=160)for(let y=75;y<450;y+=100){
          ctx.beginPath();ctx.arc(x,y,43,0,2*Math.PI);ctx.fill();
        }
        const data=await new Promise(resolve=>canvas.toBlob(resolve));
        await importFile(new File([data],'合照.png',{type:'image/png'}));
        if(!fitSource.keepBackground)throw Error('合照未识别');
        const n=state.n,{mask}=createPixelShift.detectSubject(sample(fitSource,n),n);
        const occupied=new Uint8Array(n);
        mask.forEach((v,i)=>{if(v)occupied[i%n]=1;});
        if(occupied[0]||occupied[n-1])throw Error('合照被裁掉');
        return occupied.reduce((s,v,i)=>s+(v&&!occupied[i-1]),0);
      });
      assert.equal(columns,5,mode+' 必须保留完整的五列角色');
      for(const portrait of ['body','bust']){
        await page.click((mode==='full'?'#portrait':'#obamifyPortrait')+' [data-portrait='+portrait+']');
        // 人物触底，补边时不能拉长双腿，也不能把渐变压成纯色后误收大片背景。
        await page.evaluate(async()=>{
          const canvas=document.createElement('canvas');
          canvas.width=420;canvas.height=480;
          const c=canvas.getContext('2d'),gray=c.createLinearGradient(0,0,0,480);
          gray.addColorStop(0,'#c3c3c5');gray.addColorStop(1,'#eeeeef');
          c.fillStyle=gray;c.fillRect(0,0,420,480);
          c.fillStyle='#e8aa3a';c.fillRect(90,10,240,395);
          for(const x of [125,230])c.fillRect(x,390,65,90);
          const data=await new Promise(resolve=>canvas.toBlob(resolve));
          await importFile(new File([data],'渐变贴边.png',{type:'image/png'}));
          await recalculate(false);
          const {start,n,engine}=state,mask=engine?.plan?.sourceMask;
          if(!mask)throw Error('贴边主体未识别');
          if(start[4*(n*n-1)]-start[0]<35)throw Error('补边丢失原图渐变');
          for(let i=0;i<n*n;i++){
            const chroma=start[i*4]-start[i*4+2];
            if(mask[i]&&chroma<5)throw Error('渐变底混进主体');
            if(!mask[i]&&chroma>120)throw Error('漏掉主体');
            if(i>=n*(n-1)&&chroma>5)throw Error('触底双腿被复制到补边');
            const x=i%n;
            if((x<n*.2||x>=n*.8)&&Math.abs(start[4*i]-start[4*(i-x)])>4)throw Error('补边有亮度断层');
          }
        });
        for(const [k,name] of samples.entries()){
          const data=await page.evaluate(async({k,styles})=>{
            await importFile(window.cases[k]);
            await recalculate(false);
            const {engine,start,n}=state,p=engine?.plan;
            if(!p?.sourceMask)throw Error(files[0].name+' 分离失败 '+$('backgroundHint').textContent);
            const {sourceMask:source,targetMask:target}=p;
            const base=new Uint32Array(start.buffer).slice().sort();
            if(new Set(engine.destination).size!==n*n||engine.destination.some((j,i)=>source[i]!==target[j]))throw Error('主体和背景混排');
            function check(frame){
              const words=new Uint32Array(frame.buffer).slice().sort();
              if(words.some((v,i)=>v!==base[i]))throw Error('采样颜色数量变化');
            }
            function image(pixels){
              const canvas=document.createElement('canvas');canvas.width=canvas.height=n;
              canvas.getContext('2d').putImageData(new ImageData(pixels,n,n),0,0);
              return canvas.toDataURL().split(',')[1];
            }
            const frames={input:image(start)};
            for(const style of styles){
              const mid=engine.frame(.48,style).slice();
              check(mid);
              engine.frame(.86,style);engine.frame(.19,style);
              if(engine.frame(.48,style).some((v,i)=>mid[i]!==v))throw Error('倒放后画面不一致');
              if(style==='particles')frames.mid=image(mid);
            }
            const end=engine.frame(1);
            check(end);frames.result=image(end);
            let sum=0,edges=0;
            for(let i=0;i<n*n;i++)if(!target[i])for(const j of [i+1,i+n]){
              if(j>=n*n||target[j]||source[j]===source[i]||(j===i+1&&!(j%n)))continue;
              for(let c=0;c<3;c++)sum+=Math.abs(end[4*i+c]-end[4*j+c]);
              edges++;
            }
            return {n,subject:source.reduce((a,b)=>a+b),seam:edges?+(sum/(edges*3)).toFixed(2):null,frames};
          },{k,styles});
          const {frames,...stats}=data;
          for(const [key,buf] of Object.entries(frames))fs.writeFileSync(path.join(out,[name,mode,portrait,key].join('-')+'.png'),Buffer.from(buf,'base64'));
          report.push({name,mode,portrait,...stats});
        }
        console.log(mode,portrait,report.slice(-samples.length).map(row=>row.name+' '+row.seam).join(' / '));
      }
    }
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({styles,report},null,2)+'\n');
    console.log('PASS',report.length,'组重排，',styles.length,'种动效，像素守恒与倒放一致');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
