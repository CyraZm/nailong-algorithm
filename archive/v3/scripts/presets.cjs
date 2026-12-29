// 重建三档并排 GIF。标题条只用于讲解，不参与像素守恒测量。
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {get,root,read,times}=require('./samples.cjs'),create=require('../src/pixels.js');
const dir=path.resolve(process.argv[2]||path.join(root,'generated'));
fs.mkdirSync(dir,{recursive:true});
const engines=['vivid','natural','faint'].map(name=>{const {a,b,n,options}=get(name);return create(a,b,n,options);});
const n=256,gap=4,w=n*3+gap*2,h=n+44;
const row=Buffer.alloc(w*h*4);
for(let i=0;i<w*h;i++)row.writeUInt32BE(0xf7f6f1ff,i*4);
Buffer.from(read('titles')).copy(row);
const tmp=fs.mkdtempSync(path.join(dir,'triptych-')),input=path.join(tmp,'frames.rgba'),out=fs.openSync(input,'wx');
try{
 for(const t of times(3,20)){
  engines.forEach((engine,idx)=>{
    const data=Buffer.from(engine.frame(t,'flow').buffer);
    for(let j=0;j<n;j++)data.copy(row,((44+j)*w+(n+gap)*idx)*4,j*n*4,(j+1)*n*4);
  });fs.writeSync(out,row);
 }
}finally{fs.closeSync(out)}
const r=spawnSync('ffmpeg',['-v','error','-y','-f','rawvideo','-pixel_format','rgba','-video_size','776x300','-framerate','20','-i',input,'-filter_complex','[0:v]split[v][p];[p]palettegen=max_colors=256:reserve_transparent=1[pal];[v][pal]paletteuse=dither=none:diff_mode=rectangle[g]','-map','[g]','-loop','0',path.join(dir,'presets.gif')],{stdio:'inherit'});
if(r.error||r.status!==0)throw Error('需要可运行的 FFmpeg。临时帧保存在 '+input);
fs.unlinkSync(input);fs.rmdirSync(tmp);
