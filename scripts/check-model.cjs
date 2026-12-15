'use strict';
const path=require('node:path');

const root=path.resolve(__dirname,'..');
let card;
try { card=require('../main/characterReader').read(); }
catch { console.error('请检查 characters/local.json，确保沿用模板结构、使用新的小写英文 ID。');process.exit(1); }
if(!Object.keys(card.live2d.models).length){
  console.log('无模型模式。文字、语音和日记不需要角色素材。');
}else{
  const {inspect}=require('../main/modelFiles');
  const {models,problems,warnings,missing,inventory}=inspect(root,card.live2d);
  if(process.argv.includes('--list'))console.log(JSON.stringify(inventory,null,2));
  for(const name of missing)problems.push('缺少 vendor/'+name);
  if(!Object.hasOwn(models,card.live2d.default_outfit))problems.push('default_outfit 没有对应的可用模型');
  for(const msg of [...problems,...warnings])console.error(msg);
  if(problems.length||warnings.length)process.exitCode=1;
  console.log('通过文件检查的模型数量',Object.keys(models).length);
}
