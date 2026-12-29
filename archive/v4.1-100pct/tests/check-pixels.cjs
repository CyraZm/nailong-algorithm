// 测试只读项目内核。对测试副本的最终写色缓冲做标号，目标匹配和运动读取的原始像素不变。
'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {root,get,times}=require('../scripts/samples.cjs');
const srcPath=path.join(root,'src/pixels.js'),make=require(srcPath);
const source=fs.readFileSync(srcPath,'utf8');
assert.equal(source,fs.readFileSync(path.join(root,'奶龙算法.js'),'utf8'),'请先构建');
assert(fs.readFileSync(path.join(root,'奶龙算法.html'),'utf8').includes(source),'网页内核与源码不同');
const line='const color = new Uint32Array(new Uint8Array(source).buffer);';
assert.equal(source.split(line).length,2,'内核已改变，请同步测试插桩点');
const shadow={exports:{}};
new Function('module',source.replace(line,line+' for(let code=0;code<count;code++)color[code]=code;'))(shadow);
const tagged=shadow.exports;
const out=path.resolve(process.argv[2]||path.join(root,'generated/audit'));
fs.mkdirSync(out,{recursive:true});
const styles=['particles','emerge','flow','burst','line'],summary={version:'4.1',testedFrames:0,checkedSlots:0,cases:[],trace:null};
const words=a=>new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4);
const xy=(i,n)=>[i%n,Math.floor(i/n)];
function verify(label,data,points,motions){
  const {a,b,n,options}=data,L=n*n,orig=words(a),m=make(a,b,n,options),ids=tagged(a,b,n,options);
  assert.deepEqual(ids.destination,m.destination);
  const seen=new Uint8Array(L),active=new Uint8Array(L);
  if(m.plan)for(const i of m.plan.active){assert(i<L&&!active[i]);active[i]=1;}
  else active.fill(1);
  let moved=0,dist=0,different=0;
  for(let s=0;s<L;s++){
    const j=m.destination[s];assert(j<L&&!seen[j]);seen[j]=1;
    assert(active[s]||s===j);assert.equal(active[s],active[j]);
    if(j!==s)moved++;
    if(orig[s]!==orig[j])different++;
    dist+=Math.hypot(s%n-j%n,Math.floor(s/n)-Math.floor(j/n));
  }
  const log={label,n,mode:options.mode,quality:options.quality||'standard',
    active:m.plan?m.plan.active.length:L,locked:m.plan?L-m.plan.active.length:0,endpointMoved:moved,endpointDifferentRGBA:different,
    meanEndpointDistance:+(dist/L).toFixed(6),styles:motions,framesPerStyle:points.length,framesVerified:0};
  let watch=-1;const track=['frame0,time_s,progress,x,y,source_id,r,g,b,a'];
  if(label==='natural-24'){
    const j=Math.round((248-166)/596*n)*n+Math.round((296-36)/596*n);
    watch=m.destination.indexOf(j);
    summary.trace={sourceID:watch,sourceXY:xy(watch,n),destinationID:j,destinationXY:xy(j,n),rgba:Array.from(a.subarray(watch*4,watch*4+4))};
  }
  for(const style of motions)for(const [f,t] of points.entries()){
    const current=words(m.frame(t,style)),tags=words(ids.frame(t,style));
    assert.equal(current.length,L);assert.equal(tags.length,L);seen.fill(0);
    for(let j=0;j<L;j++){
      const s=tags[j];
      if(s>=L||seen[s])throw Error(label+' 越界或重复编号 '+s+' at '+t);
      seen[s]=1;
      if(current[j]!==orig[s])throw Error(label+' RGBA 改变 '+s+' at '+t);
      if((!active[j]||t===0)&&s!==j)throw Error(label+' 锁定区或起点偏移 '+j+' at '+t);
      if(t===1&&m.destination[s]!==j)throw Error(label+' 终点不一致');
      if(watch===s&&style==='particles')track.push([f,(f/24).toFixed(6),t.toFixed(8),...xy(j,n),s,...summary.trace.rgba].join(','));
    }
    assert(!seen.includes(0));log.framesVerified++;summary.testedFrames++;summary.checkedSlots+=L;
  }
  if(watch>=0){assert.equal(track.length,points.length+1);fs.writeFileSync(path.join(out,'eye-trace.csv'),track.join('\n')+'\n');}
  summary.cases.push(log);
  console.log(label,log.framesVerified,'frames OK');
}

for(const label of ['natural','full','banana'])verify(label+'-24',get(label),times(4,24),styles);
for(const label of ['vivid','natural','faint','scenic'])verify(label+'-20',get(label),times(4,20),['particles']);
const base=get('natural');
function resize(a,n){
  const b=new Uint8ClampedArray(n*n*4),src=words(a),dst=words(b);
  for(let i=0;i<n*n;i++)dst[i]=src[Math.floor((i%n)*base.n/n)+base.n*Math.floor(Math.floor(i/n)*base.n/n)];
  return b;
}
const sample=[0,.01,.17,.33,.5,.82,.99,1];
for(const n of [24,64,96,128,160,256,384]){
  const a=resize(base.a,n),b=resize(base.b,n);
  for(const mode of ['local','full']){
    const isLocal=mode==='local';
    const options=isLocal?{...base.options,quality:n===128?'fine':'fast',strokes:[{x:.5,y:.5,r:.08,value:-1},{x:.25,y:.25,r:.07,value:1}]}:{mode,quality:'fast'};
    if(n===24)options.quality='optimal';
    if(isLocal)assert.equal(make.makeMap(b,n,options).mobility[n/2*n+n/2],0);
    verify(mode+'-'+n,{a,b,n,options},sample,styles);
  }
}
const n=64,a=resize(base.a,n),b=resize(base.b,n);
for(const [label,opts] of [
  ['preserve100',{preserve:100,quality:'fast'}],
  ['preserve50',{preserve:50,quality:'fast'}],
  ['prox0',{proximity:0,quality:'fast'}],
  ['prox50',{proximity:50,quality:'fast'}],
  ['identical',{quality:'fast'}]
]){
  const options={...base.options,...opts};
  if(label==='preserve100')assert.equal(make.makeMap(b,n,options).active.length,0);
  verify(label,{a,b:label==='identical'?a:b,n,options},sample,styles);
}
verify('same-full',{a,b:a,n,options:{mode:'full',quality:'fast'}},sample,styles);
verify('original-full',get('original'),sample,styles);
verify('bust-full',get('bust'),sample,styles);
for(const name of ['alpine-vivid','alpine-full'])verify(name,get(name),sample,styles);
summary.result='PASS';
fs.writeFileSync(path.join(out,'pixel-audit.json'),JSON.stringify(summary,null,2)+'\n');
console.log('PASS',summary.testedFrames,'frames',summary.checkedSlots,'slots',summary.trace);
