'use strict';
const fs = require('node:fs');
const path = require('node:path');
const bindings = require('./stageBindings');
const root = path.resolve(__dirname, '..');
const local = path.join(root, 'characters', 'local.json');
const defaults = path.join(root, 'config');
const template = require('../characters/template.json');
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const fields = ['id', 'name', 'persona', 'examples', 'greeting', 'greetingZh'];

function validateCard(card) {
  if (!record(card) || typeof card.id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(card.id) ||
      typeof card.name !== 'string' || !card.name.trim() || card.name.length > 60 ||
      typeof card.persona !== 'string' || !card.persona.trim() ||
      !Array.isArray(card.examples) || card.examples.some(s => typeof s !== 'string') ||
      card.persona.length + card.examples.join('').length > 12000)
    throw Error('请检查角色的 id、name、persona 和 examples');
  for (const key of ['greeting', 'greetingZh']) {
    if (card[key] != null && typeof card[key] !== 'string') throw Error('问候语必须是字符串');
  }
  return Object.fromEntries(fields.filter(k => Object.hasOwn(card, k)).map(k => [k, card[k]]));
}

function emptyStage() {
  return {default_outfit:'normal', models:{}, outfit_groups:[{id:'classic',label:'默认'}],
    outfits:{}, expressions:{}, motions:{}};
}
function validateStage(l) {
  if (!record(l) || ![l.models, l.expressions, l.outfits, l.motions].every(record) ||
      !Array.isArray(l.outfit_groups) || !l.outfit_groups.length ||
      l.outfit_groups.some(g => !g?.id || !g?.label) ||
      Object.values(l.outfits).some(o => !o?.label || !l.outfit_groups.some(g => g.id === o.group)) ||
      Object.values(l.expressions).some(e => typeof e !== 'string' && e !== null))
    throw Error('请检查 live2d 的结构、分组与映射');
  bindings.validate(l);
  if (l.skip_blink !== undefined && (!Array.isArray(l.skip_blink) || l.skip_blink.some(s => typeof s !== 'string')))
    throw Error('skip_blink 应填写表情名数组');
  return l;
}
function validateVoice(voice) {
  if (!record(voice) || Object.keys(voice).some(k => k !== 'reference_id') ||
      typeof voice.reference_id !== 'string' || voice.reference_id.length > 128)
    throw Error('voice 仅接受 reference_id，服务密钥请在应用设置中输入');
  return voice;
}

// Read a single JSON block. Markdown prose never enters the character prompt or a service request.
function parseDocument(text, key) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const starts = lines.flatMap((s,i) => /^ {0,3}\x60{3}json[ \t]*$/i.test(s) ? [i] : []);
  if (starts.length !== 1) throw Error('请保留一个标为 json 的代码块');
  const first = starts[0] + 1;
  const last = lines.findIndex((s,i) => i >= first && /^ {0,3}\x60{3}[ \t]*$/.test(s));
  if (last < 0) throw Error('请补全 JSON 代码块的结束行');
  let data;
  try { data = JSON.parse(lines.slice(first, last).join('\n')); }
  catch { throw Error('代码块中的 JSON 格式错误，请检查引号和逗号'); }
  if (!record(data) || Object.keys(data).length !== 1 || !Object.hasOwn(data,key))
    throw Error('JSON 顶层只应包含 ' + key);
  return key === 'voice' ? validateVoice(data.voice) : validateStage(data.live2d);
}
function document(dir, key, optional) {
  const file = path.join(dir, key + '.md');
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat && optional) return key === 'voice' ? undefined : emptyStage();
  const label = path.relative(root,file).replaceAll('\\','/');
  if (!stat?.isFile() || stat.size > 256000) throw Error('请检查 ' + label + ' 是否为有效的小型文件');
  try { return parseDocument(fs.readFileSync(file, 'utf8'), key); }
  catch (err) { throw Error(label + '  ' + err.message); }
}

function readConfig(dir, optional = false) {
  const stat = fs.lstatSync(dir, {throwIfNoEntry:false});
  if (!stat && optional) return {live2d:emptyStage(),voice:undefined};
  if (!stat?.isDirectory() || path.relative(dir, fs.realpathSync(dir)) !== '')
    throw Error('请使用本项目内的普通配置目录');
  return {live2d:document(dir,'live2d',optional), voice:document(dir,'voice',optional)};
}
function readTemplate() {
  if (Object.keys(template).some(k => !fields.includes(k)))
    throw Error('默认人设卡仅保存文字字段，请将舞台与配音放在 config 下的 Markdown 中');
  return {card:validateCard(structuredClone(template)), ...readConfig(defaults)};
}

// Load once. Each custom ID has its own configuration, independent of the default character.
function read(file = local) {
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat) {
    const result = readTemplate();
    const entry = 'normal/model.model3.json';
    if (file === local && !Object.hasOwn(result.live2d.models,'normal') &&
        fs.existsSync(path.join(root,'assets','live2d',entry))) result.live2d.models.normal = entry;
    return result;
  }
  if (!stat.isFile() || stat.size > 256000) throw Error('角色卡应为小于 256 KB 的普通文件');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); }
  catch { throw Error('请检查本地人设卡的 UTF-8 编码与 JSON 格式'); }
  const card = validateCard(raw);
  if (card.id === template.id) throw Error('自定义角色请使用独立的 id，模板 ID 已保留');
  // Pre-0.2.1 cards keep their own complete bindings. Never migrate or rewrite them on startup.
  if (Object.hasOwn(raw,'live2d') || Object.hasOwn(raw,'voice')) {
    return {card,live2d:validateStage(raw.live2d),
      voice:raw.voice === undefined ? undefined : validateVoice(raw.voice)};
  }
  const folder = file === local ? defaults : path.join(path.dirname(file),'config');
  return {card, ...readConfig(path.join(folder,'id-' + card.id), true)};
}
module.exports = {read,readTemplate,validateCard,validateStage,validateVoice,parseDocument,emptyStage};
