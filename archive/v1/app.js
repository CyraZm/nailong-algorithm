'use strict';
const $=id=>document.getElementById(id);
const ico=name=>'<svg aria-hidden="true"><use href="#i-'+name+'"/></svg>';
const clamp=(v,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v));
const oncePaint=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const state={n:256,style:'flow',seconds:3,pos:0,dir:1,playing:false,loop:false,ready:false,engine:null};
const ctx=$('screen').getContext('2d',{alpha:false});
let assets,catalog=[],files=[],choice=0,uploadSide=0,editor=null;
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
function setBusy(on){
  $('loading').hidden=!on;
  for(const id of ['play','timeline','rewind','end','compare','exportBtn'])$(id).disabled=on;
}
function prep(img,name,zoom=1,y=0,cell=-1){
  let sx=0,sy=0,w=img.naturalWidth,h=img.naturalHeight;
  if(cell>=0){w=Math.floor(w/2)-5;h=Math.floor(h/2)-5;sx=(cell%2)*(w+5)+3;sy=(cell>>1)*(h+5)+3;}
  return {img,name,sx,sy,w,h,zoom,x:0,y};
}
function drawPhoto(canvas,photo,size){
  if(canvas.width!==size||canvas.height!==size)canvas.width=canvas.height=size;
  const c=canvas.getContext('2d',{willReadFrequently:true});
  c.fillStyle='#fefefe';c.fillRect(0,0,size,size);
  c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
  const {img,w,h,sx,sy,zoom,x,y}=photo, unit=size*zoom/Math.max(w,h);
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
// 留白只在采样前添加。导出和播放共用同一份采样数据。
function autoFit(a,b){
  if(!$('smart').checked)return a;
  const dest=occupancy(b),src=occupancy(a);
  if(dest>.9||dest<.012||src<.01||src<=dest*1.02)return a;
  const k=clamp(Math.sqrt(dest/src),.105,1);
  return {...a,zoom:a.zoom*k,x:a.x*k,y:a.y*k};
}
function refreshPhase(){
  const mode=isComparing?'compare':!state.ready?'loading':state.playing?'playing':state.pos===0?'origin':state.pos===1?'result':'paused';
  $('stage').dataset.mode=mode;
  const caption={compare:'目标图',loading:'准备中',playing:'重排中',origin:'原图',result:'重排结果',paused:'已暂停'}[mode];
  if($('phase').textContent!==caption)$('phase').textContent=caption;
}
function paintAt(value) {
  if(!state.ready)return;
  const p=state.pos=clamp(value),n=state.n;
  const pixels=state.engine.frame(p,state.style);
  ctx.putImageData(new ImageData(pixels,n,n),0,0);
  $('elapsed').textContent=(p*state.seconds).toFixed(1)+' / '+state.seconds.toFixed(1)+' s';
  $('timeline').value=Math.round(1000*p);
  progressFill($('timeline'));refreshPhase();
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
      state.dir*=-1;holdUntil=now+800;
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
  state.playing=true;timeMark=performance.now();holdUntil=timeMark+(state.pos===0?260:0);playIcon();
  playId=requestAnimationFrame(tick);
}
function seek(p){if(!state.ready)return;stop();state.dir=1;paintAt(p);}
function replay(){
  if(!state.ready)return;
  seek(reduced.matches?1:0);
  if(!reduced.matches)play();
}
function comparing(value){
  isComparing=!!(value&&state.ready);
  $('compareView').hidden=!isComparing;$('compare').classList.toggle('isdown',isComparing);refreshPhase();
}
function refreshSettings(){
  activate('res','res',state.n);activate('style','style',state.style);
  $('quantity').textContent=(state.n*state.n).toLocaleString('en-US')+' 个像素';
  $('duration').value=state.seconds;progressFill($('duration'));$('seconds').textContent=state.seconds.toFixed(1)+' 秒';
  $('repeat').setAttribute('aria-pressed',String(state.loop));
}
async function recalculate(animate=true){
  const version=++loadId;
  stop();comparing(false);state.ready=false;state.dir=1;setBusy(true);refreshSettings();refreshPhase();
  try{
    const n=state.n;
    fitSource=autoFit(...files);
    drawPhoto($('aImg'),fitSource,360);drawPhoto($('bImg'),files[1],360);
    const a=sample(fitSource,n),b=sample(files[1],n);
    $('screen').width=$('screen').height=$('compareView').width=$('compareView').height=n;
    ctx.putImageData(new ImageData(a,n,n),0,0);
    $('compareView').getContext('2d').putImageData(new ImageData(b,n,n),0,0);
    await oncePaint();
    if(version!==loadId)return;
    state.engine=createPixelShift(a,b,n);
    state.ready=true;setBusy(false);
    if(animate&&!reduced.matches&&!document.querySelector('dialog[open]'))replay();
    else paintAt(1);
  }catch(err){console.error(err);$('loading').hidden=true;toast('这张图片暂时无法处理，请换一张图片或降低网格尺寸。');}
}
function decode(src){
  return new Promise((ok,fail)=>{const img=new Image();img.onload=()=>ok(img);img.onerror=fail;img.src=src;});
}
const incoming=[0,0];
async function importFile(file,side){
  if(!file||writing)return;
  if(!/^(image\/(png|jpeg|gif|webp|avif|bmp|heic|heif)|)$/i.test(file.type)){toast('请选择 JPG、PNG、WebP 等图片文件');return;}
  const ticket=++incoming[side];const url=URL.createObjectURL(file);
  try{
    const img=await decode(url);
    if(ticket!==incoming[side])return;
    if(!img.naturalWidth||!img.naturalHeight)throw new Error('图片尺寸无效');
    files[side]=prep(img,file.name);await recalculate();
  }catch{toast('无法打开这张图片，请试试 JPG 或 PNG。');}finally{URL.revokeObjectURL(url);}
}
function openPanel(id){stop();comparing(false);$(id).showModal();}
function chooseLibrarySide(side){
  choice=side;activate('chooseSide','slot',side);
  [...$('libraryGrid').children].forEach((b,i)=>b.classList.toggle('selected',files[side].img===catalog[i].img && files[side].sx===catalog[i].sx && files[side].sy===catalog[i].sy));
}
function buildLibrary(){
  for(const item of catalog){
    const b=document.createElement('button'),c=document.createElement('canvas');
    drawPhoto(c,item,240);b.append(c,document.createTextNode(item.name));
    b.onclick=()=>{
      files[choice]={...item};$('libDialog').close();recalculate();
    };
    $('libraryGrid').append(b);
  }
}
function updateCrop(){
  const f=editor.current;
  f.x=clamp(f.x,-.48,.48);f.y=clamp(f.y,-.48,.48);
  drawPhoto($('editCanvas'),f,620);
  $('zoom').value=f.zoom;progressFill($('zoom'));$('scaleText').textContent=Math.round(f.zoom*100)+'%';
}
function openCrop(side){
  if(!files[side])return;
  editor={side,current:{...(side===0?fitSource:files[1])},drag:null};
  const f=editor.current;
  $('zoom').max=Math.min(48,Math.max(4,Math.ceil(Math.max(f.w,f.h)/Math.min(f.w,f.h))*1.5));
  $('cropTitle').textContent=side?'调整目标图':'调整原图';
  updateCrop();openPanel('editDialog');
}
function hookInputs(){
  document.querySelectorAll('.slot').forEach(slot=>{
    const side=Number(slot.dataset.side);
    slot.querySelector('.thumb').onclick=()=>{uploadSide=side;$('openFile').value='';$('openFile').click();};
    slot.querySelector('.crop').onclick=()=>openCrop(side);
  });
  $('openFile').onchange=e=>importFile(e.target.files[0],uploadSide);
  function dropTarget(e){return e.target.closest?.('.slot')||$('surface');}
  function clearDrag(){document.querySelectorAll('.hovered').forEach(e=>e.classList.remove('hovered'));}
  document.addEventListener('dragover',e=>{
    e.preventDefault();if(document.querySelector('dialog[open]'))return;
    const dest=dropTarget(e);if(!dest.classList.contains('hovered')){clearDrag();dest.classList.add('hovered');}
  });
  document.addEventListener('dragleave',e=>{if(!e.relatedTarget)clearDrag();});
  document.addEventListener('drop',e=>{
    e.preventDefault();clearDrag();if(document.querySelector('dialog[open]'))return;
    const list=e.dataTransfer.files;
    if(list.length>1){importFile(list[0],0);importFile(list[1],1);}
    else importFile(list[0],Number(dropTarget(e).dataset.side)||0);
  });
  document.addEventListener('paste',e=>{
    if(document.querySelector('dialog[open]'))return;
    const img=[...e.clipboardData.files].find(f=>f.type.startsWith('image/'));
    if(img)importFile(img,0);
  });
  $('smart').onchange=()=>recalculate();
  $('smartHelp').onclick=()=>{$('autoDetails').hidden=!$('autoDetails').hidden;$('smartHelp').setAttribute('aria-expanded',String(!$('autoDetails').hidden));};
  $('swap').onclick=()=>{files=[files[1],{...fitSource}];recalculate();};
  $('helpBtn').onclick=()=>openPanel('help');
  $('library').onclick=()=>{chooseLibrarySide(0);openPanel('libDialog');};
  $('chooseSide').querySelectorAll('button').forEach(b=>b.onclick=()=>chooseLibrarySide(Number(b.dataset.slot)));
  $('restore').onclick=()=>{files=catalog.slice(0,2).map(x=>({...x}));$('smart').checked=true;$('libDialog').close();recalculate();};
  $('reset').onclick=()=>{
    Object.assign(state,{n:256,seconds:3,style:'flow',loop:false});$('smart').checked=true;
    recalculate();
  };
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if(writing){abort=true;return;}b.closest('dialog').close();});
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{
    if(e.target!==d||writing)return;
    const r=d.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
  }));
  $('getJS').onclick=()=>saveAs(new Blob([assets.kernel],{type:'text/javascript'}),'pixel-shift.js');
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
  $('fit').onclick=()=>{Object.assign(editor.current,{x:0,y:0,zoom:1});updateCrop();};
  $('cover').onclick=()=>{const f=editor.current;Object.assign(f,{x:0,y:0,zoom:Math.min(Number($('zoom').max),Math.max(f.w,f.h)/Math.min(f.w,f.h))});updateCrop();};
  $('applyCrop').onclick=()=>{
    files[editor.side]={...editor.current};
    if(editor.side===0&&$('smart').checked){$('smart').checked=false;toast('已关闭自动留白，使用你调整的构图');}
    $('editDialog').close();recalculate();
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
  $('compare').onpointerdown=e=>{$('compare').setPointerCapture(e.pointerId);comparing(true);};
  $('compare').onlostpointercapture=()=>comparing(false);
  $('compare').oncontextmenu=e=>e.preventDefault();
  $('compare').onkeydown=e=>{if([' ','Enter'].includes(e.key)){e.preventDefault();comparing(true);}};
  $('compare').onkeyup=()=>comparing(false);
  $('style').querySelectorAll('button').forEach(btn=>btn.onclick=()=>{
    state.style=btn.dataset.style;refreshSettings();replay();
  });
  $('res').querySelectorAll('button').forEach(btn=>btn.onclick=()=>{
    if(state.n===Number(btn.dataset.res))return;
    state.n=Number(btn.dataset.res);recalculate();
  });
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'){setBig(false);return;}
    if(e.key.toLowerCase()==='f'&&!e.repeat){setBig(!document.body.classList.contains('big'));return;}
    if(e.key.toLowerCase()==='t'){comparing(true);return;}
    if(e.code==='Space'){
      if(e.target.closest('button,input[type=checkbox]') && e.target.matches(':focus-visible') && e.target.id!=='play')return;
      e.preventDefault();if(!e.repeat)play();return;
    }
    if(e.target===$('duration'))return;
    if(['Home','End','ArrowLeft','ArrowRight'].includes(e.key)){
      e.preventDefault();seek(e.key==='Home'?0:e.key==='End'?1:state.pos+(e.key==='ArrowLeft'?-1:1)/(state.seconds*24));
    }
  });
  window.addEventListener('keyup',e=>{if(e.key.toLowerCase()==='t')comparing(false);});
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
  const title='像素搬家-'+n+'-'+style+(back&&fmt!=='png'?'-往返':'')+'.'+fmt;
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
      const gif=fmt==='gif',fps=gif?20:24,steps=state.seconds*fps;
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
async function startPage(){
  setBusy(true);
  try{
    assets=JSON.parse($('media').textContent);
    const [src,dst,art]=await Promise.all([assets.banana,assets.character,assets.atlas].map(decode));
    catalog=[prep(src,'香蕉',1,-.023),prep(dst,'小黄',1.134,-.056),
      ...['雪山','赤狐','浪花','锦鲤'].map((x,i)=>prep(art,x,1,0,i))];
    files=catalog.slice(0,2).map(x=>({...x}));
    buildLibrary();hookInputs();hookPlayback();hookExport();
    await recalculate();
  }catch(err){console.error(err);toast('初始化失败，请在新版浏览器里打开此文件。');}
}
