'use strict';
const $=id=>document.getElementById(id);
const ico=name=>'<svg aria-hidden="true"><use href="#i-'+name+'"/></svg>';
const clamp=(v,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v));
const oncePaint=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const state={mode:'local',quality:'standard',n:256,style:'emerge',seconds:4,pos:0,dir:1,playing:false,loop:false,ready:false,dirty:false,busy:false,engine:null};
const ctx=$('screen').getContext('2d',{alpha:false});
let assets,catalog=[],files=[],editor=null;
let waitId=0,playId=0,loadId=0,toastTimeout=0,isComparing=false,writing=false,abort=false;
let timeMark=0,holdUntil=0,fitSource=null;
function toast(msg){
  clearTimeout(toastTimeout);$('toast').textContent=msg;$('toast').hidden=false;
  toastTimeout=setTimeout(()=>$('toast').hidden=true,3200);
}
function progressFill(input){
  const v=(Number(input.value)-Number(input.min))/(Number(input.max)-Number(input.min));
  input.style.setProperty('--pct',(v*100)+'%');
}
function activate(id,key,value){
  for(const btn of $(id).querySelectorAll('button'))btn.setAttribute('aria-pressed',btn.dataset[key]===String(value));
}
function setBusy(on,label='正在深度收敛…'){
  state.busy=on;
  $('loading').hidden=!on;
  if(on)$('loadText').textContent=label;
  $('runBtn').disabled=on;
  for(const id of ['play','timeline','rewind','end','beforeBtn','compare','traceBtn','exportBtn'])$(id).disabled=on||!state.ready;
  refreshRunBtn();
}
function refreshRunBtn(){
  const btn=$('runBtn');
  if(state.busy){btn.innerHTML=ico('play')+'重排中…';btn.classList.remove('needs-run');}
  else if(state.dirty||!state.ready){btn.innerHTML=ico('play')+'开始重排';btn.classList.add('needs-run');}
  else{btn.innerHTML=ico('play')+'重新重排';btn.classList.remove('needs-run');}
}
function prep(img,name,zoom=1,y=0,cell=-1){
  let sx=0,sy=0,w=img.naturalWidth,h=img.naturalHeight;
  if(cell>=0){
    const hw=Math.floor(w/2),hh=Math.floor(h/2),pad=2;
    w=hw-pad*2;h=hh-pad*2;sx=(cell%2)*hw+pad;sy=(cell>>1)*hh+pad;
  }
  return {img,name,sx,sy,w,h,zoom,x:0,y};
}
// 所有原图与奶龙目标均以正方形居中裁剪（cover）采样，避免长方形图片产生白边。
function drawPhoto(canvas,photo,size){
  if(canvas.width!==size||canvas.height!==size)canvas.width=canvas.height=size;
  const c=canvas.getContext('2d',{willReadFrequently:true});
  c.fillStyle='#fefefe';c.fillRect(0,0,size,size);
  c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
  const {img,w,h,sx,sy,zoom,x,y}=photo, unit=size*zoom/Math.min(w,h);
  c.drawImage(img,sx,sy,w,h,(.5+x)*size-w*unit/2,(.5+y)*size-h*unit/2,w*unit,h*unit);
  return c;
}
function sample(photo,size){
  const c=drawPhoto(document.createElement('canvas'),photo,size);
  return c.getImageData(0,0,size,size).data;
}
function occupancy(photo){
  const n=144,raw=sample(photo,n);let ink=0;
  for(let i=0;i<raw.length;i+=4){
    const v=Math.min(raw[i],raw[i+1],raw[i+2]);
    ink+=clamp((247-v)/42);
  }
  return ink/(n*n);
}
// 留白只在完全重排采样前按主体占比自动匹配（过大时缩小补白，白底过多时适度放大裁去多余白边），重排内核依然严格逐像素守恒。
function autoFit(a,b){
  if(!$('smart').checked)return a;
  const dest=occupancy(b);
  if(dest>.9||dest<.012)return a;
  let cur={...a};
  for(let step=0;step<3;step++){
    const src=occupancy(cur);
    if(src<.01||(src<=dest*1.02&&src>=dest*.97))break;
    const k=clamp(Math.sqrt(dest/src),.105,1.65);
    const nextZoom=clamp(cur.zoom*k,.105,2.2);
    const ratio=nextZoom/cur.zoom;
    cur={...cur,zoom:nextZoom,x:cur.x*ratio,y:cur.y*ratio};
    if(Math.abs(ratio-1)<.01)break;
  }
  return cur;
}
function refreshPhase(){
  const mode=isComparing?comparisonType:state.busy?'loading':state.dirty?'pending':!state.ready?'loading':state.playing?'playing':state.pos===0?'origin':state.pos===1?'result':'paused';
  $('stage').dataset.mode=mode;
  const caption={before:'原图',compare:'奶龙目标',loading:'收敛中',pending:'待重排',playing:'浮现中',origin:'原图',result:'重排结果',paused:'已暂停'}[mode];
  if($('phase').textContent!==caption)$('phase').textContent=caption;
}
function paintAt(value){
  if(!state.ready)return;
  const p=state.pos=clamp(value),n=state.n;
  const pixels=state.engine.frame(p,state.style);
  ctx.putImageData(new ImageData(pixels,n,n),0,0);
  $('elapsed').textContent=(p*state.seconds).toFixed(1)+' / '+state.seconds.toFixed(1)+' s';
  $('timeline').value=Math.round(1000*p);
  progressFill($('timeline'));refreshPhase();
}
function paintLiveOwner(a,owner,n){
  const src=new Uint32Array(a.buffer,a.byteOffset,n*n),out=new Uint32Array(n*n);
  for(let j=0;j<n*n;j++)out[j]=src[owner[j]];
  ctx.putImageData(new ImageData(new Uint8ClampedArray(out.buffer),n,n),0,0);
}
function playIcon(){
  $('play').innerHTML=ico(state.playing?'pause':'play');
  $('play').setAttribute('aria-label',state.playing?'暂停重排':'播放重排');
  refreshPhase();
}
function stop(){
  clearTimeout(waitId);cancelAnimationFrame(playId);
  state.playing=false;holdUntil=0;playIcon();
}
function tick(now){
  if(!state.playing)return;
  const dt=Math.min(95,Math.max(0,now-timeMark));timeMark=now;
  if(now>=holdUntil){
    const p=state.pos+state.dir*dt/(1000*state.seconds);
    paintAt(p);
    if((state.dir===1 && p>=1)||(state.dir===-1 && p<=0)){
      if(!state.loop){state.dir=1;stop();return;}
      state.dir*=-1;holdUntil=now+900;
    }
  }
  playId=requestAnimationFrame(tick);
}
function play(){
  if(!state.ready||writing)return;
  if(state.playing){stop();return;}
  clearTimeout(waitId);
  if(state.pos>=1){state.dir=1;paintAt(0);}
  if(state.pos<=0)state.dir=1;
  state.playing=true;timeMark=performance.now();holdUntil=timeMark+(state.pos===0?280:0);playIcon();
  playId=requestAnimationFrame(tick);
}
function seek(p){if(!state.ready)return;stop();state.dir=1;paintAt(p);}
function replay(force=false){
  if(!state.ready)return;
  const skip=reduced.matches&&!force;
  seek(skip?1:0);
  if(!skip)play();
}
function comparing(value,type='compare'){
  isComparing=!!(value&&state.ready);
  comparisonType=isComparing?type:'';
  if(isComparing){
    const raw=type==='before'?state.start:state.target;
    $('compareView').getContext('2d').putImageData(new ImageData(raw,state.n,state.n),0,0);
  }
  $('compareView').hidden=!isComparing;
  $('compare').classList.toggle('isdown',comparisonType==='compare');
  $('beforeBtn').classList.toggle('isdown',comparisonType==='before');
  refreshPhase();
}
function refreshSettings(){
  showSettings();
  activate('res','res',state.n);activate('style','style',state.style);
  $('quantity').textContent=(state.n*state.n).toLocaleString('en-US')+' 个像素';
  $('duration').value=state.seconds;progressFill($('duration'));$('seconds').textContent=state.seconds.toFixed(1)+' 秒';
  $('repeat').setAttribute('aria-pressed',String(state.loop));
}
function markDirty(showSource=false){
  clearTimeout(slideTimer);slideTimer=0;stopPlanner();loadId++;
  stop();comparing(false);
  state.dirty=true;state.ready=false;state.engine=null;state.pos=0;state.dir=1;
  fitSource=state.mode==='full'?autoFit(...files):files[0];
  drawPhoto($('aImg'),fitSource,240);
  $('sourceName').textContent=files[0].name;
  if(showSource){
    const n=state.n,a=sample(fitSource,n);
    $('screen').width=$('screen').height=$('compareView').width=$('compareView').height=n;
    ctx.putImageData(new ImageData(a,n,n),0,0);
    state.start=a;
  }
  $('elapsed').textContent='0.0 / '+state.seconds.toFixed(1)+' s';
  $('timeline').value=0;progressFill($('timeline'));
  setBusy(false);refreshSettings();refreshPhase();
}
async function recalculate(animate=true,forcePlay=false){
  clearTimeout(slideTimer);slideTimer=0;stopPlanner();
  const version=++loadId;
  stop();comparing(false);state.ready=false;state.dirty=false;state.dir=1;
  const qLabel={fast:'快速预览…',standard:'正在收敛… 0%',fine:'正在深度收敛… 0%'}[state.quality]||'正在收敛…';
  setBusy(true,state.mode==='local'?qLabel:'正在全图重排…');
  refreshSettings();refreshPhase();
  try{
    const n=state.n;
    fitSource=state.mode==='full'?autoFit(...files):files[0];
    drawPhoto($('aImg'),fitSource,240);
    $('sourceName').textContent=files[0].name;
    const a=sample(fitSource,n),b=sample(files[1],n);
    $('screen').width=$('screen').height=$('compareView').width=$('compareView').height=n;
    ctx.putImageData(new ImageData(a,n,n),0,0);
    $('compareView').getContext('2d').putImageData(new ImageData(b,n,n),0,0);
    await oncePaint();
    if(version!==loadId)return;
    state.start=a;state.target=b;
    if(state.mode==='local'){
      const opts=localSettings();
      const prepared=await assignLocally(a,b,n,opts,(pct,owner)=>{
        if(version!==loadId)return;
        const pText=Math.round(pct*100)+'%';
        $('loadText').textContent=(state.quality==='fine'?'正在深度收敛… ':'正在收敛… ')+pText;
        if(owner)paintLiveOwner(a,owner,n);
      });
      if(version!==loadId||!prepared)return;
      state.engine=createPixelShift(a,b,n,{...opts,prepared});
    }else state.engine=createPixelShift(a,b,n,{mode:'full',quality:state.quality});
    state.ready=true;state.dirty=false;setBusy(false);
    if(animate&&!document.querySelector('dialog[open]'))replay(forcePlay);
    else paintAt(1);
  }catch(err){if(version!==loadId)return;console.error(err);state.dirty=true;setBusy(false);refreshPhase();toast('这张图片暂时无法处理，请换一张图片或降低网格尺寸。');}
}
function decode(src){
  return new Promise((ok,fail)=>{const img=new Image();img.onload=()=>ok(img);img.onerror=fail;img.src=src;});
}
let incoming=0;
async function importFile(file){
  if(!file||writing)return;
  if(!/^(image\/(png|jpeg|gif|webp|avif|bmp|heic|heif)|)$/i.test(file.type)){toast('请选择 JPG、PNG、WebP 等图片文件');return;}
  const ticket=++incoming;const url=URL.createObjectURL(file);
  try{
    const img=await decode(url);
    if(ticket!==incoming)return;
    if(!img.naturalWidth||!img.naturalHeight)throw new Error('图片尺寸无效');
    files[0]=prep(img,file.name,1,0);
    markDirty(true);
    toast('已载入原图，调整设置后点「开始重排」');
  }catch{toast('无法打开这张图片，请试试 JPG 或 PNG。');}finally{URL.revokeObjectURL(url);}
}
function openPanel(id){stop();comparing(false);$(id).showModal();}
function refreshLibrary(){
  [...$('libraryGrid').children].forEach((b,i)=>b.classList.toggle('selected',files[0].img===catalog[i].img && files[0].sx===catalog[i].sx && files[0].sy===catalog[i].sy));
}
function buildLibrary(){
  for(const item of catalog){
    const b=document.createElement('button'),c=document.createElement('canvas');
    drawPhoto(c,item,240);b.append(c,document.createTextNode(item.name));
    b.onclick=()=>{
      files[0]={...item};$('libDialog').close();markDirty(true);
    };
    $('libraryGrid').append(b);
  }
}
function updateCrop(){
  const f=editor.current;
  f.x=clamp(f.x,-.48,.48);f.y=clamp(f.y,-.48,.48);
  drawPhoto($('editCanvas'),f,620);
  for(const [id,k] of [['xOffset','x'],['yOffset','y']]){
    $(id).value=f[k];progressFill($(id));$(k+'Text').textContent=Math.round(100*f[k])+'%';
  }
  $('zoom').value=f.zoom;progressFill($('zoom'));$('scaleText').textContent=Math.round(f.zoom*100)+'%';
}
function openCrop(){
  if(!files[0])return;
  editor={current:{...fitSource},drag:null};
  const f=editor.current;
  const minFit=Math.min(f.w,f.h)/Math.max(f.w,f.h);
  $('zoom').min=Math.min(.35,+(minFit*.8).toFixed(3));
  $('zoom').max=Math.min(12,Math.max(4,Math.ceil(Math.max(f.w,f.h)/Math.min(f.w,f.h))*1.5));
  updateCrop();openPanel('editDialog');
}
function hookInputs(){
  const slot=document.querySelector('.slot[data-side="0"]');
  const pick=()=>{$('openFile').value='';$('openFile').click();};
  slot.querySelector('.thumb').onclick=pick;
  $('pickBtn').onclick=pick;
  $('cropBtn').onclick=()=>openCrop();
  $('openFile').onchange=e=>importFile(e.target.files[0]);
  function dropTarget(e){return e.target.closest?.('.slot[data-side="0"]')||$('surface');}
  function clearDrag(){document.querySelectorAll('.hovered').forEach(e=>e.classList.remove('hovered'));}
  document.addEventListener('dragover',e=>{
    e.preventDefault();if(document.querySelector('dialog[open]'))return;
    const dest=dropTarget(e);if(!dest.classList.contains('hovered')){clearDrag();dest.classList.add('hovered');}
  });
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget)clearDrag();});
  document.addEventListener('drop',e=>{
    e.preventDefault();clearDrag();if(document.querySelector('dialog[open]'))return;
    const list=e.dataTransfer.files;
    if(list.length)importFile(list[0]);
  });
  document.addEventListener('paste',e=>{
    if(document.querySelector('dialog[open]'))return;
    const img=[...e.clipboardData.files].find(f=>f.type.startsWith('image/'));
    if(img)importFile(img);
  });
  $('smart').onchange=()=>markDirty(true);
  $('smartHelp').onclick=()=>{$('autoDetails').hidden=!$('autoDetails').hidden;$('smartHelp').setAttribute('aria-expanded',String(!$('autoDetails').hidden));};
  $('helpBtn').onclick=()=>openPanel('help');
  $('library').onclick=()=>{refreshLibrary();openPanel('libDialog');};
  $('restore').onclick=()=>setPair(false);
  $('runBtn').onclick=()=>{if(!state.busy)recalculate(true,true);};
  $('reset').onclick=()=>{
    resetWeights();Object.assign(state,{n:256,seconds:4,style:'emerge',quality:'standard',loop:false});$('smart').checked=true;
    markDirty(true);
  };
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if(writing){abort=true;return;}b.closest('dialog').close();});
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{
    if(e.target!==d||writing)return;
    const r=d.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
  }));
  $('getJS').onclick=()=>saveAs(new Blob([assets.kernel],{type:'text/javascript'}),'奶龙算法.js');
  $('getPrompts').onclick=()=>saveAs(new Blob([assets.prompts],{type:'text/plain;charset=utf-8'}),'示例图提示词.txt');
  const c=$('editCanvas');
  c.onpointerdown=e=>{c.setPointerCapture(e.pointerId);editor.drag={x:editor.current.x,y:editor.current.y,x0:e.clientX,y0:e.clientY};};
  c.onpointermove=e=>{
    if(!editor?.drag||!c.hasPointerCapture(e.pointerId))return;
    const {x,y,x0,y0}=editor.drag;
    editor.current.x=x+(e.clientX-x0)/c.clientWidth;editor.current.y=y+(e.clientY-y0)/c.clientHeight;updateCrop();
  };
  c.onlostpointercapture=()=>editor.drag=null;
  $('zoom').oninput=e=>{editor.current.zoom=Number(e.target.value);updateCrop();};
  $('cover').onclick=()=>{Object.assign(editor.current,{x:0,y:0,zoom:1});updateCrop();};
  $('fit').onclick=()=>{const f=editor.current;Object.assign(f,{x:0,y:0,zoom:Math.min(f.w,f.h)/Math.max(f.w,f.h)});updateCrop();};
  $('applyCrop').onclick=()=>{
    files[0]={...editor.current};
    if(state.mode==='full'&&$('smart').checked){$('smart').checked=false;toast('已关闭自动留白，使用你调整的方形构图');}
    $('editDialog').close();markDirty(true);
  };
}
function setBig(on){
  document.body.classList.toggle('big',on);
  $('expand').innerHTML=ico(on?'cross':'expand');
  $('expand').setAttribute('aria-label',on?'退出放大':'放大预览');$('expand').title=on?'退出放大（Esc）':'放大预览（F）';
  document.querySelector('.controls').inert=on;document.querySelector('.top').inert=on;
}
function hookPlayback(){
  $('play').onclick=play;
  $('rewind').onclick=()=>seek(0);$('end').onclick=()=>seek(1);
  $('timeline').oninput=e=>seek(Number(e.target.value)/1000);
  $('duration').oninput=e=>{
    state.seconds=Number(e.target.value);refreshSettings();
    if(state.ready)$('elapsed').textContent=(state.pos*state.seconds).toFixed(1)+' / '+state.seconds.toFixed(1)+' s';
  };
  $('repeat').onclick=()=>{state.loop=!state.loop;refreshSettings();if(state.loop&&!state.playing)play();};
  $('expand').onclick=()=>setBig(!document.body.classList.contains('big'));
  for(const [id,type] of [['compare','compare'],['beforeBtn','before']]){
    const button=$(id);
    button.onpointerdown=e=>{button.setPointerCapture(e.pointerId);comparing(true,type);};
    button.onlostpointercapture=()=>comparing(false);
    button.oncontextmenu=e=>e.preventDefault();
    button.onkeydown=e=>{if([' ','Enter'].includes(e.key)){e.preventDefault();comparing(true,type);}};
    button.onkeyup=()=>comparing(false);
  }
  $('style').querySelectorAll('button').forEach(btn=>btn.onclick=()=>{
    state.style=btn.dataset.style;refreshSettings();if(state.ready&&!state.dirty)replay();
  });
  $('res').querySelectorAll('button').forEach(btn=>btn.onclick=()=>{
    if(state.n===Number(btn.dataset.res))return;
    state.n=Number(btn.dataset.res);markDirty(true);
  });
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'){setBig(false);return;}
    if(e.key.toLowerCase()==='f'&&!e.repeat){setBig(!document.body.classList.contains('big'));return;}
    if(e.key.toLowerCase()==='p'&&!e.repeat&&state.ready&&!state.busy){openTrace();return;}
    if(e.key.toLowerCase()==='t'){comparing(true);return;}
    if(e.key.toLowerCase()==='a'){comparing(true,'before');return;}
    if(e.code==='Space'){
      if(e.target.closest('button,input[type=checkbox]') && e.target.matches(':focus-visible') && e.target.id!=='play')return;
      e.preventDefault();if(!e.repeat)play();return;
    }
    if(e.target.matches('input[type=range]:not(#timeline),select'))return;
    if(['Home','End','ArrowLeft','ArrowRight'].includes(e.key)){
      e.preventDefault();seek(e.key==='Home'?0:e.key==='End'?1:state.pos+(e.key==='ArrowLeft'?-1:1)/(state.seconds*24));
    }
  });
  window.addEventListener('keyup',e=>{if(['a','t'].includes(e.key.toLowerCase()))comparing(false);});
  window.addEventListener('blur',()=>comparing(false));
}
function showExportSpecs(){
  const n=state.n, side=vSide(n),gifN=n*Math.max(1,Math.round(480/n)),back=$('bounce').checked;
  const len=(back?state.seconds*2:state.seconds)+1.5;
  $('videoSpec').textContent=side+' × '+side+' · 24 帧/秒 · '+len+' 秒';
  $('gifSpec').textContent=gifN+' × '+gifN+' · 20 帧/秒 · '+len+' 秒';
  $('pngSpec').textContent=n+' × '+n+' · '+(state.pos*state.seconds).toFixed(1)+' 秒处';
}
function hookExport(){
  const dlg=$('exportDialog'),mp4=document.querySelector('[data-fmt="mp4"]');
  $('exportBtn').onclick=async()=>{
    if(!state.ready)return;
    openPanel('exportDialog');$('bounce').checked=state.loop;
    $('encoding').hidden=true;$('exportChoices').hidden=false;
    mp4.disabled=true;mp4.hidden=false;showExportSpecs();
    const ok=await supportsVideo(state.n);mp4.disabled=false;mp4.hidden=!ok;
    $('videoNote').textContent=ok?'动画会在原图和结果处短暂停留。':'当前浏览器无法编码 MP4，可使用 GIF 或 PNG。';
  };
  dlg.oncancel=e=>{if(writing){e.preventDefault();abort=true;}};
  $('cancelExport').onclick=()=>abort=true;
  $('bounce').onchange=showExportSpecs;
  document.querySelectorAll('[data-fmt]').forEach(b=>b.onclick=()=>exportFile(b.dataset.fmt));
}
async function exportFile(fmt){
  if(!state.ready||writing)return;
  const d=$('exportDialog'),n=state.n,engine=state.engine,style=state.style,back=$('bounce').checked;
  const title='奶龙算法-'+(state.mode==='local'?'局部浮现-'+tuning.proximity:'完全重排')+'-'+n+'-'+({emerge:'浮现',flow:'流动',burst:'聚散',line:'直线'})[style]+(back&&fmt!=='png'?'-往返':'')+'.'+fmt;
  writing=true;abort=false;
  $('exportChoices').hidden=true;$('encoding').hidden=false;
  $('exportPhase').textContent='正在生成 '+fmt.toUpperCase();$('progress').value=0;$('pct').textContent='0%';
  let writer;
  try{
    await waitTick();
    let result;
    if(fmt==='png'){
      result=await new Promise(resolve=>$('screen').toBlob(resolve,'image/png'));
    }else{
      const gif=fmt==='gif',fps=gif?20:24,steps=Math.round(state.seconds*fps);
      writer=gif?makeGif(engine.frame(0),n):makeMovie(n);
      const timeline=[];
      const append=(p,frames)=>{if(gif)timeline.push([p,frames*5]);else for(let i=0;i<frames;i++)timeline.push([p]);};
      append(0,fps/2);
      for(let j=1;j<=steps;j++)append(j/steps,1);
      append(1,fps);
      if(back)for(let j=steps-1;j>=0;j--)append(j/steps,1);
      for(let i=0;i<timeline.length;i++){
        if(abort)return;
        const [p,delay]=timeline[i];
        await writer.add(engine.frame(p,style),delay);
        const percent=Math.round((i+1)*100/timeline.length);
        $('pct').textContent=percent+'%';$('progress').value=percent;
        if(i%2===0)await waitTick();
      }
      if(abort)return;
      result=await writer.finish();
    }
    if(abort)return;
    if(!result||!result.size)throw new Error('空的导出文件');
    saveAs(result,title);d.close();toast(fmt.toUpperCase()+' 已生成');
  }catch(err){
    console.error(err);
    if(fmt==='mp4'){document.querySelector('[data-fmt="mp4"]').hidden=true;$('videoNote').textContent='浏览器编码失败，请改用 GIF 或 PNG。';}
    else {d.close();toast('导出失败，请试试更小的网格。');}
  }finally{
    writer?.dispose?.();writing=false;$('encoding').hidden=true;$('exportChoices').hidden=false;
    if(abort)d.close();
  }
}
let nailongTarget=null;
async function startPage(){
  setBusy(true,'正在加载素材…');
  try{
    assets=JSON.parse($('media').textContent);
    const [src,dst,art]=await Promise.all([assets.banana,assets.nailong,assets.atlas].map(decode));
    nailongTarget=prep(dst,'奶龙 · 上半身',1,0);
    catalog=[...['银杏大道','向日葵田','海滨栈道','雪山草甸'].map((x,i)=>prep(art,x,1,0,i)),prep(src,'香蕉',1,-.023)];
    files=[{...catalog[0]},nailongTarget];
    buildLibrary();hookInputs();hookPlayback();hookExport();hookTrace();bindModes();
    await recalculate(true);
  }catch(err){console.error(err);toast('初始化失败，请在新版浏览器里打开此文件。');}
}

