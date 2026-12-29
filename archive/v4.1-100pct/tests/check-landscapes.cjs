// 使用相同的四张 256² 采样图和相同上半身目标，比较 3.0 与 4.1 的自然档。
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {get,root,read}=require('../scripts/samples.cjs'),{png}=require('../scripts/render.cjs');
const prior=require('../archive/v3/src/pixels.js'),current=require('../src/pixels.js');
const previous=require('../archive/v3/tests/fixtures/settings.json').config;
const {b,n,options}=get('natural'),[u,v,rx,ry]=current.NAILONG_LANDMARKS[0];
const out=path.resolve(process.argv[2]||path.join(root,'generated/landscapes'));
fs.mkdirSync(out,{recursive:true});
const names=['ginkgo','sunflower','coast','alpine'],gap=4,w=3*n+2*gap,h=4*n+3*gap;
const sheet=Buffer.alloc(w*h*4,255),eye=new Uint8Array(n*n);
for(let i=0;i<n*n;i++)eye[i]=(((i%n+.5)/n-u)/rx)**2+((((i/n|0)+.5)/n-v)/ry)**2<=1;
const eyeCount=eye.reduce((x,y)=>x+y);
const report={n,eyePixels:eyeCount,eyeRegion:[u,v,rx,ry],source:'RGB MAE to input, entire frame',eye:'RGB MAE to target in large eye ellipse',rows:[],averages:{}};
const round=t=>Math.round(t*1000)/1000;
for(const [k,name] of names.entries()){
  const a=read(name),row={name};
  const columns=[a];
  for(const [version,make,opts] of [['v3',prior,previous],['v4',current,options]]){
    const end=make(a,b,n,opts).frame(1);
    columns.push(end);
    let change=0,err=0;
    for(let i=0;i<n*n;i++)for(let c=4*i;c<4*i+3;c++){
      change+=Math.abs(end[c]-a[c]);
      if(eye[i])err+=Math.abs(end[c]-b[c]);
    }
    row[version]={source:round(change/(3*n*n)),eye:round(err/(3*eyeCount))};
  }
  columns.forEach((rgba,j)=>{
    const buf=Buffer.from(rgba);
    for(let y=0;y<n;y++)buf.copy(sheet,((k*(n+gap)+y)*w+j*(n+gap))*4,y*n*4,(y+1)*n*4);
  });
  console.log(row);report.rows.push(row);
}
for(const key of ['source','eye']){
  const avg=rev=>report.rows.reduce((t,r)=>t+r[rev][key]/names.length,0);
  const v3=avg('v3'),v4=avg('v4');
  report.averages[key]={v3:round(v3),v4:round(v4),reductionPercent:round((1-v4/v3)*100)};
  assert(v4<v3,'默认自然档平均误差回退 '+key);
}
console.log(report.averages);
fs.writeFileSync(path.join(out,'landscapes.json'),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(out,'landscapes.png'),png(sheet,w,h));
