/* 奶龙算法 4.0.1 · 专精奶龙像素重排与浮现内核
   独立实现，核心匹配与收敛机制参照 Spu7Nix 的 Obamify。可通过浏览器脚本或 Node.js 的 require 使用。
   原图与目标图均先按所选取景绘制在边长 n 的正方形画布上。
   例
     const n = 256;
     const a = sourceCtx.getImageData(0, 0, n, n).data;
     const b = targetCtx.getImageData(0, 0, n, n).data;
     const motion = createPixelShift(a, b, n, {mode:'local', ...createPixelShift.presets.natural});
     const rgba = motion.frame(0.75, 'emerge');
     outputCtx.putImageData(new ImageData(rgba, n, n), 0, 0);

   输入为 n×n 个 RGBA 像素组成的 Uint8ClampedArray 或 Uint8Array。
   局部浮现模式 {mode:'local', proximity:26, detail:90, preserve:70, adaptive:true}：
   - 加权 RGB 平方误差、原位颜色锚定与分区域四次方距离惩罚。关闭 adaptive 可停用基于原图的调节。
   - proximity 0..50 经指数映射到 Obamify 宽动态范围（10 鲜明 / 26 自然 / 38 隐约 / 50 极微）；
   - quality 取 fast / standard / fine，控制几何衰减半径的交换代数（300 / 1,200 / 3,840 次尝试每像素）；
   - strokes 为用户手绘权重笔迹（-1 锁定、0 擦除、1 加强），坐标和半径按画布边长归一化。
   完全重排模式可用 {mode:'full'} 或直接传入 0..100 的 locality 空间权重。
   若以项目的标准构图采样全身目标，createPixelShift.fullBodyGuide(b,n) 可生成不含地面投影的参考。
   quality:'optimal' 仅用于 n<=24 的精确指派。frame(progress, style) 的进度为 0 到 1。
   运动方式支持 particles（粒子）、emerge（浮现，内核默认）、flow（流动）、burst（聚散）、line（直线）。
   目标图只参与匹配，每帧使用原图的全部采样像素，每个像素恰好出现一次且 RGBA 原封不动。
*/

// 专精正方形上半身奶龙（596×596，由原图 678×1206 在 (36, 166) 精确裁切去影）的解剖重点：
// [归一化中心x, 归一化中心y, 横向半径, 纵向半径, 权重强度]
const NAILONG_LANDMARKS=[
  [(292-36)/596,(248-166)/596,42/596,36/596,1.00], // 右眼（大绿眼+黑瞳）
  [(218-36)/596,(252-166)/596,20/596,24/596,0.95], // 左眼（探出的暗眼）
  [(238-36)/596,(294-166)/596,42/596,18/596,0.92], // 抿嘴微笑线
  [(225-36)/596,(665-166)/596,72/596,58/596,0.85], // 右手抱肚（四指）
  [(124-36)/596,(635-166)/596,32/596,48/596,0.72], // 左侧抱肚手
  [(375-36)/596,(530-166)/596,48/596,90/596,0.18], // 手臂弯折阴影线（柔和过渡）
];

// 仅用于按全身原图的标准构图采样后的目标。脚掌和指尖深棕，投影是浅灰棕色。
// 去掉脚旁和脚间的地面色，不改变原始素材、源像素池或渲染出的帧。
function fullBodyGuide(target,n){
  const guide=new Uint8ClampedArray(target);
  for(let k=Math.floor(n*.82)*n*4;k<guide.length;k+=4){
    if(guide[k+1]>=139 && guide[k+2]>=112)guide[k]=guide[k+1]=guide[k+2]=254;
  }
  return guide;
}

