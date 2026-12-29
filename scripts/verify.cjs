// 从项目根目录校验交接文件。--write 仅用于整理自己的新版清单。
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),manifest=path.join(root,'SHA256SUMS.txt');
function walk(dir){
 return fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(entry=>{
   const rel=dir?dir+'/'+entry.name:entry.name;
   if(['SHA256SUMS.txt','generated','介绍视频','node_modules','.git'].includes(rel)||entry.name==='.DS_Store'||entry.name.startsWith('._'))return [];
   if(entry.isDirectory())return walk(rel);
   if(!entry.isFile())throw new Error('意外的文件类型 '+rel);
   return [rel];
 });
}
const list=walk('').sort();
const computed=list.map(f=>createHash('sha256').update(fs.readFileSync(path.join(root,f))).digest('hex')+'  '+f);
if(process.argv.includes('--write'))fs.writeFileSync(manifest,computed.join('\n')+'\n');
const expected=fs.readFileSync(manifest,'utf8').trimEnd().split(/\r?\n/);
const actual=new Set(computed),prior=new Set(expected);
const fail=expected.filter(s=>!actual.has(s)),added=computed.filter(s=>!prior.has(s));
if(fail.length||added.length){
 console.error('缺失或内容改变',fail.map(s=>s.slice(66)),'新增或内容改变',added.map(s=>s.slice(66)));
 process.exitCode=1;
}else console.log('PASS',computed.length,'files matched SHA-256');
