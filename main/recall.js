'use strict';
const {terms,hash}=require('./episodeSource');
const storyTime=require('./storyTime');
const agreements=require('./agreements');
// This vocabulary only expands generic categories. All facts come from this profile.
const aliases={
  散步:/散步|散散步|散歩|走走/,
  阅读:/阅读|读书|読書|看书/,
  电影:/电影|映画|影片/,
  周末:/周末|周六|周日|週末|土曜|日曜|星期[六日天]/,
  夜晚:/晚上|夜晚|夜间|夜に/,
  公园:/公园|公園/,图书馆:/图书馆|図書館/,美术馆:/美术馆|美術館/,
  客厅:/客厅|リビング/,音乐:/音乐|音楽|音乐会/
};
const stop=/^(我们|那次|上次|当时|什么|时候|那天|还记|记得|怎么|一起|起来|那一|今天|好像|没有|了什|这次|最近|周末|周六|周日|晚上|晴天|下雨|我的|你的|到了|那个|不是|然后|就是|一下|已经|原来|喜欢|现在|之前|了吗|我想|有点|一个|可以|你说|感觉|事情|了吧|这样|那个|だった|です|ます|して|した|の時|あの|この|それ|から|いい|ない|我们)$/;
const concepts=s=>Object.keys(aliases).filter(k=>aliases[k].test(s));
const words=s=>[...terms(s)].filter(w=>!stop.test(w)&&! /^(直接|走吧|去吧|转眼|我们|想起|后来|那晚|周了|出发|那么|还有|行こ|こう)$/.test(w));
const directRe=/上次|那次|当时|那天|那时候|先前|之前|还记|记得|记不记|回忆|约好|约了|有约|约定|说好|曾经|哪次|哪一回|以前|上回|那回|头一回|覚えて|この前|あの時|前回|約束|思い出|第一次|什么时候开始|在哪买|哪儿买|どこで買/;
const focusRe=/先别|别再|不想聊|换个话题|不要提|集中精力|先不说/;
const stage={living_room:'客厅'};
const weak=new Set(['周末','夜晚','散步','客厅']);
function build(events,records){
  const entries=[],index=new Map(),byPlace=new Map();
  function add(x,r){
    const source=r?.id||x.id;
    const body=x.text+' '+(x.tags||[]).join(' ')+(x.legacy?' '+x.title:'')+
      (x.story?' '+(x.title||'')+' '+(x.diary||''):'');
    const keys=new Set([...concepts(body),...words(body)]);
    const row={x,source,destinations:new Set(agreements.destinations(body)),title:x.title||r?.title||x.text,keys,when:r?.date||0,
      group:x.legacy?x.id:hash([source,x.kind,x.kind==='plan'?x.id:'']),record:r};
    entries.push(row);
    for(const place of row.destinations){
      if(!byPlace.has(place))byPlace.set(place,[]);
      byPlace.get(place).push(row);
    }
    for(const k of keys){
      if(!index.has(k))index.set(k,[]);
      index.get(k).push(row);
    }
  }
  for(const x of events)add(x);
  for(const r of records)for(const x of r.items)add(x,r);
  return {index,entries,byPlace};
}

