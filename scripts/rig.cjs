'use strict';
// Offline export. Read the public controller, never textures, Cubism data, API settings or audio.
const fs = require('node:fs');
const path = require('node:path');
const plan = require('../renderer/rigPlan');
const presets = require('../renderer/facePresets');
const bindings = require('../main/stageBindings');
const {parseDocument} = require('../main/characterReader');

const key = n => String(n).padStart(2,'0');
const fixed = n => Number(n.toFixed(7));
const csv = rows => '\uFEFF' + rows.map(row=>row.map(value=>{
  let raw=String(value);
  if (typeof value==='string' && /^\s*[=+@-]/.test(raw)) raw="'"+raw;
  return '"'+raw.replaceAll('"','""')+'"';
}).join(',')).join('\r\n')+'\r\n';

function columns(config,poses){
  const axes=bindings.specification(config).filter(a=>Object.hasOwn(poses[0].values,a.name));
  if(!axes.length)throw Error('没有启用可导出的神态参数');
  const controls=axes.filter(a=>a.name!=='ParamMouthOpenY');
  if(!controls.length)throw Error('请至少启用一条可用的表情参数');
  return {axes,controls};
}
function mapped(axis,values){
  return fixed(bindings.convert(axis.name,axis,values[axis.name]));
}
function expression(pose,controls){
  return {Type:'Live2D Expression',FadeInTime:0,FadeOutTime:0,
    Parameters:controls.map(axis=>({Id:axis.id,Value:mapped(axis,pose.values),Blend:'Overwrite'}))};
}

function motion(samples,controls){
  let segments=0;
  const Curves=controls.map(axis=>{
    const values=samples.map(v=>mapped(axis,v));
    const points=[0,values[0]];
    for(let i=1;i<values.length;i++){
      if(i<values.length-1 && values[i]===values[i-1] && values[i]===values[i+1])continue;
      points.push(axis.step?2:0,fixed(i/60),values[i]);
      segments++;
    }
    return {Target:'Parameter',Id:axis.id,Segments:points};
  });
  return {Version:3,Meta:{Duration:(samples.length-1)/60,Fps:60,Loop:false,AreBeziersRestricted:true,
    FadeInTime:0,FadeOutTime:0,CurveCount:Curves.length,TotalSegmentCount:segments,
    TotalPointCount:segments+Curves.length,UserDataCount:0,TotalUserDataSize:0},Curves,UserData:[]};
}
function stageConfig(slots,source){
  return {live2d:{
    default_outfit:'normal',models:{normal:'normal/model.model3.json'},
    outfit_groups:[{id:'classic',label:'默认'}],
    outfits:{normal:{label:'常服',short:'常服',group:'classic',stage:'CASUAL'}},
    expressions:{},motions:{},idle_motion:null,
    parameters:source.parameters||{},lip_sync:source.lip_sync||{gain:1,threshold:0.018,rate:1},
    performance:{...source.performance,slots}
  }};
}
function build(slots,config={}){
  if(![39,28].includes(slots))throw Error('请选择 39 或 28 项表');
  const files=new Map();
  const json=(name,value)=>files.set(name,JSON.stringify(value,null,2)+'\n');
  const poses=plan.stills(slots,config.performance);
  const {axes,controls}=columns(config,poses);
  const profile=presets.profile(slots);
  const fragment={Expressions:[],Motions:{Reactions:[]}};
  files.set('parameters.csv',csv([
    ['标准参数','模型中的 ID','原下限','原上限','映射起点','映射终点','平视定格','类型'],
    ...axes.map(a=>[a.name,a.id,a.lo,a.hi,a.min,a.max,mapped(a,poses[0].values),
      a.step?'整数互斥':a.name==='ParamMouthOpenY'?'语音独立控制':'连续'])
  ]));
  files.set('faces.csv',csv([
    ['编号','名称','进入帧数','进入毫秒',...axes.map(a=>a.id)],
    ...poses.map(p=>[key(p.id),p.name,p.frames,fixed(p.frames*1000/60),...axes.map(a=>mapped(a,p.values))])
  ]));
  for(const pose of poses){
    const Name='F'+key(pose.id);
    const File='expressions/'+Name+'.exp3.json';
    fragment.Expressions.push({Name,File});
    json(File,expression(pose,controls));
  }
  const rows=[['动作组索引','标签','神态','名称','头肩比例','红晕比例','移目','点头','侧倾','保持毫秒','回落标签','回落编号','动作']];
  for(const tag of Object.keys(profile.routes)){
    const {cue,samples}=plan.reaction(slots,tag,config.performance);
    const idx=fragment.Motions.Reactions.length;
    const File='reactions/'+key(idx)+'-'+tag+'.motion3.json';
    rows.push([idx,tag,key(cue.face.id),cue.face.name,cue.weight,cue.color,cue.glance,cue.pitch,cue.roll,
      cue.hold||'',cue.release,cue.release?key(profile.resolve(cue.release).face.id):'',cue.gesture]);
    fragment.Motions.Reactions.push({File,FadeInTime:0,FadeOutTime:0});
    files.set(File,JSON.stringify(motion(samples,controls))+'\n');
  }
  files.set('reactions.csv',csv(rows));
  json('file-references.json',fragment);
  const stage=stageConfig(slots,config);
  const md='# 自制模型的 Live2D 配置\n\n模型入口相对于 assets/live2d。请在「环境 → 镜头 → 表情与动作」开启参数联动。\n\n```json\n'+JSON.stringify(stage,null,2)+'\n```\n';
  parseDocument(md,'live2d');
  files.set('live2d.md',md);
  files.set('README.md',[
    '# '+slots+' 项神态与 '+(rows.length-1)+' 条动态反应',
    '',
    '1. 按 parameters.csv 建立参数与互斥部件。用 faces.csv 检查每个定格。编号从 00 开始，默认平视的俯仰偏移已经算入，请勿再加一次。',
    '2. 使用 Amadeus 时，把自己导出的模型放到 assets/live2d/normal/。先备份原配置，再按 live2d.md 合并模型入口和参数。无需加载下面的独立表情和动作。打开参数联动，点击「检查模型绑定」。',
    '3. 另用兼容播放器时，在模型的副本中放入 expressions、reactions 目录。把 file-references.json 的 Expressions 数组和 Motions.Reactions 组并入现有 .model3.json 的 FileReferences。保留 Moc、Textures 和已有引用，同名时先改名。用支持的实际参数 ID，并停用重叠的自动控制。',
    '4. expressions 供单独定格，reactions 供单独播放。播放动作前清除定格，停用自动眨眼与视线跟随。两组均给语音保留张口轴。动作按 60 帧每秒采样，2.2 秒后回正，单段长 3 秒。实时对话由语音时钟控制。',
    '5. 文件包含参数和曲线。网格、蒙版、关键形变、物理及贴图需要在建模工程中完成。详见源码 docs/RIG.md。'
  ].join('\n')+'\n');
  return files;
}

