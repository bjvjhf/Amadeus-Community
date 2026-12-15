'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {writeJsonAtomic,writeTextAtomic}=require('./jsonFile');
const {hash,snapshot,segment,parse,overlap,diaryTitle}=require('./episodeSource');
const recall=require('./recall');
const budget=require('./memoryBudget');
const together=require('./together');
const growth=require('./relationshipGrowth');
const revision=require('./diaryRevision');
const {diaryLimit}=require('./episodeFormat');
const agreements=require('./agreements');
const {randomUUID}=require('node:crypto');

const statuses=['pending','deferred','done','cancelled'];
const current=r=>{const {undo,...rest}=r;return rest;};
const equivalent=(a,b)=>a.kind===b.kind&&a.text.replace(/[\s，。,.！!]/g,'')===b.text.replace(/[\s，。,.！!]/g,'');
// Persist only known categories. Provider and JSON errors may contain private material.
function failureReason(err,step){
  const message=String(err?.message||'');
  const status=message.match(/^LLM HTTP (\d{3})$/)?.[1];
  if(status){
    const hint=({
      400:'辅助服务拒绝了请求，请检查模型和接口设置',401:'请核对辅助模型的密钥',
      402:'请检查辅助服务的余额或额度',403:'辅助模型访问受限，请检查权限',
      404:'请核对辅助服务地址和模型名称',429:'辅助服务限流或额度不足，请稍后再试'
    })[status]||'辅助服务暂时未能处理请求';
    return hint+'（HTTP '+status+'）';
  }
  if(step==='save')return '整理结果未写入，请检查磁盘空间和写入权限';
  if(err?.name==='TimeoutError'||/timeout|timed.out/i.test(message))return '辅助服务响应超时，请稍后再试';
  if(/incomplete: length/.test(message))return '辅助模型的输出达到上限，结果被截断';
  if(/content_filter/.test(message))return '辅助服务未允许返回整理结果';
  if(message==='episode-empty')return '辅助模型没有返回整理正文';
  if(message==='episode-json')return '日记格式有误，内容不完整或含多份结果';
  if(message==='episode-structure')return '回复格式中找不到一篇完整的日记';
  if(message==='episode-source')return '随笔中找不到本批原文的线索';
  if(message==='episode-summary')return '未收到能保存的随笔或摘要';
  if(message==='episode-plans')return '约定列表的格式有误';
  if(message==='长度错误')return '辅助模型返回的摘要或约定过长';
  if(step==='parse'||err instanceof SyntaxError)return '辅助模型的回复格式无法识别';
  if(/LLM (stream|response)/.test(message))return '辅助服务没有返回完整结果';
  if(/ERR_|fetch failed|network/i.test(message))return '无法连接辅助服务，请检查网络';
  return '辅助请求未完成，请检查辅助引擎设置和网络';
}
function checked(file){
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const r=data.record;
  if(data.format!==1 || hash(r)!==data.sha || !r?.id || !Array.isArray(r.items) ||
      !Array.isArray(r.turns)||!Array.isArray(r.covered))throw Error('回忆校验失败');
  return r;
}
function markdown(r){
  const parts=r.items.filter(x=>x.kind==='event'&&x.diary&&!x.review&&!x.invalid);
  if(!parts.length)return '';
  const title=parts[0].title||r.title.replace(/[\r\n]+/g,' ').trim();
  return '# '+title+'\n\n'+parts.map(x=>x.diary).join('\n\n')+'\n';
}
const normalizeView=text=>text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trimEnd();
function sameView(text,expected,r){
  const actual=normalizeView(text);
  if(actual===normalizeView(expected))return true;
  // The old empty export contained only the session heading and a version line.
  return !expected&&!!r?.title&&actual==='# '+r.title.replace(/[\r\n]+/g,' ').trim()+'\n\n版本 2';
}

