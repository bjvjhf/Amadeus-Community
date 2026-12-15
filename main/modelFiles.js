'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {motion}=require('./stageBindings');
const libraries=['live2dcubismcore.min.js','pixi.min.js','cubism4.min.js'];

function localFile(root,relative,extension){
  if (typeof relative!=='string'||!relative||!extension.test(relative)||
      /[:?#%\\\x00-\x1f]/.test(relative)||relative.split('/').some(p=>!p||p==='.'||p==='..'))
    throw Error('请使用模型目录内的相对路径和正斜杠');
  const file=path.join(root,relative);
  if (path.relative(root,fs.realpathSync(file))!==path.normalize(relative)||!fs.statSync(file).isFile())
    throw Error('文件缺失或路径不在模型目录内');
  return file;
}
function inspect(root,config){
  const models={}, problems=[], warnings=[], inventory=[];
  const dir=path.join(root,'assets','live2d');
  for(const [id,relative] of Object.entries(config?.models||{})){
    try{
      if(!/^[a-z][a-z0-9_]*$/.test(id)||id==='constructor') throw Error('模型 ID 无效');
      const file=localFile(dir,relative,/\.model3\.json$/i);
      const manifest=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/, ''));
      const ref=manifest.FileReferences;
      const check=(value,re)=>localFile(path.dirname(file),value,re);
      check(ref.Moc,/\.moc3$/i);
      if(!Array.isArray(ref.Textures)||!ref.Textures.length)throw Error('缺少贴图');
      for(const texture of ref.Textures)check(texture,/\.png$/i);
      for(const name of ['Physics','Pose','DisplayInfo','UserData']){
        if(ref[name])check(ref[name],/\.json$/i);
      }
      const names=new Set();
      for(const entry of ref.Expressions||[]){
        check(entry.File,/\.exp3\.json$/i);
        names.add(entry.Name);
      }
      for(const group of Object.values(ref.Motions||{})){
        for(const entry of group){
          check(entry.File,/\.motion3\.json$/i);
          if(entry.Sound)check(entry.Sound,/\.(wav|ogg|mp3|m4a)$/i);
        }
      }
      for(const [tag,value] of Object.entries(config.expressions||{})){
        if(value&&!names.has(value))warnings.push(id+' / '+tag+' 未匹配表情');
      }
      const mapped=Object.entries(config.motions||{});
      if(config.idle_motion!=null)mapped.push(['idle_motion',config.idle_motion]);
      for(const [tag,value] of mapped){
        const spec=motion(value);
        if (!spec||!Object.hasOwn(ref.Motions||{},spec.group)||!ref.Motions[spec.group][spec.index])
          warnings.push(id+' / '+tag+' 未匹配动作组或索引');
      }
      const groups=Array.isArray(manifest.Groups)?manifest.Groups:[];
      const parameters=key=>groups.filter(g=>g?.Target==='Parameter'&&g.Name===key&&Array.isArray(g.Ids))
        .flatMap(g=>g.Ids).filter(s=>typeof s==='string');
      inventory.push({id,expressions:[...names],motions:Object.entries(ref.Motions||{}).map(([group,list])=>({
        group,indices:list.map((_,i)=>i)
      })),lipSync:parameters('LipSync'),eyeBlink:parameters('EyeBlink')});
      models[id]=pathToFileURL(file).href;
    }catch(err){
      problems.push(id+' / '+(err.code==='ENOENT'?'缺少入口或引用文件':err.name==='Error'?err.message:'模型清单格式错误'));
    }
  }
  const missing=libraries.filter(name=>{
    try{localFile(path.join(root,'vendor'),name,/\.js$/);return false;}catch{return true;}
  });
  return {models,problems,warnings,missing,inventory};
}
module.exports={inspect};
