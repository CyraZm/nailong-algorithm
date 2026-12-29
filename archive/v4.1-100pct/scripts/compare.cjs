// 对比组：保留原始 256 格分辨率，对比四档局部浮现与完全重排。
'use strict';
const path=require('node:path'),fs=require('node:fs');
const {get,root}=require('./samples.cjs'),{png}=require('./render.cjs'),make=require('../src/pixels.js');
const out=path.resolve(process.argv[2]||path.join(root,'generated/compare'));
fs.mkdirSync(out,{recursive:true});
const {a,b,n,options}=get('natural'),raw=make.makeMap(b,n,options).raw;
const data={source:a},rows=[];
for(const name of ['vivid','natural','faint','scenic','full','bust']){
 const entry=get(name),m=make(entry.a,entry.b,n,entry.options),frame=m.frame(1);
 data[name]=frame;
 let bandPixels=0,difference=0,moved=0,changed=0;
 for(let j=0;j<n*n;j++){
   const x=j%n,y=(j/n)|0;
   const nearEdge=raw[j]>.5&&((x>0&&raw[j-1]<.5)||(x<n-1&&raw[j+1]<.5)||(y>0&&raw[j-n]<.5)||(y<n-1&&raw[j+n]<.5));
   if(nearEdge)bandPixels++;
   if(m.destination[j]!==j)moved++;
   let error=0;
   for(let c=0;c<3;c++)error+=Math.abs(frame[j*4+c]-a[j*4+c]);
   if(error)changed++;
   if(nearEdge)difference+=error;
 }
 rows.push({name,bandPixels,bandMeanAbsoluteRGBChange:+(difference/(3*Math.max(1,bandPixels))).toFixed(3),endpointMoved:moved,endpointChangedRGB:changed,locked:m.plan?n*n-m.plan.active.length:0});
 if(name==='natural')fs.writeFileSync(path.join(out,'ginkgo-natural.png'),png(frame,n));
}
function strip(names,file){
 const w=n*names.length+4*(names.length-1),rgba=Buffer.alloc(w*n*4,255);
 names.forEach((name,k)=>{
   const src=Buffer.from(data[name]);for(let y=0;y<n;y++)src.copy(rgba,(y*w+k*(n+4))*4,n*y*4,n*(y+1)*4);
 });
 fs.writeFileSync(path.join(out,file),png(rgba,w,n));
}
strip(['source','vivid','natural','faint','scenic'],'presets.png');
strip(['source','natural','bust','full'],'modes.png');
fs.writeFileSync(path.join(out,'contours.json'),JSON.stringify(rows,null,2)+'\n');
console.table(rows);
