'use strict';
const fs=require('node:fs');
const path=require('node:path');
const template=require('../characters/template.json');

function validate(card) {
  if(!/^[a-z][a-z0-9_-]{0,39}$/.test(card?.id||'') || typeof card.id!=='string' ||
     !card.name?.trim() || card.name.length>60 ||
     typeof card.persona!=='string' || !card.persona.trim() ||
     !Array.isArray(card.examples) || card.examples.some(s=>typeof s!=='string') ||
     card.persona.length+card.examples.join('').length>12000)
    throw Error('请检查 id、name、persona 和 examples');
  const record=v=>v && typeof v==='object'&&!Array.isArray(v);
  const l=card.live2d;
  if(!record(l)||![l.models,l.expressions,l.outfits,l.motions].every(record) ||
     !Array.isArray(l.outfit_groups)||!l.outfit_groups.length||
     l.outfit_groups.some(g=>!g?.id||!g?.label)||
     Object.values(l.outfits).some(o=>!o?.label||!l.outfit_groups.some(g=>g.id===o.group))||
     Object.values(l.expressions).some(e=>typeof e!=='string'&&e!==null))
    throw Error('请保留模板的 live2d 结构，检查分组与映射');
  require('./stageBindings').validate(l);
  if(l.skip_blink!==undefined && (!Array.isArray(l.skip_blink)||l.skip_blink.some(s=>typeof s!=='string')))
    throw Error('skip_blink 应填写表情名数组');
  if(card.voice!==undefined && (!record(card.voice)||Object.keys(card.voice).some(k=>k!=='reference_id')||
      typeof card.voice.reference_id!=='string'||card.voice.reference_id.length>128))
    throw Error('voice 仅填写 reference_id，服务密钥请在设置界面输入');
  for(const key of ['greeting','greetingZh'])if(card[key]!=null&&typeof card[key]!=='string')throw Error('问候语必须是字符串');
  return card;
}

// Resolve once at startup so a mid-session edit cannot redirect another character's memories.
const local=path.resolve(__dirname,'../characters/local.json');
function read(file=local){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat){
    // Adding the standard local package keeps the current profile and never touches its settings.
    const entry='normal/model.model3.json';
    if(file===local && fs.existsSync(path.resolve(__dirname,'../assets/live2d',entry))){
      const card=structuredClone(template);
      card.live2d.models.normal=entry;
      return validate(card);
    }
    return validate(template);
  }
  if(!stat.isFile()||stat.size>256000)throw Error('角色卡应为小于 256 KB 的普通文件');
  const card=validate(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
  if(card.id===template.id)throw Error('自定义角色请使用独立的 id，模板 ID 已保留');
  return card;
}
module.exports={read,validate};
