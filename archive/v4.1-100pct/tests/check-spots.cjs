// 只测局部匹配的终点、进度和像素守恒，不运行播放或导出。
'use strict';
const assert=require('node:assert/strict');
const make=require('../src/pixels.js');
const {get,read}=require('../scripts/samples.cjs');
const {n,b,options}=get('natural');
assert.equal(n,256);
const mask=make.makeMap(b,n,options);
const offsets=[-n-1,-n,-n+1,-1,1,n-1,n,n+1];
function distance(a,i,c,j){
  return Math.max(...[0,1,2].map(k=>Math.abs(a[4*i+k]-c[4*j+k])));
}
// 排除五官和手部。原来至少六个邻格颜色接近、现在至多三个接近，
// 且本格发生明显变色，计作一个疑似新增杂点。这个指标也会计入部分真实纹理。
function countSpots(a,out){
  let count=0;
  for(let i=n;i<n*n-n;i++){
    if(i%n===0||i%n===n-1||mask.face[i]>.22||mask.hands[i]>.35)continue;
    if(distance(a,i,out,i)<40)continue;
    const similar=img=>offsets.filter(d=>distance(img,i,img,i+d)<40).length;
    if(similar(a)>=6&&similar(out)<=3)count++;
  }
  return count;
}
for(const [name,rect,baseline] of [
  ['coast',[68,88,96,97],120],     // 海面，含截图落点 (85,94)
  ['sunflower',[69,62,95,83],168] // 嘴角下方的天空
]){
  const a=read(name);
  let progress=0;
  const prepared=make.planLocal(a,b,n,options,function(p){
    assert.equal(arguments.length,1,'进度回调不应携带重排中间帧');
    assert(p>=progress&&p<=1);
    progress=p;
  });
  assert.equal(progress,1);
  const engine=make(a,b,n,{...options,prepared}),out=engine.frame(1);
  const seen=new Uint8Array(n*n);
  for(let i=0;i<n*n;i++){
    const j=engine.destination[i];
    assert(j<n*n&&!seen[j],'落点重复或越界');
    seen[j]=1;
    for(let c=0;c<4;c++)assert.equal(out[4*j+c],a[4*i+c]);
  }
  const [x0,y0,x1,y1]=rect;
  let bright=0;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const i=y*n+x;
    if(distance(a,i,out,i)>=40&&out[4*i+1]>a[4*i+1])bright++;
  }
  assert.equal(bright,0,name+' 截图区域出现亮点');
  if(name==='coast')assert(distance(a,94*n+85,out,94*n+85)<15);
  assert(out[4*(35*n+112)+1]+95<out[4*(55*n+112)+1],'瞳孔对比不足');
  assert(out[4*(55*n+86)+1]+40<out[4*(55*n+112)+1],'嘴线对比不足');
  const spots=countSpots(a,out);
  assert(spots<baseline*.1,name+' 疑似新增杂点过多');
  console.log(name,{bright,spots,baseline,slots:seen.length});
}
