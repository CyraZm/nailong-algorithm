// 四档并排 GIF。顺序与静帧相同，鲜明、自然、隐约、留景。
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {get,root,read,times}=require('./samples.cjs'),create=require('../src/pixels.js');
const dir=path.resolve(process.argv[2]||path.join(root,'generated'));
fs.mkdirSync(dir,{recursive:true});
const engines=['vivid','natural','faint','scenic'].map(name=>{const {a,b,n,options}=get(name);return create(a,b,n,options);});
const n=256,gap=4,w=n*engines.length+gap*(engines.length-1),h=n;
const row=Buffer.alloc(w*h*4,255);
const tmp=fs.mkdtempSync(path.join(dir,'triptych-')),input=path.join(tmp,'frames.rgba'),out=fs.openSync(input,'wx');
try{
 for(const t of times(4,20)){
  engines.forEach((engine,idx)=>{
    const data=Buffer.from(engine.frame(t,'particles').buffer);
    for(let j=0;j<n;j++)data.copy(row,(j*w+(n+gap)*idx)*4,j*n*4,(j+1)*n*4);
  });fs.writeSync(out,row);
 }
}finally{fs.closeSync(out)}
const r=spawnSync('ffmpeg',['-v','error','-y','-f','rawvideo','-pixel_format','rgba','-video_size',w+'x'+h,'-framerate','20','-i',input,'-filter_complex','[0:v]split[v][p];[p]palettegen=max_colors=256:reserve_transparent=1[pal];[v][pal]paletteuse=dither=none:diff_mode=rectangle[g]','-map','[g]','-loop','0',path.join(dir,'presets.gif')],{stdio:'inherit'});
if(r.error||r.status!==0)throw Error('需要可运行的 FFmpeg。临时帧保存在 '+input);
fs.unlinkSync(input);fs.rmdirSync(tmp);