function localMap(target,n,opts={}){
  const size=n*n,vec=()=>new Float32Array(size),clamp=x=>Math.max(0,Math.min(1,x));
  const light=vec(),raw=vec(),field=vec(),details=vec(),core=vec(),locked=new Uint8Array(size);
  const border=new Map();
  let sides=0;
  for(let i=0;i<size;i++){
    const r=target[i*4],g=target[i*4+1],b=target[i*4+2];
    light[i]=(.27*r+.64*g+.09*b)/255;
    const x=i%n,y=(i/n)|0;
    // 只统计上、左、右三边主色（正方形上半身奶龙底边为圆肚，不应把肚皮误当背景色）
    if(x<Math.max(1,n*.02)||x>=n-Math.max(1,n*.02)||y<Math.max(1,n*.02)){
      const h=(r>>5)*64+(g>>5)*8+(b>>5);
      const bin=border.get(h)||[0,0,0,0];
      bin[0]++;bin[1]+=r;bin[2]+=g;bin[3]+=b;sides++;border.set(h,bin);
    }
  }
  let shape=opts.shape||'auto';
  const bin=[...border.values()].sort((a,b)=>b[0]-a[0])[0];
  const [q,br,bg,bb]=bin,mr=br/q,mg=bg/q,mb=bb/q;
  const custom=opts.strokes||[];
  let hasSolidBg=false;
  if(shape==='auto'&&(q/sides>.35||opts.featurePoints?.length||opts.nailong!==false)){
    const seen=new Uint8Array(size),fifo=new Uint32Array(size);
    let start=0,end=0;
    function add(i){
      if(seen[i])return;
      seen[i]=1;
      const r=target[4*i],g=target[4*i+1],b=target[4*i+2];
      const diff=Math.max(Math.abs(r-mr),Math.abs(g-mg),Math.abs(b-mb));
      const sat=Math.max(r,g,b)-Math.min(r,g,b);
      if(diff<38&&sat<30){fifo[end++]=i;raw[i]=clamp((diff-18)/20);}
    }
    raw.fill(1);
    for(let x=0;x<n;x++){
      add(x);add(n*x);add(n*x+n-1);
      // 底边只从确实接近背景色的两侧角落开始填充，绝不误删底部圆肚
      const bi=(n-1)*n+x;
      if(Math.max(Math.abs(target[4*bi]-mr),Math.abs(target[4*bi+1]-mg),Math.abs(target[4*bi+2]-mb))<24)add(bi);
    }
    while(start<end){
      const j=fifo[start++],x=j%n;
      if(j>=n)add(j-n);if(j<size-n)add(j+n);
      if(x>0)add(j-1);if(x<n-1)add(j+1);
    }
    // 识别主体内部被阴影隔断的大块纯背景空洞（忽略极小的眼睛高光）
    const holeSeen=new Uint8Array(size),minHole=Math.max(16,Math.round(size*.002));
    for(let i=0;i<size;i++){
      if(raw[i]<.5||holeSeen[i])continue;
      const d0=Math.max(Math.abs(target[4*i]-mr),Math.abs(target[4*i+1]-mg),Math.abs(target[4*i+2]-mb));
      if(d0>=24)continue;
      let hs=0,he=0;holeSeen[i]=1;fifo[he++]=i;
      while(hs<he){
        const j=fifo[hs++],x=j%n;
        const tryNb=nb=>{
          if(holeSeen[nb]||raw[nb]<.5)return;
          const d=Math.max(Math.abs(target[4*nb]-mr),Math.abs(target[4*nb+1]-mg),Math.abs(target[4*nb+2]-mb));
          if(d<30){holeSeen[nb]=1;fifo[he++]=nb;}
        };
        if(j>=n)tryNb(j-n);if(j<size-n)tryNb(j+n);if(x>0)tryNb(j-1);if(x<n-1)tryNb(j+1);
      }
      if(he>=minHole){
        for(let k=0;k<he;k++){
          const j=fifo[k],d=Math.max(Math.abs(target[4*j]-mr),Math.abs(target[4*j+1]-mg),Math.abs(target[4*j+2]-mb));
          raw[j]=clamp((d-16)/14);
        }
        end+=he;
      }
    }
    if(end<size*.04||end>size*.994)shape='oval';
    else hasSolidBg=true;
  }else if(shape==='auto')shape='oval';

  if(shape==='all')raw.fill(1);
  if(shape==='oval'){
    const cx=opts.center?.[0]??.5,cy=opts.center?.[1]??.5;
    raw.fill(1);
    for(let i=0;i<size;i++){
      const x=((i%n+.5)/n-cx)/.46,y=((((i/n)|0)+.5)/n-cy)/.50,d2=x*x+y*y;
      const t=clamp(1-d2*.85);core[i]=t*t*(.45+.55*Math.exp(-1.7*d2));
    }
  }

  function blur(src,r){
    const work=vec();
    for(let k=0;k<2;k++){
      const from=k?work:src,to=k?vec():work;
      for(let y=0;y<n;y++){
        let sum=0;
        for(let x=0;x<r;x++)sum+=from[y*n+x];
        for(let x=0;x<n;x++){
          if(x+r<n)sum+=from[y*n+x+r];
          if(x>r)sum-=from[y*n+x-r-1];
          to[x*n+y]=sum/(Math.min(n-1,x+r)-Math.max(0,x-r)+1);
        }
      }
      if(k)return to;
    }
  }
  function chamfer(dist){
    for(let i=0;i<size;i++){
      const x=i%n;
      if(x>0)dist[i]=Math.min(dist[i],dist[i-1]+1);
      if(i>=n)dist[i]=Math.min(dist[i],dist[i-n]+1,x>0?dist[i-n-1]+1.414:1e5,x<n-1?dist[i-n+1]+1.414:1e5);
    }
    for(let i=size-1;i>=0;i--){
      const x=i%n;
      if(x<n-1)dist[i]=Math.min(dist[i],dist[i+1]+1);
      if(i<size-n)dist[i]=Math.min(dist[i],dist[i+n]+1,x<n-1?dist[i+n+1]+1.414:1e5,x>0?dist[i+n-1]+1.414:1e5);
    }
  }

  const landmarks=opts.featurePoints??(opts.nailong===false?[]:NAILONG_LANDMARKS);
  const boost=clamp((opts.detail??90)/100);
  const mobility=vec(),paint=vec(),face=vec(),hands=vec();
  const specialized=hasSolidBg && opts.nailong!==false && !opts.featurePoints;

  // 仅在前景内部做归一化模糊，确保纯色白底永不渗出假外框对比度
  const fineR=Math.max(2,Math.round(n*.022)),fgNum=vec();
  for(let i=0;i<size;i++)fgNum[i]=light[i]*raw[i];
  const bNum=blur(fgNum,fineR),bDen=blur(raw,fineR);

  // 内向距离场（距纯色背景边缘的距离）
  const inDist=vec();
  if(hasSolidBg){
    for(let i=0;i<size;i++)inDist[i]=raw[i]<.5?0:1e5;
    chamfer(inDist);
  }else inDist.fill(n);

  const feather=n*.122;
  const rawW=vec();
  for(let i=0;i<size;i++){
    const x=(i%n+.5)/n,y=(((i/n)|0)+.5)/n;
    const fgAvg=bDen[i]>.08?bNum[i]/bDen[i]:light[i];
    const contrast=clamp(Math.abs(light[i]-fgAvg)*6.0);
    const dark=clamp((.52-light[i])*3.2);
    let lm=0;
    for(let k=0;k<landmarks.length;k++){
      const [u,v,rx,ry,amt]=landmarks[k];
      const sx=(x-u)/rx,sy=(y-v)/ry;
      lm=Math.max(lm,amt*Math.exp(-2.1*(sx*sx+sy*sy)));
      const zone=specialized&&k>=3?hands:face;
      zone[i]=Math.max(zone[i],amt*Math.exp(-.58*(sx*sx+sy*sy)));
    }
    if(shape==='all')core[i]=1;
    else if(hasSolidBg){
      const t=clamp(inDist[i]/feather);
      const softBody=t*t*(3-2*t);
      const botFade=clamp((1-y)/.10);
      core[i]=softBody*(.4+.6*botFade);
    }
    // 连续的面颊、脖颈、肩膀和手臂。只在前景内加权，保留向内渐变的轮廓。
    const spot=(cx,cy,rx,ry)=>Math.exp(-(((x-cx)/rx)**2+((y-cy)/ry)**2));
    const head=specialized?spot(.438,.167,.175,.155):0;
    const neck=specialized?spot(.485,.35,.17,.21):0;
    const arm=specialized?spot(.515,.735,.267,.145):0;
    const body=core[i]*(.22+.36*head+.16*neck+.15*arm+.14*boost*contrast);
    const detailSignal=Math.max(dark,contrast*.9);
    details[i]=boost*(contrast*core[i]+lm*detailSignal*.8);
    rawW[i]=clamp(body+boost*raw[i]*(lm*.36+Math.max(lm,face[i])*.78*detailSignal));
    face[i]*=raw[i]*boost*(.56+.44*detailSignal);
    hands[i]*=raw[i]*boost;
  }

  const smW=blur(rawW,Math.max(1,Math.round(n*.008)));
  for(let i=0;i<size;i++){
    const val=Math.max(smW[i],rawW[i]*.9);
    field[i]=hasSolidBg?val*raw[i]:val;
  }
  mobility.fill(1);

  for(const stroke of custom){
    const z=stroke.r*n,u=stroke.x*n-.5,v=stroke.y*n-.5;
    for(let y=Math.max(0,Math.floor(v-z));y<=Math.min(n-1,v+z);y++)
    for(let x=Math.max(0,Math.floor(u-z));x<=Math.min(n-1,u+z);x++){
      const m=clamp((1-((x-u)**2+(y-v)**2)/(z*z))*3);
      if(m>0)paint[y*n+x]=(1-m)*paint[y*n+x]+m*stroke.value;
    }
  }

  const active=[];
  for(let i=0;i<size;i++){
    if(paint[i]>0){
      field[i]=Math.min(2.5,field[i]+paint[i]*1.15);
      core[i]=Math.max(core[i],paint[i]*.85);
      mobility[i]=Math.max(mobility[i],paint[i]);
      details[i]+=paint[i];
      face[i]=Math.max(face[i],paint[i]);
    }else if(paint[i]<0){
      field[i]*=1+paint[i];mobility[i]*=1+paint[i];
    }
    if(paint[i]<-.5||mobility[i]<.04||opts.preserve>=100){
      locked[i]=1;mobility[i]=0;field[i]=0;
    }else active.push(i);
  }
  return {field,core,raw,light,details,face,hands,mobility,locked,shape,active:Uint32Array.from(active)};
}

