'use strict';
const path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
const fixtures=path.join(root,'tests','fixtures');
const {n,config,strengths}=JSON.parse(fs.readFileSync(path.join(fixtures,'settings.json'),'utf8'));
const read=key=>new Uint8ClampedArray(fs.readFileSync(path.join(fixtures,key+'.rgba')));
const cases={
  vivid:{...config,...strengths.vivid},
  natural:{...config,...strengths.natural},
  faint:{...config,...strengths.faint},
  scenic:{...config,...strengths.scenic},
  deep:{...config,...strengths.natural,quality:'fine'},
  'alpine-vivid':{...config,...strengths.vivid,quality:'fine'},
  'alpine-full':{mode:'full',quality:'fine'},
  full:{mode:'full',quality:'standard'},
  bust:{mode:'full',quality:'standard'},
  original:{mode:'full',quality:'standard'},
  banana:{mode:'full',quality:'standard'}
};
function get(name){
 if(!Object.hasOwn(cases,name))throw new Error('可选样例 '+Object.keys(cases).join(' / '));
 const source=({banana:'banana',original:'character','alpine-vivid':'alpine','alpine-full':'alpine-full'})[name]||'ginkgo';
 const target=name==='original'?'character':cases[name].mode==='full'&&name!=='bust'?'body':'nailong';
 return {a:read(source),b:read(target),n,options:structuredClone(cases[name])};
}
function times(seconds=4,fps=24,bounce=false){
 const steps=Math.round(seconds*fps);
 if(![20,24].includes(fps)||!Number.isInteger(seconds*2)||seconds<1||seconds>8)throw new Error('时长 1 至 8 秒，步长 0.5，帧率 20 或 24');
 const points=Array(fps/2).fill(0);
 for(let j=1;j<=steps;j++)points.push(j/steps);
 points.push(...Array(fps).fill(1));
 if(bounce)for(let j=steps-1;j>=0;j--)points.push(j/steps);
 return points;
}
module.exports={root,fixtures,get,times,cases,read};