const defaults={proximity:26,preserve:0,detail:85,shape:'auto'};
const strengths={
  vivid:{proximity:10,detail:95,preserve:0},
  natural:{proximity:26,detail:85,preserve:0},
  faint:{proximity:38,detail:75,preserve:0}
};
let tuning={...defaults},strokes=[],weightEdit=null,backgroundJob=null,plannerURL,slideTimer=0;
let comparisonType='';
function localSettings(settings=tuning,marks=strokes){
  return {...settings,mode:'local',nailong:true,strokes:marks.flat(),quality:state.quality};
}
function stopPlanner(){
  if(backgroundJob){const {w,finish}=backgroundJob;backgroundJob=null;w.terminate();finish(null);}
}
function assignLocally(a,b,n,config,onProgress){
  stopPlanner();
  if(!window.Worker)return Promise.resolve(planLocal(a,b,n,config));
  return new Promise((resolve,reject)=>{
    function fallback(){
      if(backgroundJob){backgroundJob.w.terminate();backgroundJob=null;}
      try{resolve(planLocal(a,b,n,config));}catch(e){reject(e);}
    }
    try{
      if(!plannerURL)plannerURL=URL.createObjectURL(new Blob([assets.kernel,
        '\nself.onmessage=function(e){const {a,b,n,config}=e.data;let last=0;const p=planLocal(a,b,n,config,(pct,owner)=>{const now=Date.now();if(now-last>90||pct>=1){last=now;const snap=owner.slice();self.postMessage({type:"progress",pct,owner:snap},[snap.buffer]);}});self.postMessage({type:"done",plan:p},[p.destination.buffer,p.active.buffer,p.field.buffer,p.mobility.buffer]);};'
      ],{type:'text/javascript'}));
      const w=new Worker(plannerURL);
      backgroundJob={w,finish:resolve};
      w.onmessage=e=>{
        if(backgroundJob?.w!==w)return;
        if(e.data.type==='progress'){onProgress?.(e.data.pct,e.data.owner);return;}
        w.terminate();backgroundJob=null;resolve(e.data.plan);
      };
      w.onerror=e=>{e.preventDefault();if(backgroundJob?.w===w)fallback();};
      w.postMessage({a,b,n,config});
    }catch{fallback();}
  });
}
function showSettings(){
  const local=state.mode==='local';
  activate('mode','mode',state.mode);$('localBox').hidden=!local;$('maskBtn').hidden=!local;$('fullBox').hidden=local;
  $('quality').value=state.quality;
  const level=Object.keys(strengths).find(key=>Object.entries(strengths[key]).every(([k,v])=>tuning[k]===v));
  activate('strength','level',level||'custom');
  $('proximity').value=tuning.proximity;$('proxNumber').textContent=tuning.proximity;
  progressFill($('proximity'));
}
function resetWeights(){tuning={...defaults};strokes=[];}
function setPair(local){
  files=[{...catalog[local?0:4]},nailongTarget];
  state.mode=local?'local':'full';$('smart').checked=true;resetWeights();
  $('libDialog').close();markDirty(true);
}
function bindModes(){
  $('mode').querySelectorAll('button').forEach(b=>b.onclick=()=>{
    if(state.mode===b.dataset.mode)return;
    state.mode=b.dataset.mode;markDirty(true);
  });
  $('strength').querySelectorAll('button').forEach(b=>b.onclick=()=>{
    Object.assign(tuning,strengths[b.dataset.level]);markDirty(false);
  });
  $('proximity').oninput=e=>{
    tuning.proximity=+e.target.value;markDirty(false);
  };
  $('quality').onchange=e=>{state.quality=e.target.value;markDirty(false);};
  $('snow').onclick=()=>setPair(true);
  for(const [id,key] of [['xOffset','x'],['yOffset','y']]){
    $(id).oninput=e=>{editor.current[key]=Number(e.target.value);updateCrop();};
  }
  $('maskBtn').onclick=()=>{
    weightEdit={config:{...tuning},strokes:strokes.slice(),tab:'mask',brush:-1,drag:null,cache:null};
    openPanel('weightDialog');showMask();
  };
  $('weightDialog').onclose=()=>{weightEdit=null;$('brushRing').hidden=true;};
  $('undoWeights').onclick=()=>{
    weightEdit.config={...defaults};weightEdit.strokes=[];showMask();
  };
  $('useWeights').onclick=()=>{
    const draft=weightEdit;
    tuning=draft.config;strokes=draft.strokes;
    $('weightDialog').close();markDirty(false);
  };
  for(const id of ['detail','preserve'])$(id).oninput=e=>{
    weightEdit.config[id]=+e.target.value;
    refreshMask();
  };
  $('maskView').querySelectorAll('button').forEach(b=>b.onclick=()=>{weightEdit.tab=b.dataset.view;showMask();});
  $('brushMode').querySelectorAll('button').forEach(b=>b.onclick=()=>{
    weightEdit.brush=Number(b.dataset.brush);weightEdit.tab='mask';showMask();
  });
  $('penSize').oninput=()=>{progressFill($('penSize'));$('penVal').textContent=$('penSize').value+'%';setBrushSize();};
  $('penSize').oninput();
  $('undoMark').onclick=()=>{weightEdit.strokes.pop();showMask();};
  $('clearMarks').onclick=()=>{weightEdit.strokes=[];showMask();};
  bindBrush();
}
function setBrushSize(){$('brushRing').style.width=(2*Number($('penSize').value))+'%';}
let redrawId=0;
function refreshMask(){
  if(!redrawId)redrawId=requestAnimationFrame(()=>{redrawId=0;if(weightEdit)showMask();});
}
function maskColors(a,b,map,n){
  const data=new Uint8ClampedArray(a.length);
  for(let i=0;i<n*n;i++){
    const locked=!map.mobility[i],w=map.field[i],fg=map.core[i];
    const hot=clamp((w-.32)*1.6);
    const focus=clamp(.52*fg+.42*hot);
    const isFg=fg>.08||w>.12;
    const v=locked?0:Math.max(focus,w>.03?.16:.06*map.mobility[i]);
    const mix=clamp(fg*.85+hot);
    for(let k=0;k<3;k++){
      const target=4*i+k;
      const hue=isFg ? [255,207-135*hot,47+hot*6][k] : [89,193,217][k];
      const lum=(.23*a[4*i]+.64*a[4*i+1]+.13*a[4*i+2]);
      const base=isFg?b[target]*mix+a[target]*(1-mix):a[target];
      data[target]=locked?[31,34,39][k]+lum*.23:base*(1-v)+hue*v;
    }
    data[i*4+3]=255;
  }
  return data;
}
function showMask(){
  const ed=weightEdit;if(!ed)return;
  const mask=ed.tab==='mask',n=mask?240:128,c=$('weightCanvas');
  const opts=localSettings(ed.config,ed.strokes);
  if(!ed.cache||ed.cache.n!==n){
    ed.cache={n,a:sample(files[0],n),b:sample(files[1],n)};
    c.width=c.height=n;
  }
  const {a,b}=ed.cache;
  const map=localMap(b,n,opts);
  activate('maskView','view',ed.tab);activate('brushMode','brush',ed.brush);
  for(const id of ['detail','preserve']){
    $(id).value=opts[id];progressFill($(id));$(id+'Val').textContent=opts[id]+'%';
  }
  $('undoMark').disabled=$('clearMarks').disabled=ed.strokes.length===0;
  $('brushRing').hidden=!ed.drag;
  $('workArea').dataset.tab=ed.tab;
  document.querySelector('#weightDialog .legend').hidden=!mask;
  const ctx=c.getContext('2d');
  const frozen=Math.round(100*(1-map.active.length/(n*n)));
  if(mask){
    ctx.putImageData(new ImageData(maskColors(a,b,map,n),n,n),0,0);
    $('maskInfo').textContent=frozen?'约 '+frozen+'% 手动锁定 · 在图上拖动画笔微调':'全图参与就近借色 · 在图上拖动画笔微调';
  }else{
    const visual=planLocal(a,b,n,{...opts,quality:'fast'});
    const dest=new Uint32Array(n*n),src=new Uint32Array(a.buffer);
    for(let i=0;i<n*n;i++)dest[visual.destination[i]]=src[i];
    ctx.putImageData(new ImageData(new Uint8ClampedArray(dest.buffer),n,n),0,0);
    $('maskInfo').textContent='128 × 128 快速预览 · 应用后按所选网格与深度重算';
  }
}
function bindBrush(){
  const c=$('weightCanvas'),ring=$('brushRing');
  function move(e){
    const ed=weightEdit;if(!ed||ed.tab!=='mask')return;
    const r=c.getBoundingClientRect(),x=clamp((e.clientX-r.left)/r.width),y=clamp((e.clientY-r.top)/r.height);
    ring.hidden=false;ring.style.left=(x*100)+'%';ring.style.top=(y*100)+'%';
    if(!ed.drag||ed.drag.id!==e.pointerId)return;
    const line=ed.drag.line,last=line[line.length-1],radius=Number($('penSize').value)*.01;
    const length=last?Math.hypot(x-last.x,y-last.y):0;
    if(last&&length<radius*.14)return;
    const steps=Math.max(1,Math.ceil(length/(radius*.36)));
    for(let j=1;j<=steps;j++)line.push({x:last?last.x+(x-last.x)*j/steps:x,y:last?last.y+(y-last.y)*j/steps:y,r:radius,value:ed.brush});
    refreshMask();
  }
  c.onpointerdown=e=>{
    const ed=weightEdit;if(!ed||ed.tab!=='mask'||ed.drag)return;
    const line=[];ed.strokes.push(line);ed.drag={id:e.pointerId,line};
    c.setPointerCapture(e.pointerId);move(e);
  };
  c.onpointermove=move;
  c.onlostpointercapture=()=>{if(weightEdit)weightEdit.drag=null;ring.hidden=true;};
  c.onpointerleave=()=>{if(!weightEdit?.drag)ring.hidden=true;};
}