function unavailable(x,now){
  const plan=x.kind==='plan';
  const dated=plan&&x.text.match(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})[日号]?/);
  const expires=dated?new Date(+dated[1],+dated[2]-1,+dated[3]+1).getTime():x.expires;
  return x.invalid||x.review&&'待核对'||x.paused&&'已暂停'||
    plan&&x.status!=='pending'&&({cancelled:'已取消',done:'已完成',deferred:'已延期'}[x.status]||'非待完成')||
    expires&&expires<=now&&'已过期';
}
const depart=/(?:去吧|去啦|走吧|出发吧?|这就走|动身|直接去|去[\p{L}]{2,15}吧|行こう|出かけよう|出発しよう)/u;
const reject=/不去|没(?:有)?去|别去|别走|不走|不出发|不想去|取消|改期|延期|改到|不方便|(?:还?没(?:有)?|不|未)(?:能|有|再)?(?:放)?晴|下着雨|行かない|行けない|晴れ(?:ない|ていない|てない)|雨が降/;
const changeTopic=/换个话题|换个话題|先不聊|别提|不要说|不想提|不说这个|聊点别的|話を変え|その話はやめ|論文|仕事に集中/;
const objects=['图书馆','美术馆','公园'];
function fitsDay(x,day){
  const fixed=storyTime.dayOf(x.text);
  if(day==null)return true;
  if(fixed!==null)return fixed===day;
  return !/周末|週末/.test(x.text)||day===6||day===0;
}
// Resolve an omitted destination before diary ranking. A cooldown must never
// break a tie in favour of a different plan.
function departure(db,input,recent,story,now,cooldown,direct){
  const none=reason=>({direct,reason});
  const day=storyTime.dayOf(input)??story?.day;
  const targets=s=>concepts(s).filter(k=>objects.includes(k));
  let places=targets(input);
  let named=agreements.target(input);
  if(/^(吧|啦|呀|那里|那儿|那边|哪里|哪儿|这儿|这里|走吧|看看)(吧|啦|啊)?$/.test(named))named='';
  if(!places.length&&!named){
    for(let i=recent.length-1;i>=0;i--){
      const line=recent[i].content;
      if(focusRe.test(line)||changeTopic.test(line))break;
      if(reject.test(line)&&!/(放晴了|天晴了|晴れた)/.test(input))return none('前文已否定条件');
      places=targets(line);
      named=agreements.target(line);
      if(places.length||named)break;
    }
  }
  if(!places.length&&!named&&day==null)return none('缺少出发线索');
  const plans=db.entries.filter(({x,keys})=>x.kind==='plan'&&!unavailable(x,now)&&
    fitsDay(x,day)&&places.every(k=>keys.has(k))&&
    (places.length||(named?agreements.target(x.text)===named:(/去|前往|出发|行く|行こう|出かけ/.test(x.text)&&
      (storyTime.dayOf(x.text)!=null||keys.has('周末'))&&!/\d{4}[年/-]/.test(x.text)))));
  if(plans.length!==1)return none(plans.length?'多个约定相近，可先确认是哪件':'没有合适的待完成约定');
  const row=plans[0];
  if(!direct&&(cooldown.has(row.group)||recent.some(m=>m.role==='assistant'&&targets(m.content).some(k=>row.keys.has(k)))))return none('刚提供或提过');
  return {direct,hit:{...row,clues:places.length?places:['故事时间','出发']}};
}
// A plan answers "when/where". A request to recall what was said about a
// place needs the conversation evidence, even if a plan names the same place.
function outingQuestion(db,input,now,story,recent){
  const detail=/(?:干[嘛吗]|(?:干|做|办|逛)(?:一?些|点|个)?(?:啥|什么)|(?:看|玩|聊|买|听|吃|喝|拍|读|说|参观|讨论)(?:一?些|过|了|点|的)?(?:什么|啥|哪)|想去哪里看|具体(?:内容|细节)|何(?:を|が)(?:し|する|見|食べ|話))/;
  const remembering=/记得|记不记|记着|想得起|想起来|想不起来|回忆|说过|说的|提过|来着|忘了|忘啦|忘记|没忘|忘没忘|覚えて|思い出/;
  const past=directRe.test(input)||remembering.test(input);
  const asksDetails=detail.test(input);
  const planQuestion=/约好|有约|约定|约了|说好|计划|安排|予定|約束/.test(input);
  if(!past&&!asksDetails&&!(planQuestion&&/[？?吗呢]/.test(input)))return;
  if(/如果|假如|假设|要是|并非|不是|转述|[「“"」”『』]|なったら|他们|别人|他俩|她们/.test(input))return;
  let places=agreements.destinations(input);
  // Only resolve a short, explicit follow-up against the user's last turn.
  // Never infer a destination from the assistant's answer or external text.
  if(!places.length&&/^(?:那|所以|可是|你|真的|还|就|怎么|这|又|都|也|完全|已经|连|不是|难道|到底|说好|去那[里儿]|[，、\s])*(?:忘了|忘记了|还记得|记不记得|想不起来|不记得|要(?:干|做)(?:什么|啥|嘛)|想看什么|具体要做什么)(?:了|吗|呢|吧|呀|啊|[？?。！!\s])*$/u.test(input)){
    const previous=recent.at(-2);
    if(previous?.role==='user'&&!previous.external&&!previous.imageAttached&&recent.at(-1)?.role==='assistant'&&!recent.at(-1).external){
      const line=previous.content||'';
      const prior=agreements.destinations(line);
      if(prior.length===1&&!reject.test(line)&&!changeTopic.test(line)&&!focusRe.test(line)&&
         !/如果|假如|假设|要是|引述|[「“"」”『』]/.test(line))places=prior;
    }
  }
  if(!places.length)return;
  const day=storyTime.dayOf(input);
  const candidates=db.byPlace.get(places[0])||[];
  const relevant=row=>places.every(place=>row.destinations.has(place));
  // Asking about today needs an active plan. A retrospective question can
  // still recall the conversation after the appointment has been checked off.
  const today=!past&&(/今天|今日|现在|今儿/.test(input)||day!=null);
  // An explicit recollection tied to a place is enough. We need not guess
  // every possible paraphrase of the activity to distinguish it from a plan.
  const recallTopic=past&&!planQuestion&&day==null&&(remembering.test(input)||
    candidates.some(row=>row.x.kind==='plan'&&relevant(row)&&!unavailable(row.x,now)));
  const asksActivity=asksDetails&&(past||/(?:想|要|准备|打算|计划|说好|约好|去|到|行く|行き)/.test(input));
  if(!today&&(recallTopic||asksActivity)){
    const query=words(input).filter(k=>!/[我们他她你有的是那个怎么了去到里想说还吗啊吧呀呢干嘛啥]/.test(k));
    const matches=candidates.filter(({x})=>x.kind==='event'&&x.story&&x.diary&&!x.legacy&&!unavailable(x,now))
      .filter(relevant).filter(({x})=>{
        const when=storyTime.dayOf(x.diary);
        return day==null||when==null||day===when;
      }).map(row=>({...row,score:query.filter(k=>row.keys.has(k)).length})).sort((a,b)=>b.score-a.score);
    if(matches.length>1&&matches[0].score===matches[1].score)
      return {direct:true,clarifyDiary:true,reason:'多篇日记都提到了这个地点，需要更多线索'};
    if(matches.length)return {direct:true,hit:{...matches[0],detailQuestion:true,clues:[...places,'询问当时的内容']}};
  }
  // A named plan may be outside the general topic dictionary. Check it only
  // when the user explicitly asks about an arrangement or names a weekday.
  if(!planQuestion&&!today&&(!past||day==null))return;
  if(/上(?:个)?(?:周|星期|礼拜)|先週|昨天|前天|过去|那天|去了|去过|行った/.test(input))return;
  const plans=candidates.filter(row=>row.x.kind==='plan'&&relevant(row)&&!unavailable(row.x,now)&&
    fitsDay(row.x,day??story?.day)&&!(/[这本](?:个)?(?:周|星期|礼拜)/.test(input)&&/下(?:一?个)?(?:周|星期|礼拜)/.test(row.x.text)));
  if(plans.length>1)return {direct:true,clarify:true,reason:'同一地点有多个约定，需要确认'};
  if(plans.length)return {direct:true,hit:{...plans[0],clues:places}};
  if(today)return {direct:true,reason:'没有对应的待完成约定'};
}
// A day plus a question about the schedule can identify a plan without a destination.
// Never use a bare weekday or a similarity score to choose between appointments.
function scheduleQuestion(db,input,story,now){
  const query=/(?:要|该|打算|准备|说好|约好|今天|明天|周[一二三四五六日天]|星期[一二三四五六日天])(?:我们|咱们)?(?:去)?(?:干嘛|干吗|干什么|做什么|做啥|去哪(?:儿|里)?|去哪里)|(?:去|约了)(?:哪里|哪儿|干嘛|干什么|做什么|什么)|(?:什么|啥|哪些|有无|有没有|有啥|有没)(?:安排|约定|计划|事要做|约会)|(?:约定|安排|计划).{0,5}(?:是什么|什么|没忘|记得|有哪些)|何(?:を)?する|どこ(?:に|へ)?行|予定は何|何の約束/;
  const reminder=/(?:今天|今日|[周日天一二三四五六]了)[，、。！\s]*(?:你|咱们|我们)?(?:没忘|没有忘|还记得|可别忘|别忘了)(?:记|了|吧|吗|呀|啊|呢|[？?。！\s])*$/;
  if(!query.test(input)&&!reminder.test(input))return;
  const weekday=storyTime.dayOf(input);
  const today=/今天|今日|今儿|现在/.test(input);
  if(weekday==null&&!today&&story?.day==null)return;
  const none=reason=>({direct:true,reason});
  if(/如果|假如|假设|要是|还没到|并非|不是|转述|[「“"」”『』]|上(?:个)?(?:周|星期|礼拜)|先週|过去|以前|上次|那次|昨天|前天|明天|后天|下个月|下月|明日|昨日|なったら|他们|别人|他俩|她们/.test(input))
    return none('假设或非当前约定');
  const days=[...input.matchAll(/(?:周|星期|礼拜|週)[日天一二三四五六]|[日月火水木金土]曜/g)].map(m=>storyTime.dayOf(m[0]));
  if(new Set(days).size>1)return none('日期不明确');
  const day=weekday??story?.day??new Date(now).getDay();
  const next=/下(?:一?个)?(?:周|星期|礼拜)|来週/;
  const current=/这(?:个)?(?:周|星期|礼拜)|本周|今週/;
  const specified=agreements.target(input);
  const generic=/^(?:要|该)?(?:干嘛|干吗|干什么|做什么|做啥|哪里|哪儿|哪|什么|何処)(?:你|没忘|忘了|吧|呀|呢|来着|了|记得)*$/;
  const place=generic.test(specified)?'':specified;
  const plans=db.entries.filter(({x})=>{
    if(x.kind!=='plan'||unavailable(x,now)||storyTime.dayOf(x.text)!==day)return false;
    if(/\d{1,2}月\d{1,2}|\d{4}[/-]|上(?:个)?(?:周|星期|礼拜)|先週/.test(x.text))return false;
    if(next.test(input)&&!next.test(x.text)||current.test(input)&&next.test(x.text))return false;
    // Do not silently turn a next-week commitment into a real-world "today".
    if(weekday==null&&story?.day==null&&next.test(x.text))return false;
    return !place||agreements.target(x.text)===place;
  });
  if(plans.length>1)return {...none('同日有多个约定，需要确认'),clarify:true};
  if(!plans.length)return none('未找到对应日期的待完成约定');
  return {direct:true,hit:{...plans[0],scheduleQuestion:true,clues:['周'+'日一二三四五六'[day],'询问安排']}};
}
function select(db,{input,history=[],scene,now=Date.now(),cooldown=new Set(),story=storyTime.read(history,input)}){
  const direct=directRe.test(input)||/还记得|哪天|哪本|谁先|是谁/.test(input);
  const none=reason=>({direct,reason});
  if(!input||focusRe.test(input)||changeTopic.test(input)||storyTime.real.test(input)||input.length>1800)return none('当前话题优先');
  const recent=history.slice(-6).filter(m=>!m.external);
  if(reject.test(input)&&!/没去过|没去成的那次/.test(input))return none('本轮否定或变更');
  const outing=outingQuestion(db,input,now,story,history.slice(-2));
  if(outing)return outing;
  const schedule=scheduleQuestion(db,input,story,now);
  if(schedule)return schedule;
  if(depart.test(input)&&!direct){
    if(/如果|假如|要是|[「“"」”]|下周|等到|なったら|[？?]/.test(input))return none('假设或引述');
    return departure(db,input,recent,story,now,cooldown,direct);
  }
  if(/^(?:[（(]?转眼)?(?:到|到了)?(?:周|星期|礼拜)[日天一二三四五六]了?[。！）)\s]*$/.test(input))return none('只有时间');
  const reply=recent.filter(m=>m.role==='assistant').map(m=>m.content).join('\n').slice(-700);
  const cues=concepts(input);
  const planQuery=/有约|说好|约好|约定|约了|約束|予定|安排|计划/.test(input);
  const literals=s=>words(s).filter(k=>!/[的了我你他她在有是个还会都和想也要去那这吗呀呀呢吧]/.test(k));
  const query=[...new Set([...cues,...literals(input)])];
  if(direct&&!query.length){
    const prev=recent.filter(m=>m.role==='user').at(-1)?.content||'';
    if(!changeTopic.test(prev))query.push(...new Set([...concepts(prev),...literals(prev)]));
  }
  const candidates=new Set(query.flatMap(k=>db.index.get(k)||[]));
  const ranked=[],blocked=[];
  for(const row of candidates){
    const {x,group,keys}=row, plan=x.kind==='plan';
    if(planQuery&&!plan||plan&&!fitsDay(x,storyTime.dayOf(input)))continue;
    const clues=query.filter(k=>keys.has(k));
    const specific=clues.filter(k=>!weak.has(k));
    if(!specific.length||!direct&&specific.length<2)continue;
    const reason=unavailable(x,now);
    if(reason){blocked.push(reason);continue;}
    const repeated=!direct&&(cooldown.has(group)||reply.includes(x.text));
    const score=specific.length*3+clues.length+(keys.has(stage[scene])?0.4:0)+
      (plan&&planQuery?4:0)+(plan&&x.manual?1:0)+(row.when?0.5/(1+Math.abs(now-row.when)/86400000):0);
    ranked.push({...row,score,repeated,clues:clues.slice(0,6)});
  }
  ranked.sort((a,b)=>b.score-a.score);
  if(!ranked.length)return none(blocked[0]||'无可靠关联');
  if(ranked[0].repeated)return none('刚提供或提过');
  if(ranked.length>1&&ranked[0].group!==ranked[1].group&&ranked[0].score-ranked[1].score<1)return none('多次经历相近，可先确认是哪次');
  return {direct,hit:ranked[0]};
}
// Add at most one companion to an explicit lookup. The primary answer keeps
// its type. A diary can supply what we discussed, never the status of a plan.
function search(db,options){
  const now=options.now??Date.now();
  const result=select(db,{...options,now});
  const {hit}=result;
  if(!hit||!result.direct||(!hit.detailQuestion&&hit.x.kind!=='plan'))return result;
  if(hit.destinations.size!==1)return result;
  const [place]=hit.destinations;
  const planFirst=hit.x.kind==='plan';
  const peers=db.byPlace.get(place).filter(other=>{
    const {x}=other;
    if(unavailable(x,now))return false;
    if(planFirst?(!x.story||!x.diary||x.kind!=='event'||x.legacy):x.kind!=='plan')return false;
    const plan=planFirst?hit.x:x;
    const journal=planFirst?x:hit.x;
    const day=storyTime.dayOf(plan.text),discussed=storyTime.dayOf(journal.diary);
    if(day!=null&&discussed!=null&&day!==discussed)return false;
    // Separate chats need evidence of a discussion, not just a visit to the same place.
    if(other.source!==hit.source&&(!/约好|约定|说好|计划|打算|想|准备|期待|希望|提议|予定|約束|したい/.test(journal.diary)||
       other.destinations.size!==1))return false;
    return true;
  });
  const same=peers.filter(other=>other.source===hit.source);
  const choices=same.length?same:peers;
  if(choices.length===1)result.related={...choices[0],clues:[place],detailQuestion:planFirst};
  return result;
}
module.exports={build,search,words,concepts};
