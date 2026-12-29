// FFmpeg 测量 PNG / GIF / MP4 交付物。压缩视频在 RGB 解码后降回 256² 取格中心，仅作实测。
'use strict';
const {execFileSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {get,root,times}=require('../scripts/samples.cjs'),make=require('../src/pixels.js');
const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-xerror',...args],{maxBuffer:60*1024*1024});
const media=path.join(root,'media'),raw=['-pix_fmt','rgba','-f','rawvideo','-'];
const probe=file=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,nb_frames,duration,r_frame_rate','-of','json',file])).streams[0];
const report={decodedPNG:[],motion:[],codecExample:{},ffmpeg:execFileSync('ffmpeg',['-version'],{encoding:'utf8'}).split('\n')[0]};
for(const [name,mode,isStart=false] of [['snow-start','natural',true],['snow-local-end','natural'],['snow-full-end','full'],['banana-full-start','banana',true],['banana-full-end','banana'],['snow-soft-end','soft']]){
  const {a,b,n,options}=get(mode),ref=isStart?a:make(a,b,n,options).frame(1);
  const data=ff('-i',path.join(media,'stills',name+'.png'),...raw);
  assert(data.equals(Buffer.from(ref)),name+' 像素不一致');report.decodedPNG.push(name);
}
for(const name of ['snow-local.mp4','snow-full.mp4','banana-full.mp4','snow-soft.mp4','snow-local.gif','presets.gif']){
 const file=path.join(media,name),info=probe(file);
 assert.equal(+info.duration,4.5);if(name.endsWith('.mp4'))assert.equal(+info.nb_frames,108);
 ff('-i',file,'-f','null','-');report.motion.push({name,...info});
}
const {a,b,n,options}=get('natural'),ref=Buffer.from(make(a,b,n,options).frame(1)),size=n*n;
function colors(buf){const s=new Set();for(let j=0;j<size;j++)s.add(buf.readUInt32LE(j*4));return s}
const original=colors(ref);
for(const name of ['snow-local-end.png','snow-local.gif','snow-local.mp4']){
 const p=name.endsWith('.png');
 const data=ff('-i',path.join(media,p?'stills':'',name),'-frames:v','1','-vf','format=rgba,scale=256:256:flags=neighbor'+(p?'':',reverse'),...raw);
 assert.equal(data.length,ref.length);let different=0,newColor=0;
 for(let j=0;j<size;j++){const c=data.readUInt32LE(j*4);if(c!==ref.readUInt32LE(j*4))different++;if(!original.has(c))newColor++;}
 report.codecExample[name]={uniqueRGBA:colors(data).size,changedPositions:different,positionsWithRGBANotInSample:newColor};
 if(p)assert.equal(different,0);
}
console.log(JSON.stringify(report,null,2));
