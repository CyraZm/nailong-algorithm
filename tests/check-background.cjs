// 生成已知轮廓的灰底人物，不保留用户上传的文件。用编号检查背景与主体的实际去向。
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {read}=require('../scripts/samples.cjs');
const make=require('../src/pixels.js');
const source=fs.readFileSync(require.resolve('../src/pixels.js'),'utf8');
const hook='const color = new Uint32Array(new Uint8Array(source).buffer);';
assert(source.includes(hook));
const tagged={exports:{}};
new Function('module',source.replace(hook,hook+'for(let i=0;i<count;i++)color[i]=i;'))(tagged);
function portrait(n,tint){
  const pixels=new Uint8ClampedArray(4*n*n),mask=new Uint8Array(n*n);
  for(let i=0;i<n*n;i++){
    const x=(i%n+.5)/n,y=(((i/n)|0)+.5)/n;
    const head=((x-.5)/.26)**2+((y-.31)/.24)**2<1;
    const legs=y>.68&&y<.93&&Math.abs(x-.5)>.045&&Math.abs(x-.5)<.16;
    const body=y>.43&&y<.78&&Math.abs(x-.5)<.21;
    const shadow=50*Math.exp(-(((x-.5)/.24)**2+((y-.92)/.035)**2));
    const gray=Math.round(209+24*y-shadow);
    const eye=(x-.42)**2+(y-.28)**2<.045**2;
    // 眼睛高光和灰底同色，必须靠连通性分开。
    mask[i]=head||body||legs;
    const rgb=mask[i]?(eye?[222,220,227]:[255,Math.round(195+42*x),Math.round(80+70*y)]):
      [gray+tint,gray-2,gray+5];
    pixels.set([...rgb,255],i*4);
  }
  return {pixels,mask};
}
const styles=['particles','burst','flow','line'];
// 渐变底上的深色主体，右侧和下侧有与底色接近的反光。柔和的地面投影应留在背景里。
for(const n of [96,256]){
  const pixels=new Uint8ClampedArray(4*n*n),mask=new Uint8Array(n*n);
  const rim=Math.ceil(n*.014);
  for(let i=0;i<n*n;i++){
    const x=i%n,y=i/n|0,d=Math.min(Math.floor(n*.7)-x,Math.floor(n*.6)-y);
    const drop=45*Math.exp(-(((x/n-.5)/.21)**2+((y/n-.88)/.04)**2));
    const gray=195+44*y/n-drop;
    mask[i]=x>=n*.3&&y>=n*.2&&d>=0;
    const highlight=d<rim&&(x<n*.6||y<n*.5);
    const rgb=mask[i]?(highlight?[182,180,178]:[68,44,26]):[gray,gray,gray];
    pixels.set([...rgb,255],4*i);
  }
  const found=make.detectSubject(pixels,n);
  assert.deepEqual(found.mask,mask,'反光边和投影分离 '+n);
  assert.equal(found.count,mask.reduce((s,v)=>s+v));
}
let frames=0;
for(const [n,quality] of [[24,'optimal'],[64,'fast'],[96,'standard']]){
  const {pixels:a,mask}=portrait(n,0),other=portrait(n,-45).pixels;
  assert.deepEqual(make.detectSubject(a,n).mask,mask);
  assert.deepEqual(make.detectSubject(other,n).mask,mask);
  const large=read('body'),b=new Uint8ClampedArray(n*n*4);
  for(let i=0;i<n*n;i++){
    const j=4*(Math.floor((i%n+.5)*256/n)+256*Math.floor(((i/n|0)+.5)*256/n));
    b.set(large.subarray(j,j+4),4*i);
  }
  for(const mode of ['full','obamify']){
    const opts={mode,quality,nailong:false,keepBackground:true};
    const engine=make(a,b,n,opts),changed=make(other,b,n,opts);
    const ids=tagged.exports(a,b,n,opts);
    const {sourceMask,targetMask,background}=engine.plan;
    assert.deepEqual(sourceMask,mask);
    assert.equal(targetMask.reduce((s,v)=>s+v),mask.reduce((s,v)=>s+v));
    assert.equal(new Set(engine.destination).size,n*n);
    assert(targetMask.some((v,i)=>v&&!mask[i]),'明显不同的轮廓应能越过原来的轮廓');
    for(let i=0;i<n*n;i++){
      const j=engine.destination[i];
      assert.equal(targetMask[j],mask[i],'背景与主体交换了颜色');
      if(mask[i])assert.equal(j,changed.destination[i],'背景颜色干扰了主体匹配');
    }
    // 检查原主体退去后两侧的灰阶，排除接近脚底的投影区。
    const end=engine.frame(1).slice();
    let total=0,samples=0;
    for(let i=0;i<n*n*.75;i++)for(const j of [i+1,i+n]){
      if(j===i+1&&j%n===0||targetMask[i]||targetMask[j]||mask[i]===mask[j])continue;
      total+=Math.abs(end[i*4+1]-end[j*4+1]);samples++;
    }
    assert(samples>0&&total/samples<3,'原轮廓存在亮度断层 '+total/samples);
    const midpoints=[];
    for(const style of styles){
      let escaped=0;
      for(const t of [0,.025,.3,.5,.79,.975,1]){
        const image=engine.frame(t,style),tags=new Uint32Array(ids.frame(t,style).buffer);
        assert.equal(new Set(tags).size,n*n);
        for(let i=0;i<n*n;i++){
          const j=tags[i];
          assert(j<n*n);
          if(!t)assert.equal(j,i);
          if(t===1)assert.equal(engine.destination[j],i);
          if(!background.movable[i]&&!mask[j])assert.equal(j,i,'远处背景发生位移');
          if(!mask[i]&&!targetMask[i]&&mask[j])escaped++;
          for(let c=0;c<4;c++)assert.equal(image[4*i+c],a[4*j+c]);
        }
        if(t===.5)midpoints.push(image.slice());
        frames++;
      }
      if(style==='burst')assert(escaped>0,'聚散动画受初始或最终轮廓限制');
    }
    for(let k=styles.length-1;k>=0;k--){
      assert.deepEqual(engine.frame(.5,styles[k]),midpoints[k],'倒放或切换动效后帧不一致');
      for(let j=0;j<k;j++)assert.notDeepEqual(midpoints[j],midpoints[k]);
    }
    const plain=make(a,b,n,{...opts,keepBackground:false});
    assert(!plain.plan?.sourceMask);
    assert.deepEqual(make(a,b,n,{mode,quality,nailong:false}).destination,plain.destination);
  }
}
for(const name of ['ginkgo','sunflower','coast','alpine'])assert.equal(make.detectSubject(read(name),256),null);
assert.equal(make.detectSubject(new Uint8Array(64*64*4).fill(200),64),null);
const raw=read('body'),same=make(raw,raw,256,{mode:'full',keepBackground:true});
assert(same.identical);
assert.deepEqual(same.frame(.5,'burst'),raw);
console.log('PASS',frames,'帧，背景补位、轮廓亮差、动效、倒放与逐格像素守恒');
