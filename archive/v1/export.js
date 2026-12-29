// 离线导出。PNG 直接读取画布，GIF 共用一张调色板，MP4 由浏览器原生 H.264 编码。
function saveAs(blob, name) {
  const el=document.createElement('a'), url=URL.createObjectURL(blob);
  el.href=url; el.download=name; document.body.append(el);el.click();el.remove();
  setTimeout(()=>URL.revokeObjectURL(url),90000);
}
function paletteFor(data) {
  const bins=new Map();
  for(let i=0;i<data.length;i+=4){
    const a=data[i],b=data[i+1],c=data[i+2],key=(a>>3)*1024+(b>>3)*32+(c>>3);
    let cell=bins.get(key);
    if(!cell){cell=[0,0,0,0,key];bins.set(key,cell);}
    cell[0]+=a;cell[1]+=b;cell[2]+=c;cell[3]++;
  }
  const cells=[...bins.values()];
  for(const p of cells)for(let k=0;k<3;k++)p[k]/=p[3];
  function block(arr) {
    const sum=[0,0,0],sq=[0,0,0];let count=0;
    for(const p of arr){
      count+=p[3];
      for(let k=0;k<3;k++){sum[k]+=p[k]*p[3];sq[k]+=p[k]*p[k]*p[3];}
    }
    for(let k=0;k<3;k++)sq[k]=(sq[k]-sum[k]*sum[k]/count)*[.94,1,.83][k];
    const cost=arr.length<2?-1:Math.max(...sq);
    return {arr,count,cost,dim:sq.indexOf(cost),mean:sum.map(x=>Math.round(x/count))};
  }
  const blocks=[block(cells)];
  while(blocks.length<256){
    let ix=0;for(let i=1;i<blocks.length;i++)if(blocks[i].cost>blocks[ix].cost)ix=i;
    const {arr,count,cost,dim}=blocks[ix];if(cost<=0)break;
    arr.sort((a,b)=>a[dim]-b[dim]);
    let cut=1,total=arr[0][3];
    while(total<count/2 && cut<arr.length-1){total+=arr[cut][3];cut++;}
    blocks[ix]=block(arr.slice(0,cut));blocks.push(block(arr.slice(cut)));
  }
  const rgb=new Uint8Array(768),table=new Uint8Array(32768);
  blocks.forEach((b,i)=>{rgb.set(b.mean,3*i);for(const p of b.arr)table[p[4]]=i;});
  return {rgb,table};
}
function gifLzw(symbols){
  const words=new Map(), stream=[];
  let bits=0,left=0,width=9,next=258;
  function push(n) {
    bits|=n<<left;left+=width;
    while(left>=8){stream.push(bits&255);bits>>>=8;left-=8;}
  }
  push(256);
  let prefix=symbols[0];
  for(let i=1;i<symbols.length;i++){
    const suffix=symbols[i],key=prefix*256+suffix,word=words.get(key);
    if(word!==undefined){prefix=word;continue;}
    push(prefix);
    if(next===(1<<width)&&width<12)width++;
    if(next<4096)words.set(key,next++);
    else{push(256);width=9;next=258;words.clear();}
    prefix=suffix;
  }
  push(prefix);if(next===(1<<width)&&width<12)width++;
  push(257);if(left)stream.push(bits&255);
  const len=stream.length,bytes=new Uint8Array(len+Math.ceil(len/255)+2);
  let out=1;bytes[0]=8;
  for(let i=0;i<len;i+=255){
    const size=Math.min(len-i,255);bytes[out++]=size;
    for(let j=0;j<size;j++)bytes[out++]=stream[i+j];
  }
  return bytes;
}
function makeGif(first,n){
  const {rgb,table}=paletteFor(first),factor=Math.max(1,Math.round(480/n)),w=n*factor;
  const pixels=new Uint8Array(w*w);
  const little=x=>[x&255,(x>>8)&255], word=arr=>new Uint8Array(arr);
  const parts=['GIF89a',word([...little(w),...little(w),247,0,0]),rgb,word([33,255,11]),'NETSCAPE2.0',word([3,1,0,0,0])];
  function add(frame,delay){
    for(let y=0;y<n;y++){
      let j=y*w*factor;
      for(let x=0;x<n;x++){
        const i=(y*n+x)*4,idx=table[(frame[i]>>3)*1024+(frame[i+1]>>3)*32+(frame[i+2]>>3)];
        for(let k=0;k<factor;k++)pixels[j++]=idx;
      }
      for(let line=1;line<factor;line++){pixels.copyWithin(j,j-w,j);j+=w;}
    }
    parts.push(word([33,249,4,4,...little(delay),0,0,44,0,0,0,0,...little(w),...little(w),0]),gifLzw(pixels));
  }
  return {add,finish:()=>new Blob([...parts,word([59])],{type:'image/gif'})};
}
// 封装单轨、定帧率、无 B 帧的 AVC 文件。WebCodecs 返回长度前缀的 NAL 和 avcC。
function packMp4(chunks,config,side,fps){
  const u16=v=>new Uint8Array([v>>>8,v&255]),u32=v=>new Uint8Array([v>>>24,v>>>16,v>>>8,v]);
  const ascii=s=>new TextEncoder().encode(s),z=n=>new Uint8Array(n);
  const cat=(...parts)=>{const a=z(parts.reduce((s,p)=>s+p.length,0));let i=0;for(const p of parts){a.set(p,i);i+=p.length;}return a;};
  const box=(type,...parts)=>cat(u32(8+parts.reduce((s,p)=>s+p.length,0)),ascii(type),...parts);
  const full=(name,flags,...parts)=>box(name,u32(flags),...parts);
  const matrix=cat(...[65536,0,0,0,65536,0,0,0,1073741824].map(u32));
  const total=chunks.length, timebase=24000,delta=timebase/fps,duration=total*delta;
  const head=box('ftyp',ascii('isom'),u32(512),ascii('isomiso2avc1mp41'));
  const mvhd=full('mvhd',0,z(8),u32(timebase),u32(duration),u32(65536),u16(256),z(10),matrix,z(24),u32(2));
  const tkhd=full('tkhd',7,z(8),u32(1),z(4),u32(duration),z(16),matrix,u32(side*65536),u32(side*65536));
  const mdhd=full('mdhd',0,z(8),u32(timebase),u32(duration),u16(0x55c4),u16(0));
  const hdlr=full('hdlr',0,z(4),ascii('vide'),z(12),ascii('Pixel Shift'),z(1));
  const vmhd=full('vmhd',1,z(8)),dinf=box('dinf',full('dref',0,u32(1),full('url ',1)));
  const avc=box('avc1',z(6),u16(1),z(16),u16(side),u16(side),u32(72*65536),u32(72*65536),z(4),u16(1),z(32),u16(24),u16(65535),box('avcC',config));
  const keys=chunks.map((c,i)=>c.key?i+1:0).filter(Boolean);
  const stbl=box('stbl',full('stsd',0,u32(1),avc),full('stts',0,u32(1),u32(total),u32(delta)),
    full('stss',0,u32(keys.length),...keys.map(u32)),full('stsc',0,u32(1),u32(1),u32(total),u32(1)),
    full('stsz',0,u32(0),u32(total),...chunks.map(c=>u32(c.data.length))),full('stco',0,u32(1),u32(head.length+8)));
  const moov=box('moov',mvhd,box('trak',tkhd,box('mdia',mdhd,hdlr,box('minf',vmhd,dinf,stbl))));
  const sz=8+chunks.reduce((a,c)=>a+c.data.length,0);
  return new Blob([head,u32(sz),ascii('mdat'),...chunks.map(c=>c.data),moov],{type:'video/mp4'});
}
const vSide=n=>n*Math.floor(1080/n);
const videoConfig=n=>({codec:'avc1.420020',width:vSide(n),height:vSide(n),bitrate:10000000,framerate:24,latencyMode:'realtime',avc:{format:'avc'}});
async function supportsVideo(n){
  try{return !!(await VideoEncoder.isConfigSupported(videoConfig(n))).supported && typeof VideoFrame!=='undefined';}catch{return false;}
}
const waitTick=()=>new Promise(ok=>setTimeout(ok,0));
function makeMovie(n){
  const cfg=videoConfig(n),sz=cfg.width;
  const mini=document.createElement('canvas'),big=document.createElement('canvas');
  mini.width=mini.height=n;big.width=big.height=sz;
  const small=mini.getContext('2d',{alpha:false}),large=big.getContext('2d',{alpha:false});
  large.imageSmoothingEnabled=false;
  const chunks=[];let meta=null,error=null,index=0;
  const enc=new VideoEncoder({output(chunk,info){
    if(info.decoderConfig?.description)meta=new Uint8Array(info.decoderConfig.description).slice();
    const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
    chunks.push({data,key:chunk.type==='key',ts:chunk.timestamp});
  },error(err){error=err;}});
  enc.configure(cfg);
  async function add(pixels){
    if(error)throw error;
    small.putImageData(new ImageData(pixels,n,n),0,0);large.drawImage(mini,0,0,sz,sz);
    const frame=new VideoFrame(big,{timestamp:Math.round(index*1e6/24),duration:Math.round(1e6/24)});
    try{enc.encode(frame,{keyFrame:index%48===0});index++;}finally{frame.close();}
    while(enc.encodeQueueSize>6&&!error)await waitTick();
  }
  async function finish(){
    await enc.flush();
    if(error)throw error;
    if(!meta||chunks.length!==index||chunks.some((v,i)=>i&&chunks[i-1].ts>=v.ts))throw new Error('浏览器返回的编码格式不兼容');
    return packMp4(chunks,meta,sz,24);
  }
  return {add,finish,dispose(){if(enc.state!=='closed')enc.close();}};
}
