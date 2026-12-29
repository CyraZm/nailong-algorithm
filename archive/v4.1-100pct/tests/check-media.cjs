// 对照浏览器实导文件与同一份采样数据的内核输出。视频只作压缩后的近似对比。
'use strict';
const {execFileSync}=require('node:child_process'),path=require('node:path'),assert=require('node:assert/strict');
const {get,root,times}=require('../scripts/samples.cjs'),make=require('../src/pixels.js');
const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-xerror',...args],{maxBuffer:64*1024*1024});
const media=path.join(root,'media'),raw=['-pix_fmt','rgba','-f','rawvideo','-'];
const probe=file=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,nb_frames,duration,r_frame_rate','-of','json',file])).streams;
const report={decodedPNG:[],motion:[],codecExample:{},ffmpeg:execFileSync('ffmpeg',['-version'],{encoding:'utf8'}).split('\n')[0]};
const {a,n}=get('natural'),size=n*n,cache=new Map([['source',Buffer.from(a)]]);
function ref(name){
  if(!cache.has(name)){
    const {a,b,n,options}=get(name);
    cache.set(name,Buffer.from(make(a,b,n,options).frame(1)));
  }
  return cache.get(name);
}
function comparePNG(name,cols){
  const w=cols.length*(n+4)-4;
  const data=ff('-i',path.join(media,'stills',name+'.png'),...raw);
  assert.equal(data.length,w*n*4);
  cols.forEach((buf,col)=>{
    for(let y=0;y<n;y++){
      const offset=(y*w+col*(n+4))*4;
      assert(data.subarray(offset,offset+4*n).equals(buf.subarray(y*4*n,(y+1)*4*n)),name+' 第 '+col+' 列第 '+y+' 行不一致');
    }
  });
  report.decodedPNG.push(name);
}
const clips={'ginkgo-local':'natural','ginkgo-full':'full','banana-full':'banana'};
for(const [name,key] of Object.entries(clips)){
  comparePNG(name+'-start',[Buffer.from(get(key).a)]);
  comparePNG(name+'-end',[ref(key)]);
}
comparePNG('presets',['source','vivid','natural','faint','scenic'].map(ref));
comparePNG('modes',['source','natural','bust','full'].map(ref));
for(const key of ['alpine-vivid','alpine-full']){
  comparePNG(key+'-start',[Buffer.from(get(key).a)]);
  comparePNG(key+'-end',[ref(key)]);
}
function colors(buf){const s=new Set();for(let j=0;j<size;j++)s.add(buf.readUInt32LE(j*4));return s}
const original=colors(ref('source'));
function sampleColors(name,data){
  const expected=ref('natural');
  let different=0,newColor=0;
  for(let i=0;i<size;i++){
    const c=data.readUInt32LE(i*4);
    if(c!==expected.readUInt32LE(i*4))different++;
    if(!original.has(c))newColor++;
  }
  report.codecExample[name]={uniqueRGBA:colors(data).size,changedPositions:different,positionsWithRGBANotInSample:newColor};
}
function mae(actual,expected){
  let d=0;
  for(let i=0;i<size*4;i+=4)for(let j=i;j<i+3;j++)d+=Math.abs(actual[j]-expected[j]);
  return +(d/(3*size)).toFixed(3);
}
sampleColors('ginkgo-local-end.png',ref('natural'));
const fps=24,timeline=times(4,fps);
for(const name of [...Object.keys(clips).map(s=>s+'.mp4'),'ginkgo-local.gif','presets.gif']){
  const file=path.join(media,name),streams=probe(file),info=streams[0];
  const mp4=name.endsWith('.mp4'),strip=name==='presets.gif',key=clips[name.split('.')[0]];
  assert.equal(streams.length,1);assert.equal(+info.duration,timeline.length/fps);
  assert.equal(info.codec_name,mp4?'h264':'gif');
  assert.equal(+info.nb_frames,mp4?timeline.length:strip?times(4,20).length:82);
  assert.equal(info.r_frame_rate,mp4?'24/1':'20/1');
  assert.equal(info.width,mp4?1024:strip?1036:512);assert.equal(info.height,mp4?1024:strip?n:512);
  // 四联图取第 2 列的自然档。逐帧解码，按帧原始时间戳保留 GIF 的停顿。
  const filter=strip?'format=rgba,crop=256:256:260:0':'format=rgba,scale=256:256:flags=neighbor';
  const frames=ff('-i',file,'-vf',filter,'-fps_mode','passthrough',...raw);
  assert.equal(frames.length,+info.nb_frames*size*4);
  const first=frames.subarray(0,size*4),last=frames.subarray(-size*4);
  const startMAE=mae(first,strip?ref('source'):get(key).a),endMAE=mae(last,ref(strip?'natural':key));
  assert(startMAE<12&&endMAE<12,name+' 首尾误差 '+startMAE+' '+endMAE);
  assert(!first.equals(last));
  if(key==='natural')sampleColors(name,last);
  report.motion.push({name,...info,startMAE,endMAE});
}
report.result='PASS';
console.log(JSON.stringify(report,null,2));
