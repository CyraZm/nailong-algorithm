const fs=require('node:fs');
process.chdir(require('node:path').join(__dirname,'..'));
const read=file=>fs.readFileSync(file,'utf8');
const media={prompts:read('assets/prompts.txt'),kernel:read('src/pixels.js')};
for(const name of ['banana','atlas','landscapes','nailong','character'])media[name]='data:image/jpeg;base64,'+fs.readFileSync('assets/'+name+'.jpg').toString('base64');
let doc=read('src/layout.html').replace(/\{\{([a-z]+)\}\}/g,'<svg aria-hidden="true"><use href="#i-$1"/></svg>');
for(const [key,name] of [['STYLE','style.css'],['ENGINE','pixels.js'],['ENCODER','export.js'],['APP','app.js']]){
 doc=doc.replace('__'+key+'__',()=>read('src/'+name));
}
doc=doc.replace('__ASSETS__',()=>JSON.stringify(media).replaceAll('<','\\u003c'));
fs.writeFileSync('奶龙算法.html',doc);
fs.mkdirSync('deploy',{recursive:true});
fs.writeFileSync('deploy/index.html',doc);
fs.writeFileSync('奶龙算法.js',media.kernel);
// 可选副本只调节 H.264 编码器，不改变匹配或运动内核。
if(process.argv.includes('--video')){
  const mark="bitrate:10000000";
  if(doc.split(mark).length!==2)throw new Error('导出配置已改变，请检查编码设置');
  fs.mkdirSync('tools',{recursive:true});
  fs.writeFileSync('tools/奶龙算法-视频导出版.html',doc.replace(mark,"bitrate:18000000").replace('<title>奶龙算法 ·','<title>奶龙算法 · 视频导出版 ·'));
}
console.log((Buffer.byteLength(doc)/1048576).toFixed(2)+' MiB');