// 在目标脸区统计原图的暗部供给。排除锁定区域，使用分位数避免孤立暗点误导判断。
function analyseSupply(source,map,enabled){
  if(!enabled)return {eye:0,texture:0};
  const hist=new Uint32Array(256);
  let cnt=0,sum=0,sq=0;
  for(const i of map.active){
    const l=Math.round(.27*source[i*4]+.64*source[i*4+1]+.09*source[i*4+2]);
    if(map.face[i]>.075){hist[l]++;cnt++;}
    sum+=l;sq+=l*l;
  }
  let tenth=0,seen=0;
  while(tenth<255&&seen+hist[tenth]<cnt*.1)seen+=hist[tenth++];
  const N=Math.max(1,map.active.length);
  const sd=Math.sqrt(Math.max(0,sq/N-(sum/N)**2));
  return {eye:Math.max(0,Math.min(1,(tenth-55)/115)),texture:Math.min(1,sd/72)};
}

// 鲜明档把高反差的眼睛放在天空上时，搬出的冷色容易集中到肩颈。
// 只有图中确实有较多冷色落在主体、且有暖色可以交换时才增加色调代价。
function toneBalance(source,map,opts,retention){
  if(opts.adaptive===false||opts.nailong===false||opts.featurePoints||map.shape!=='auto'||retention>=.70)return 0;
  let cold=0,body=0,warm=0;
  for(const i of map.active){
    const k=i*4,r=source[k],g=source[k+1],b=source[k+2];
    if(r+g-2*b>54)warm++;
    if(map.raw[i]<.5)continue;
    body++;
    if(b-r>=30&&b-g>10)cold++;
  }
  if(!body)return 0;
  const strength=Math.min(1,(.70-retention)/.28)*Math.min(1,(opts.detail??90)/96);
  return strength*Math.max(0,Math.min(1,(cold/body-.01)/.08,warm/body*2));
}

// 匈牙利算法。只在小网格上建立代价矩阵，锁定格不进入矩阵。
function optimalAssignment(active,price,dest,onProgress){
  const m=active.length,cols=new Int32Array(m+1),from=new Int32Array(m+1);
  const u=new Float64Array(m+1),v=new Float64Array(m+1),best=new Float64Array(m+1);
  const taken=new Uint8Array(m+1),matrix=new Float64Array(m*m);
  for(let i=0;i<m;i++)for(let j=0;j<m;j++)matrix[i*m+j]=price(active[i],active[j]);
  for(let row=1;row<=m;row++){
    cols[0]=row;best.fill(Infinity);taken.fill(0);
    let j=0;
    do{
      taken[j]=1;
      const i=cols[j],off=(i-1)*m;
      let delta=Infinity,next=0;
      for(let k=1;k<=m;k++)if(!taken[k]){
        const diff=matrix[off+k-1]-u[i]-v[k];
        if(diff<best[k]){best[k]=diff;from[k]=j;}
        if(best[k]<delta){delta=best[k];next=k;}
      }
      if(!next)throw new Error('代价矩阵含无效值');
      for(let k=0;k<=m;k++){
        if(taken[k]){u[cols[k]]+=delta;v[k]-=delta;}
        else best[k]-=delta;
      }
      j=next;
    }while(cols[j]);
    do{const k=from[j];cols[j]=cols[k];j=k;}while(j);
    if(onProgress&&(row%32===0||row===m))onProgress(row/m,null);
  }
  for(let j=1;j<=m;j++)dest[active[cols[j]-1]]=active[j-1];
  return dest;
}

