/* 像素搬家 · 像素分配与运动内核
   独立实现，灵感来自 Spu7Nix 的 Obamify。可通过浏览器脚本或 Node.js 的 require 使用。
   两幅图请先分别绘制在边长 n 的正方形画布上。采样时可用白底合成透明通道。
   例
     const n = 256;
     const a = sourceCtx.getImageData(0, 0, n, n).data;
     const b = targetCtx.getImageData(0, 0, n, n).data;
     const motion = createPixelShift(a, b, n);
     const rgba = motion.frame(0.5, 'flow');
     outputCtx.putImageData(new ImageData(rgba, n, n), 0, 0);

   输入为 n×n 个 RGBA 像素组成的 Uint8ClampedArray 或 Uint8Array。
   locality 为 0 到 100 的空间权重参数。数值越高越倾向短距离交换。
   destination[i] 是第 i 个像素的终点。匹配使用近似优化。
   frame(progress, style) 的进度为 0 到 1。可选运动方式为 flow、burst、line。
   结果复用同一缓冲区。需要保留上一帧时调用 .slice()。
   目标图只参与匹配。每帧使用原图的全部像素，每个像素恰好使用一次。
*/
function createPixelShift(source, target, n, locality = 28) {
  const count = n * n;
  if (!Number.isInteger(n) || n < 2 || source?.BYTES_PER_ELEMENT!==1 || target?.BYTES_PER_ELEMENT!==1 || source.length !== count * 4 || target.length !== count * 4)
    throw new Error('两张图的采样尺寸必须一致');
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
    for (let i=0;i<count;i++) {
      const r=rgba[4*i]/255,g=rgba[4*i+1]/255,b=rgba[4*i+2]/255;
      orig[i]=0.259*r + 0.645*g + 0.096*b-0.065*(Math.max(r,g,b)-Math.min(r,g,b));
      redBlue[i]=(r-b)*0.19;
      green[i]=(g-(r+b)*0.5)*0.25;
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
    // 平滑后的亮度分位能兼顾曝光不同的图片，并减弱纯色背景上压缩噪声的影响。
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
    // 将两个五维点集沿相同方向等量二分，直到每个叶子只剩一对像素。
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
      // 先按明暗分大组，稳定主体和背景的分界。
      if(m>count*0.04)dim=0;
      const mid=(lo+hi)>>>1;
      split(from,A[dim],lo,hi,mid);split(to,B[dim],lo,hi,mid);
      pair(lo,mid);pair(mid,hi);
    }
    pair(0,count);
    const [a0,a1,a2,ax,ay]=A,[b0,b1,b2,bx,by]=B;
    // 两点互换只在总成本变小时接受。交换始终保持一一对应。
    function relax(u,v){
      const p=dest[u],q=dest[v];
      const diff=(a0[u]-a0[v])*(b0[p]-b0[q])+(a1[u]-a1[v])*(b1[p]-b1[q])
         +(a2[u]-a2[v])*(b2[p]-b2[q])+(ax[u]-ax[v])*(bx[p]-bx[q])+(ay[u]-ay[v])*(by[p]-by[q]);
      if(diff < -1e-12){ dest[u]=q;dest[v]=p;owner[p]=v;owner[q]=u; }
    }
    for(let k=0;k<12;k++){
      const radius=Math.max(1,Math.round(n*0.48*Math.pow(0.60,k)));
      for(let i=0;i<count;i++) {
        const j=(rand()*count)|0;
        const r=((rand()*(2*radius+1))|0)-radius;
        const s=((rand()*(2*radius+1))|0)-radius;
        const nb=j+s*n+r;
        if(nb>=0 && nb<count) {
          relax(j,nb);relax(owner[j],owner[nb]);
        }
        if(k<6)relax(i,j);
        if(k%2===0){
          const near=(i+1+((rand()*Math.min(count-1,1024>>k))|0))%count;
          relax(from[i],from[near]);relax(owner[to[i]],owner[to[near]]);
        }
      }
    }
    for(let k=0;k<2;k++){
      for(let j=n+1;j<count;j++){
        relax(owner[j-1],owner[j]);relax(owner[j-n],owner[j]);
        relax(j-1,j);relax(j-n,j);
      }
    }
    return dest;
  }
  const color = new Uint32Array(new Uint8Array(source).buffer);
  if(source.every((v,i)=>v===target[i])) {
    const same = new Uint8ClampedArray(color.buffer);
    return {destination:range(),frame:()=>same};
  }
  const destination=match();
  const startX=vec(),startY=vec(),vx=vec(),vy=vec(),ampX=vec(),ampY=vec(),noiseX=vec(),noiseY=vec();
  const X=vec(),Y=vec(), ids=range(), result=new Uint32Array(count);
  for(let i=0;i<count;i++){
    const p=destination[i], x=i%n, y=(i/n)|0;
    startX[i]=x;startY[i]=y;vx[i]=p%n-x;vy[i]=((p/n)|0)-y;
    const a=(x+vx[i]*0.5)/n,b=(y+vy[i]*0.5)/n;
    const m=Math.min(n*0.13,Math.sqrt(vx[i]*vx[i]+vy[i]*vy[i])*0.42+n*0.01);
    ampX[i]=-vy[i]*0.20+m*(0.47*Math.sin(8*b+2*a)+0.2*Math.cos(14*a-4*b));
    ampY[i]=vx[i]*0.20+m*(0.47*Math.sin(8*a-1.6*b)+0.2*Math.cos(14*b+4*a));
    noiseX[i]=(rand()+rand()-1)*n*0.28;noiseY[i]=(rand()+rand()-1)*n*0.28;
  }
  // 像素在运动中可能重叠。按面积对位置等量二分，每个子矩形分到恰好能填满它的像素，
  // 所以中间帧也没有空洞、重复或混色。每帧从同一个排列开始，支持任意拖动与倒放。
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
  // 对共同的白底做密度估计。在留白内单独分配位置，减轻浅色颗粒穿过主体的现象。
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
  // 空间上相邻的像素在出发和到达时借用邻居的平均速度，中段再各自分流。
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
  function frame(progress,style='flow') {
    if(!Number.isFinite(progress))throw new Error('进度必须是数字');
    if(progress<=0) result.set(color);
    else if(progress>=1){
      for(let i=0;i<count;i++)result[destination[i]]=color[i];
    } else {
      const t=(1-Math.cos(Math.PI*progress))*0.5;
      const arc=4*t*(1-t);
      const scatter=style==='burst'?arc:0,wave=style==='line'?0:arc;
      const mix=Math.max(0,Math.min(1,(t-0.22)/0.56)), smoothMix=mix*mix*(3-2*mix);
      for(let i=0;i<count;i++){
        ids[i]=i;
        if(style==='flow'){
          X[i]=startX[i]+(1-smoothMix)*t*srcVX[i]+smoothMix*(vx[i]-(1-t)*tgtVX[i])+ampX[i]*wave*0.52;
          Y[i]=startY[i]+(1-smoothMix)*t*srcVY[i]+smoothMix*(vy[i]-(1-t)*tgtVY[i])+ampY[i]*wave*0.52;
        } else {
          X[i]=startX[i]+vx[i]*t+ampX[i]*wave+noiseX[i]*scatter;
          Y[i]=startY[i]+vy[i]*t+ampY[i]*wave+noiseY[i]*scatter;
        }
      }
      if(matte && style==='flow') liquid(arc); else raster(0,count,0,0,n,n);
    }
    return new Uint8ClampedArray(result.buffer);
  }
  return {destination,frame};
}
if (typeof module!=='undefined' && module.exports) module.exports=createPixelShift;
