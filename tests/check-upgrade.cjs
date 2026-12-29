// 两条真实代价函数都要能通过枚举对照。测试副本仅记录传给精确指派的函数和活动格。
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {get,root}=require('../scripts/samples.cjs'),make=require('../src/pixels.js');
const source=fs.readFileSync(path.join(root,'src/pixels.js'),'utf8');
const hook='function optimalAssignment(active,price,dest,onProgress,seats=active){';
assert.equal(source.split(hook).length,2);
const shadow={exports:{}};
new Function('module',source.replace(hook,hook+'module.cost={active,price};'))(shadow);
function costOf(cost,mapping){
  return cost.active.reduce((sum,s)=>sum+cost.price(s,mapping[s]),0);
}
function brute({active,price}){
  let lowest=Infinity;
  const used=new Set();
  function visit(row,sum){
    if(row===active.length){lowest=Math.min(lowest,sum);return;}
    for(const j of active)if(!used.has(j)){
      used.add(j);visit(row+1,sum+price(active[row],j));used.delete(j);
    }
  }
  visit(0,0);
  return lowest;
}
let seed=113;
function rgb(n){
  const a=new Uint8ClampedArray(n*n*4);
  for(let i=0;i<a.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    a[i]=i%4===3?255:(seed>>>24);
  }
  return a;
}
const summary={bruteForce:0,grids:[],randomSeek:true,adaptation:true};
for(const mode of ['local','full']){
  for(let run=0;run<12;run++){
    const n=run===11?3:2,a=rgb(n),b=rgb(n);
    const options={mode,quality:'optimal',shape:'all',proximity:run,detail:run*9,preserve:run*4,
      strokes:run===11?[{x:.5,y:.5,r:.17,value:-1}]:[]};
    const engine=shadow.exports(a,b,n,options),cost=shadow.cost;
    assert.equal(cost.active.length,mode==='local'&&n===3?8:n*n);
    const diff=Math.abs(costOf(cost,engine.destination)-brute(cost));
    assert(diff<1e-8,'穷举与指派差值 '+diff);
    summary.bruteForce++;
  }
  const n=24,a=rgb(n),b=rgb(n),opts={mode,shape:'all',strokes:[{x:.5,y:.5,r:.17,value:-1}]};
  const optimal=shadow.exports(a,b,n,{...opts,quality:'optimal'}),cost=shadow.cost;
  const exact=costOf(cost,optimal.destination),regular=costOf(cost,make(a,b,n,opts).destination);
  assert(exact<=regular+1e-9);
  summary.grids.push({n,mode,active:cost.active.length,exact,regular});
  assert.throws(()=>make(rgb(25),rgb(25),25,{mode,quality:'optimal'}),RangeError);
  // 先看后半段，再倒放、切换动效和重新定位，结果必须可复现。
  const playback=make(a,b,n,opts),direct=make(a,b,n,opts);
  const frames=[.071,.285,.611,.94].map(t=>[t,direct.frame(t,'particles').slice()]);
  assert.deepEqual(frames[2][1],direct.frame(.611));
  assert.deepEqual(frames[2][1],direct.frame(.611,'emerge'));
  assert.notDeepEqual(frames[2][1],direct.frame(.611,'flow'));
  for(const [p,image] of frames.reverse()){
    playback.frame(.65,'flow');
    assert.deepEqual(playback.frame(p,'particles'),image);
  }
}
const n=64,{b}=get('natural'),small=new Uint8ClampedArray(n*n*4);
for(let i=0;i<n*n;i++){
  const j=(i%n*4+Math.floor(i/n)*4*256)*4;
  small.set(b.subarray(j,j+4),4*i);
}
const light=new Uint8ClampedArray(n*n*4).fill(255),dark=light.map((_,i)=>i%4===3?255:18);
const stats=(a,adaptive)=>make.planLocal(a,small,n,{quality:'fast',adaptive}).adaptation;
assert(stats(light,true).eye>stats(dark,true).eye);
assert.deepEqual(stats(light,false),{eye:0,texture:0});
assert(stats(rgb(n),true).texture>stats(light,true).texture);
const map=make.makeMap(small,n),at=(x,y)=>Math.floor(n*y)*n+Math.floor(n*x);
assert(map.face[at(.43,.14)]>.45);
assert(map.hands[at(.32,.84)]>.55);
assert(map.field[at(.48,.36)]>map.field[at(.02,.02)]);
summary.result='PASS';
console.log(JSON.stringify(summary,null,2));