function planLocal(source,target,n,opts={},onProgress=null){
  if(opts.quality==='optimal'&&n>24)throw new RangeError('全局最优仅支持边长不超过 24 的网格');
  const size=n*n,cap=x=>Math.min(1,Math.max(0,x));
  const map=localMap(target,n,opts);
  const {active,field,mobility}=map;
  const count=active.length;
  const sr=new Float32Array(size),sg=new Float32Array(size),sb=new Float32Array(size);
  const tr=new Float32Array(size),tg=new Float32Array(size),tb=new Float32Array(size);
  const keep=new Float32Array(size),penalty=new Float64Array(size);
  const adaptation=analyseSupply(source,map,opts.adaptive!==false);
  const sx=new Int16Array(size),sy=new Int16Array(size);
  const owner=new Uint32Array(size),dest=new Uint32Array(size),score=new Float64Array(size);

  // 参照 Spu7Nix/Obamify：宽动态指数映射到四次方空间距离惩罚
  // proximity: 0 -> 0, 10 (鲜明) -> 3.7, 26 (自然) -> 14.3, 38 (隐约) -> 39.4, 50 (极微) -> 108
  const proximity=Math.max(0,Math.min(50,opts.proximity??26));
  const proxVal=1.6*Math.pow(1.088,proximity)*Math.min(1,proximity/2);
  const P=16.19*proxVal*proxVal/(n*n*n*n);

  const retention=cap((opts.preserve??70)/100);
  const keepBase=.15*retention**2/(1.015-retention)*(1+adaptation.texture*.32);
  const balance=toneBalance(source,map,opts,retention);
  const cool=balance?new Float32Array(size):null,avoidCool=balance?new Float32Array(size):null;
  const hasKeep=keepBase>0;

  for(let i=0;i<size;i++){
    owner[i]=dest[i]=i;sx[i]=i%n;sy[i]=(i/n)|0;
    sr[i]=source[4*i]/255;sg[i]=source[4*i+1]/255;sb[i]=source[4*i+2]/255;
    tr[i]=target[4*i]/255;tg[i]=target[4*i+1]/255;tb[i]=target[4*i+2]/255;
    if(hasKeep)keep[i]=keepBase*Math.exp(-field[i]*2.8);
    // 允许远处的暗色进入瞳孔，也允许原来那格的颜色移出。普通区域仍按就近滑杆计算。
    const reach=Math.max(map.face[i]*(4.8+5.2*adaptation.eye),map.hands[i]*2.55,Math.min(.8,field[i]*1.5) * (proximity/26));
    penalty[i]=P*Math.exp(-reach);
    if(balance){
      // 区分黄蓝色调与亮度。按目标暖色和向内羽化调节，保留眼睛原来的明暗匹配。
      const zone=Math.min(1,1.9*Math.sqrt(map.core[i]))*cap((tr[i]-tb[i])*3);
      const outer=(1-zone)*(1-map.face[i]);
      cool[i]=Math.max(0,.14+sb[i]-(sr[i]+sg[i])*.5)**2;
      const body=4*zone*cap(1-1.45*map.face[i]);
      const background=1.15*outer*cap(1-6*cool[i])**2;
      avoidCool[i]=balance*(body+background);
      keep[i]+=.2*balance*outer*outer;
      field[i]*=1+.85*balance*zone;
      penalty[i]*=Math.exp(-3*balance*Math.min(1,zone*6));
    }
  }

  function cost(s,j){
    const dx=sx[s]-sx[j],dy=sy[s]-sy[j],d2=dx*dx+dy*dy;
    let c=Math.min(penalty[s],penalty[j])*d2*d2;
    if(balance)c+=avoidCool[j]*cool[s];
    const w=field[j];
    if(w>0){
      const dr=sr[s]-tr[j],dg=sg[s]-tg[j],db=sb[s]-tb[j];
      c+=w*(dr*dr+dg*dg+db*db);
    }
    if(hasKeep){
      const kw=keep[j];
      if(kw>0){
        const or=sr[s]-sr[j],og=sg[s]-sg[j],ob=sb[s]-sb[j];
        c+=kw*(or*or+og*og+ob*ob);
      }
    }
    return c;
  }

  const plan={destination:dest,active,shape:map.shape,field,mobility,adaptation};
  if(count<2||source.every((v,i)=>v===target[i]))return plan;
  if(opts.quality==='optimal'){
    optimalAssignment(active,cost,dest,onProgress);
    return plan;
  }
  for(let h=0;h<count;h++){const i=active[h];score[i]=cost(i,i);}

  // 参照 Obamify 的几何半径衰减多代随机对调（fast 300 / standard 1,200 / fine 3,840 次尝试每像素）
  const q=opts.quality||'standard';
  const gens=q==='fine'?240:q==='fast'?50:120;
  const swapsPerPx=q==='fine'?16:q==='fast'?6:10;
  const fullActive=count===size;
  const attempts=count*swapsPerPx;
  let maxDist=n*.5;
  const decay=Math.pow(1.0/Math.max(1,maxDist),1/Math.max(1,gens-1));
  let seed=0x12345678;
  const reportEvery=Math.max(1,Math.floor(gens/16));

  for(let g=0;g<gens;g++){
    const rad=Math.max(1,Math.round(maxDist)),span=rad*2+1;
    for(let t=0;t<attempts;t++){
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      const a=fullActive?((seed>>>0)%size):active[(seed>>>0)%count];
      if(score[a]<1e-12)continue;
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      const bx=sx[a]+((seed>>>0)%span)-rad;
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      const by=sy[a]+((seed>>>0)%span)-rad;
      if(bx<0||bx>=n||by<0||by>=n)continue;
      const b=by*n+bx;
      if(a===b||(!fullActive&&!mobility[b]))continue;

      const u=owner[a],v=owner[b],cur=score[a]+score[b];
      let dx=sx[v]-sx[a],dy=sy[v]-sy[a],d2=dx*dx+dy*dy;
      let wa=field[a],ca=Math.min(penalty[v],penalty[a])*d2*d2;
      if(balance)ca+=avoidCool[a]*cool[v];
      if(wa>0){const dr=sr[v]-tr[a],dg=sg[v]-tg[a],db=sb[v]-tb[a];ca+=wa*(dr*dr+dg*dg+db*db);}
      if(hasKeep){const ka=keep[a];if(ka>0){const or=sr[v]-sr[a],og=sg[v]-sg[a],ob=sb[v]-sb[a];ca+=ka*(or*or+og*og+ob*ob);}}
      if(ca>=cur)continue;

      dx=sx[u]-sx[b];dy=sy[u]-sy[b];d2=dx*dx+dy*dy;
      let wb=field[b],cb=Math.min(penalty[u],penalty[b])*d2*d2;
      if(balance)cb+=avoidCool[b]*cool[u];
      if(wb>0){const dr=sr[u]-tr[b],dg=sg[u]-tg[b],db=sb[u]-tb[b];cb+=wb*(dr*dr+dg*dg+db*db);}
      if(hasKeep){const kb=keep[b];if(kb>0){const or=sr[u]-sr[b],og=sg[u]-sg[b],ob=sb[u]-sb[b];cb+=kb*(or*or+og*og+ob*ob);}}
      if(ca+cb+1e-12<cur){owner[a]=v;owner[b]=u;score[a]=ca;score[b]=cb;}
    }
    maxDist*=decay;
    if(onProgress&&(g%reportEvery===0||g===gens-1))onProgress((g+1)/gens,owner);
  }

  // 终盘近邻精修，消除残留局部反转
  const polish=q==='fine'?4:q==='fast'?2:3;
  for(let pass=0;pass<polish;pass++){
    for(let h=0;h<count;h++){
      const a=active[pass%2?h:count-1-h];
      const x=sx[a];
      if(x>0){
        const b=a-1;
        if(fullActive||mobility[b]){
          const u=owner[a],v=owner[b],cur=score[a]+score[b];
          const ca=cost(v,a);
          if(ca<cur){const cb=cost(u,b);if(ca+cb+1e-12<cur){owner[a]=v;owner[b]=u;score[a]=ca;score[b]=cb;}}
        }
      }
      if(a>=n){
        const b=a-n;
        if(fullActive||mobility[b]){
          const u=owner[a],v=owner[b],cur=score[a]+score[b];
          const ca=cost(v,a);
          if(ca<cur){const cb=cost(u,b);if(ca+cb+1e-12<cur){owner[a]=v;owner[b]=u;score[a]=ca;score[b]=cb;}}
        }
      }
    }
  }

  for(let i=0;i<size;i++)dest[owner[i]]=i;
  return plan;
}

