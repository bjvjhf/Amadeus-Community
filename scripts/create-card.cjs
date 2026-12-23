'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {validateCard, readTemplate, emptyStage, parseDocument} = require('../main/characterReader');
const template = require('../characters/template.json');
const [id,value] = process.argv.slice(2);
const copy = value === '--from-template';
const name = copy ? template.name : value;
if (!id || !name || id === template.id || !/^[a-z][a-z0-9_-]{0,39}$/.test(id) ||
    name.length > 40 || /[\r\n<>]/.test(name) || !name.trim()) {
  console.error('请使用新的小写 ID。示例 npm run character -- sora 空 或 npm run character -- demo --from-template');
  process.exit(1);
}
const root = path.resolve(__dirname,'..');
const config = path.join(root,'config');
const dir = path.join(config,'id-' + id);
const file = path.join(root,'characters','local.json');

function markdown(key, data) {
  const intro = key === 'voice'
    ? '配音设置\n\nreference_id 只预填声线。密钥请在应用中填写，已保存的设置优先。'
    : 'Live2D 舞台设置\n\n模型路径相对 assets/live2d。请按 docs/LIVE2D.md 绑定模型，按 docs/RIG.md 检查神态。';
  const text = '# ' + intro + '\n\n```json\n' + JSON.stringify({[key]:data},null,2) + '\n```\n';
  parseDocument(text,key);
  return text;
}
function create() {
  for (const parent of [config,path.dirname(file)]) {
    if (!fs.lstatSync(parent).isDirectory() || path.relative(parent,fs.realpathSync(parent)) !== '')
      throw Error('请检查项目目录');
  }
  if (fs.lstatSync(file,{throwIfNoEntry:false}) || fs.lstatSync(dir,{throwIfNoEntry:false}))
    throw Error('配置已存在');
  const {card, live2d, voice} = copy ? readTemplate() : {
    card:{name, examples:[], greeting:'こんにちは。今日はどんな一日？', greetingZh:'你好，今天过得怎么样？',
      persona:'あなたは'+name+'。友人と気軽に会話します。過去の話は確認できたことだけに限ります。'},
    live2d:emptyStage(), voice:{reference_id:''}
  };
  const files = [
    [path.join(dir,'live2d.md'), markdown('live2d',live2d)],
    [path.join(dir,'voice.md'), markdown('voice',voice)],
    [file, JSON.stringify(validateCard({...card,id}),null,2)+'\n']
  ];
  // Install the text card last. Never replace an existing card or config directory.
  fs.mkdirSync(dir);
  const written = [];
  try {
    for (const [target,content] of files) {
      const fd = fs.openSync(target,'wx');
      written.push(target);
      try { fs.writeFileSync(fd,content); } finally { fs.closeSync(fd); }
    }
  } catch (error) {
    for (const target of written.reverse()) fs.unlinkSync(target);
    fs.rmdirSync(dir);
    throw error;
  }
  console.log('已创建 characters/local.json 和 config/id-' + id + '/ 下的 live2d.md、voice.md。重启后使用独立资料。');
}
try { create(); }
catch {
  console.error('创建失败。请检查人设、配置和写入权限。不会覆盖已有 local.json 或 config/id-' + id + '/。');
  process.exitCode=1;
}
