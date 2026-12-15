'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {validate} = require('../main/characterReader');
const template = require('../characters/template.json');
const [id, value] = process.argv.slice(2);
const copyDefault = value === '--from-template';
const name = copyDefault ? template.name : value;
if (!id || !name || id === template.id || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) ||
    name.length>40 || /[\r\n<>]/.test(name) || !name.trim()) {
  console.error('示例：npm run character -- sora 空 或 npm run character -- demo --from-template（请使用新的小写 ID）');
  process.exit(1);
}
const card = validate(copyDefault ? {...template,id} : {
  id,name,examples:[],greeting:'こんにちは。今日はどんな一日？',greetingZh:'你好，今天过得怎么样？',
  live2d:{default_outfit:'normal',models:{},outfit_groups:[{id:'classic',label:'默认'}],outfits:{},expressions:{},motions:{}},
  persona:'あなたは'+name+'。友人と気軽に会話します。過去の話は確認できたことだけに限ります。'});
const file=path.join(__dirname,'../characters/local.json');
try {
  fs.writeFileSync(file,JSON.stringify(card,null,2)+'\n',{flag:'wx'});
  console.log('已创建 characters/local.json。编辑角色设定后重启，每个 ID 使用独立的服务设置和记忆。');
} catch {
  console.error('未写入。请检查目录权限和已有 local.json，脚本不会覆盖。');
  process.exitCode=1;
}