function createPixelShift(source, target, n, locality = 28) {
  const count = n * n;
  if (!Number.isInteger(n) || n < 2 || source?.BYTES_PER_ELEMENT!==1 || target?.BYTES_PER_ELEMENT!==1 || source.length !== count * 4 || target.length !== count * 4)
    throw new Error('两张图的采样尺寸必须一致');
  const options=typeof locality==='object' && locality?locality:{};
  const local=options.mode==='local';
  if(options.quality==='optimal'&&n>24)throw new RangeError('全局最优仅支持边长不超过 24 的网格');
  if(typeof locality==='object')locality=options.locality??28;
  locality=Number.isFinite(locality)?Math.max(0,Math.min(locality,100)):28;
  let seed = 5678299;
  function rand() {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  const range = () => {const v = new Uint32Array(count); for(let i=0;i<count;i++) v[i]=i;return v;};
  const vec = () => new Float32Array(count);
  // 用快速选择把一组下标原地分为两份。中值取三点的中位数，避免有序输入退化。
  function split(ids, value, l, h, k) {
    let a=l, b=h-1;
    while (a < b) {
      const v0=value[ids[a]], v1=value[ids[(a+b)>>>1]], v2=value[ids[b]];
      const p=v0<v1 ? (v1<v2?v1:Math.max(v0,v2)) : (v0<v2?v0:Math.max(v1,v2));
      let i=a, j=b;
      while (i<=j) {
        while (value[ids[i]] < p) i++;
        while (value[ids[j]] > p) j--;
        if (i<=j) {const t=ids[i]; ids[i++]=ids[j];ids[j--]=t;}
      }
      if (k<=j) b=j;
      else if(k>=i) a=i;
      else break;
    }
  }
  const posWeight = 0.009 + 0.23 * (locality / 100) ** 1.62;
  function attributes(rgba, sharpen) {
    const light=vec(), redBlue=vec(), green=vec(), x=vec(), y=vec(), orig=vec();
    const bins=new Uint32Array(1024);
    // 白底目标的 JPEG 色差和脚下浅影容易在亮度排序时变成方框。只合并匹配特征，保留采样颜色。
    const white=i=>Math.min(rgba[4*i],rgba[4*i+1],rgba[4*i+2])>=237;
    let whiteEdge=0;
    if(sharpen)for(let i=0;i<n;i++)whiteEdge+=white(i)+white(i*n)+white(i*n+n-1);
    const whiteMatte=whiteEdge>=n*3*.85;
    for (let i=0;i<count;i++) {
      const r=rgba[4*i]/255,g=rgba[4*i+1]/255,b=rgba[4*i+2]/255;
      if(whiteMatte&&white(i))orig[i]=1;
      else{
        orig[i]=0.259*r + 0.645*g + 0.096*b-0.065*(Math.max(r,g,b)-Math.min(r,g,b));
        redBlue[i]=(r-b)*0.19;
        green[i]=(g-(r+b)*0.5)*0.25;
      }
      x[i]=posWeight*(i%n)/n;
      y[i]=posWeight*((i/n)|0)/n;
    }
    const d=Math.max(1,Math.round(n/140));
    for(let i=0;i<count;i++){
      let v=orig[i];
      if(sharpen && i%n>=d && i%n<n-d && i>=n*d && i<count-n*d){
        const av=(orig[i-d]+orig[i+d]+orig[i-d*n]+orig[i+d*n])*0.25;
        v=Math.min(1,Math.max(0,v+(v-av)*0.21));
      }
      light[i]=v;
      bins[Math.round(v*1023)]++;
    }
    const rnk=new Float32Array(1024);
    let acc=0;
    for(let i=0;i<1024;i++){rnk[i]=(acc+0.5*bins[i])/count;acc+=bins[i];}
    for(let i=0;i<count;i++){
      const l=light[i], b=Math.round(l*1023);
      const rank=0.5*(rnk[Math.max(0,b-25)]+rnk[Math.min(1023,b+25)]);
      light[i]=l*0.86+rank*0.28;
    }
    return [light,redBlue,green,x,y];
  }
  function match() {
    const A=attributes(source,false),B=attributes(target,true);
    const from=range(), to=range(), dest=new Uint32Array(count), owner=new Uint32Array(count);
    if(options.quality==='optimal'){
      const cost=(s,j)=>{
        let c=0;
        for(let d=0;d<A.length;d++)c+=(A[d][s]-B[d][j])**2;
        return c;
      };
      return optimalAssignment(from,cost,dest);
    }
    function pair(lo,hi){
      const m=hi-lo;
      if(m===1){dest[from[lo]]=to[lo];owner[to[lo]]=from[lo];return;}
      let dim=0,best=-1;
      const stride=Math.max(1,m>>6);
      for(let d=0;d<5;d++){
        const af=A[d],bf=B[d];
        let sumA=0,sumB=0,sqA=0,sqB=0,qty=0;
        for(let j=lo;j<hi;j+=stride){
          const u=af[from[j]],v=bf[to[j]];
          sumA+=u;sumB+=v;sqA+=u*u;sqB+=v*v;qty++;
        }
        const score=(sqA*qty-sumA*sumA)*(sqB*qty-sumB*sumB);
        if(score>best){dim=d;best=score;}
      }
      if(m>count*0.04)dim=0;
      const mid=(lo+hi)>>>1;
      split(from,A[dim],lo,hi,mid);split(to,B[dim],lo,hi,mid);
      pair(lo,mid);pair(mid,hi);
    }
    pair(0,count);
    const [a0,a1,a2,ax,ay]=A,[b0,b1,b2,bx,by]=B;
    function relax(u,v){
      const p=dest[u],q=dest[v];
      const diff=(a0[u]-a0[v])*(b0[p]-b0[q])+(a1[u]-a1[v])*(b1[p]-b1[q])
         +(a2[u]-a2[v])*(b2[p]-b2[q])+(ax[u]-ax[v])*(bx[p]-bx[q])+(ay[u]-ay[v])*(by[p]-by[q]);
      if(diff < -1e-12){ dest[u]=q;dest[v]=p;owner[p]=v;owner[q]=u; }
    }
    const passes=options.quality==='fine'?30:options.quality==='fast'?10:18;
    for(let pass=0;pass<passes;pass++){
      const k=pass<12?pass:3+((pass-12)%9);
      const radius=Math.max(1,Math.round(n*0.48*Math.pow(0.60,k)));
      for(let i=0;i<count;i++) {
        const j=(rand()*count)|0;
        const r=((rand()*(2*radius+1))|0)-radius;
        const s=((rand()*(2*radius+1))|0)-radius;
        const nb=j+s*n+r;
        if(j%n+r>=0 && j%n+r<n && nb>=0 && nb<count) {
          relax(j,nb);relax(owner[j],owner[nb]);
        }
        if(k<6)relax(i,j);
        if(k%2===0){
          const near=(i+1+((rand()*Math.min(count-1,1024>>k))|0))%count;
          relax(from[i],from[near]);relax(owner[to[i]],owner[to[near]]);
        }
      }
    }
    for(let k=0;k<(options.quality==='fine'?5:2);k++){
      for(let j=1;j<count;j++){
        if(j%n){relax(owner[j-1],owner[j]);relax(j-1,j);}
        if(j>=n){relax(owner[j-n],owner[j]);relax(j-n,j);}
      }
    }
    return dest;
  }
  const color = new Uint32Array(new Uint8Array(source).buffer);
  const plan=local?(options.prepared||planLocal(source,target,n,options)):null;
  const moving=local?plan.active:null;
  const identical=source.every((v,i)=>v===target[i]);
  if(identical || (local && moving.length<2)) {
    const same = new Uint8ClampedArray(color.buffer);
    return {destination:range(),plan,identical,frame:()=>same};
  }
  const destination=local?plan.destination:match();
  const startX=vec(),startY=vec(),vx=vec(),vy=vec(),ampX=vec(),ampY=vec(),noiseX=vec(),noiseY=vec();
  const swirlX=vec(),swirlY=vec(),grainX=vec(),grainY=vec();
  const X=vec(),Y=vec(), ids=range(), result=new Uint32Array(count);
  for(let i=0;i<count;i++){
    const p=destination[i], x=i%n, y=(i/n)|0;
    startX[i]=x;startY[i]=y;vx[i]=p%n-x;vy[i]=((p/n)|0)-y;
    const dist=Math.hypot(vx[i],vy[i]);
    const a=(x+vx[i]*0.5)/n,b=(y+vy[i]*0.5)/n;
    const m=Math.min(n*0.13,dist*0.42+n*0.01);
    ampX[i]=-vy[i]*0.20+m*(0.47*Math.sin(8*b+2*a)+0.2*Math.cos(14*a-4*b));
    ampY[i]=vx[i]*0.20+m*(0.47*Math.sin(8*a-1.6*b)+0.2*Math.cos(14*b+4*a));
    const gate=1-Math.exp(-dist/1.8);
    const span=local?Math.min(n*.16,n*.027+dist*1.42)*plan.mobility[i]*gate:n*.28;
    noiseX[i]=(rand()+rand()-1)*span;noiseY[i]=(rand()+rand()-1)*span;
    // 浮现轨迹（emerge）使用时序曲线和旋转扰动。
    const eAmp=Math.min(n*.055,dist*.42+1.8)*gate*(local?plan.mobility[i]:1);
    swirlX[i]=-vy[i]*.24+eAmp*Math.sin(11*y/n+4*x/n);
    swirlY[i]=vx[i]*.24+eAmp*Math.cos(11*x/n-4*y/n);
    const gSpan=Math.min(n*.045,dist*.65+2.2)*gate*(local?plan.mobility[i]:1);
    grainX[i]=(rand()+rand()-1)*gSpan;grainY[i]=(rand()+rand()-1)*gSpan;
    if(local){
      const pull=plan.mobility[i]*(1-Math.exp(-dist/3));
      ampX[i]*=pull; ampY[i]*=pull;
    }
  }
  function raster(a,b,x,y,w,h) {
    if(w===1 && h===1){result[y*n+x]=color[ids[a]];return;}
    if(w>=h) {
      const half=w>>>1, mid=a+half*h;
      split(ids,X,a,b,mid);
      raster(a,mid,x,y,half,h);raster(mid,b,x+half,y,w-half,h);
    } else {
      const half=h>>>1,mid=a+half*w;
      split(ids,Y,a,b,mid);
      raster(a,mid,x,y,w,half);raster(mid,b,x,y+half,w,h-half);
    }
  }
  let fg=0;
  const marks=new Uint8Array(count), cells=range(), density=vec(), tmp=vec();
  for(let i=0;i<count;i++){
    if(Math.min(source[i*4],source[i*4+1],source[i*4+2]) < 242) {
      marks[i]=1;fg++;
    }
  }
  const matte=fg>count*0.045 && fg<count*0.865;
  function smooth(a,b,d){
    for(let y=0;y<n;y++){
      let sum=0;
      const off=y*n;
      for(let k=0;k<d;k++)sum+=a[off+k];
      for(let x=0;x<n;x++){
        if(x+d<n)sum+=a[off+x+d];
        if(x>d)sum-=a[off+x-1-d];
        b[x*n+y]=sum;
      }
    }
  }
  const order=ids;
  const stripe=n+1, maskTotal=new Int32Array(stripe*stripe), seat=new Uint8Array(count);
  function paintGroup(a,b,x,y,w,h,group) {
    if(a>=b)return;
    if(b-a===w*h){raster(a,b,x,y,w,h);return;}
    const axis=w>=h, dw=axis?w>>>1:w, dh=axis?h:h>>>1;
    const tl=x+y*stripe, bl=tl+dh*stripe;
    const k=maskTotal[bl+dw]-maskTotal[bl]-maskTotal[tl+dw]+maskTotal[tl];
    const mid=a+(group?k:dw*dh-k);
    if(mid>a && mid<b)split(order,axis?X:Y,a,b,mid);
    paintGroup(a,mid,x,y,dw,dh,group);
    if(axis)paintGroup(mid,b,x+dw,y,w-dw,h,group);
    else paintGroup(mid,b,x,y+dh,w,h-dh,group);
  }
  if(local){
    for(const i of moving)seat[i]=1;
    for(let y=0;y<n;y++){
      let total=0;
      for(let x=0;x<n;x++){
        total+=seat[y*n+x];maskTotal[(y+1)*stripe+x+1]=maskTotal[y*stripe+x+1]+total;
      }
    }
  }
  function liquid(arc){
    let a=0,b=fg; density.fill(0);
    for(let i=0;i<count;i++){
      cells[i]=i;
      if(!marks[i]){order[b++]=i;continue;}
      order[a++]=i;
      const x=Math.min(n-1.001,Math.max(0,X[i])),y=Math.min(n-1.001,Math.max(0,Y[i]));
      const k=(y|0)*n+(x|0),u=x-(x|0),v=y-(y|0);
      density[k]-=(1-u)*(1-v);
      density[k+1]-=u*(1-v);
      density[k+n]-=(1-u)*v;
      density[k+n+1]-=u*v;
    }
    const d=Math.round(arc*n/32);
    if(d>0){
      smooth(density,tmp,d);smooth(tmp,density,d);
      smooth(density,tmp,d);smooth(tmp,density,d);
    }
    split(cells,density,0,count,fg);
    seat.fill(0);
    for(let i=0;i<fg;i++)seat[cells[i]]=1;
    for(let y=0;y<n;y++){
      let total=0;
      for(let x=0;x<n;x++){
        total+=seat[y*n+x];
        maskTotal[(y+1)*stripe+x+1]=maskTotal[y*stripe+x+1]+total;
      }
    }
    paintGroup(0,fg,0,0,n,n,true);paintGroup(fg,count,0,0,n,n,false);
  }
  const srcVX=vec(),srcVY=vec(),tgtVX=vec(),tgtVY=vec();
  function steer(){
    const scale=Math.max(6,Math.round(n/16));
    const s=Math.ceil(n/scale)+2, dim=s*s*2;
    const grid=new Float32Array(dim*3);
    for(let k=0;k<2;k++){
      grid.fill(0);
      for(let pass=0;pass<2;pass++)for(let i=0;i<count;i++){
        const p=k?destination[i]:i;
        const x=startX[p]/scale+0.5,y=startY[p]/scale+0.5;
        const j=((y|0)*s+(x|0)+s*s*marks[i])*3;
        const a=x-(x|0), b=y-(y|0);
        let u=0,v=0,m=0;
        for(let d=0;d<4;d++){
          const g=j+3*((d&1)+(d>>1)*s),w=(d&1?a:1-a)*(d&2?b:1-b);
          if(pass===0){grid[g]+=w*vx[i];grid[g+1]+=w*vy[i];grid[g+2]+=w;}
          else if(grid[g+2]>0){u+=w*grid[g]/grid[g+2];v+=w*grid[g+1]/grid[g+2];m+=w;}
        }
        if(pass===1){
          (k?tgtVX:srcVX)[i]=u/m;
          (k?tgtVY:srcVY)[i]=v/m;
        }
      }
    }
  }
  steer();
  // 物理轨迹按固定时间步积分。缓存只用于回放，拖动、倒放和导出都读取同一条轨迹。
  // 每个粒子在均匀空间网格内查询近邻；浮点位置只决定排序，最终写色仍走一一落位。
  function particleTrack(){
    const steps=36,spacing=1.08,side=Math.ceil(n/spacing)+2,limit=n-1;
    const first=new Int32Array(side*side),next=new Int32Array(count);
    const px=startX.slice(),py=startY.slice(),ux=vec(),uy=vec(),ax=vec(),ay=vec();
    const scale=Math.min(128,Math.floor(65535/limit));
    const frames=[];
    function snapshot(){
      const out=new Uint16Array(count*2);
      for(let i=0;i<count;i++){
        out[2*i]=Math.round(px[i]*scale);out[2*i+1]=Math.round(py[i]*scale);
      }
      frames.push(out);
    }
    snapshot();
    function advance(step){
      const q=step/steps,s=q*q*q*(10+q*(6*q-15)),arc=4*s*(1-s);
      const settle=Math.max(0,(q-.80)*5),finish=settle*settle*(3-2*settle);
      const wind=.32*Math.sin(Math.PI*q),spring=.20+.16*s,drag=.74-.24*s;
      first.fill(-1);
      for(let i=0;i<count;i++){
        const cell=(1+Math.floor(py[i]/spacing))*side+1+Math.floor(px[i]/spacing);
        next[i]=first[cell];first[cell]=i;
        const dx=startX[i]+s*vx[i]+.31*arc*swirlX[i]+wind*grainX[i]-px[i];
        const dy=startY[i]+s*vy[i]+.31*arc*swirlY[i]+wind*grainY[i]-py[i];
        ax[i]=spring*dx;ay[i]=spring*dy;
      }
      // 成对累积短程斥力和速度协调项，完成整步后再更新位置。
      for(let i=0;i<count;i++){
        const cell=(1+Math.floor(py[i]/spacing))*side+1+Math.floor(px[i]/spacing);
        for(let row=cell-side;row<=cell+side;row+=side)for(let p=row-1;p<=row+1;p++){
          for(let j=first[p];j>i;j=next[j]){
            const dx=px[i]-px[j],dy=py[i]-py[j],d2=dx*dx+dy*dy;
            if(d2>=spacing*spacing)continue;
            const d=Math.sqrt(d2),overlap=1-d/spacing;
            const repulse=.34*overlap/Math.max(.001,d);
            const match=.075*overlap;
            const fx=(d===0 ? .12 : dx*repulse)+match*(ux[j]-ux[i]);
            const fy=dy*repulse+match*(uy[j]-uy[i]);
            ax[i]+=fx;ay[i]+=fy;ax[j]-=fx;ay[j]-=fy;
          }
        }
      }
      const maxSpeed=Math.max(2,n*.07);
      for(let i=0;i<count;i++){
        if(local&&!plan.mobility[i])continue;
        ux[i]=Math.max(-maxSpeed,Math.min(maxSpeed,drag*ux[i]+ax[i]));
        uy[i]=Math.max(-maxSpeed,Math.min(maxSpeed,drag*uy[i]+ay[i]));
        const nx=px[i]+ux[i],ny=py[i]+uy[i];
        if(nx<0||nx>limit)ux[i]*=-.32;
        if(ny<0||ny>limit)uy[i]*=-.32;
        px[i]=(1-finish)*Math.min(limit,Math.max(0,nx))+finish*(startX[i]+vx[i]);
        py[i]=(1-finish)*Math.min(limit,Math.max(0,ny))+finish*(startY[i]+vy[i]);
      }
      snapshot();
    }
    return progress=>{
      const f=progress*steps,k=Math.min(steps-1,Math.floor(f));
      while(frames.length<=k+1)advance(frames.length);
      const a=frames[k],b=frames[k+1],u=(k+1-f)/scale,v=(f-k)/scale;
      for(let i=0;i<count;i++){
        X[i]=u*a[2*i]+v*b[2*i];Y[i]=u*a[2*i+1]+v*b[2*i+1];
      }
    };
  }
  let particleAt;
  function frame(progress,style='emerge') {
    if(!Number.isFinite(progress))throw new Error('进度必须是数字');
    if(progress<=0) result.set(color);
    else if(progress>=1){
      for(let i=0;i<count;i++)result[destination[i]]=color[i];
    } else {
      const q=progress;
      const t=(1-Math.cos(Math.PI*q))*0.5;
      const arc=4*t*(1-t);
      const scatter=style==='burst'?arc:0,wave=style==='line'?0:arc;
      const mix=Math.max(0,Math.min(1,(t-0.22)/0.56)), smoothMix=mix*mix*(3-2*mix);
      // 浮现曲线（emerge）：先慢后快，再柔和地收住。
      const ea=Math.pow(q,2.35),eb=Math.pow(1-q,1.5),et=ea/(ea+eb),earc=4*et*(1-et);
      const mist=Math.pow(Math.sin(Math.PI*q),1.15)*Math.pow(1-q,.75)*1.45;
      const num=local?moving.length:count;
      if(style==='particles'){
        if(!particleAt)particleAt=particleTrack();
        particleAt(q);
        if(local)ids.set(moving);
        else for(let i=0;i<count;i++)ids[i]=i;
      }else for(let k=0;k<num;k++){
        const i=local?moving[k]:k;
        ids[k]=i;
        if(style==='emerge'){
          X[i]=startX[i]+vx[i]*et+swirlX[i]*earc+grainX[i]*mist;
          Y[i]=startY[i]+vy[i]*et+swirlY[i]*earc+grainY[i]*mist;
        } else if(style==='flow'){
          X[i]=startX[i]+(1-smoothMix)*t*srcVX[i]+smoothMix*(vx[i]-(1-t)*tgtVX[i])+ampX[i]*wave*0.52;
          Y[i]=startY[i]+(1-smoothMix)*t*srcVY[i]+smoothMix*(vy[i]-(1-t)*tgtVY[i])+ampY[i]*wave*0.52;
        } else {
          X[i]=startX[i]+vx[i]*t+ampX[i]*wave+noiseX[i]*scatter;
          Y[i]=startY[i]+vy[i]*t+ampY[i]*wave+noiseY[i]*scatter;
        }
      }
      if(local){
        result.set(color);
        paintGroup(0,moving.length,0,0,n,n,true);
      }else if(matte && style==='flow') liquid(arc); else raster(0,count,0,0,n,n);
    }
    return new Uint8ClampedArray(result.buffer);
  }
  return {destination,frame,plan};
}
createPixelShift.presets={
  vivid:{proximity:10,detail:96,preserve:42},
  natural:{proximity:26,detail:90,preserve:70},
  faint:{proximity:38,detail:80,preserve:87},
  scenic:{proximity:3,detail:100,preserve:80}
};
createPixelShift.makeMap=localMap;
createPixelShift.fullBodyGuide=fullBodyGuide;
createPixelShift.planLocal=planLocal;
createPixelShift.NAILONG_LANDMARKS=NAILONG_LANDMARKS;
if (typeof module!=='undefined' && module.exports) module.exports=createPixelShift;