let traceState=null,traceResizeObs=null;
function hex2(v){return v.toString(16).padStart(2,'0').toUpperCase();}
function drawLoupe(canvas,rgba,n,cx,cy,accent){
  const k=11,half=5,cell=9,size=k*cell;
  if(canvas.width!==size||canvas.height!==size)canvas.width=canvas.height=size;
  const g=canvas.getContext('2d');
  g.fillStyle='#f3f3ee';g.fillRect(0,0,size,size);
  for(let dy=-half;dy<=half;dy++){
    const py=cy+dy;
    for(let dx=-half;dx<=half;dx++){
      const px=cx+dx,rx=(dx+half)*cell,ry=(dy+half)*cell;
      if(px<0||px>=n||py<0||py>=n){
        g.fillStyle=((px+py)&1)?'#e8e8e2':'#f4f4ef';
        g.fillRect(rx,ry,cell,cell);
      }else{
        const i=(py*n+px)*4;
        g.fillStyle=`rgb(${rgba[i]},${rgba[i+1]},${rgba[i+2]})`;
        g.fillRect(rx,ry,cell,cell);
      }
    }
  }
  g.strokeStyle='#00000018';g.lineWidth=1;
  for(let i=1;i<k;i++){
    g.beginPath();g.moveTo(i*cell+.5,0);g.lineTo(i*cell+.5,size);g.stroke();
    g.beginPath();g.moveTo(0,i*cell+.5);g.lineTo(size,i*cell+.5);g.stroke();
  }
  const ox=half*cell,oy=half*cell;
  g.strokeStyle='#fff';g.lineWidth=3;g.strokeRect(ox+1,oy+1,cell-2,cell-2);
  g.strokeStyle=accent;g.lineWidth=1.8;g.strokeRect(ox+1,oy+1,cell-2,cell-2);
}
function drawTraceLink(){
  const ts=traceState;
  const svg=$('traceSvg'),show=ts&&$('traceLinkToggle').checked;
  svg.hidden=!show;
  if(!show)return;
  const stage=$('traceStage').getBoundingClientRect();
  const sr=$('traceSrcCanvas').getBoundingClientRect();
  const dr=$('traceDstCanvas').getBoundingClientRect();
  if(!stage.width||!sr.width||!dr.width)return;
  const n=ts.n,sx=ts.src%n,sy=(ts.src/n)|0,dx=ts.dst%n,dy=(ts.dst/n)|0;
  const x1=sr.left-stage.left+((sx+.5)/n)*sr.width;
  const y1=sr.top-stage.top+((sy+.5)/n)*sr.height;
  const x2=dr.left-stage.left+((dx+.5)/n)*dr.width;
  const y2=dr.top-stage.top+((dy+.5)/n)*dr.height;
  const dist=Math.hypot(x2-x1,y2-y1);
  const lift=Math.min(54,dist*.14);
  const cx=(x1+x2)/2,cy=(y1+y2)/2+((y1+y2)<140?lift:-lift);
  const d=`M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  $('tracePathHalo').setAttribute('d',d);
  $('tracePathMain').setAttribute('d',d);
  $('traceStartDot').setAttribute('cx',x1.toFixed(1));
  $('traceStartDot').setAttribute('cy',y1.toFixed(1));
}
function renderTrace(){
  const ts=traceState;if(!ts)return;
  const {n,src,dst,focus,start,end}=ts;
  const sx=src%n,sy=(src/n)|0,dx=dst%n,dy=(dst/n)|0;
  $('traceSrcXY').textContent=`(${sx}, ${sy})`;
  $('traceDstXY').textContent=`(${dx}, ${dy})`;
  $('traceSrcCol').classList.toggle('active',focus==='src');
  $('traceDstCol').classList.toggle('active',focus==='dst');
  const sp=$('traceSrcPin'),dp=$('traceDstPin');
  sp.style.left=((sx+.5)*100/n)+'%';sp.style.top=((sy+.5)*100/n)+'%';
  dp.style.left=((dx+.5)*100/n)+'%';dp.style.top=((dy+.5)*100/n)+'%';
  const ddx=dx-sx,ddy=dy-sy,dist=Math.hypot(ddx,ddy);
  const moved=src!==dst;
  $('traceRoute').textContent=focus==='src'
    ?(moved?`去向追踪：原图 (${sx}, ${sy}) ──▶ 重排后 (${dx}, ${dy})`:`原图 (${sx}, ${sy}) 保持在原位未移动`)
    :(moved?`来源追踪：重排后 (${dx}, ${dy}) ◀── 来自原图 (${sx}, ${sy})`:`重排后 (${dx}, ${dy}) 即原图原位像素`);
  const sign=v=>v>0?'+'+v:String(v);
  $('traceSub').textContent=`像素编号 #${src} · 位移 (${sign(ddx)}, ${sign(ddy)}) · 直线距离 ${dist.toFixed(1)} 格`;
  const sr=start[src*4],sg=start[src*4+1],sb=start[src*4+2];
  const er=end[dst*4],eg=end[dst*4+1],eb=end[dst*4+2];
  const sCss=`rgb(${sr}, ${sg}, ${sb})`,eCss=`rgb(${er}, ${eg}, ${eb})`;
  $('traceSrcSwatch').style.background=sCss;
  $('traceDstSwatch').style.background=eCss;
  $('traceColorCode').textContent=`RGB(${sr}, ${sg}, ${sb}) · #${hex2(sr)}${hex2(sg)}${hex2(sb)}`;
  const same=sr===er&&sg===eg&&sb===eb;
  $('traceExact').textContent=same?'颜色完全一致 ✓':'颜色差异';
  drawLoupe($('traceSrcLoupe'),start,n,sx,sy,'#2d7ff9');
  drawLoupe($('traceDstLoupe'),end,n,dx,dy,'#d9481e');
  drawTraceLink();
}
function pickTraceIndex(side,idx){
  const ts=traceState;if(!ts)return;
  ts.focus=side;
  if(side==='src'){ts.src=idx;ts.dst=ts.dest[idx];}
  else{ts.dst=idx;ts.src=ts.inv[idx];}
  renderTrace();
}
function pickNotablePixel(ts,random=false){
  const {n,dest}=ts,L=n*n;
  if(random){
    const moved=[];
    for(let i=0;i<L;i++)if(dest[i]!==i)moved.push(i);
    if(moved.length)return moved[Math.floor(Math.random()*moved.length)];
    return Math.floor(L/2);
  }
  // 优先选奶龙右眼附近确实移动过的代表像素，便于一眼看清像素守恒
  const tx=Math.round(((292-36)/596)*n),ty=Math.round(((248-166)/596)*n);
  let best=-1,bestScore=-1;
  for(let dy=-12;dy<=12;dy++)for(let dx=-12;dx<=12;dx++){
    const x=tx+dx,y=ty+dy;
    if(x<0||x>=n||y<0||y>=n)continue;
    const d=y*n+x,s=ts.inv[d];
    const dist=Math.hypot(s%n-x,((s/n)|0)-y);
    if(dist>bestScore){bestScore=dist;best=s;}
  }
  if(best>=0&&bestScore>0)return best;
  for(let i=0;i<L;i++)if(dest[i]!==i)return i;
  return Math.floor(L/2);
}
function openTrace(){
  if(!state.ready||state.busy||!state.engine)return;
  const n=state.n,L=n*n,start=state.start,dest=state.engine.destination;
  const end=state.engine.frame(1,state.style).slice();
  const inv=new Uint32Array(L);
  let movedCount=0;
  for(let s=0;s<L;s++){inv[dest[s]]=s;if(dest[s]!==s)movedCount++;}
  traceState={n,start,end,dest,inv,src:0,dst:0,focus:'src',drag:null};
  for(const [id,data] of [['traceSrcCanvas',start],['traceDstCanvas',end]]){
    const c=$(id);c.width=c.height=n;
    c.getContext('2d').putImageData(new ImageData(data,n,n),0,0);
  }
  $('traceSpec').textContent=`${n} × ${n} · ${movedCount.toLocaleString('en-US')} 格移动 · 1:1 守恒`;
  openPanel('traceDialog');
  pickTraceIndex('src',pickNotablePixel(traceState,false));
  requestAnimationFrame(drawTraceLink);
}
function hookTrace(){
  $('traceBtn').onclick=openTrace;
  $('traceLinkToggle').onchange=drawTraceLink;
  $('traceRandBtn').onclick=()=>{if(traceState)pickTraceIndex('src',pickNotablePixel(traceState,true));};
  function bindCanvas(id,side){
    const c=$(id);
    function at(e){
      const ts=traceState;if(!ts)return;
      const r=c.getBoundingClientRect();
      const x=Math.min(ts.n-1,Math.max(0,Math.floor((e.clientX-r.left)*ts.n/r.width)));
      const y=Math.min(ts.n-1,Math.max(0,Math.floor((e.clientY-r.top)*ts.n/r.height)));
      pickTraceIndex(side,y*ts.n+x);
    }
    c.onpointerdown=e=>{if(!traceState)return;traceState.drag=side;c.setPointerCapture(e.pointerId);at(e);};
    c.onpointermove=e=>{
      if(!traceState)return;
      if(traceState.drag===side||(!traceState.drag&&$('traceHoverToggle').checked))at(e);
    };
    c.onlostpointercapture=()=>{if(traceState)traceState.drag=null;};
  }
  bindCanvas('traceSrcCanvas','src');
  bindCanvas('traceDstCanvas','dst');
  function bindLoupe(id,side){
    $(id).onclick=e=>{
      const ts=traceState;if(!ts)return;
      const r=e.currentTarget.getBoundingClientRect();
      const col=Math.min(10,Math.max(0,Math.floor((e.clientX-r.left)*11/r.width)))-5;
      const row=Math.min(10,Math.max(0,Math.floor((e.clientY-r.top)*11/r.height)))-5;
      const base=side==='src'?ts.src:ts.dst;
      const x=Math.min(ts.n-1,Math.max(0,(base%ts.n)+col));
      const y=Math.min(ts.n-1,Math.max(0,((base/ts.n)|0)+row));
      pickTraceIndex(side,y*ts.n+x);
    };
  }
  bindLoupe('traceSrcLoupe','src');
  bindLoupe('traceDstLoupe','dst');
  $('traceDialog').addEventListener('keydown',e=>{
    const ts=traceState;if(!ts)return;
    const step={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!step)return;
    e.preventDefault();
    const base=ts.focus==='src'?ts.src:ts.dst;
    const x=Math.min(ts.n-1,Math.max(0,(base%ts.n)+step[0]));
    const y=Math.min(ts.n-1,Math.max(0,((base/ts.n)|0)+step[1]));
    pickTraceIndex(ts.focus,y*ts.n+x);
  });
  if(window.ResizeObserver){
    traceResizeObs=new ResizeObserver(()=>{if(traceState&&$('traceDialog').open)drawTraceLink();});
    traceResizeObs.observe($('traceStage'));
  }
  window.addEventListener('resize',()=>{if(traceState&&$('traceDialog').open)drawTraceLink();});
  $('traceDialog').onclose=()=>{traceState=null;};
}
