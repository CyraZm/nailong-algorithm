/* 奶龙算法 4.1 · 专精奶龙像素重排与浮现内核
   独立实现，核心匹配与收敛机制参照 Spu7Nix 的 Obamify。可通过浏览器脚本或 Node.js 的 require 使用。
   原图与目标图均先按所选取景绘制在边长 n 的正方形画布上。
   例
     const n = 256;
     const a = sourceCtx.getImageData(0, 0, n, n).data;
     const b = targetCtx.getImageData(0, 0, n, n).data;
     const motion = createPixelShift(a, b, n, {mode:'local', ...createPixelShift.presets.natural});
     const rgba = motion.frame(0.75, 'particles');
     outputCtx.putImageData(new ImageData(rgba, n, n), 0, 0);

   输入为 n×n 个 RGBA 像素组成的 Uint8ClampedArray 或 Uint8Array。
   局部浮现模式 {mode:'local', proximity:11, detail:96, preserve:42, adaptive:true}（专精各类风景图）：
   - 加权 RGB 平方误差、原位颜色锚定、风景色域/明暗自适应与落点四次方距离惩罚（消除五官/双手移出像素远距飞点）。关闭 adaptive 可停用基于原图的调节。
   - proximity 0..50 经指数映射到 Obamify 宽动态范围（5 鲜明 / 11 自然 / 22 隐约 / 3 留景）；
   - quality 取 fast / standard / fine，每格最多尝试 300 / 1,200 / 3,840 次。深度档默认在收益趋稳时提前收尾。
   - regions 中各分区为 0..160 的百分比。柔和轮廓 rim 默认 105，其他分区默认 100。
   - inspectWeights(a,b,n,opts).field 是求解使用的目标色权重，包含原图适配、区域设置与画笔。
   - strokes 为用户手绘权重笔迹（-1 锁定、0 擦除、1 加强），坐标和半径按画布边长归一化。
   主体重排模式 {mode:'obamify', proximity:4, nailong:true, quality:'standard'}（保留原有调用名）：
   - 采用 Obamify 的加权 RGB 平方误差与四次方位移代价，按全幅到邻域随机交换。目标权重、就近强度换算与各档计算量适配本项目。
   完全重排模式可用 {mode:'full'} 或直接传入 0..100 的 locality 空间权重。
   完全重排和主体重排可选 keepBackground:true，自动分离纯色或渐变背景。默认关闭。
   成功时 plan.sourceMask、plan.targetMask 为首尾帧主体，plan.guide 是按主体面积适配的目标。
   若以项目的标准构图采样全身目标，createPixelShift.fullBodyGuide(b,n) 可生成不含地面投影的参考。
   quality:'optimal' 仅用于 n<=24 的精确指派。frame(progress, style) 的进度为 0 到 1。
   运动方式支持 particles（默认粒子）、flow（流动）、burst（聚散）、line（直线）。旧参数 emerge 兼容为粒子。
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

function chamfer(dist,n){
  const size=n*n;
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

// 从照片的真实边缘取样，忽略正方形画布补出的边。按连通性保留主体内部的灰色、白色和高光。
function detectSubject(rgba,n,insetX=0,insetY=0){
  const x0=insetX,x1=n-1-insetX,y0=insetY,y1=n-1-insetY;
  if(x1-x0<5||y1-y0<5)return null;
  const border=[];
  for(let x=x0;x<=x1;x++)border.push(y0*n+x,y1*n+x);
  for(let y=y0+1;y<y1;y++)border.push(y*n+x0,y*n+x1);
  const median=channel=>border.map(i=>rgba[4*i+channel]).sort((a,b)=>a-b)[border.length>>1];
  const color=[median(0),median(1),median(2)];
  const size=n*n,shade=new Float32Array(size),chroma=new Uint16Array(size);
  for(let i=0;i<size;i++){
    const r=rgba[4*i]-color[0],g=rgba[4*i+1]-color[1],b=rgba[4*i+2]-color[2];
    shade[i]=(r+2*g+b)/4;
    chroma[i]=Math.max(r,g,b)-Math.min(r,g,b);
  }
  // 允许棚拍背景有明暗渐变。边缘颜色杂乱时放弃分层，避免把整片树林或天空当成底色。
  const percentile=values=>values.sort((a,b)=>a-b)[Math.floor(values.length*.75)];
  const spread=percentile(border.map(i=>Math.abs(shade[i])));
  const tintSpread=percentile(border.map(i=>chroma[i]));
  // 同色系的主体也可能只比底色深几级。底色越均一，收紧明暗和色差的容许范围。
  const limit=Math.min(40,2*spread+5+Math.min(4,spread*2));
  const tintLimit=Math.min(18,5*tintSpread+6);
  const near=i=>chroma[i]<=tintLimit&&Math.abs(shade[i])<=limit;
  const mask=new Uint8Array(size),queue=new Uint32Array(size);
  let head=0,tail=0,rough=0;
  for(const i of border)if(near(i)){
    mask[i]=1;queue[tail++]=i;
    const step=i%n===x0||i%n===x1?n:1;
    if(i+step<size&&Math.abs(shade[i]-shade[i+step])>12)rough++;
  }
  if(tail<border.length*.76||rough>border.length*.15)return null;
  // 多排物体的投影也会出现在画面中间。沿缓变路径追踪浅阴影，深阴影只在地面附近接纳。
  const floor=y0+(y1-y0)*.72,step=Math.max(12,Math.min(68,4600/n));
  const peak=Math.max(...color),dominant=color.indexOf(peak),saturated=peak-Math.min(...color)>=35;
  const flat=spread+tintSpread<1;
  // 饱和底色的投影通常沿底色变暗，三个通道减少的量不同。
  function shadow(i,prev){
    const ground=i>=floor*n,dark=-shade[i];
    if(dark<=0||dark>(ground?110:58)||Math.abs(shade[i]-shade[prev])>(ground?Math.max(step,24):Math.min(16,step)))return false;
    // 纯色底接触同色系物体时，不能直接跨过硬边，把物体下半部当成阴影。
    if(flat&&Math.abs(shade[prev])<1&&chroma[prev]<2)return false;
    // 浅底投影会混入物体的反光，允许色偏随明暗逐渐增加，但不跨越色相突变。
    const cast=Math.min(ground?36:26,5+dark*.55);
    if(chroma[i]<=Math.max(8,tintLimit,cast)&&Math.abs(chroma[i]-chroma[prev])<=16)return true;
    if(!saturated)return false;
    const k=4*i,ratio=rgba[k+dominant]/peak;
    if(ratio<.12||rgba[k+dominant]>peak+4)return false;
    const drop=Math.max(color[0]-rgba[k],color[1]-rgba[k+1],color[2]-rgba[k+2]);
    const tolerance=Math.min(35,8+drop*.5);
    for(let c=0;c<3;c++)if(Math.abs(rgba[k+c]-color[c]*ratio)>tolerance)return false;
    return true;
  }
  function visit(i,prev){
    if(mask[i]||(!near(i)&&!shadow(i,prev)))return;
    mask[i]=1;queue[tail++]=i;
  }
  function grow(){
    while(head<tail){
      const i=queue[head++],x=i%n,y=(i/n)|0;
      if(x>x0)visit(i-1,i);
      if(x<x1)visit(i+1,i);
      if(y>y0)visit(i-n,i);
      if(y<y1)visit(i+n,i);
    }
  }
  grow();
  const area=(x1-x0+1)*(y1-y0+1);
  if(tail<area*.12)return null;
  // 杯把、提手或相互遮挡的角色之间可能有封闭的底色。接纳大片空洞和狭长缝隙，
  // 留下小块高光。复用队列，标记 2 表示已检查的候选。
  const minimum=Math.max(5,Math.ceil(area*.007));
  function addHole(i){
    if(!mask[i]&&near(i)){mask[i]=2;queue[tail++]=i;}
  }
  for(let y=y0+1;y<y1;y++)for(let x=x0+1;x<x1;x++){
    const start=y*n+x;
    if(mask[start]||!near(start))continue;
    let left=x,right=x,bottom=y;
    head=tail=0;
    addHole(start);
    while(head<tail){
      const i=queue[head++];
      left=Math.min(left,i%n);right=Math.max(right,i%n);bottom=Math.max(bottom,i/n|0);
      addHole(i-1);addHole(i+1);addHole(i-n);addHole(i+n);
    }
    const w=right-left+1,h=bottom-y+1;
    const gap=Math.max(w,h)>=Math.max(.08*Math.sqrt(area),2*Math.min(w,h));
    if(tail<minimum&&!(gap&&tail>=5))continue;
    for(let k=0;k<tail;k++)mask[queue[k]]=1;
    head=0;
    grow();
  }
  // 渐变底的明暗容差较宽，阴影追踪有时会绕进深色主体的反光边。
  // 外侧有明显亮度跳变才收回紧贴轮廓的窄暗带。地面附近不向下追，避免收进脚下投影。
  const reach=Math.ceil(n*.025),darkRim=20;
  function recoverRim(i,dir,room){
    let edge=i,contrast=16;
    for(let k=1;k<room&&k<=reach;k++){
      const j=i+k*dir;
      if(mask[j]!==1||mask[j+dir]!==1||shade[j]>=-darkRim)break;
      const jump=shade[j+dir]-shade[j];
      if(jump>contrast){edge=j;contrast=jump;}
    }
    // 和保留的高光共用标记 2，防止从新边界继续向外扩张。
    for(let j=edge;j!==i;j-=dir)mask[j]=2;
  }
  if(limit>darkRim)for(let y=y0+1;y<y1;y++)for(let x=x0+1;x<x1;x++){
    const i=y*n+x;
    if(mask[i]||shade[i]>=-darkRim)continue;
    if(mask[i-1]===1)recoverRim(i,-1,x-x0);
    if(mask[i+1]===1)recoverRim(i,1,x1-x);
    if(y<floor&&mask[i-n]===1)recoverRim(i,-n,y-y0);
    if(y<floor&&mask[i+n]===1)recoverRim(i,n,y1-y);
  }
  // 白底缩图时，轮廓外沿常混入少量主体颜色。沿边缘法线估计覆盖率，
  // 只把明显以底色为主的单层混色格划回背景，不能向内连续侵蚀轮廓。
  function mixed(i,d){
    if(mask[i-d]!==1||mask[i+d]===1)return false;
    let dot=0,span=0,delta=0;
    for(let c=0;c<3;c++){
      const bg=rgba[4*(i-d)+c],v=rgba[4*i+c]-bg,w=rgba[4*(i+d)+c]-bg;
      dot+=v*w;span+=w*w;delta+=v*v;
    }
    return span>80*80&&dot>=0&&dot<span*.35&&delta-dot*dot/span<12*12;
  }
  if(Math.min(...color)>240)for(let y=y0+1;y<y1;y++)for(let x=x0+1;x<x1;x++){
    const i=y*n+x;
    if(mask[i]||chroma[i]>52||Math.abs(shade[i])>56)continue;
    if(mixed(i,1)||mixed(i,-1)||mixed(i,n)||mixed(i,-n))mask[i]=3;
  }
  let count=0,left=n,top=n,right=-1,bottom=-1;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const i=y*n+x;
    mask[i]=mask[i]===1||mask[i]===3?0:1;
    if(!mask[i])continue;
    count++;
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=y;
  }
  if(count<Math.max(6,area*.008))return null;
  return {mask,color,count,left,right,top,bottom};
}

// 两端主体必须格数相同。按面积缩放参考图，再按到轮廓的有符号距离选出恰好 count 格。
// 只插值目标参考，源图及其颜色始终只读。上半身的切口保持贴底。
function fitGuide(target,n,shape,count){
  const {left,right,top,bottom,mask,color}=shape,size=n*n;
  const w=right-left+1,h=bottom-top+1,ratio=count/shape.count;
  const margin=Math.min(n*.02,top,n-1-bottom);
  const sy=Math.min((n-2*margin)/h,Math.max(Math.sqrt(ratio),ratio*w/n)),sx=Math.min(n/w,ratio/sy);
  const cx=(left+right+1)/2,cy=(top+bottom+1)/2;
  const dx=Math.max(w*sx/2,Math.min(n-w*sx/2,cx));
  const dy=bottom===n-1?n-h*sy/2:Math.max(h*sy/2,Math.min(n-h*sy/2,cy));
  const projection={sx,sy,x:dx-sx*cx,y:dy-sy*cy};
  const distance=new Float32Array(size),score=new Float32Array(size);
  const order=new Uint32Array(size),guide=new Uint8ClampedArray(target.length);
  for(let i=0;i<size;i++){
    order[i]=i;
    const x=i%n;
    const edge=x>0&&mask[i-1]!==mask[i]||x<n-1&&mask[i+1]!==mask[i]||
      i>=n&&mask[i-n]!==mask[i]||i<size-n&&mask[i+n]!==mask[i];
    distance[i]=edge ? .5 : 1e5;
  }
  chamfer(distance,n);
  for(let i=0;i<size;i++)if(!mask[i])distance[i]*=-1;
  for(let i=0;i<size;i++){
    const u=(i%n+.5-projection.x)/sx-.5,v=(((i/n)|0)+.5-projection.y)/sy-.5;
    const x=Math.floor(u),y=Math.floor(v);
    let d=0,r=0,g=0,b=0;
    for(let j=0;j<4;j++){
      const xx=x+(j&1),yy=y+(j>>1),k=yy*n+xx;
      const weight=(1-Math.abs(xx-u))*(1-Math.abs(yy-v));
      if(xx<0||xx>=n||yy<0||yy>=n){
        d-=weight*(1+Math.max(-xx,xx-n,-yy,yy-n));
        r+=weight*color[0];g+=weight*color[1];b+=weight*color[2];
      }else{
        d+=weight*distance[k];
        r+=weight*target[4*k];g+=weight*target[4*k+1];b+=weight*target[4*k+2];
      }
    }
    score[i]=d;
    guide[4*i]=r;guide[4*i+1]=g;guide[4*i+2]=b;guide[4*i+3]=255;
  }
  order.sort((a,b)=>score[b]-score[a]);
  const targetMask=new Uint8Array(size);
  for(let k=0;k<count;k++)targetMask[order[k]]=1;
  // 白底参考的混色边缘会把人物最高光排成白线。只对参考的外沿借用内侧颜色。
  if(Math.min(...color)>240&&n>=64)for(let k=count-1;k>=0;k--){
    const i=order[k];
    if(score[i]>1.1)break;
    if(Math.min(guide[4*i],guide[4*i+1],guide[4*i+2])<130)continue;
    let inner=i;
    for(let y=Math.max(0,(i/n|0)-1);y<=Math.min(n-1,(i/n|0)+1);y++){
      for(let x=Math.max(0,i%n-1);x<=Math.min(n-1,i%n+1);x++){
        const j=y*n+x;
        if(score[j]>score[inner])inner=j;
      }
    }
    for(let c=0;c<3;c++)guide[4*i+c]=.15*guide[4*i+c]+.85*guide[4*inner+c];
  }
  return {guide,targetMask,projection};
}

// 补位只预测明暗顺序。真实颜色始终来自背景像素，一帧内不能复制或丢弃任何一格。
function backdropField(source,n,input,targetMask){
  const {mask,color,bottom}=input,size=n*n;
  const distance=Float32Array.from(mask,v=>v?0:1e5);
  chamfer(distance,n);
  const rim=Math.max(1,n*.01),base=(color[0]+2*color[1]+color[2])/4;
  const light=new Float32Array(size),level=new Float32Array(size),weights=new Float32Array(size);
  let shadow=0,foot=0,flat=0,upperShadow=0;
  const contact=new Int32Array(n).fill(-1);
  for(let i=0;i<size;i++){
    light[i]=(source[4*i]+2*source[4*i+1]+source[4*i+2])/4;
    if(distance[i]>rim)level[i]=light[i];
    if(!mask[i]){
      if(Math.abs(light[i]-base)<5)flat++;
      if(light[i]<base-(base>245?12:28)){
        if(Math.abs((i/n|0)-bottom)<n*.07)shadow++;
        else if(distance[i]>rim)upperShadow++;
      }
    }
    if(targetMask[i])contact[i%n]=foot=(i/n)|0;
  }
  // 避开抗锯齿混色带，从四侧向内插值。在缺少某一侧样本时使用其他可见方向。
  for(const step of [1,-1,n,-n]){
    for(let line=0;line<n;line++){
      let j=(Math.abs(step)===1?n*line:line)-(step<0?step*(n-1):0),d=0,value=0;
      for(let k=0;k<n;k++,j+=step){
        if(distance[j]>rim){value=light[j];d=1;continue;}
        if(!d)continue;
        const w=1/(d*d);d++;
        level[j]+=value*w;weights[j]+=w;
      }
    }
  }
  for(let i=0;i<size;i++)if(distance[i]<=rim)level[i]=weights[i]?level[i]/weights[i]:base;
  for(let pass=0;pass<Math.ceil(n/10);pass++){
    for(let i=0;i<size;i++)if(distance[i]<=rim){
      const l=i%n===0?i:i-1,r=i%n===n-1?i:i+1,u=i<n?i:i-n,d=i>=size-n?i:i+n;
      level[i]=(level[l]+level[r]+level[u]+level[d])/4;
    }
  }

  // 记录原轮廓下的估计值。它只用于原先不可见的位置，不能改写首帧的颜色。
  for(let i=0;i<size;i++)if(mask[i])light[i]=level[i];
  // 用新轮廓中靠近地面的各段下沿估计接触阴影，允许两只脚一前一后。
  const layered=flat>(size-input.count)*.5&&upperShadow>(size-input.count)*.003;
  if(layered||bottom>n*.65&&shadow>Math.max(1,size*.0005)){
    const cropped=foot===n-1&&contact.filter(v=>v===foot).length>n*.15;
    const contacts=[];
    for(let x=0;x<n;x++){
      if(contact[x]<foot-n*.08)continue;
      let end=x,height=contact[x];
      while(end+1<n&&contact[end+1]>=foot-n*.08&&Math.abs(contact[end+1]-contact[end])<n*.035){
        height=Math.max(height,contact[++end]);
      }
      contacts.push({x:(x+end)/2,y:cropped?n:Math.min(height,n*.96),width:Math.max(n*.08,(end-x+1)*.68)});
      x=end;
    }
    // 多排投影不能原样留在新人物背后。将原有灰阶按新脚底的远近分配，留出宽一些的浅影区。
    // 切到画面下沿的上半身没有脚下接触点，让暗部平滑过渡到画面底部。
    const start=layered?0:Math.max(0,Math.floor(Math.min(bottom,foot)-n*.3))*n;
    for(let i=start;i<size;i++){
      const x=i%n,y=(i/n)|0,fade=Math.max(0,Math.min(1,(.10-Math.abs(y-bottom)/n)/.04));
      let shade=0;
      for(const c of contacts){
        const dx=(x-c.x)/c.width,dy=(y-c.y)/(n*(cropped ? .14 : .022));
        shade+=58*Math.exp(-dx*dx-dy*dy);
        if(layered&&!cropped)shade+=32*Math.exp(-dx*dx*.10-dy*dy*.045);
      }
      // 给离脚底较远的浅色像素也保留明暗顺序，避免大量同档像素在同一高度形成硬边。
      if(layered)shade+=(cropped?68:12)*(y/n)**2*(1-(x/n-.5)**2);
      level[i]=(layered?base:level[i]+fade*Math.max(0,base-level[i]))-shade;
    }
  }
  const movable=new Uint8Array(size);
  for(let i=0;i<size;i++)if(targetMask[i])distance[i]=0;
  // 只从附近背景借色，缓冲区的外缘分散取样，避免出现一圈整齐的色阶。
  chamfer(distance,n);
  for(let i=0;i<size;i++){
    const jitter=(Math.imul(i,0x9e3779b1)>>>0)/4294967296;
    movable[i]=distance[i]<n*(.14+.16*jitter)||layered&&Math.min(light[i],level[i])<base-4;
  }
  return {light,level,movable};
}

// 用亮度直方图做单调的一对一匹配。同一亮度档首选原位置，远处背景只在被粒子经过时让位。
// 前景的落点由所选动效确定，此处只读取本帧的占位，拖动和倒放无需依赖上一帧。
function backgroundPainter(plan,n){
  const {sourceMask,background:{light,level,movable}}=plan,size=n*n;
  const supply=new Uint32Array(256),demand=new Uint32Array(256),keep=new Uint32Array(256);
  const from=new Uint32Array(size),to=new Uint32Array(size),key=new Uint8ClampedArray(size);
  const tone=new Uint8ClampedArray(light);
  // 打散同档像素的遍历顺序，防止量化误差沿行堆积。
  const order=Uint32Array.from({length:size},(_,i)=>i);
  let seed=517;
  for(let k=size-1;k>0;k--){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const j=seed%(k+1),tmp=order[k];order[k]=order[j];order[j]=tmp;
  }
  return function place(occupied,t,dest,result,color){
    supply.fill(0);demand.fill(0);keep.fill(0);
    for(let i=0;i<size;i++){
      if(!movable[i]&&!occupied[i])continue;
      if(!sourceMask[i])supply[tone[i]]++;
      if(!occupied[i]){
        key[i]=light[i]+(level[i]-light[i])*t;
        demand[key[i]]++;
        if(!sourceMask[i]&&tone[i]===key[i])keep[key[i]]++;
      }
    }
    // 同档供需在排序后的区间交集，给出了不改变匹配代价时能留在原处的格数。
    let a=0,b=0,fixed=0;
    for(let k=0;k<256;k++){
      const sa=a,sb=b;
      a+=supply[k];b+=demand[k];
      keep[k]=Math.min(keep[k],Math.max(0,Math.min(a,b)-Math.max(sa,sb)));
      supply[k]=sa-fixed;demand[k]=sb-fixed;fixed+=keep[k];
    }
    for(let k=0;k<size;k++){
      const i=order[k],v=tone[i];
      if(!occupied[i]&&!sourceMask[i]&&(!movable[i]||(key[i]===v&&keep[v]))){
        if(movable[i])keep[v]--;
        if(dest)dest[i]=i;else result[i]=color[i];
        continue;
      }
      if(!sourceMask[i])from[supply[v]++]=i;
      if(!occupied[i])to[demand[key[i]]++]=i;
    }
    for(let k=0;k<a-fixed;k++){
      const i=from[k],j=to[k];
      if(dest)dest[i]=j;else result[j]=color[i];
    }
  };
}

function subjectPlan(source,target,n,opts){
  if(!opts.keepBackground||opts.shape==='all')return null;
  const input=detectSubject(source,n);
  if(!input)return null;
  const goal=detectSubject(target,n);
  if(!goal)return null;
  const {mask:sourceMask,count}=input;
  const {guide,targetMask,projection}=fitGuide(target,n,goal,count);
  const size=n*n,active=Uint32Array.from({length:size},(_,i)=>i);
  const destination=active.slice(),background=backdropField(source,n,input,targetMask);
  // 先为主体生成一个可行的初始排列。两种匹配器分别优化主体内部的去向。
  let k=0;
  for(let i=0;i<size;i++)if(sourceMask[i]&&!targetMask[i]){
    while(sourceMask[k]||!targetMask[k])k++;
    destination[i]=k++;
  }
  const plan={destination,active,sourceMask,targetMask,guide,projection,background};
  backgroundPainter(plan,n)(targetMask,1,destination);
  return plan;
}

const REGION_DEFAULTS=Object.freeze({eyes:100,mouth:100,cheeks:100,neck:100,hands:100,arms:100,body:100,rim:105});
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
  let landmarks=opts.featurePoints??(opts.nailong===false?[]:NAILONG_LANDMARKS);
  if(opts.projection){
    const {sx,sy,x,y}=opts.projection;
    landmarks=landmarks.map(([u,v,rx,ry,w])=>[u*sx+x/n,v*sy+y/n,rx*sx,ry*sy,w]);
  }
  const boost=clamp((opts.detail??96)/100);
  const mobility=vec(),paint=vec(),face=vec(),hands=vec();
  const specialized=hasSolidBg && opts.nailong!==false && !opts.featurePoints;
  const regions=Object.fromEntries(Object.keys(REGION_DEFAULTS).map(key=>{
    const value=opts.regions?.[key];
    return [key,Number.isFinite(value)?Math.max(0,Math.min(1.6,value/100)):REGION_DEFAULTS[key]/100];
  }));
  const adjust=specialized&&Object.values(regions).some(x=>x!==1);
  const gain=adjust?vec():null;

  // 仅在前景内部做归一化模糊，确保纯色白底永不渗出假外框对比度
  const fineR=Math.max(2,Math.round(n*.022)),fgNum=vec();
  for(let i=0;i<size;i++)fgNum[i]=light[i]*raw[i];
  const bNum=blur(fgNum,fineR),bDen=blur(raw,fineR);

  // 内向距离场（距纯色背景边缘的距离）
  const inDist=vec();
  if(hasSolidBg){
    for(let i=0;i<size;i++)inDist[i]=raw[i]<.5?0:1e5;
    chamfer(inDist,n);
  }else inDist.fill(n);

  const feather=n*.122;
  const relief=vec(),rawW=vec(),rim=vec(),skin=vec();
  for(let i=0;i<size;i++){
    const x=(i%n+.5)/n,y=(((i/n)|0)+.5)/n;
    const fgAvg=bDen[i]>.08?bNum[i]/bDen[i]:light[i];
    const contrast=clamp(Math.abs(light[i]-fgAvg)*6.0);
    const dark=clamp((.52-light[i])*3.2);
    let lm=0,eyes=0,mouth=0;
    for(let k=0;k<landmarks.length;k++){
      const [u,v,rx,ry,amt]=landmarks[k];
      const sx=(x-u)/rx,sy=(y-v)/ry;
      lm=Math.max(lm,amt*Math.exp(-2.1*(sx*sx+sy*sy)));
      const zone=specialized&&k>=3?hands:face;
      const local=amt*Math.exp(-.58*(sx*sx+sy*sy));
      zone[i]=Math.max(zone[i],local);
      if(k<2)eyes=Math.max(eyes,local);
      if(k===2)mouth=local;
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
    // 眼睛和嘴保留尖峰，过了下眼睑再逐渐降低脸颊和颈部的基础权重。
    const z=clamp((y-.155)/.09),fade=z*z*(3-2*z)*(1-clamp(2.5*lm));
    // 内侧宽过渡区，贴边和向内两端的值与斜率都回到零。底部开口不形成横线。
    const d=Math.min(1,inDist[i]/(n*.16)),band=16*d*d*(1-d)*(1-d);
    const focus=clamp(head*1.6+neck*.36);
    const base=specialized ? .08+.14*focus : .22;
    const body=core[i]*(base+(.36-.13*fade)*head+(.16-.065*fade)*neck+.06*arm+(specialized ? .085 : .14)*boost*contrast);
    // 左侧身体轮廓在颈部以下略作加强，避开双手并随柔和轮廓一并调节。
    const leftRim=specialized ? clamp((.48-x)/.16)*clamp((y-.28)/.14)*(1-clamp(hands[i]*2.2)) : 0;
    const outline=specialized ? .14*band*(1-.55*head)*(1-.45*arm)*(1+.15*leftRim)*clamp((1-y)/.12) : 0;
    if(adjust){
      // 各区域依次平滑覆盖。五官优先于面颊，画笔在区域增益后生效。
      const mix=(a,b,t)=>a+(b-a)*clamp(t);
      let g=mix(regions.body,regions.arms,1.1*spot(.54,.735,.22,.094));
      g=mix(g,regions.rim,band);
      g=mix(g,regions.neck,1.15*spot(.485,.36,.15,.14));
      g=mix(g,regions.cheeks,1.25*spot(.446,.195,.159,.094));
      g=mix(g,regions.hands,hands[i]*1.7);
      g=mix(g,regions.eyes,eyes*1.65);
      g=mix(g,regions.mouth,mouth*1.65);
      gain[i]=g;
    }
    if(specialized){
      // 只把真正的眼球（绿虹膜/黑瞳）与暗嘴线视为五官特征，周围亮黄眼皮和嘴周皮肤纳入平滑保护。
      const rg=(target[4*i]-target[4*i+1])/255;
      const eyeCore=clamp((eyes-.35)*4)*clamp((.085-rg)*14);
      const mouthCore=clamp((mouth-.25)*3.2)*clamp((.56-light[i])*9);
      const feature=clamp(eyeCore+mouthCore+face[i]*clamp((.52-light[i])*8));
      skin[i]=raw[i]*(1-feature)*(1-clamp(hands[i]*1.6))*clamp((head+neck)*1.65);
      rim[i]=band*(.33+.67*clamp((y-.125)/.2))*clamp((1-y)/.11)*(1+.12*leftRim)*regions.rim;
      relief[i]=Math.tanh((light[i]-fgAvg)*8)*core[i]*arm*regions.arms;
    }
    const detailSignal=Math.max(dark,contrast*.9);
    details[i]=boost*(contrast*core[i]+lm*detailSignal*.8);
    const faceFocus=specialized ? (1-.20*skin[i]) : 1;
    const mouthExtra=specialized ? .38*clamp((mouth-.25)*3.2)*clamp((.55-light[i])*9) : 0;
    rawW[i]=clamp(body+outline+boost*raw[i]*(faceFocus*(lm*.36+Math.max(lm,face[i])*.78*detailSignal)+mouthExtra));
    face[i]*=raw[i]*boost*(.56+.44*detailSignal);
    hands[i]*=raw[i]*boost;
  }

  const smW=blur(rawW,Math.max(1,Math.round(n*.008)));
  for(let i=0;i<size;i++){
    const val=Math.max(smW[i],rawW[i]*.9);
    field[i]=(hasSolidBg?val*raw[i]:val)*(gain?gain[i]:1);
    if(gain){
      face[i]=clamp(face[i]*gain[i]);
      hands[i]=clamp(hands[i]*gain[i]);
    }
    if(specialized){
      // 去掉白底与轮廓混色引起的高光线，深色眼睛和嘴角仍可延伸到脸侧。
      const z=clamp(inDist[i]/(n*.038)),edge=z*z*(3-2*z);
      const taper=edge+clamp((.68-light[i])*4)*(1-edge);
      field[i]*=taper;face[i]*=taper;hands[i]*=taper;
    }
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
      skin[i]*=1-paint[i];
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
  return {field,relief,skin,core,raw,light,details,face,hands,rim,inDist,rimGain:regions.rim,gain,mobility,locked,shape,active:Uint32Array.from(active)};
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

function isBlue(r,g,b){return b-r>=30&&b-g>10;}

// 鲜明档把高反差的眼睛放在天空上时，搬出的冷色容易集中到肩颈。
// 只有图中确实有较多冷色落在主体、且有暖色可以交换时才增加色调代价。
function toneBalance(source,map,opts,retention){
  if(opts.adaptive===false||opts.nailong===false||opts.featurePoints||map.shape!=='auto'||retention>=.42)return 0;
  let cold=0,body=0,warm=0;
  for(const i of map.active){
    const k=i*4,r=source[k],g=source[k+1],b=source[k+2];
    if(r+g-2*b>54)warm++;
    if(map.raw[i]<.5)continue;
    body++;
    if(isBlue(r,g,b))cold++;
  }
  if(!body)return 0;
  const strength=Math.min(1,(.42-retention)/.22)*Math.min(1,(opts.detail??96)/96);
  return strength*Math.max(0,Math.min(1,(cold/body-.01)/.08,warm/body*2));
}

// 匈牙利算法。只在小网格上建立代价矩阵，锁定格不进入矩阵。
function optimalAssignment(active,price,dest,onProgress,seats=active){
  const m=active.length,cols=new Int32Array(m+1),from=new Int32Array(m+1);
  const u=new Float64Array(m+1),v=new Float64Array(m+1),best=new Float64Array(m+1);
  const taken=new Uint8Array(m+1),matrix=new Float64Array(m*m);
  for(let i=0;i<m;i++)for(let j=0;j<m;j++)matrix[i*m+j]=price(active[i],seats[j]);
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
    if(onProgress&&(row%32===0||row===m))onProgress(row/m);
  }
  for(let j=1;j<=m;j++)dest[active[cols[j]-1]]=seats[j-1];
  return dest;
}

// 权重图和分配器共用此步骤。相同采样、参数和笔迹产生完全相同的场。
function prepareLocal(source,target,n,opts){
  const size=n*n,cap=x=>Math.min(1,Math.max(0,x));
  const map=localMap(target,n,opts);
  const {field,mobility}=map;
  const sr=new Float32Array(size),sg=new Float32Array(size),sb=new Float32Array(size);
  const tr=new Float32Array(size),tg=new Float32Array(size),tb=new Float32Array(size);
  const keep=new Float32Array(size),shade=new Float32Array(size),penalty=new Float64Array(size);
  const adaptation=analyseSupply(source,map,opts.adaptive!==false);
  const sx=new Int16Array(size),sy=new Int16Array(size);

  // 参照 Spu7Nix/Obamify：宽动态指数映射到四次方空间距离惩罚
  // proximity: 0 -> 0, 5 (鲜明) -> 2.4, 11 (自然) -> 4.0, 22 (隐约) -> 10.2, 50 (极微) -> 108
  const proximity=Math.max(0,Math.min(50,opts.proximity??11));
  const proxVal=1.6*Math.pow(1.088,proximity)*Math.min(1,proximity/2);
  const P=16.19*proxVal*proxVal/(n*n*n*n);

  const retention=cap((opts.preserve??42)/100);
  const balance=toneBalance(source,map,opts,retention);
  const adaptive=opts.adaptive!==false&&opts.nailong!==false&&!opts.featurePoints&&map.shape==='auto';
  // 自然档及更高锚定下，若五官落在亮蓝天里，阻止从眼嘴移出的蓝天落到暖色地景内部。
  const coolGuard=!balance&&adaptive&&adaptation.eye>.05?adaptation.eye:0;
  const cool=(balance||coolGuard)?new Float32Array(size):null,avoidCool=(balance||coolGuard)?new Float32Array(size):null;

  // 统计原风景图的明暗分布与暖黄/深棕供给，避免在雪景、冰川、樱花、夜景、晚霞等非黄绿风景上过拟合。
  let brightEye=0,bodyAdapt=0,handAdapt=0,darkSource=0,srcP05=0,srcP92=1,tintR=0,tintG=0,tintB=0;
  const hist=adaptive?new Uint32Array(256):null,faceHist=adaptive?new Uint32Array(256):null;
  let faceCnt=0,warmBright=0,brownDark=0,meanR=0,meanG=0,meanB=0;
  for(let i=0;i<size;i++){
    sx[i]=i%n;sy[i]=(i/n)|0;
    const r=source[4*i]/255,g=source[4*i+1]/255,b=source[4*i+2]/255;
    sr[i]=r;sg[i]=g;sb[i]=b;
    tr[i]=target[4*i]/255;tg[i]=target[4*i+1]/255;tb[i]=target[4*i+2]/255;
    if(adaptive&&mobility[i]){
      meanR+=r;meanG+=g;meanB+=b;
      const l=.27*r+.64*g+.09*b,li=Math.min(255,Math.round(l*255));
      hist[li]++;
      if(map.face[i]>.075){faceHist[li]++;faceCnt++;}
      if(l>.45&&(r-b)>.10&&(g-b)>.05&&(r-g)<.28)warmBright++;
      if(l>.08&&l<.46&&(r-b)>.05&&(g-b)>.01&&(r-g)<.16)brownDark++;
    }
  }
  if(adaptive&&map.active.length){
    const N=map.active.length;
    const quant=(h,total,p)=>{let a=0,t=total*p;for(let k=0;k<256;k++){a+=h[k];if(a>=t)return k/255;}return 1;};
    meanR/=N;meanG/=N;meanB/=N;
    const meanL=Math.max(.05,.27*meanR+.64*meanG+.09*meanB);
    tintR=Math.max(-.08,Math.min(.08,meanR-meanL));
    tintG=Math.max(-.08,Math.min(.08,meanG-meanL));
    tintB=Math.max(-.08,Math.min(.08,meanB-meanL));
    const f90=quant(faceHist,Math.max(1,faceCnt),.90)*255;
    brightEye=cap((185-f90)/115);
    bodyAdapt=cap(1-(warmBright/N)/.05);
    handAdapt=cap(1-(brownDark/N)/.035);
    srcP05=quant(hist,N,.05);
    const srcP50=quant(hist,N,.50);
    srcP92=quant(hist,N,.92);
    darkSource=cap((.36-srcP50)/.24);
    if(bodyAdapt>.01||handAdapt>.01||darkSource>.01){
      for(let i=0;i<size;i++){
        if(map.raw[i]<.02)continue;
        const lt=.27*tr[i]+.64*tg[i]+.09*tb[i];
        if(map.face[i]>.25&&lt<.45)continue;
        const hMix=cap(map.hands[i]*2.0);
        const isIris=map.face[i]>.25&&lt>=.45&&lt<.72;
        const chromaMix=isIris?bodyAdapt*.75:((1-hMix)*bodyAdapt+hMix*handAdapt);
        const lMapped=lt*(1-.28*darkSource)+(srcP05+lt*(srcP92-srcP05))*(.28*darkSource);
        const ar=cap(lMapped+tintR*(1-hMix*.7)),ag=cap(lMapped+tintG*(1-hMix*.7)),ab=cap(lMapped+tintB*(1-hMix*.7));
        const mix=chromaMix*.85;
        tr[i]=tr[i]*(1-mix)+ar*mix;
        tg[i]=tg[i]*(1-mix)+ag*mix;
        tb[i]=tb[i]*(1-mix)+ab*mix;
      }
    }
  }
  const keepBase=.15*retention**2/(1.015-retention)*(1+adaptation.texture*.32*(1-.45*darkSource));
  const hasKeep=keepBase>0;
  const contour=adaptive&&hasKeep&&map.rimGain?new Float32Array(size):null;
  const contourWidth=Math.max(2.5,n*.05);

  // 在 coolGuard 模式下轻微平滑蓝天掩码，允许天际线平滑微移 1 格吸收排出的蓝天，同时严禁蓝点深入暖色地面/岩体/木栏。
  let skySmooth=null;
  if(coolGuard){
    const rawSky=new Float32Array(size),tmp=new Float32Array(size);
    skySmooth=new Float32Array(size);
    for(let i=0;i<size;i++)rawSky[i]=cap((sb[i]-(sr[i]+sg[i])*.5)*5);
    const r=Math.max(2,Math.round(n*.016));
    for(let k=0;k<2;k++){
      const from=k?tmp:rawSky,to=k?skySmooth:tmp;
      for(let y=0;y<n;y++){
        let sum=0;
        for(let x=0;x<r;x++)sum+=from[y*n+x];
        for(let x=0;x<n;x++){
          if(x+r<n)sum+=from[y*n+x+r];
          if(x>r)sum-=from[y*n+x-r-1];
          to[x*n+y]=sum/(Math.min(n-1,x+r)-Math.max(0,x-r)+1);
        }
      }
    }
  }

  // 以原图四邻域最大色差标识树枝、屋脊等细线。各通道取最大值以保留等亮度的彩色边缘。
  function edgeStrength(i){
    let contrast=0;
    const k=4*i;
    for(let c=k;c<k+3;c++){
      const v=source[c];
      if(sx[i])contrast=Math.max(contrast,Math.abs(v-source[c-4]));
      if(sx[i]+1<n)contrast=Math.max(contrast,Math.abs(v-source[c+4]));
      if(sy[i])contrast=Math.max(contrast,Math.abs(v-source[c-4*n]));
      if(sy[i]+1<n)contrast=Math.max(contrast,Math.abs(v-source[c+4*n]));
    }
    return cap(contrast/70);
  }
  const eyeNeed=Math.max(adaptation.eye,brightEye*.85);
  for(let i=0;i<size;i++){
    const edge=adaptive?edgeStrength(i):0;
    const brightness=sr[i]+sg[i]+sb[i];
    if(adaptive&&map.skin[i]>0&&hasKeep){
      // 浅色天空里的大块阴影尤其突兀；仅按实际亮度衰减面颊权重，暗夜/林冠等深色背景保留奶龙头部轮廓。
      const bright=cap((brightness-1.45)*1.4);
      const strength=map.skin[i]*(1-.18*balance)*(.20+.80*bright);
      keep[i]=.62*strength*(.3+.7*bright)*(1-.15*edge);
      field[i]*=1-.57*strength;
    }
    if(adaptive&&eyeNeed>.05&&map.face[i]>.25){
      const lt=.27*tr[i]+.64*tg[i]+.09*tb[i];
      if(lt<.50)field[i]*=1+.9*adaptation.eye;
    }
    if(hasKeep)keep[i]+=keepBase*Math.exp(-field[i]*2.8);
    // 允许远处深色进入亮空瞳孔/嘴线，也允许远处亮色进入暗空虹膜；眼周皮肤保持就近匹配，避免灰白杂块。
    const faceReach=map.face[i]*(1-.88*map.skin[i]);
    const reach=Math.max(faceReach*(5.2+5.6*eyeNeed),map.hands[i]*2.75,Math.min(.8,field[i]*1.5)*(proximity/14));
    penalty[i]=P*Math.exp(-reach);
    const feature=map.face[i],hand=map.hands[i],core=map.core[i],y=(sy[i]+.5)/n;
    if(hasKeep&&mobility[i]){
      // 把轮廓附近的原位色作为明暗参考，只影响匹配的偏好。落位始终使用源像素。
      const bright=adaptive?cap((brightness-1.34)*1.55):0;
      const snowKey=adaptive?cap((brightness-2.25)*2.0):0;
      const rim=map.rim[i]*(1-cap(feature+hand*.8))*mobility[i];
      const leftBody=cap((.48-(sx[i]+.5)/n)/.16)*cap((y-.28)/.14)*(1-cap(hand*2.2));
      const side=Math.tanh(((sx[i]+.5)/n-.5)*8)*(1-leftBody)+leftBody;
      const rimShade=(.195*side*(1-.68*bright)-.13*snowKey)*rim;
      shade[i]=(rimShade+.14*map.relief[i]*(1-hand)*mobility[i]*(1-.68*bright))*cap((1-retention)/.55);
      keep[i]+=.44*rim;
      if(adaptive){
        const quiet=1-cap(Math.max(feature,hand)*2.2),protect=1-cap(Math.max(feature,hand)*1.9);
        // 沿剪影内侧增加柔和暗部，只改变选色偏好，不借用目标的黄色。
        // 两端斜率为零，贴边、五官、手部和底部开口不描线。
        if(contour&&map.inDist[i]>0&&map.inDist[i]<contourWidth){
          const t=map.inDist[i]/contourWidth,band=16*t*t*(1-t)*(1-t);
          const luma=.27*sr[i]+.64*sg[i]+.09*sb[i];
          const strength=quiet*mobility[i]*map.rimGain*cap((1-y)/.11)*cap((1-retention)/.58);
          contour[i]=band*strength*Math.min(.09,.16*luma)*(1-.35*edge);
          shade[i]-=contour[i];
        }
        keep[i]+=(1-balance)*(.13*(1-core)+.18*bright*rim)*quiet;
        keep[i]+=.1*(1-balance)*cap((brightness-1.25)*1.8)*quiet;
        keep[i]+=(1-balance)*((.28*(1-core)+.08)*edge+.045*core)*protect**2;
      }
    }
    if(coolGuard){
      const sky=Math.max(cap((sb[i]-(sr[i]+sg[i])*.5)*5),skySmooth[i]);
      const warmDest=cap(((sr[i]+sg[i])*.5-sb[i]-.005)*8);
      const sl=.27*sr[i]+.64*sg[i]+.09*sb[i];
      // 只限制亮蓝天空像素落入暖色地景深处，不阻挡深蓝海水/阴影进入瞳孔与双手。
      cool[i]=cap((sl-.28)*4)*Math.max(0,.14+sb[i]-(sr[i]+sg[i])*.5)**2;
      avoidCool[i]=coolGuard*(1-sky)*(1-cap(feature*2))*(.15+3.2*warmDest);
    }
    if(balance){
      // 蓝天可以留在头部周围，避免将它挤到草地。冷色代价和颜色锚定都连续过渡。
      const sky=cap((sb[i]-(sr[i]+sg[i])*.5)*5);
      const inside=cap(1.55*Math.sqrt(core)),belowFace=cap((y-.18)/.115);
      const zone=inside*cap((tr[i]-tb[i])*3),outer=(1-zone)*(1-feature);
      const sl=.27*sr[i]+.64*sg[i]+.09*sb[i];
      cool[i]=cap((sl-.28)*4)*Math.max(0,.14+sb[i]-(sr[i]+sg[i])*.5)**2;
      const body=7.2*zone*cap(1-1.45*feature)*(.15+.85*belowFace)*(map.gain?cap(map.gain[i]):1);
      const background=1.15*outer*cap(1-6*cool[i])**2;
      const spill=(1-sky)*(1-feature)*(.04+.87*belowFace+1.65*(1-.65*inside));
      avoidCool[i]=balance*(body+background+spill);
      if(hasKeep){
        const trunk=cap((y-.4)/.25)*core*(1-cap(hand*1.55))**2;
        keep[i]+=balance*(.12*trunk+.2*outer*outer+(1-inside)*(.28+edge)+inside*(1-feature)**2*(.075+.12*edge+.24*edge*edge));
      }
      field[i]*=1+balance*(2*feature+.85*zone*(.15-.01*belowFace));
      field[i]*=1-.45*balance*cap((y-.18)/.08)*cap((.425-y)/.06)*(1-cap(feature*2));
      penalty[i]*=Math.exp(-balance*(3.25*cap(zone*6)*(.45+.55*belowFace)+5.8*feature+1.8*sky*outer));
    }
  }

  return {map,adaptation,adaptive,hasKeep,proximity,balance,penalty,keep,shade,contour,cool,avoidCool,sx,sy,sr,sg,sb,tr,tg,tb};
}

function inspectWeights(source,target,n,opts={}){
  const {map,keep,shade,penalty,adaptation,balance,avoidCool}=prepareLocal(source,target,n,opts);
  return {...map,keep,shade,penalty,adaptation,balance,avoidCool};
}

// 天空像素被五官挤出后，单格代价可能把它们分散在海面、树冠或轮廓两侧。
// 只校正邻域中不协调的颜色变化。参考值用于挑选交换对象，绝不写入输出。
function repairSpots(source,n,owner,{map,keep,contour,balance,proximity,sx,sy}){
  const {active,field,raw,face,hands,light}=map,size=n*n;
  const allowed=new Uint8Array(size),blue=balance?new Uint8Array(size):null;
  const guide=new Float32Array(4*size),errors=new Float32Array(size);
  for(const i of active){
    // 跳过锁定区、手绘加强区、眼嘴和指尖。轮廓内外都要检查。
    allowed[i]=field[i]<.5&&face[i]<.32&&hands[i]<.48&&(hands[i]<.25||light[i]>.4);
    if(blue)blue[i]=isBlue(source[4*i],source[4*i+1],source[4*i+2]);
  }
  function error(s,i){
    const p=4*i,q=4*s;
    const dr=source[q]-guide[p],dg=source[q+1]-guide[p+1],db=source[q+2]-guide[p+2];
    return guide[p+3]*(dr*dr+dg*dg+db*db);
  }

  // 在原图同色的邻格上估计重排前后的 RGB 偏移。跨边缘和大幅跳色的
  // 样本降权，保留海平线、浪花等原有细节，平坦区域使用更小的容差。
  const radius=Math.max(1,Math.round(n/100));
  for(const i of active){
    if(!allowed[i])continue;
    const x=sx[i],y=sy[i],p=4*i;
    let variation=0,neighbors=0,total=1,r=0,g=0,b=0;
    for(let v=Math.max(0,y-radius);v<=Math.min(n-1,y+radius);v++){
      for(let j=v*n+Math.max(0,x-radius);j<=v*n+Math.min(n-1,x+radius);j++){
        if(i===j||!allowed[j])continue;
        const q=4*j,k=4*owner[j];
        const dr=source[p]-source[q],dg=source[p+1]-source[q+1],db=source[p+2]-source[q+2];
        const d2=dr*dr+dg*dg+db*db;
        if(Math.abs(v-y)<=1&&Math.abs(sx[j]-x)<=1){
          variation+=Math.min(36,Math.sqrt(d2/3));neighbors++;
        }
        const rr=source[k]-source[q],gg=source[k+1]-source[q+1],bb=source[k+2]-source[q+2];
        const jump=Math.max(Math.abs(rr),Math.abs(gg),Math.abs(bb));
        const w=1/(1+d2/1200+jump*jump/2400);
        r+=w*rr;g+=w*gg;b+=w*bb;total+=w;
      }
    }
    const tolerance=3+Math.min(6,.4*variation/Math.max(1,neighbors));
    // 只给邻域三个通道共同变暗的部分留余量，孤立亮点和偏色仍按原标准修复。
    const dim=contour?.[i]?Math.min(255*contour[i],Math.max(0,-Math.max(r,g,b)/total)):0;
    const limit=3+55*(field[i]/(field[i]+keep[i]+1e-5)+balance*raw[i])+dim;
    total=Math.max(total,Math.max(Math.abs(r),Math.abs(g),Math.abs(b))/limit);
    guide[p]=source[p]+r/total;guide[p+1]=source[p+1]+g/total;guide[p+2]=source[p+2]+b/total;
    guide[p+3]=1/(3*tolerance*tolerance);
    errors[i]=error(owner[i],i);
  }

  // 树梢、栅栏等交界处可能有几个颜色接近的落点。用原图八邻域作基线，
  // 只对重排新增的局部反差加价，不惩罚原本就有的高光和线条。
  const offsets=[-1,1,-n,n,1+n,-1+n,1-n,-1-n];
  const previous=new Uint32Array(size);
  function difference(i,j){
    const p=4*i,q=4*j;
    return Math.max(Math.abs(source[p]-source[q]),Math.abs(source[p+1]-source[q+1]),Math.abs(source[p+2]-source[q+2]));
  }
  function isolation(s,i){
    if(!sx[i]||sx[i]===n-1||!sy[i]||sy[i]===n-1||difference(i,s)<25)return 0;
    let isolated=0;
    for(const offset of offsets){
      const j=i+offset;
      const added=difference(s,previous[j])-difference(i,j);
      isolated+=Math.max(0,Math.min(1,(added-8)/16));
    }
    return 5*Math.max(0,isolated-2.5)**2;
  }

  // 先处理最突兀的点。近邻分格搜索，严重偏色时才跨区抽样。
  // 两个落点的总误差和最大误差都必须下降，以免只把白点挪到别处。
  const pending=[],reach=Math.ceil(n/8),step=Math.max(1,Math.round(reach/10));
  const stride=(size/512)|1,distWeight=(16+2*proximity)/size;
  for(let pass=0;pass<5;pass++){
    // 最后两轮仅处理残留孤点，每轮固定邻域，避免扫描顺序改变判据。
    const finish=pass>=3;
    pending.length=0;
    if(finish){
      previous.set(owner);
      for(const i of active)if(allowed[i]){
        const extra=isolation(owner[i],i);
        errors[i]=error(owner[i],i)+extra;
        if(extra>1)pending.push(i);
      }
      if(!pending.length)break;
    }else for(const i of active)if(errors[i]>1)pending.push(i);
    pending.sort((a,b)=>errors[b]-errors[a]);
    for(const i of pending){
      const e=errors[i],u=owner[i],x=sx[i],y=sy[i];
      if(e<=1)continue;
      let best=-1,gain=0,newI=0,newJ=0;
      function consider(j){
        if(i===j||!allowed[j])return;
        const v=owner[j],ei=error(v,i)+(finish?isolation(v,i):0);
        if(ei>=e)return;
        // 鲜明档已经移出的蓝点不能在精修时重新进入主体。
        if(blue&&blue[u]!==blue[v]&&raw[blue[v]?i:j]>.5)return;
        const ej=error(u,j)+(finish?isolation(u,j):0);
        if(Math.max(ei,ej)>=Math.max(e,errors[j]))return;
        const dx=x-sx[j],dy=y-sy[j];
        const improvement=e+errors[j]-ei-ej-distWeight*(dx*dx+dy*dy);
        if(improvement>gain){best=j;gain=improvement;newI=ei;newJ=ej;}
      }
      for(let v=Math.max(0,y-reach)+(i+pass)%step;v<=Math.min(n-1,y+reach);v+=step){
        const left=Math.max(0,x-reach)+(v+pass)%step,right=Math.min(n-1,x+reach);
        for(let j=v*n+left;j<=v*n+right;j+=step)consider(j);
      }
      if(finish||e>6)for(let j=(i+pass*31)%stride;j<size;j+=stride)consider(j);
      if(best>=0){
        owner[i]=owner[best];owner[best]=u;
        errors[i]=newI;errors[best]=newJ;
      }
    }
  }
}

function planLocal(source,target,n,opts={},onProgress=null){
  if(opts.quality==='optimal'&&n>24)throw new RangeError('全局最优仅支持边长不超过 24 的网格');
  const context=prepareLocal(source,target,n,opts);
  const {map,adaptation,balance,penalty,keep,shade,cool,avoidCool,sx,sy,sr,sg,sb,tr,tg,tb}=context;
  const {active,field,mobility}=map;
  const count=active.length,size=n*n;
  const owner=new Uint32Array(size),dest=new Uint32Array(size),score=new Float64Array(size);
  for(let i=0;i<size;i++)owner[i]=dest[i]=i;

  // W‖c-t‖² + K‖c-o‖² = (W+K)‖c-(Wt+Ko)/(W+K)‖² + 常数。
  // 同一落点的常数与来源无关，交换前后相消。预先合并两个色差项，保留 W 供权重图使用。
  const ref=new Float64Array(size*4);
  for(let i=0;i<size;i++){
    const p=4*i,w=field[i],k=keep[i],sum=w+k;
    if(sum>0){
      ref[p]=(w*tr[i]+k*(sr[i]+shade[i]))/sum;
      ref[p+1]=(w*tg[i]+k*(sg[i]+shade[i]))/sum;
      ref[p+2]=(w*tb[i]+k*(sb[i]+shade[i]))/sum;
      ref[p+3]=sum;
    }
  }

  // 正式代价：距离惩罚仅由落点 penalty[j] 决定。远处暗色可低代价进入五官/双手，
  // 但从五官/双手移出的像素必须按正常落点代价局部接力，杜绝远距飞点落入海面/路面/身体。
  function cost(s,j){
    const dx=sx[s]-sx[j],dy=sy[s]-sy[j],d2=dx*dx+dy*dy;
    let c=penalty[j]*d2*d2;
    if(avoidCool)c+=avoidCool[j]*cool[s];
    const p=4*j,dr=sr[s]-ref[p],dg=sg[s]-ref[p+1],db=sb[s]-ref[p+2];
    return c+ref[p+3]*(dr*dr+dg*dg+db*db);
  }
  // 预热阶段短暂允许双向最小惩罚，帮助两两对调跨越局部极小值将远处暗色送入五官。
  function warmCost(s,j){
    const dx=sx[s]-sx[j],dy=sy[s]-sy[j],d2=dx*dx+dy*dy;
    let c=Math.min(penalty[s],penalty[j])*d2*d2;
    if(avoidCool)c+=avoidCool[j]*cool[s];
    const p=4*j,dr=sr[s]-ref[p],dg=sg[s]-ref[p+1],db=sb[s]-ref[p+2];
    return c+ref[p+3]*(dr*dr+dg*dg+db*db);
  }

  const plan={destination:dest,active,shape:map.shape,field,mobility,adaptation,balance,iterations:0,earlyStopped:false};
  if(count<2||source.every((v,i)=>v===target[i])){onProgress?.(1);return plan;}
  if(opts.quality==='optimal'){
    optimalAssignment(active,cost,dest,onProgress);
    return plan;
  }

  // 参照 Obamify 的几何半径衰减多代随机对调（fast 300 / standard 1,200 / fine 3,840 次尝试每像素）
  const q=opts.quality||'standard';
  const gens=q==='fine'?240:q==='fast'?50:120;
  const warmGens=Math.max(8,Math.round(gens*.22));
  const swapsPerPx=q==='fine'?16:q==='fast'?6:10;
  const fullActive=count===size;
  const attempts=count*swapsPerPx;
  for(let h=0;h<count;h++){const i=active[h];score[i]=warmCost(i,i);}
  // 预热从 n*0.75 起步，确保位于画面下半部的深色海水/峡谷阴影也能到达眼部。
  let maxDist=n*.75;
  let decay=Math.pow(.45/.75,1/Math.max(1,warmGens));
  let rng=0x12345678;
  const reportEvery=Math.max(1,Math.floor(gens/16));
  // 深度档在进入正式代价后每 12 轮检查一次实际降幅，连续两个窗口收益很低时进入小半径收尾。
  const adaptiveStop=q==='fine'&&opts.earlyStop!==false;
  let initial=0,previous=0,quiet=0,finishAt=gens;

  function attemptSwaps(rad,seed,fn){
    const span=rad*2+1;
    for(let t=0;t<attempts;t++){
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      // 取 32 位随机数的高位映射到区间，避开逐次取余。
      const row=((seed>>>0)*count/4294967296)|0;
      const a=fullActive?row:active[row];
      if(score[a]<1e-12)continue;
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      const bx=sx[a]+(((seed>>>0)*span/4294967296)|0)-rad;
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      const by=sy[a]+(((seed>>>0)*span/4294967296)|0)-rad;
      if(bx<0||bx>=n||by<0||by>=n)continue;
      const b=by*n+bx;
      if(a===b||(!fullActive&&!mobility[b]))continue;

      const u=owner[a],v=owner[b],cur=score[a]+score[b];
      const ca=fn(v,a);
      if(ca>=cur)continue;
      const cb=fn(u,b);
      if(ca+cb+1e-12<cur){owner[a]=v;owner[b]=u;score[a]=ca;score[b]=cb;}
    }
    return seed;
  }

  for(let g=0;g<finishAt;g++){
    const warm=g<warmGens;
    if(g===warmGens){
      initial=0;
      for(let h=0;h<count;h++){const i=active[h];score[i]=cost(owner[i],i);initial+=score[i];}
      previous=initial;quiet=0;
      maxDist=n*.45;
      decay=Math.pow(1.0/Math.max(1,maxDist),1/Math.max(1,gens-warmGens-1));
    }
    const tailRadius=plan.earlyStopped?1<<Math.floor((finishAt-g-1)/3):n;
    const rad=Math.min(tailRadius,Math.max(1,Math.round(maxDist)));
    rng=attemptSwaps(rad,rng,warm?warmCost:cost);
    maxDist*=decay;
    plan.iterations=g+1;
    if(adaptiveStop&&!warm&&!plan.earlyStopped&&(g+1-warmGens)%12===0&&g+10<gens){
      let current=0;
      for(const i of active)current+=score[i];
      const threshold=Math.max(1e-12*count,(initial-current)*.0025);
      quiet=previous-current<=threshold?quiet+1:0;
      previous=current;
      if(quiet>=2&&g+1>=84){
        plan.earlyStopped=true;
        finishAt=g+10;
      }
    }
    if(onProgress&&(g%reportEvery===0||g===finishAt-1))onProgress(.95*(g+1)/finishAt);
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

  if(context.adaptive&&context.hasKeep)repairSpots(source,n,owner,context);
  for(let i=0;i<size;i++)dest[owner[i]]=i;
  onProgress?.(1);
  return plan;
}

// 背景分离后可用的深色格变少。用人物内部的相对亮度补充 RGB 代价，
// 让眼睛、手部等深色落到相应的暗部，避免就近堆在脸颊和下巴。
function subjectRanks(pixels,mask){
  const ranks=new Float32Array(mask.length),bins=new Float64Array(256);
  let count=0;
  for(let i=0;i<mask.length;i++)if(mask[i]){
    const j=4*i,v=Math.round(.22*pixels[j]+.63*pixels[j+1]+.15*pixels[j+2]);
    ranks[i]=v;bins[v]++;count++;
  }
  let total=0;
  for(let k=0;k<bins.length;k++){
    const qty=bins[k];
    bins[k]=(total+.5*qty)*255/count;total+=qty;
  }
  for(let i=0;i<mask.length;i++)if(mask[i])ranks[i]=bins[ranks[i]];
  return ranks;
}

// 主体重排独立计价，不使用局部浮现的原图锚定或轮廓引导。
// 对应 Obamify 的 heuristic 和 process_genetic。权重图由本项目的目标图生成。
function planObamify(source,target,n,opts={},onProgress=null){
  if(opts.quality==='optimal'&&n>24)throw new RangeError('全局最优仅支持边长不超过 24 的网格');
  const size=n*n,cap=x=>Math.min(1,Math.max(0,x)),isUpper=opts.nailong!==false;
  const identical=source.every((v,i)=>v===target[i]);
  const subject=identical?null:subjectPlan(source,target,n,opts);
  if(subject)target=subject.guide;
  const map=localMap(target,n,{detail:100,nailong:isUpper,shape:opts.shape,regions:{rim:100},projection:subject?.projection});
  const weights=new Uint8Array(size),field=map.field;
  const scale=map.shape!=='auto'?1:isUpper?3.6:3.2;
  const sx=new Int16Array(size),sy=new Int16Array(size);
  const feather=Math.max(2,n*.016),bg=cap(opts.bgWeight??0);
  for(let i=0;i<size;i++){
    sx[i]=i%n;sy[i]=(i/n)|0;
    // 通用目标采用均匀权重。内置目标去掉白底，羽化边缘并保留眼嘴、手部的相对优先级。
    let w=1;
    if(map.shape==='auto'){
      const t=cap(map.inDist[i]/feather),lt=map.light[i];
      // 已分离的轮廓内没有背景格可供过渡，避免暗色像素集中到低权重的轮廓上。
      const fg=subject?1:Math.max(t*t*(3-2*t),map.raw[i]*cap((.68-lt)*4));
      const detail=isUpper?2.6*map.face[i]+1.4*map.hands[i]:2.2*cap((.55-lt)*2.5);
      w=bg+(1-bg)*fg*cap((1+detail)/scale);
    }
    weights[i]=subject&&!subject.targetMask[i]?0:Math.round(w*255);
    field[i]=weights[i]/255;
  }

  // 保留本项目的连续强度。用相对位移计价，分辨率翻倍时相同画幅位移的代价不变。
  const proximity=Math.max(0,Math.min(50,opts.proximity??4));
  const strength=Math.pow(1.095,proximity)*Math.min(1,proximity/2);
  // 颜色权重归一化到 0..255 后，距离项也要按相同比例缩放。
  const spatial=strength*(128/n)**2/Math.sqrt(scale)*(subject ? .32 : 1);
  const sourceRank=subject&&subjectRanks(source,subject.sourceMask);
  const targetRank=subject&&subjectRanks(target,subject.targetMask);
  function cost(s,j){
    const dx=sx[s]-sx[j],dy=sy[s]-sy[j],d=(dx*dx+dy*dy)*spatial;
    if(!weights[j])return d*d;
    const p=4*s,k=4*j;
    const dr=source[p]-target[k],dg=source[p+1]-target[k+1],db=source[p+2]-target[k+2];
    const tone=subject?2.5*(sourceRank[s]-targetRank[j])**2:0;
    return d*d+weights[j]*(dr*dr+dg*dg+db*db+tone);
  }
  const dest=subject?.destination??map.active.slice(),owner=new Uint32Array(size),score=new Float64Array(size);
  const plan={destination:dest,active:map.active,...subject,shape:map.shape,field,mobility:map.mobility,iterations:0,earlyStopped:false};
  if(size<2||identical){onProgress?.(1);return plan;}
  const seats=subject?plan.active.filter(i=>subject.targetMask[i]):plan.active;
  if(opts.quality==='optimal'){
    const from=subject?plan.active.filter(i=>subject.sourceMask[i]):plan.active;
    optimalAssignment(from,cost,dest,onProgress,seats);
    return plan;
  }
  for(let i=0;i<size;i++)owner[dest[i]]=i;
  for(const j of seats)score[j]=cost(owner[j],j);

  // 按原版整数半径序列由全图缩到 2 格。各档限制每像素的总尝试次数，
  // 低预算等距抽取这些半径，最后预留几轮检查是否还有能降低总代价的交换。
  const q=opts.quality||'standard';
  const budget=q==='fine'?4160:q==='fast'?560:1800;
  const radii=[];
  for(let r=n;r>2;r=Math.floor(r*.99))radii.push(r);
  const tail=q==='fine'?4:q==='fast'?1:2;
  const searchBudget=budget-128*tail;
  const rounds=Math.min(radii.length,Math.floor(searchBudget/8)),gens=rounds+tail;
  const perRound=Math.min(128,Math.floor(searchBudget/Math.max(1,rounds)));
  const reportEvery=Math.max(1,Math.floor(gens/16));
  let rng=12345;
  for(let g=0;g<gens;g++){
    const rad=g<rounds?radii[Math.floor(g*radii.length/rounds)]:2,span=rad*2+1;
    const attempts=seats.length*(g<rounds?perRound:128);
    let swaps=0;
    for(let t=0;t<attempts;t++){
      rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;
      const a=seats[((rng>>>0)*seats.length/4294967296)|0];
      rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;
      const bx=Math.min(n-1,Math.max(0,sx[a]+(((rng>>>0)*span/4294967296)|0)-rad));
      rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;
      const by=Math.min(n-1,Math.max(0,sy[a]+(((rng>>>0)*span/4294967296)|0)-rad));
      const b=by*n+bx;
      if(a===b||(subject&&!subject.targetMask[b]))continue;
      const u=owner[a],v=owner[b],cur=score[a]+score[b];
      const ca=cost(v,a);
      if(ca>=cur)continue;
      const cb=cost(u,b);
      if(ca+cb<cur){owner[a]=v;owner[b]=u;score[a]=ca;score[b]=cb;swaps++;}
    }
    plan.iterations=g+1;
    if(onProgress&&g%reportEvery===0)onProgress(.99*(g+1)/gens);
    if(q==='fine'&&rad<4&&swaps<10&&opts.earlyStop!==false){
      plan.earlyStopped=g+1<gens;
      break;
    }
  }
  for(let i=0;i<size;i++)dest[owner[i]]=i;
  onProgress?.(1);
  return plan;
}

function createPixelShift(source, target, n, locality = 28) {
  const count = n * n;
  if (!Number.isInteger(n) || n < 2 || source?.BYTES_PER_ELEMENT!==1 || target?.BYTES_PER_ELEMENT!==1 || source.length !== count * 4 || target.length !== count * 4)
    throw new Error('两张图的采样尺寸必须一致');
  const options=typeof locality==='object' && locality?locality:{};
  const local=options.mode==='local';
  const obamify=options.mode==='obamify';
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
  function attributes(rgba, sharpen, mask) {
    const light=vec(), redBlue=vec(), green=vec(), x=vec(), y=vec(), orig=vec();
    const bins=new Uint32Array(1024);
    // 白底目标的 JPEG 色差和脚下浅影容易在亮度排序时变成方框。只合并匹配特征，保留采样颜色。
    const white=i=>Math.min(rgba[4*i],rgba[4*i+1],rgba[4*i+2])>=237;
    let whiteEdge=0;
    if(sharpen)for(let i=0;i<n;i++)whiteEdge+=white(i)+white(i*n)+white(i*n+n-1);
    const whiteMatte=!mask&&whiteEdge>=n*3*.85;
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
    let samples=0;
    for(let i=0;i<count;i++){
      if(mask&&!mask[i])continue;
      let v=orig[i];
      if(sharpen && i%n>=d && i%n<n-d && i>=n*d && i<count-n*d){
        const av=mask?((mask[i-d]?orig[i-d]:v)+(mask[i+d]?orig[i+d]:v)+
          (mask[i-d*n]?orig[i-d*n]:v)+(mask[i+d*n]?orig[i+d*n]:v))*.25:
          (orig[i-d]+orig[i+d]+orig[i-d*n]+orig[i+d*n])*0.25;
        v=Math.min(1,Math.max(0,v+(v-av)*0.21));
      }
      light[i]=v;
      bins[Math.round(v*1023)]++;samples++;
    }
    const rnk=new Float32Array(1024);
    let acc=0;
    for(let i=0;i<1024;i++){rnk[i]=(acc+0.5*bins[i])/samples;acc+=bins[i];}
    for(let i=0;i<count;i++){
      const l=light[i], b=Math.round(l*1023);
      const rank=0.5*(rnk[Math.max(0,b-25)]+rnk[Math.min(1023,b+25)]);
      light[i]=l*0.86+rank*0.28;
    }
    return [light,redBlue,green,x,y];
  }
  function match(subject) {
    const fromMask=subject?.sourceMask,toMask=subject?.targetMask;
    const A=attributes(source,false,fromMask),B=attributes(subject?.guide??target,true,toMask);
    const from=subject?subject.active.filter(i=>fromMask[i]):range();
    const to=subject?subject.active.filter(i=>toMask[i]):range();
    const m=from.length,dest=subject?.destination??new Uint32Array(count),owner=new Uint32Array(count);
    if(options.quality==='optimal'){
      const cost=(s,j)=>{
        let c=0;
        for(let d=0;d<A.length;d++)c+=(A[d][s]-B[d][j])**2;
        return c;
      };
      return optimalAssignment(from,cost,dest,null,to);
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
      if(m>from.length*0.04)dim=0;
      const mid=(lo+hi)>>>1;
      split(from,A[dim],lo,hi,mid);split(to,B[dim],lo,hi,mid);
      pair(lo,mid);pair(mid,hi);
    }
    pair(0,m);
    const [a0,a1,a2,ax,ay]=A,[b0,b1,b2,bx,by]=B;
    function relax(u,v){
      if(fromMask&&(!fromMask[u]||!fromMask[v]))return;
      const p=dest[u],q=dest[v];
      const diff=(a0[u]-a0[v])*(b0[p]-b0[q])+(a1[u]-a1[v])*(b1[p]-b1[q])
         +(a2[u]-a2[v])*(b2[p]-b2[q])+(ax[u]-ax[v])*(bx[p]-bx[q])+(ay[u]-ay[v])*(by[p]-by[q]);
      if(diff < -1e-12){ dest[u]=q;dest[v]=p;owner[p]=v;owner[q]=u; }
    }
    const passes=options.quality==='fine'?30:options.quality==='fast'?10:18;
    for(let pass=0;pass<passes;pass++){
      const k=pass<12?pass:3+((pass-12)%9);
      const radius=Math.max(1,Math.round(n*0.48*Math.pow(0.60,k)));
      for(let i=0;i<m;i++) {
        const index=(rand()*m)|0,j=subject?from[index]:index;
        const r=((rand()*(2*radius+1))|0)-radius;
        const s=((rand()*(2*radius+1))|0)-radius;
        const nb=j+s*n+r;
        if(j%n+r>=0 && j%n+r<n && nb>=0 && nb<count) {
          relax(j,nb);
          if(!toMask||toMask[j]&&toMask[nb])relax(owner[j],owner[nb]);
        }
        if(k<6)relax(subject?from[i]:i,j);
        if(k%2===0){
          const near=(i+1+((rand()*Math.min(m-1,1024>>k))|0))%m;
          relax(from[i],from[near]);relax(owner[to[i]],owner[to[near]]);
        }
      }
    }
    for(let k=0;k<(options.quality==='fine'?5:2);k++){
      for(let j=1;j<count;j++){
        if(j%n){if(!toMask||toMask[j-1]&&toMask[j])relax(owner[j-1],owner[j]);relax(j-1,j);}
        if(j>=n){if(!toMask||toMask[j-n]&&toMask[j])relax(owner[j-n],owner[j]);relax(j-n,j);}
      }
    }
    return dest;
  }
  const color = new Uint32Array(new Uint8Array(source).buffer);
  const identical=source.every((v,i)=>v===target[i]);
  const plan=local?(options.prepared||planLocal(source,target,n,options)):obamify?(options.prepared||planObamify(source,target,n,options)):
    identical?null:subjectPlan(source,target,n,options);
  const moving=local?plan.active:null;
  if(identical || (moving && moving.length<2)) {
    const same = new Uint8ClampedArray(color.buffer);
    return {destination:range(),plan,identical,frame:()=>same};
  }
  const destination=(local||obamify)?plan.destination:match(plan);
  const backdrop=plan?.sourceMask?backgroundPainter(plan,n):null;
  const startX=vec(),startY=vec(),vx=vec(),vy=vec(),ampX=vec(),ampY=vec(),noiseX=vec(),noiseY=vec();
  const swirlX=vec(),swirlY=vec(),grainX=vec(),grainY=vec();
  const X=vec(),Y=vec(), ids=range(), result=new Uint32Array(count);
  const ink=backdrop?range():color;
  function raster(a,b,x,y,w,h) {
    if(w===1 && h===1){result[y*n+x]=ink[ids[a]];return;}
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
    if(plan?.sourceMask?plan.sourceMask[i]:Math.min(source[i*4],source[i*4+1],source[i*4+2]) < 242) {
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
  function indexSeats(){
    for(let y=0;y<n;y++){
      let total=0;
      for(let x=0;x<n;x++){
        total+=seat[y*n+x];maskTotal[(y+1)*stripe+x+1]=maskTotal[y*stripe+x+1]+total;
      }
    }
  }
  if(local){
    for(const i of moving)seat[i]=1;
    indexSeats();
  }
  // 背景的取色与运动分开。按空间位置为背景寻找近邻落点，仅用于轨迹计算，
  // 避免补位用的深浅排序把背景粒子横向甩过人物。所有运动仍使用原来的全画布。
  const motion=backdrop?destination.slice():destination;
  if(backdrop){
    seat.set(plan.targetMask);indexSeats();
    let total=0;
    for(let i=0;i<count;i++){
      X[i]=i%n;Y[i]=(i/n)|0;
      if(!marks[i])order[total++]=i;
    }
    paintGroup(0,total,0,0,n,n,false);
    for(let i=0;i<count;i++)if(!seat[i])motion[result[i]]=i;
  }
  for(let i=0;i<count;i++){
    const p=motion[i], x=i%n, y=(i/n)|0;
    startX[i]=x;startY[i]=y;vx[i]=p%n-x;vy[i]=((p/n)|0)-y;
    const dist=Math.hypot(vx[i],vy[i]);
    const a=(x+vx[i]*0.5)/n,b=(y+vy[i]*0.5)/n;
    const m=Math.min(n*0.13,dist*0.42+n*0.01);
    ampX[i]=-vy[i]*0.20+m*(0.47*Math.sin(8*b+2*a)+0.2*Math.cos(14*a-4*b));
    ampY[i]=vx[i]*0.20+m*(0.47*Math.sin(8*a-1.6*b)+0.2*Math.cos(14*b+4*a));
    const gate=1-Math.exp(-dist/1.8);
    const span=local?Math.min(n*.16,n*.027+dist*1.42)*plan.mobility[i]*gate:n*.28;
    noiseX[i]=(rand()+rand()-1)*span;noiseY[i]=(rand()+rand()-1)*span;
    // 粒子轨迹的旋转和随机扰动。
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
    indexSeats();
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
        const p=k?motion[i]:i;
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
  function frame(progress,style='particles') {
    if(style==='emerge')style='particles';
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
      const num=moving?moving.length:count;
      if(style==='particles'){
        if(!particleAt)particleAt=particleTrack();
        particleAt(q);
        if(moving)ids.set(moving);
        else for(let i=0;i<count;i++)ids[i]=i;
      }else for(let k=0;k<num;k++){
        const i=moving?moving[k]:k;
        ids[k]=i;
        if(style==='flow'){
          X[i]=startX[i]+(1-smoothMix)*t*srcVX[i]+smoothMix*(vx[i]-(1-t)*tgtVX[i])+ampX[i]*wave*0.52;
          Y[i]=startY[i]+(1-smoothMix)*t*srcVY[i]+smoothMix*(vy[i]-(1-t)*tgtVY[i])+ampY[i]*wave*0.52;
        } else {
          X[i]=startX[i]+vx[i]*t+ampX[i]*wave+noiseX[i]*scatter;
          Y[i]=startY[i]+vy[i]*t+ampY[i]*wave+noiseY[i]*scatter;
        }
      }
      if(moving){
        result.set(color);
        paintGroup(0,moving.length,0,0,n,n,true);
      }else if((matte||backdrop) && style==='flow') liquid(arc); else raster(0,count,0,0,n,n);
      if(backdrop){
        for(let i=0;i<count;i++){
          const id=result[i];
          seat[i]=marks[id];
          if(seat[i])result[i]=color[id];
        }
        backdrop(seat,t,null,result,color);
      }
    }
    return new Uint8ClampedArray(result.buffer);
  }
  return {destination,frame,plan};
}
createPixelShift.presets={
  vivid:{proximity:5,detail:100,preserve:20},
  natural:{proximity:11,detail:96,preserve:42},
  faint:{proximity:22,detail:90,preserve:62},
  scenic:{proximity:3,detail:100,preserve:64}
};
createPixelShift.obamifyPresets={
  strong:{proximity:0},
  standard:{proximity:4},
  preserve:{proximity:14}
};
createPixelShift.regionDefaults=REGION_DEFAULTS;
createPixelShift.makeMap=localMap;
createPixelShift.inspectWeights=inspectWeights;
createPixelShift.fullBodyGuide=fullBodyGuide;
createPixelShift.detectSubject=detectSubject;
createPixelShift.planLocal=planLocal;
createPixelShift.planObamify=planObamify;
createPixelShift.NAILONG_LANDMARKS=NAILONG_LANDMARKS;
if (typeof module!=='undefined' && module.exports) module.exports=createPixelShift;