class EpisodeStore {
  constructor(profile,llm){
    this.dir=path.join(profile,'episodes');

    this.profile=new (require('./currentProfile').CurrentProfile)(this.dir);
    this.llm=llm;
    this.records=new Map();
    this.blockedPlans=new Set();
    this.retired=new Map();
    this.jobs=new Map();
    // At most one unpublished, in-memory revision per conversation.
    this.drafts=new Map();
    this.bad=new Set();
    this.conflicts=new Set();
    this.options=path.join(this.dir,'preferences.json');
    this.generation=0;
    this.local=false;
    this.writer='auto';
    this.trace=null;
    this.recent=[];
    this.profile.base='';
    try{
      if(fs.existsSync(this.options)){
        const prefs=JSON.parse(fs.readFileSync(this.options,'utf8'));
        this.local=prefs.local!==false;
        if(['auto','primary','aux'].includes(prefs.writer))this.writer=prefs.writer;
      }
      for(const f of fs.existsSync(this.dir)?fs.readdirSync(this.dir):[]){
        if(!/^[a-f0-9]{64}\.json$/.test(f))continue;
        try{
          const r=checked(path.join(this.dir,f));
          if(hash(r.id)+'.json'!==f)throw Error();
          for(const key of r.blockedPlans||[])this.blockedPlans.add(key);
          if(r.removed&&r.blockedPlans?.length)this.retired.set(r.id,r.blockedPlans);
          if(!r.removed)this.records.set(r.id,r);
          if(r.viewHash)try{this.repairView(r);}catch{this.warning='日记副本未同步，请检查磁盘空间后重启。';}
        }catch{this.bad.add(f.slice(0,-5));}
      }
    }catch{this.local=true;this.warning='未能读取回忆目录或偏好，请检查文件权限';}
  }
  get core(){return this.profile.core;}
  saveProfile(args){
    this.profile.save(args);
    this.generation++;this.trace=null;
  }
  find(options){
    const rebuild=()=>{
      this.db=recall.build([],this.records.values());
      this.indexed=this.generation;
    };
    if(!this.db||this.indexed!==this.generation)rebuild();
    try{return recall.search(this.db,options);}
    catch{rebuild();return recall.search(this.db,options);}
  }
  prepare(options){
    const now=Date.now();
    const cooldown=new Set(this.recent.filter(x=>now-x.time<30*60*1000||x.session===options.session).map(x=>x.group));
    let match;
    try{match=this.find({...options,now,cooldown});}
    catch{match={reason:'索引不可用'};}
    const bond=this.bond();
    const ways=together.context(bond.active,options.input,{...options,core:this.core});
    const {identity}=require('./currentProfile');
    const facts=options.facts.filter(x=>!x.paused&&!identity.test(x.m)&&together.compatibleFact(options.input,x.m));
    const recap=identity.test(options.recap)||!together.compatibleFact(options.input,options.recap||'')?'':options.recap;
    // One relationship cue per turn. A specific, applicable habit takes precedence.
    const relationship=ways?'':growth.context(bond.growth.current,{...options,facts,core:this.core});
    const blocks=budget.compose({...options,recap,facts,core:this.core,match,ways,relationship});
    const hit=match.hit;
    const companion=blocks.paired?match.related:null;
    const source=blocks.provided?'已提供「'+hit.title+'」'+(hit.x.kind==='plan'?' · 待完成约定':' · 共同回忆')+
      '\n'+hit.x.text+'\n线索 · '+hit.clues.join('、'):'未提供往事 · '+(match.reason||'超出预算');
    const joined=companion?'\n同时提供「'+companion.title+'」 · '+(companion.x.kind==='plan'?'待完成约定':'相关日记'):'';
    let first=true;
    const generation=this.generation;
    const lengths=new Map(blocks.all.map(m=>[m,m.content]));
    blocks.guard=messages=>{
      if(blocks.background.length&&blocks.background[0].content!==this.core)throw Error('近况已更新，请重新发送');
      if(this.generation!==generation||options.stale()){
        for(let i=messages.length-1;i>=0;i--)if(lengths.has(messages[i])&&!blocks.background.includes(messages[i]))messages.splice(i,1);
      }
      const actual=messages.filter(m=>lengths.has(m));
      if(actual.some(m=>m.content!==lengths.get(m))||budget.size(actual)>blocks.limit)throw Error('记忆预算异常');
      if(first){
        first=false;
        const provided=blocks.provided&&actual.length===blocks.all.length;
        this.recent.unshift({time:now,session:options.session,group:provided?hit.group:''});
        this.recent.length=Math.min(this.recent.length,6);
        const applied=blocks.ways&&actual.includes(blocks.ways);
        const question=(options.input||'').trim().replace(/\s+/g,' ');
        const asked=question?'本轮提问 · '+question.slice(0,52)+(question.length>52?'…':'')+'\n':'';
        const detail=actual.length===blocks.all.length?source+joined+(blocks.diary?' · 已提供随笔正文':''):'记忆已更改，本轮只用背景';
        const related=blocks.relationship&&actual.includes(blocks.relationship);
        const influence=applied?'\n我们之间 · '+ways.selected.map(x=>x.label).join('、'):
          related?'\n我们之间 · '+'已提供你确认的那段话':'';
        blocks.trace=this.trace={source:provided?hit.source:null,relatedSource:provided?companion?.source:undefined,usesWays:!!(applied||related),message:asked+detail+influence+'\n记忆 '+budget.size(actual)+' / '+blocks.limit+' 字符 · 历史 '+budget.size(options.history)+
          ' 字符 · 检索额外请求 0 次。仅记录提供给模型的资料。'};
      }
    };
    blocks.guard.usage=u=>{
      if(!this.trace||this.trace!==blocks.trace)return;
      const value=v=>Number.isSafeInteger(v)&&v>=0?v:'未知';
      this.trace.usage='模型返回的用量 · 输入 '+value(u.prompt_tokens)+' / 输出 '+value(u.completion_tokens)+
        ' / 缓存命中 '+value(u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens)+' tokens';
    };
    return blocks;
  }
  file(id,ext='.json'){return path.join(this.dir,hash(id)+ext);}
  blocksRecap(id){
    return !!id&&(this.records.has(id)||this.bad.has(hash(id))||fs.existsSync(this.file(id))||
      this.blockedPlans.has(hash(['recap',id]))||this.linked(id).length>0);
  }
  repairView(r){
    const md=this.file(r.id,'.md'),body=r.removed?'':markdown(r);
    const actual=fs.existsSync(md)?fs.readFileSync(md,'utf8'):'';
    if(hash(actual)!==r.viewHash&&!sameView(actual,body,r)){
      if(actual&&hash(actual)!==r.previousView){
        this.conflicts.add(r.id);
        return;
      }
      if(body)writeTextAtomic(md,body);
      else fs.rmSync(md,{force:true});
    }
    const backup=this.file(r.id,'.backup');
    let good=false;
    try{good=hash(checked(backup))===hash(r);}catch{}
    if(!good)writeJsonAtomic(backup,{format:1,record:r,sha:hash(r)});
  }
  commit(r){
    const key=hash(r.id);
    if(this.bad.has(key))throw Error('请先恢复损坏的回忆');
    const next={...r,version:(r.version||0)+1,updated:Date.now()};
    const file=this.file(r.id);
    const md=this.file(r.id,'.md');
    const previous=this.records.get(r.id);
    const priorKeys=previous?.blockedPlans||this.retired.get(r.id)||[];
    if(priorKeys.length)next.blockedPlans=[...new Set([...priorKeys,...next.blockedPlans||[]])];
    const last=previous?markdown(previous):'';
    // Never replace an external draft without retaining its exact bytes.
    if(fs.existsSync(md)){
      const raw=fs.readFileSync(md,'utf8');
      if(raw!==last){
        const different=!sameView(raw,last,previous);
        if(different||!last&&raw.trim()){
          const copy=this.file(r.id,'.external-'+require('node:crypto').randomUUID()+'.md');
          fs.copyFileSync(md,copy,fs.constants.COPYFILE_EXCL);
          if(different)next.savedDraft=path.basename(copy);
        }
      }
    }
    const body=next.removed?'':markdown(next);
    next.previousView=hash(last);
    next.viewHash=hash(body);
    // The checksummed JSON is the only commit point. Markdown is a local readable view.
    const envelope={format:1,record:next,sha:hash(next)};
    writeJsonAtomic(file,envelope);
    for(const key of next.blockedPlans||[])this.blockedPlans.add(key);
    if(next.removed&&next.blockedPlans?.length)this.retired.set(next.id,next.blockedPlans);
    else this.retired.delete(next.id);
    this.discardDraft(r.id);
    if(next.removed)this.records.delete(next.id);
    else this.records.set(next.id,next);
    this.generation++;
    if(this.trace?.source===r.id||this.trace?.relatedSource===r.id||this.trace?.usesWays)this.trace=null;
    try{
      writeJsonAtomic(this.file(r.id,'.backup'),envelope);
      this.conflicts.delete(r.id);
      if(body)writeTextAtomic(this.file(r.id,'.md'),body);
      else fs.rmSync(md,{force:true});
    }catch{this.warning='主档已保存，可读副本未同步。请检查磁盘空间。';}
    return next;
  }
  restore(key){
    if(!this.bad.has(key))throw Error();
    const r=checked(path.join(this.dir,key+'.backup'));
    if(hash(r.id)!==key)throw Error();
    fs.copyFileSync(this.file(r.id),this.file(r.id,'.damaged-'+Date.now()),fs.constants.COPYFILE_EXCL);
    this.bad.delete(key);
    try{this.commit(r);}catch(e){this.bad.add(key);throw e;}
  }
  drop(id,block=false){
    const r=this.records.get(id);
    this.cancel(id);
    if(!r)return;
    const keys=block?r.items.filter(x=>x.kind==='plan').flatMap(x=>this.planKeys(x)):[];
    // Deleting an entire diary retires this snapshot. A later explicit collection
    // of a different source still goes through the normal duplicate review.
    const retired=r.standalone?keys:keys.flatMap(key=>[hash(['snapshot',r.digest,key]),hash(['auto',key])]);
    if(r.origin)retired.push(hash(['recap',r.origin]));
    for(const x of r.items)for(const e of x.changes||[])retired.push(hash(['recap',e.session]));
    this.commit({id,version:r.version,removed:true,turns:[],items:[],covered:[],
      blockedPlans:[...r.blockedPlans||[],...retired]});
  }
  planKeys(x){
    return [...new Set([x.initialKey,agreements.fingerprint(x.text)].filter(Boolean))];
  }
  linked(session){
    if(!session)return [];
    return [...this.records.values()].filter(r=>r.origin===session&&!r.missing||
      r.items.some(x=>x.changes?.some(e=>e.session===session&&!e.retained)));
  }
  unlink(session,keep){
    for(const r of this.linked(session)){
      if(r.origin===session&&!keep){this.drop(r.id,true);continue;}
      const items=r.items.map(x=>{
        if(!x.changes?.some(e=>e.session===session&&!e.retained))return x;
        const changes=x.changes.flatMap(e=>e.session!==session||e.retained?[e]:keep?[{...e,retained:true}]:[]);
        // A removed change cannot leave private wording in a later undo point.
        if(!keep){
          const i=x.changes.findIndex(e=>e.session===session&&!e.retained);
          const prior=x.changes[i];
          if(!x.manual&&i===x.changes.length-1)return {...x,text:prior.before,status:prior.status,changes,version:x.version+1};
          return {...x,changes:[],version:x.version+1};
        }
        return {...x,changes};
      });
      this.cancel(r.id);
      this.commit({...r,items,undo:null,missing:r.origin===session||r.missing});
    }
  }
  addPlan(value,session='',proof=[]){
    const text=typeof value==='string'?value.trim():'';
    if(!text||text.length>120||/[\r\n]/.test(text))throw Error('请核对约定内容');
    const active=this.plans();
    if(active.some(({x})=>x.text===text||session&&agreements.same(x.text,text)))return;
    const initialKey=agreements.fingerprint(text);
    if(session&&(this.blockedPlans.has(initialKey)||this.blockedPlans.has(hash(['auto',initialKey]))))return;
    const turns=proof.map(({key,user,answer},i)=>({key,n:i+1,u:{content:user},a:{content:answer},digest:hash([key,user,answer])}));
    const x={kind:'plan',id:randomUUID(),version:1,text,initialKey,status:'pending',manual:!session,refs:turns.map(t=>t.n)};
    this.commit({id:'plan-'+randomUUID(),title:session?'聊天中说好的约定':'手动添加的约定',
      standalone:true,origin:session,date:Date.now(),items:[x],turns,covered:turns.map(t=>t.digest)});
  }
  plans(){
    const rows=[];
    for(const r of this.records.values())for(const x of r.items)if(x.kind==='plan'&&!x.invalid)rows.push({r,x});
    return rows;
  }
  observe(turn){
    const proposal=agreements.detect(turn);
    if(!proposal||!turn.session)return;
    if(!proposal.change)return this.addPlan(proposal.text,turn.session,proposal.proof);
    const matches=this.plans().filter(({x})=>!x.review&&x.status==='pending'&&agreements.matchesOriginal(x.text,proposal)&&
      (proposal.target?agreements.target(x.text)===proposal.target:
        agreements.target(x.text)&&proposal.line.includes(agreements.target(x.text))));
    if(matches.length!==1)return;
    const {r,x}=matches[0];
    if(x.paused||x.manual||this.jobs.has(r.id))return;
    const text=proposal.replacement?agreements.reschedule(x.text,proposal.replacement):x.text;
    if(!text)return;
    const edit={session:turn.session,key:turn.key,before:x.text,status:x.status,user:turn.user,answer:turn.answer};
    const updated={...x,text,status:proposal.status,changes:[...x.changes||[],edit],version:x.version+1};
    this.commit({...r,items:r.items.map(t=>t===x?updated:t),
      blockedPlans:[...new Set([...r.blockedPlans||[],hash(['recap',turn.session])])]});
  }
  discardObservation(session,key){
    if(!session||!key)return;
    for(const r of [...this.records.values()]){
      if(r.origin===session&&r.turns.some(t=>t.key===key)&&!r.items[0]?.manual){
        this.drop(r.id);continue;
      }
      let changed=false;
      const items=r.items.map(x=>{
        const i=x.changes?.findIndex(e=>e.session===session&&e.key===key&&!e.retained)??-1;
        if(i<0||x.manual)return x;
        changed=true;
        const edit=x.changes[i];
        return {...x,text:edit.before,status:edit.status,changes:x.changes.slice(0,i),version:x.version+1};
      });
      if(changed)this.commit({...r,items});
    }
  }
  discardDraft(id){
    this.drafts.get(id)?.ctrl?.abort();
    this.drafts.delete(id);
  }
  cancel(id){this.jobs.get(id)?.abort();this.jobs.delete(id);this.discardDraft(id);}
  setLocal(value){
    writeJsonAtomic(this.options,{local:!!value,writer:this.writer});
    this.local=!!value;
    if(this.local)for(const id of this.drafts.keys())this.discardDraft(id);
    if(this.local)for(const id of this.jobs.keys())this.cancel(id);
  }
  setWriter(value){
    if(!['auto','primary','aux'].includes(value))throw Error('无效日记模型');
    writeJsonAtomic(this.options,{local:this.local,writer:value});
    if(this.writer!==value){
      for(const id of this.jobs.keys())this.cancel(id);
      for(const id of this.drafts.keys())this.discardDraft(id);
    }
    this.writer=value;
  }
  selectedWriter(){
    return this.llm.episodeWriter?.(this.writer)||{route:'aux',available:this.llm.canCollect(),model:''};
  }
  bond(){
    if(this.bondGeneration!==this.generation){
      const shared=growth.derive(this.records.values());
      this.derived=together.derive(this.records.values(),new Set(shared.history.map(row=>row.itemId)));
      this.derived.growth=shared;
      this.bondGeneration=this.generation;
    }
    return this.derived;
  }
  approval(s,writer){
    return hash([s.id,s.digest,this.records.get(s.id)?.version||0,writer.token,this.bond().growth.current?.itemId]);
  }
  describe(s){
    const r=this.records.get(s.id);
    const same=r&&s.digest===r.digest;
    const writer=this.selectedWriter();
    const can=!this.local&&writer.available;
    let label='记录当前会话',disabled=false;
    if(this.bad.has(hash(s.id))){label='请先恢复回忆';disabled=true;}
    else if(this.jobs.has(s.id)){label='正在整理';disabled=true;}
    else if(!s.turns.length){label='等待完整回复';disabled=true;}
    else if(same){
      if(!can||r.covered.length===s.turns.length||r.oversize)label='查看回忆';
      else label=r.error?'重试整理':!r.covered.length?'整理已存原文':'继续整理';
    }else if(r)label='更新回忆';
    return {label,disabled,count:s.turns.length,last:s.turns.at(-1)?.n,can,local:this.local,writer,
      approval:can?this.approval(s,writer):false,
      linked:this.linked(s.id).length,warning:this.warning,record:r&&this.summary(r,writer)};
  }
  summary(r,writer=this.selectedWriter()){
    let external;
    if(this.conflicts.has(r.id))try{
      const text=fs.readFileSync(this.file(r.id,'.md'),'utf8').trim().replace(/\r\n/g,'\n');
      if(text.length<=6104)external={text,token:hash(text)};
    }catch{}
    const retry=!this.local&&writer.available&&!r.missing&&!r.oversize&&!this.jobs.has(r.id)&&r.covered.length<r.turns.length
      ?this.approval(r,writer):false;
    return {external,retry,standalone:r.standalone,origin:r.origin,savedDraft:r.savedDraft,date:r.date,id:r.id,version:r.version,title:r.title,items:r.items,missing:r.missing,undo:!!r.undo,
      staleSource:r.staleSource,firstLook:r.firstLook,diaryLimit,
      preview:this.drafts.get(r.id)?.result?{itemId:this.drafts.get(r.id).itemId,result:this.drafts.get(r.id).result}:null,
      total:r.turns.length,done:r.covered.length,rounds:r.turns.filter(t=>r.covered.includes(t.digest)).map(t=>t.n),
      file:path.basename(this.file(r.id,'.md')),conflict:this.conflicts.has(r.id),delivery:r.delivery,
      error:r.error,notice:r.notice,oversize:r.oversize,usage:r.usage,busy:this.jobs.has(r.id)};
  }
  list(){
    for(const r of this.records.values()){
      if(!r.viewHash)continue;
      try{
        const file=this.file(r.id,'.md');
        if(!fs.existsSync(file))continue;
        const raw=fs.readFileSync(file,'utf8');
        if(hash(raw)!==r.viewHash&&!sameView(raw,markdown(r),r))this.conflicts.add(r.id);
        else this.conflicts.delete(r.id);
      }catch{this.warning='无法读取日记副本';}
    }
    const selected=this.selectedWriter();
    return {profile:this.profile.view(),local:this.local,writer:this.writer,selected,bond:this.bond(),warning:[this.warning,this.profile.warning,this.cardWarning].filter(Boolean).join(' '),bad:[...this.bad],trace:this.trace,
      records:[...this.records.values()].sort((a,b)=>b.updated-a.updated).map(r=>this.summary(r,selected))};
  }
  // A changed source can only invalidate, never authorise a fresh collection.
  reconcile(s){
    const r=this.records.get(s.id);
    if(!r||r.missing)return;
    if(r.turns.every((t,i)=>t.digest===s.turns[i]?.digest)){
      const turns=r.turns.map((t,i)=>!t.a.zh&&s.turns[i].a.zh?s.turns[i]:t);
      if(turns.some((t,i)=>t!==r.turns[i])){
        const job=this.jobs.get(r.id);
        if(job)job.translated=turns;
        else this.commit({...r,turns});
      }
      return;
    }
    const changed=r.turns.filter(t=>!s.turns.some(a=>a.n===t.n&&t.digest===a.digest));
    if(!changed.length)return;
    this.cancel(r.id);
    const invalid=new Set(changed.map(t=>t.n));
    const affected=x=>[...x.refs,...(x.evidenceRefs||[]),...(x.previousProse?.refs||[])].some(n=>invalid.has(n));
    // Only covered turns can be sent for revision. A discarded, unfinished
    // follow-up must not lock an earlier intact chapter after chat deletion.
    const staleSource=changed.some(t=>r.covered.includes(t.digest));
    const next={...r,staleSource,undo:null,items:r.items.map(x=>affected(x)?{...x,invalid:'来源已修改'}:x)};
    if(staleSource!==!!r.staleSource||r.items.some(x=>!x.invalid&&affected(x))||r.undo){
      try{this.commit(next);}catch(e){this.records.set(r.id,next);this.generation++;throw e;}
    }
  }
  async collect(session,online=true,retry=false,firstLook=false){
    let s=snapshot(session);
    if(retry){
      const r=this.records.get(s.id);
      if(!r||!online||this.summary(r).retry!==online||r.turns.some((t,i)=>t.digest!==s.turns[i]?.digest))
        return {changed:true};
      // A retry must never silently append subsequent turns to a paid request.
      s={...s,turns:r.turns,digest:r.digest,title:r.title,revision:r.revision};
    }
    this.reconcile(s);
    const state=this.describe(s);
    if(typeof online==='string'&&online!==state.approval)return {...state,changed:true};
    state.can=state.can&&!!online;
    if(state.disabled||state.label==='查看回忆')return state;
    const old=this.records.get(s.id);
    const changed=old?.digest!==s.digest;
    const covered=(old?.covered||[]).filter(d=>s.turns.some(t=>t.digest===d));
    // On retry keep the pre-click undo point, including when the app exited after saving the source.
    const undo=old&&!changed&&old.error?old.undo:old?current(old):{empty:true};
    const {provider,model,route}=state.writer;
    let r=this.commit({...old,...s,missing:false,staleSource:false,covered,undo,oversize:false,
      firstLook:!!firstLook||!!(old?.firstLook&&old.covered.length<old.turns.length),
      delivery:{provider,model,route,sent:false},
      items:(old?.items||[]).filter(x=>!x.invalid||x.manual),error:state.can?'整理未完成':'',usage:null});
    if(!state.can)return this.describe(s);
    if(covered.length===s.turns.length){
      this.commit({...r,error:''});
      return this.describe(s);
    }
    // Never take prose from another session, an unpublished revision or a
    // different point in the timeline after an earlier turn was edited.
    const last=covered.length?r.items.findLast(x=>x.kind==='event'&&x.story):null;
    const before=s.turns[s.turns.findIndex(t=>!covered.includes(t.digest))-1];
    const tail=last&&before&&!last.paused&&!last.invalid&&!last.review&&
      last.sourceRange?.[1]===before.n?last.diary:'';
    const part=segment(s.turns,covered,this.bond().growth.current,tail);
    if(!part.batch.length){
      this.commit({...r,oversize:true,error:'单轮超过 6,000 字符，保留原文，未发送'});
      return this.describe(s);
    }
    r=this.commit({...r,delivery:{provider,model,route,sent:true}});
    const ctrl=new AbortController();
    this.jobs.set(s.id,ctrl);
    const valid=()=>this.jobs.get(s.id)===ctrl&&this.records.get(s.id)===r&&!ctrl.signal.aborted;
    let usage=null,step='request';
    try{
      const raw=await this.llm.collectEpisode(part.messages,ctrl.signal,u=>{
        const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
        usage={input:count(u.prompt_tokens),output:count(u.completion_tokens),
          cached:count(u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens)};
      },state.writer.route);
      if(valid()){
        step='parse';
        const items=r.items.slice(),notices=[];
        for(const x of parse(raw,part,notices)){
          if(items.some(y=>equivalent(x,y)))continue;
          if(x.kind==='plan'&&(this.blockedPlans.has(agreements.fingerprint(x.text))||
            this.blockedPlans.has(hash(['snapshot',r.digest,agreements.fingerprint(x.text)]))||
            this.plans().some(({r:owner,x:plan})=>owner.origin===r.id&&
              this.planKeys(plan).includes(agreements.fingerprint(x.text))&&owner.turns.some(t=>part.rows.some(p=>p.key===t.key)))))continue;
          for(const other of this.records.values()){
            if(other.id===r.id)continue;
            if(other.items.some(y=>!y.invalid&&!y.review&&(equivalent(x,y)||
              x.kind==='plan'&&y.kind==='plan'&&overlap(x.text,y.text).length>=4))){
              x.review='与其他会话的记录相近，请核对';
              break;
            }
          }
          if(items.some(y=>y.kind===x.kind&&(y.manual||x.kind==='plan')&&overlap(x.text,y.text).length>=2))
            x.review='与已有记录相近，请核对';
          if(x.story)x.sourceRange=[part.rows[0].n,part.rows.at(-1).n];
          if(r.firstLook&&!x.review)x.review=x.kind==='plan'?'请确认这条约定':x.story?'初稿 · 确认后收录':'请确认这段摘要';
          items.push(x);
        }
        step='save';
        this.commit({...r,turns:ctrl.translated||r.turns,usage,items,covered:covered.concat(part.batch.map(t=>t.digest)),notice:notices.join(' '),error:''});
      }
    }catch(err){
      if(valid())this.commit({...r,turns:ctrl.translated||r.turns,usage,error:'整理失败 · '+failureReason(err,step).replace(/辅助/g,'日记')});
    }finally{if(this.jobs.get(s.id)===ctrl)this.jobs.delete(s.id);}
    return this.describe(s);
  }
  async revise({id,version,itemId,token,note,range,base,discard}){
    const r=this.records.get(id),x=r?.items.find(row=>row.id===itemId);
    const prior=this.drafts.get(id);
    const stale={error:'原文、稿件或日记设置有变化，请重新打开这篇核对。'};
    if(!r||r.version!==version||!x?.story||x.invalid||r.staleSource||this.jobs.has(id))return stale;
    if(discard){
      if(prior?.itemId===itemId&&prior?.result?.key===base)this.discardDraft(id);
      return {discarded:true};
    }
    const writer=this.selectedWriter();
    if(this.local||!writer.available||!token||token!==writer.token)return stale;
    if(prior?.ctrl)return {error:'这篇还在改稿，请稍候。'};
    if(base&&(!prior||prior.itemId!==itemId||prior.result?.key!==base||prior.token!==token))return stale;
    const part=revision.prepare(r,x,base?prior.result:null,note,range);
    if(part.error)return {error:part.error+' 未发送。'};
    const ctrl=new AbortController(),job={itemId,ctrl,token};
    this.drafts.set(id,job);
    const valid=()=>this.drafts.get(id)===job&&this.records.get(id)===r&&!ctrl.signal.aborted&&
      !this.local&&this.selectedWriter().token===token;
    let step='request',usage;
    try{
      const raw=await this.llm.collectEpisode(part.messages,ctrl.signal,u=>{
        usage={input:Number.isSafeInteger(u.prompt_tokens)?u.prompt_tokens:null,
          output:Number.isSafeInteger(u.completion_tokens)?u.completion_tokens:null};
      },writer.route);
      if(!valid())return stale;
      step='parse';
      const result=revision.candidate(raw,part);
      this.drafts.set(id,{itemId,token,result});
      return {result,usage};
    }catch(err){
      if(!valid())return stale;
      return {error:failureReason(err,step).replace(/辅助/g,'日记')+'。原稿未改动，本次请求可能计费。',usage};
    }finally{
      if(this.drafts.get(id)===job){
        if(base&&prior)this.drafts.set(id,prior);
        else this.drafts.delete(id);
      }
    }
  }
  change({id,version,action,itemId,value}){
    const r=this.records.get(id);
    if(!r||r.version!==version)throw Error('记录已更新，请刷新');
    if(action==='adoptProse'||action==='restoreProse'){
      const x=r.items.find(row=>row.id===itemId);
      const draft=this.drafts.get(id);
      const restore=action==='restoreProse';
      const next=restore?x?.previousProse:draft?.result;
      if(!x?.story||x.invalid||!next||this.jobs.has(id)||r.staleSource||
        (!restore&&(draft.itemId!==itemId||!value||next.key!==value)))throw Error('稿件已变化，请重新核对');
      // The body may cite other turns, but it is never new evidence of a habit.
      const revised={...x,...revision.body(next),review:'',version:x.version+1,revised:true};
      if(x.together||x.growth)revised.evidenceRefs=x.evidenceRefs||x.refs;
      if(!restore&&!x.review)revised.previousProse=revision.body(x);
      else delete revised.previousProse;
      return this.commit({...r,items:r.items.map(t=>t===x?revised:t)});
    }
    this.cancel(id);
    if(action==='external'){
      const file=this.file(id,'.md');
      const body=fs.readFileSync(file,'utf8').trim().replace(/\r\n/g,'\n');
      const parts=body.match(/^# ([^\n]{1,100})\n+([\s\S]{1,6000})$/);
      if(!parts||hash(body)!==value)throw Error('请刷新并核对外部日记');
      const old=r.items.filter(x=>x.kind==='event'&&!x.invalid&&!x.review);
      if(!old.length)throw Error('没有关联来源');
      const item={kind:'event',id:old[0].id,version:old[0].version+1,title:parts[1],
        text:parts[2],diary:parts[2],story:true,tags:[],refs:[...new Set(old.flatMap(x=>x.refs))],manual:true,paused:old.some(x=>x.paused)};
      fs.copyFileSync(file.replace(/\.md$/,'.json'),this.file(id,'.before-import-'+Date.now()+'.json'),fs.constants.COPYFILE_EXCL);
      return this.commit({...r,items:[item,...r.items.filter(x=>!old.includes(x))],undo:null});
    }
    if(action==='delete'){
      const independent=r.items.filter(x=>x.kind==='plan'&&x.manual);
      if(independent.length&&value!=='includePlans'){
        return this.commit({...r,items:independent,undo:null,error:''});
      }
      return this.drop(id,true);
    }
    if(action==='undo'&&r.undo){
      const manual=r.items.filter(x=>x.manual&&(!(x.together||x.growth)||r.undo.items?.some(y=>y.id===x.id)));
      if(r.undo.empty&&!manual.length)return this.drop(id);
      const base=r.undo.empty?{...r,items:[],covered:[],error:''}:r.undo;
      const items=base.items.filter(x=>!manual.some(y=>y.id===x.id)).map(x=>{
        // Undoing a later batch must not undo a user's withdrawal or pause.
        const now=r.items.find(y=>y.id===x.id);
        if(!now)return x;
        const prior=x.growth?{...x,growth:now.growth,paused:now.paused}:x;
        return now.renamed?{...prior,title:now.title,renamed:true}:prior;
      }).concat(manual);
      return this.commit({...base,items,undo:null,version:r.version,turns:manual.length?r.turns:base.turns,
        digest:manual.length?r.digest:base.digest});
    }
    if(action==='missing')return this.commit({...r,missing:true,undo:null});
    const i=r.items.findIndex(x=>x.id===itemId);
    if(i===-1)throw Error('条目不存在');
    const items=r.items.slice();
    const x={...items[i],version:items[i].version+1,manual:true};
    if(action==='title'&&x.kind==='event'&&x.diary&&!x.invalid){
      const title=diaryTitle(value);
      if(!title)throw Error('请核对日记题名');
      // Renaming does not approve a draft, change evidence, or touch the chat.
      items[i]={...items[i],version:x.version,title,renamed:true};
      return this.commit({...r,items});
    }
    if(action==='growth'&&x.growth){
      const state=this.bond().growth;
      const pending=state.pending.some(p=>p.id===id&&p.itemId===itemId);
      const revoke=value==='revoked'&&state.current?.itemId===itemId;
      if(!revoke&&!(pending&&['accepted','declined'].includes(value)))throw Error('关系近况已变化，请重新核对');
      const at=Math.max(Date.now(),1+Math.max(0,...state.history.map(g=>g.at)));
      items[i]={...items[i],version:x.version,growth:{...x.growth,state:value,at}};
      return this.commit({...r,items});
    }
    if(action==='together'&&x.together){
      const key=value.key||x.together.kind+'-'+x.together.ref;
      const row=this.bond().rows.find(b=>b.id===id&&b.itemId===itemId&&b.key===key);
      const setting=value.setting||value;
      if(!row||!['keep','auto','off'].includes(setting)||row.neg&&setting==='keep')throw Error('请核对依据');
      const adjust=value.adjust;
      if(adjust&&(!Object.hasOwn(together.labels,adjust)||['code','ritual'].includes(adjust)))throw Error('调整项无效');
      const choices={...x.together.choices,[key]:{setting,adjust,changed:setting==='keep'?Date.now():0}};
      items[i]={...items[i],version:x.version,together:{...x.together,choices}};
      return this.commit({...r,items});
    }
    if(action==='pause'){x.paused=!x.paused;x.manual=!!items[i].manual;}
    else if(action==='edit'&&typeof value==='string'&&value.trim()&&value.length<=(x.kind==='plan'?120:200)){
      x.text=value.trim();x.diary='';x.tags=[];x.review='';x.invalid='';
      delete x.growth;delete x.together;delete x.story;delete x.title;delete x.renamed;
    }else if(action==='journal'&&x.kind==='event'&&typeof value==='string'&&value.trim()&&value.length<=diaryLimit){
      x.text=value.trim();x.diary=x.text;x.story=true;x.tags=[];x.review='';x.invalid='';
      delete x.growth;delete x.together;delete x.previousProse;delete x.evidenceRefs;
      if(!x.renamed&&x.title&&!overlap(x.title,x.diary).length)delete x.title;
    }else if(action==='status'&&x.kind==='plan'&&statuses.includes(value))x.status=value;
    else if(action==='confirm'&&x.review&&x.refs.length)x.review='';
    else if(action==='remove'){
      if(r.standalone)return this.drop(id,true);
      return this.commit({...r,items:items.filter(y=>y.id!==itemId),undo:null,
        blockedPlans:[...r.blockedPlans||[],...(x.kind==='plan'?this.planKeys(x):[])]});
    }
    else throw Error('无效操作');
    items[i]=x;
    return this.commit({...r,items});
  }
}
module.exports={EpisodeStore};
