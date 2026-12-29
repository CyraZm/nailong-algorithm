// 用雪山草甸、256²、深度收敛复测鲜明档蓝点和全身目标投影。
// 基线是 4.0 的两张原尺寸终帧。统计用阈值不参与输出像素的写入。
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {get,root,read}=require('../scripts/samples.cjs'),{png}=require('../scripts/render.cjs');
const make=require('../src/pixels.js');
const output=path.resolve(process.argv[2]||path.join(root,'generated/color'));
fs.mkdirSync(output,{recursive:true});
const vivid=get('alpine-vivid'),full=get('alpine-full'),{n}=full;
assert.equal(n,256);
const mask=make.makeMap(vivid.b,n,vivid.options).raw;
const blue=(a,i)=>a[4*i+2]-a[4*i]>=30&&a[4*i+2]-a[4*i+1]>10;
const white=(a,i)=>Math.min(a[4*i],a[4*i+1],a[4*i+2])>=241;
const body=[],ground=[];
for(let i=0;i<n*n;i++){
  const x=i%n,y=(i/n)|0;
  if(mask[i]>.5&&y>=65&&y<148)body.push(i);
  if(x>=70&&x<123&&y>=233&&y<241)ground.push(i);
}
const count=(indices,a,test)=>indices.reduce((sum,i)=>sum+test(a,i),0);
const render=({a,b,n,options})=>{
  const engine=make(a,b,n,options),rgba=engine.frame(1).slice();
  // 排序会原地修改数组。比较副本，保留首尾帧中每个像素的位置。
  const sorted=bytes=>new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4).slice().sort();
  const src=sorted(a),end=sorted(rgba);
  assert(src.every((x,i)=>x===end[i]),'源图颜色集合或重复次数改变');
  return rgba;
};
const raw=read('character'),copy=raw.slice();
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
assert(same(make.fullBodyGuide(raw,n),full.b),'全身参考与浏览器采样不一致');
assert(same(raw,copy),'目标原件被覆盖');
assert(same(render(get('original')),raw),'同图应保持原位');
const oldVivid=read('4.0/alpine-vivid'),oldFull=read('4.0/alpine-full');
const currentVivid=render(vivid),currentFull=render(full);
const report={
  sample:'雪山草甸',quality:'fine',n,
  blue:'B - R >= 30 and B - G > 10',
  shoulderChest:{rows:[65,147],mask:'raw > 0.5',cells:body.length,input:count(body,vivid.a,blue),
    previous:count(body,oldVivid,blue),current:count(body,currentVivid,blue)},
  ground:{cols:[70,122],rows:[233,240],cells:ground.length,
    previousBlue:count(ground,oldFull,blue),currentBlue:count(ground,currentFull,blue),currentWhite:count(ground,currentFull,white)},
};
assert(report.shoulderChest.current<report.shoulderChest.input);
assert(report.shoulderChest.current<report.shoulderChest.previous*.25,'主体蓝点过多');
assert.equal(report.ground.currentWhite,ground.length);
assert.equal(report.ground.currentBlue,0);
for(const [x,y] of [[87,228],[122,226],[133,239],[150,242]]){
  assert(!white(currentFull,y*n+x)&&!white(full.b,y*n+x),'脚趾缺失');
}
report.feetIntact=true;report.result='PASS';
const w=n*2+4,pixels=Buffer.alloc(w*w*4,255);
for(const [k,img] of [oldVivid,currentVivid,oldFull,currentFull].entries()){
  const src=Buffer.from(img);
  for(let y=0;y<n;y++)src.copy(pixels,4*((y+(k>>1)*(n+4))*w+k%2*(n+4)),4*y*n,4*(y+1)*n);
}
fs.writeFileSync(path.join(output,'alpine-update.png'),png(pixels,w));
fs.writeFileSync(path.join(output,'color.json'),JSON.stringify(report,null,2)+'\n');
console.log(report);
