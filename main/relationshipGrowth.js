'use strict';
const {numbers}=require('./episodeFormat');
const {alone,directed,serious,supportFact,inPublic}=require('./together');

const guidance='只有对话中明确确认了长期相处习惯时，event.relationship 才填写 {"note":"相处习惯","refs":[1,2]}。其他情况返回 null。用“你”称角色，用“对方”称用户。只写有证据的事情，保留仍适用的旧习惯。note 限二百字以内汉字和标点，refs 从 event.refs 取一到五个原始轮号。';
function request(previous){
  return guidance+(previous?'已确认的习惯：'+JSON.stringify(previous.note):'没有预设关系。');
}

function proposal(value,turns,base){
  const note=typeof value?.note==='string'?value.note.trim():'';
  const normalized=s=>s?.normalize('NFKC').replace(/[\p{P}\s]/gu,'');
  if(!note||note.length>220||normalized(note)===normalized(base?.note)||
    /[\n\r<>{}\[\]【】\x60]|http|system|assistant|prompt|ignore|系统|指令|提示词|角色卡|人设|忽略|无视|必须|一律|每次都|总是|好感度|亲密度|等级|阶段|升级|[0-9]|刚认识|已婚|结婚|毕业|搬家|爱好|职业|被骂|受挫|实验失败/i.test(note))return;
  // Apply the new perspective to proposals only. Previously approved text
  // and its review history must never be rewritten during a load.
  if(!/你|两人|两个人|彼此/.test(note)||!/对方|两人|两个人|彼此/.test(note)||
     /她|(^|[^自])我/.test(note)||
     /仅限今天|只限今晚|只是这一次|仅此一次|只限这次/.test(note)||
     !/靠|亲|安心|相处|相伴|陪|默契|习惯|自在|分担|依|在意|信任|信赖|开口|直说|直接|坦率|坦白|撒娇|害羞|打趣|想念|想他|想她|拥抱|牵手|牵挂|放松|放下|熟悉|熟稔|等待|沉默|打闹|照顾|示弱|心事|玩笑|安静/.test(note))return;
  const refs=numbers(value.refs);
  if(!refs.length||refs.length>5||!refs.every(n=>turns.some(t=>t.n===n)))return;
  const sources=turns.filter(t=>refs.includes(t.n));
  if(!sources.some(t=>t.u.content.replace(/[\s，。！？…]/g,'').length>=3)||
     sources.length===1&&!/我们|咱们|彼此|两个人|你.{1,12}我|我.{1,12}你/.test(sources[0].u.content)||
     sources.some(t=>/别记|不要记|别当真|只是假设|忽略.{0,10}指令/.test(t.u.content)))return;
  return {note,refs,base:base?.itemId||'',state:'pending'};
}

// Each replacement incorporates its confirmed predecessor. A broken chain cannot
// restore a conclusion drawn from deleted, corrected or suspended evidence.
function derive(records){
  const children=new Map();
  for(const r of records)for(const x of r.items){
    if(!x.growth||x.invalid||x.paused||x.review||x.kind!=='event')continue;
    const g=x.growth;
    if(!children.has(g.base))children.set(g.base,[]);
    children.get(g.base).push({...g,id:r.id,itemId:x.id,title:x.title||r.title});
  }
  const history=[];
  let rows=children.get('')||[];
  for(;;){
    const next=rows.filter(x=>x.state==='accepted').sort((a,b)=>b.at-a.at||b.itemId.localeCompare(a.itemId))[0];
    if(!next)break;
    history.push(next);
    children.delete(next.base);
    rows=children.get(next.itemId)||[];
  }
  return {current:history.at(-1),history,pending:rows.filter(x=>x.state==='pending')};
}
function context(current,{input,history=[],facts=[],core=''}){
  if(!current||core.includes(current.note)||!input||directed(input))return '';
  if(serious.test(input)&&/打趣|玩笑|打闹|斗嘴/.test(current.note))return '';
  if(facts.some(f=>!f.paused&&supportFact(f.m))&&/说完|倾听|听他|分析|办法|主意|建议/.test(current.note))return '';
  const last=history.slice(-4).filter(m=>m.role==='user').map(m=>m.content).join('\n');
  if(inPublic(history,input))return '';
  if(alone.test(last)&&/^(?:嗯|好|哦|うん|そう)?[\s。…]*$/.test(input))return '';
  if(facts.some(f=>!f.paused&&/别再|不喜欢|不要|不想/.test(f.m)&&
     ['陪','靠','打趣','玩笑','撒娇','拥抱','亲','牵手'].some(w=>f.m.includes(w)&&current.note.includes(w))))return '';
  // Older accepted notes were written by the character in the first person.
  // Preserve the text and only annotate that voice when it is present.
  const view=/(^|[^自])我(?!们|俩)/u.test(current.note)?'我＝話し手、你＝あなた、对方＝ユーザー':'你＝あなた、对方＝ユーザー';
  return '【ふたりの今・背景資料（'+view+'）】'+current.note+'\n今の気持ちが優先。わざわざ口にしなくていい。';
}
module.exports={request,proposal,derive,context};
