// 用固化的采样数据和交付内核导出可无损解码的原尺寸 RGBA PNG 序列。只有 --mp4 需要 FFmpeg。
'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {spawnSync}=require('node:child_process');
const {root,get,times}=require('./samples.cjs'),make=require('../src/pixels.js');
const u32=x=>{const b=Buffer.alloc(4);b.writeUInt32BE(x>>>0);return b;};
const table=Array.from({length:256},(_,k)=>{for(let j=0;j<8;j++)k=(k&1)?0xedb88320^(k>>>1):k>>>1;return k;});
function crc(bytes){let v=-1;for(const x of bytes)v=table[(v^x)&255]^(v>>>8);return v^-1}
function block(kind,bytes){
 const payload=Buffer.concat([Buffer.from(kind,'ascii'),bytes]);
 return Buffer.concat([u32(bytes.length),payload,u32(crc(payload))]);
}
function png(data,width,height=width){
 if(data.length!==width*height*4)throw new Error('错误的 RGBA 长度');
 const rows=Buffer.alloc((width*4+1)*height),buf=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
 for(let i=0;i<height;i++)buf.copy(rows,(width*4+1)*i+1,i*width*4,(i+1)*width*4);
 const head=Buffer.concat([u32(width),u32(height),Buffer.from([8,6,0,0,0])]);
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),block('IHDR',head),block('IDAT',zlib.deflateSync(rows)),block('IEND',Buffer.alloc(0))]);
}
module.exports={png};
if(require.main===module){
 const flags=new Set(process.argv.slice(2).filter(x=>x.startsWith('--')));
 for(const k of flags)if(!['--back','--mp4','--20fps'].includes(k))throw new Error('未知选项 '+k);
 const [name='natural',style='particles',duration='4']=process.argv.slice(2).filter(x=>!x.startsWith('--'));
 if(!['particles','emerge','flow','line','burst'].includes(style))throw new Error('请选择 particles / emerge / flow / line / burst');
 const {a,b,n,options}=get(name),m=make(a,b,n,options);
 const seconds=Number(duration),fps=flags.has('--20fps')?20:24,back=flags.has('--back'),timeline=times(seconds,fps,back);
 const dir=path.join(root,'generated',name+'-'+style+'-'+seconds+'s-'+fps+'fps'+(back?'-back':''));
 fs.mkdirSync(dir,{recursive:true});
 let prev=-1,frame;
 for(let j=0;j<timeline.length;j++){
   const t=timeline[j];
   if(t!==prev){frame=png(m.frame(t,style),n);prev=t;}
   fs.writeFileSync(path.join(dir,'frame-'+String(j).padStart(4,'0')+'.png'),frame);
 }
 fs.writeFileSync(path.join(dir,'timing.json'),JSON.stringify({name,style,seconds,back,n,fps,frames:timeline.length,totalSeconds:timeline.length/fps,options,timeline},null,2)+'\n');
 console.log(dir,timeline.length,'PNG');
 if(flags.has('--mp4')){
   const r=spawnSync('ffmpeg',['-v','error','-y','-framerate',String(fps),'-i','frame-%04d.png','-frames:v',String(timeline.length),'-vf','scale=1024:1024:flags=neighbor','-c:v','libx264','-crf','16','-preset','fast','-pix_fmt','yuv420p','-an','-movflags','+faststart','preview.mp4'],{cwd:dir,stdio:'inherit'});
   if(r.error||r.status!==0)throw Error('未能生成 MP4，已保留 PNG。请检查 FFmpeg 和 libx264。');
 }
}
