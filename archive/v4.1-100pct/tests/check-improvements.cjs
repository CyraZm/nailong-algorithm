// 复现海滨栈道脸颊的成片异色，并检查雪山与银杏的主体内部、轮廓和背景。
// 4.1-preview 保存本次调整脸颊前的终帧。4.0.1 直接运行归档内核。
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {root,get,read}=require('../scripts/samples.cjs'),{png}=require('../scripts/render.cjs');
const current=require('../src/pixels.js'),prior=require('../archive/v4.0.1/src/pixels.js');
const dir=path.resolve(process.argv[2]||path.join(root,'generated/improvements'));
fs.mkdirSync(dir,{recursive:true});
// 用固定的 100% 轮廓划定统计区域，调节强度不能改变样本范围。
const {b,n,options}=get('vivid'),map=current.makeMap(b,n,{...options,regions:{rim:100}});
assert.equal(n,256);
const indices=select=>Array.from({length:n*n},(_,i)=>i).filter(i=>select(i,i%n,Math.floor(i/n)));
const cheek=indices((i,x,y)=>x>=102&&x<=122&&y>=49&&y<=64);
const neck=indices((i,x,y)=>x>=102&&x<=134&&y>=65&&y<=85);
const inner=indices((i,x,y)=>y>115&&map.core[i]>.85&&map.rim[i]<.1&&map.hands[i]<.2);
const band=indices((i,x,y)=>y>115&&map.rim[i]>.6&&map.hands[i]<.2);
const outer=indices(i=>map.raw[i]<=.5);
const blue=(a,i)=>a[4*i+2]-a[4*i]>=30&&a[4*i+2]-a[4*i+1]>10;
function measure(a,end){
  function change(i){
    const p=4*i;
    return (Math.abs(a[p]-end[p])+Math.abs(a[p+1]-end[p+1])+Math.abs(a[p+2]-end[p+2]))/3;
  }
  const mae=zone=>+(zone.reduce((s,i)=>s+change(i),0)/zone.length).toFixed(3);
  const strong=zone=>zone.filter(i=>change(i)>=30).length;
  return {cheek:mae(cheek),cheekStrong:strong(cheek),neck:mae(neck),neckStrong:strong(neck),
    inner:mae(inner),band:mae(band),outside:mae(outer),outsideNewBlue:outer.filter(i=>blue(end,i)&&!blue(a,i)).length};
}
// 仅将内核终帧的整数格并排放大，方便观察原始像素。无插值或调色。
function sheet(name,rows,x=0,y=0,width=n,height=n,scale=1){
  const w=(width*scale+4)*rows[0].length-4,h=(height*scale+4)*rows.length-4;
  const out=Buffer.alloc(4*w*h,255),pixels=new Uint32Array(out.buffer,out.byteOffset,w*h);
  rows.forEach((row,r)=>row.forEach((image,c)=>{
    const src=new Uint32Array(image.buffer,image.byteOffset,n*n);
    for(let v=0;v<height*scale;v++)for(let u=0;u<width*scale;u++){
      const j=(r*(height*scale+4)+v)*w+c*(width*scale+4)+u;
      pixels[j]=(src[(y+Math.floor(v/scale))*n+x+Math.floor(u/scale)]);
    }
  }));
  fs.writeFileSync(path.join(dir,name+'.png'),png(out,w,h));
}
const report={n,preset:'vivid',metric:'Mean absolute per-channel RGB change from input. Strong if >= 30.',
  cheek:{x:[102,122],y:[49,64],cells:cheek.length},neck:{x:[102,134],y:[65,85],cells:neck.length},
  innerCells:inner.length,bandCells:band.length,outsideCells:outer.length,rows:[]};
const rows=[];
for(const name of ['coast','ginkgo','alpine']){
  const a=read(name),opts={...options,quality:name==='alpine'?'fine':'standard'};
  const before=prior(a,b,n,opts).frame(1);
  let progress=0;
  const plan=current.planLocal(a,b,n,opts,p=>{assert(p>=progress&&p<=1);progress=p;});
  assert.equal(progress,1);
  const end=current(a,b,n,{...opts,prepared:plan}).frame(1);
  const row={name,quality:opts.quality,iterations:plan.iterations,earlyStopped:plan.earlyStopped,
    v401:measure(a,before),v41:measure(a,end)};
  const weights=current.inspectWeights(a,b,n,opts);
  assert.deepEqual(weights.field,plan.field);
  assert(row.v41.inner<row.v401.inner&&row.v41.inner<row.v41.band,name+' 身体内部未减弱');
  assert(row.v41.outside<row.v401.outside,name+' 背景变化增大');
  if(name==='alpine'){
    assert(row.v41.outsideNewBlue<row.v401.outsideNewBlue);
    assert(plan.earlyStopped&&plan.iterations>=81&&plan.iterations<240);
  }
  if(name==='coast'){
    const preview=read('4.1-preview/coast-vivid');
    const colors=a=>new Uint32Array(a.buffer,a.byteOffset,n*n).slice().sort();
    assert.deepEqual(colors(preview),colors(a));
    row.beforeCheekFix=measure(a,preview);
    assert(row.beforeCheekFix.cheekStrong>100);
    assert(row.v41.cheekStrong<=5&&row.v41.neckStrong<=5,'海滨脸颊或颈部出现大块异色');
    assert(row.v41.cheek<row.beforeCheekFix.cheek*.25);
    const shade=(x,y)=>end[(x+y*n)*4+1];
    assert(shade(112,35)+100<shade(112,55),'瞳孔应保持清晰');
    assert(shade(86,55)+40<shade(112,55),'嘴线应保持清晰');
    sheet('coast-face',[[preview,end]],59,11,102,82,4);
  }
  rows.push([a,before,end]);report.rows.push(row);
  console.log(name,row.v41);
}
sheet('local-update',rows);
const a=read('coast'),standard=current.inspectWeights(a,b,n,options);
assert.deepEqual(current.inspectWeights(a,b,n,{...options,regions:undefined}).field,standard.field);
const baseline=current.inspectWeights(a,b,n,{...options,regions:{rim:100}});
assert(standard.field.every((v,i)=>map.rim[i]!==0||v===baseline.field[i]),'轮廓之外的权重发生变化');
assert(band.some(i=>standard.field[i]>baseline.field[i]),'过渡带权重没有提高');
for(const key of Object.keys(current.regionDefaults)){
  const draft=current.inspectWeights(a,b,n,{...options,regions:{[key]:0}});
  assert(draft.field.some((w,i)=>w<standard.field[i]-.01),'无效分区 '+key);
}
const small=32,shrink=data=>{
  const buf=new Uint8ClampedArray(4*small*small);
  for(let i=0;i<small*small;i++){
    const p=4*((i%small)+Math.floor(i/small)*n)*n/small;
    buf.set(data.subarray(p,p+4),4*i);
  }
  return buf;
};
const edited={...options,regions:{cheeks:30,rim:110,body:50},quality:'fine',earlyStop:false,strokes:[{x:.5,y:.5,r:.08,value:-1}]};
const plan=current.planLocal(shrink(a),shrink(b),small,edited);
const actual=current.inspectWeights(shrink(a),shrink(b),small,edited);
assert.equal(plan.iterations,240);assert(!plan.earlyStopped);
assert.deepEqual(actual.field,plan.field);
assert(actual.locked.some(Boolean)&&actual.locked.every((v,i)=>!v||(!actual.field[i]&&plan.destination[i]===i)));
report.result='PASS';
fs.writeFileSync(path.join(dir,'improvements.json'),JSON.stringify(report,null,2)+'\n');
console.log('PASS');