// Write only to a fresh directory. Never patch the user's model or detach an existing setup.
function write(slots,config={},root=path.resolve(__dirname,'..')){
  const files=build(slots,config);
  const dir=fs.mkdtempSync(path.join(root,'rig-'+slots+'-'));
  for(const [name,data] of files){
    const file=path.join(dir,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data,{flag:'wx'});
  }
  return dir;
}
if(require.main===module){
  try {
    const [raw='39',flag,file,...rest]=process.argv.slice(2);
    if(!['39','28'].includes(raw)||rest.length||(flag!==undefined&&(flag!=='--stage'||!file)))
      throw Error('用法 npm run rig -- 39 或 npm run rig -- 28 --stage config/live2d.md');
    let config={};
    if(file){
      if(!/^config\/(?:id-[a-z][a-z0-9_-]{0,39}\/)?live2d\.md$/.test(file))
        throw Error('请指定项目 config 目录下的 live2d.md，路径使用正斜杠');
      const selected=path.resolve(__dirname,'..',file);
      const stat=fs.lstatSync(selected);
      if(!stat.isFile()||stat.size>256000||path.relative(selected,fs.realpathSync(selected))!=='')
        throw Error('请使用普通配置文件');
      config=parseDocument(fs.readFileSync(selected,'utf8'),'live2d');
    }
    const slots=Number(raw);
    const dir=write(slots,config);
    console.log('已导出 '+slots+' 项神态、'+Object.keys(presets.profile(slots).routes).length+' 段动作和三份参数表。');
    console.log('请打开 '+path.join(dir,'README.md'));
  } catch(err){
    console.error('无法导出。',err.code?'请检查配置文件和目录权限。':err.message);
    process.exitCode=1;
  }
}
module.exports={build,write};
