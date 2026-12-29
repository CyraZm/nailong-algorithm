// 用纯色底和独立的几何真值检查分割；杯把中空，角色眼睛内有与底色相同的高光。
'use strict';
const assert=require('node:assert/strict');
const make=require('../src/pixels.js');
const colors={
  sky:[68,175,241],navy:[31,31,77],lemon:[248,213,25],mint:[136,230,190],coral:[255,135,135],
  dark:[24,24,26],orange:[253,154,73],violet:[199,177,244],red:[181,30,67],white:[255,255,255],black:[0,0,0],gray:[185,185,185]
};
function subject(key,x,y,bg){
  const dx=Math.abs(x-.5),oval=(a,b,w,h)=>((x-a)/w)**2+((y-b)/h)**2<1;
  if(key==='cup'){
    const handle=oval(.72,.49,.19,.205)&&!oval(.72,.49,.115,.132);
    if(x>.14&&x<.69&&y>.22&&y<.74||oval(.415,.74,.275,.09)||handle)return [162,63,36];
  }else if(key==='owl'){
    if(oval(.38,.4,.065,.085)||oval(.62,.4,.065,.085))return oval(.36,.38,.015,.015)||oval(.6,.38,.015,.015)?bg:[51,17,21];
    if(oval(.5,.53,.29,.34)||(dx>.15&&dx<.27&&y>.1+(.27-dx)&&y<.45))return [238,230,217];
  }else if(key==='robot'){
    if((dx<.03&&y>.06&&y<.2)||(dx<.27&&y>.2&&y<.48)||(dx<.18&&y>.48&&y<.71)||(dx>.095&&dx<.15&&y>.71&&y<.94))return [40,193,181];
  }else if(key==='fruit'){
    if(oval(.5,.56,.28,.34)||oval(.57,.18,.085,.05)||dx<.018&&y>.07&&y<.25)return [248,202,24];
  }
}
let cases=0;
for(const n of [64,128])for(const key of ['cup','owl','robot','fruit']){
  for(const [color,bg] of Object.entries(colors)){
    const mask=new Uint8Array(n*n),a=new Uint8ClampedArray(n*n*4);
    for(let i=0;i<n*n;i++){
      const x=(i%n+.5)/n,y=((i/n|0)+.5)/n,p=subject(key,x,y,bg);
      mask[i]=p?1:0;
      a.set([...(p||bg),255],4*i);
    }
    const found=make.detectSubject(a,n);
    assert(found,key+' / '+color+' 缺少主体');
    assert.deepEqual(found.mask,mask,key+' / '+color+' / '+n+'² 分割误差');
    cases++;
  }
}
// 多排角色的投影贯穿行间，最前排腿间的窄缝被脚尖封住。底色进入眼睛高光，不能被挖空。
let groups=0;
for(const n of [96,256])for(const cols of [3,5])for(const bg of [colors.white,colors.mint,colors.coral,colors.sky]){
  const mask=new Uint8Array(n*n),a=new Uint8ClampedArray(n*n*4);
  for(let i=0;i<n*n;i++){
    const x=(i%n+.5)/n,y=((i/n|0)+.5)/n;
    const dx=Math.abs((x*cols)%1-.5)/cols;
    const head=(dx/.058)**2+((y-.15)/.065)**2<1;
    const body=dx<.069&&y>=.15&&y<.76;
    const feet=dx<.05&&y>=.76&&y<.9&&(dx>.013||y>.87);
    const eye=(dx-.027)**2+(y-.15)**2<.012**2;
    mask[i]=head||body||feet;
    let drop=0;
    for(const row of [.35,.54,.72,.9])drop+=Math.exp(-(((y-row)/.029)**2));
    drop*=34*Math.min(1,x*10,(1-x)*10);
    const backdrop=bg.map((v,c)=>v-drop*(.78+c*.21));
    const rgb=mask[i]?(eye?bg:[239,174,48]):backdrop;
    a.set([...rgb,255],4*i);
  }
  const found=make.detectSubject(a,n);
  assert(found);
  const errors=mask.reduce((s,m,i)=>s+(m!==found.mask[i]),0);
  assert.equal(errors,0,cols+' 列 / '+bg+' / '+n+'² 有 '+errors+' 格误分');
  groups++;
}
console.log('PASS',cases,'组已知轮廓，12 种底色，另有',groups,'组多排投影和狭缝');
