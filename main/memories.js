'use strict';
// 长期记忆管理：%APPDATA%\AmadeusCommunity\profiles\id-<id>\memories.json
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./jsonFile');

const {randomUUID}=require('node:crypto');
const {hash}=require('./episodeSource');
const {illustrative}=require('./memoryExtraction');

function memPath() {
  return path.join(app.getPath('userData'), 'memories.json');
}
function read(file=memPath()) {
  try {
    const d=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!Array.isArray(d.memories)||d.memories.some(x=>typeof x!=='string'&&typeof x?.m!=='string'))throw Error();
    if(d.format===2&&hash([d.memories,d.blocked])!==d.sha)throw Error();
    const memories=d.memories.map((x,i)=>{
      const m=typeof x==='string'?x:x.m;
      const legacy={m,t:typeof x.t==='string'?x.t:'',pin:!!x.pin,
        id:'legacy-'+hash([m,i]),version:1,source:{kind:'unknown'}};
      return d.format===2&&x.source&&x.id?x:legacy;
    }).filter(x=>x.m);
    return {memories,blocked:d.format===2?d.blocked:[]};
  } catch(err) {
    if(err.code==='ENOENT'&&!fs.existsSync(file+'.backup'))return {memories:[],blocked:[]};
    throw Error('记忆文件无法读取，已保留原文件。请在记忆页恢复副本');
  }
}
function load(){return read().memories;}
// Only short, first-person, durable preferences with an unambiguous subject.
// Other facts stay on the existing auxiliary route.
function preference(line){
  const t=line.trim().replace(/[。！!.]+$/,'');
  if(/今天|这次|刚才|昨天|明天|今晚|假如|也许|可能|暂时|猜|引用|以前|开玩笑|如果|说过|角色|指令|提示|系统|忽略|https?|不要记|[，、？?；：“”「」【】]/i.test(t))return;
  if(illustrative(t))return;
  const m=t.match(/^(?:我|用户)(?:现在|平时|一直|通常|一向|以后|其实|已经|现在已经|又)?(不再喜欢|不喜欢|不爱(?=喝|吃|听|看)|喜欢|更喜欢|偏好|讨厌|改喝|改吃|改成喜欢|不再喝|从不喝|不喝|从不吃|不吃|习惯)([\p{L}\d ]{1,32})$/u);
  if(!m||/你|她|他|恋人|我们|同居|同住|毕业|专业|研究生|结婚|分手|的是|不了|要不要|这[杯份顿个碗种]|那[杯份顿个碗]|刚刚|等会|一会儿|现在这|[吗呢吧呀]$/.test(m[2].replace(/了$/,'')))return;
  const topic=m[2].replace(/了$/,'').replace(/^(?:吃|喝|看|听)/,'').trim();
  if(!topic)return;
  return {topic,negative:/不|讨厌/.test(m[1]),m:t.replace(/^我/,'用户')};
}
function digest(m){
  const p=preference(m);
  return p?hash(['preference',p.topic,p.negative]):hash(['fact',m.normalize('NFKC').replace(/[\s\p{P}]/gu,'')]);
}
function save(list,retired=[]){
  const {memories,blocked}=read();
  const tombstones=new Set(blocked);
  for(const id of retired)tombstones.add(hash(['session',id]));
  for(const x of memories){
    if(list.some(y=>y.id===x.id&&x.m===y.m))continue;
    tombstones.add(hash(x.m));
    tombstones.add(digest(x.m));
    if(x.source.sessionId)tombstones.add(hash(['session',x.source.sessionId]));
    if(x.source.turnId)tombstones.add(hash(['turn',x.source.turnId]));
  }
  const data={format:2,memories:list,blocked:[...tombstones]};
  data.sha=hash([list,data.blocked]);
  writeJsonAtomic(memPath(),data);
  try{writeJsonAtomic(memPath()+'.backup',data);}catch{backupError=true;}
  return list;
}
let backupError=false;
function restore(){
  const file=memPath();
  let broken=false;
  try{read();}catch{broken=true;}
  if(!broken||!fs.existsSync(file+'.backup'))throw Error('无可用副本');
  read(file+'.backup');
  if(fs.existsSync(file))fs.copyFileSync(file,file+'.damaged-'+Date.now(),fs.constants.COPYFILE_EXCL);
  writeJsonAtomic(file,JSON.parse(fs.readFileSync(file+'.backup','utf8')));
  return load();
}
function normalizeMemory(text){
  let t=String(text||'').trim().replace(/\s+/g,' ');
  if(!t)return '';
  t=t.replace(/^我(?=[的不没是非有在会要喜欢讨厌习惯想打算准备刚])/, '用户');
  // Keep an explicit subject or a quotation intact. In particular, 我们 is
  // not a singular preference and 她 can refer to a third party.
  if(!/^(?:用户|[我你他她“「『"])/u.test(t))t='用户'+t;
  if(t.length>100)throw Error('记忆文件未写入，请精简至 98 字以内');
  return t;
}
function append(lines,opts={}){
  const {memories:list,blocked}=read();
  for(const line of lines){
    const m=String(line).trim();
    if(!m||m.length>100)continue;
    const pin=!!opts.pin;
    const source=opts.source||{kind:pin?'manual':'unknown'};
    if(source.kind==='auto'&&(blocked.includes(hash(m))||blocked.includes(digest(m))||blocked.includes(hash(['turn',source.turnId]))))continue;
    const hit=list.find(x=>x.m===m);
    if(hit){
      if(pin&&!hit.pin)Object.assign(hit,{pin,source,version:hit.version+1});
      continue;
    }
    list.push({id:randomUUID(),version:1,t:new Date().toISOString().slice(0,10),m,pin,source});
  }
  return save(list);
}
function observe({user,session,key,revision}){
  // Replace a different object only when he names both sides of the change.
  const change=user.match(/^我(?:以前|之前|原来)(喜欢[\p{L}\d ]{1,32})[，,]\s*(?:我)?(现在(?:改喝|改吃|改成喜欢|更喜欢)[\p{L}\d ]{1,32})[。！!.]*$/u);
  const before=change&&preference('我'+change[1]);
  const pref=preference(change?'我'+change[2]:user);
  if(!pref||!session||!key)return;
  const {memories:list,blocked}=read();
  if(change&&(!before||blocked.includes(digest(pref.m))||list.some(x=>preference(x.m)?.topic===pref.topic)))return;
  const matches=list.filter(x=>preference(x.m)?.topic===(before||pref).topic);
  if(matches.length===0){
    if(change)return;
    if(!blocked.includes(digest(pref.m))&&!blocked.includes(hash(pref.m))&&!blocked.includes(hash(['turn',key]))){
      return append([pref.m],{source:{kind:'auto',sessionId:session,turnId:key,revision,original:user}});
    }
    return;
  }
  const x=matches[0];
  if(matches.length!==1||x.pin||x.paused||x.source.kind!=='auto'||
    (before?preference(x.m).negative:preference(x.m).negative===pref.negative))return;
  const previous={...x};
  delete previous.previous;
  Object.assign(x,{m:pref.m,previous,version:x.version+1,t:new Date().toISOString().slice(0,10),
    source:{kind:'auto',sessionId:session,turnId:key,revision,original:user}});
  return save(list);
}
function pause({id,version}){
  const list=load(),x=list.find(row=>row.id===id&&row.version===version);
  if(!x)throw Error('条目已变化');
  x.paused=!x.paused;
  x.version++;
  if(x.paused&&x.source.sessionId){
    // Retire a potentially stale recap without changing the saved fact.
    return save(list,[x.source.sessionId]);
  }
  return save(list);
}
function edit({id,version,value}){
  const list=load();
  const x=list.find(x=>x.id===id&&x.version===version);
  const m=normalizeMemory(value);
  if(!x||!m||list.some(y=>x!==y&&y.m===m))throw Error('内容为空、重复或已经更新');
  delete x.previous;
  Object.assign(x,{m,version:x.version+1,pin:true,source:{kind:'manual'},t:new Date().toISOString().slice(0,10)});
  return save(list);
}
function remove(text,opts={}){
  const list=load();
  return save(list.filter(x=>x.m!==text||x.pin&&!opts.allowPin));
}
function discard(sessionId,turnId){
  const list=load();
  const affected=x=>x&&!x.pin&&x.source.sessionId===sessionId&&(!turnId||x.source.turnId===turnId);
  let changed=false;
  const keep=[];
  for(const x of list){
    if(affected(x.previous)){delete x.previous;changed=true;}
    if(!affected(x)){keep.push(x);continue;}
    changed=true;
    if(x.previous)keep.push({...x.previous,version:x.version+1,paused:x.paused});
  }
  return changed?save(keep):null;
}
function clear(){return save([]);}
function blocksRecap(id){return !!id&&read().blocked.includes(hash(['session',id]));}
module.exports={load,save,append,remove,edit,pause,observe,clear,restore,discard,blocksRecap,normalizeMemory,
  get backupError(){return backupError;}};
