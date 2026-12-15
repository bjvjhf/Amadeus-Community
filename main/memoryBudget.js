'use strict';
const {overlap}=require('./episodeSource');
const {concepts}=require('./recall');
const size=messages=>messages.reduce((n,m)=>n+(typeof m.content==='string'?m.content.length:0),0);
function recent(messages){
  if(!messages.length)return [];
  const result=[messages.at(-1)];
  let count=0;
  for(let i=messages.length-2;i>0&&result.length+2<=80;i-=2){
    const pair=messages.slice(i-1,i+1);
    if(pair[0].role!=='user'||pair[1].role!=='assistant'||(count+=size(pair))>8000)break;
    result.unshift(...pair);
  }
  return result;
}
const system=content=>({role:'system',content});
// Scope pronouns to the speaker of each passage. Never substitute characters
// inside an original sentence: 他 / 她 may also refer to someone outside the pair.
const userView='我＝ユーザー、你＝話し手';
const diaryView='我＝話し手、对方＝ユーザー';
const personalHead='【長期記憶・'+userView+'】\n';
const diaryHead='【共同回憶・当時の私の手記（'+diaryView+'）】';
function planSource(hit){
  const {record,x}=hit;
  // Standalone plans are typed by the user or copied from their chat turn.
  // An archived plan may be a joint summary. Confirmation alone sets manual,
  // so that flag cannot tell us who originally said the words.
  if(record?.standalone)return 'ユーザーの記録（'+userView+'）';
  const turns=record?.turns?.filter(t=>x.refs.includes(t.n))||[];
  const user=turns.some(t=>t.u?.content?.trim()===x.text);
  const speaker=turns.some(t=>t.a?.content?.trim()===x.text);
  if(user!==speaker)return user?'ユーザーの発言（'+userView+'）':'話し手からユーザーへの言葉';
  return '話し手とユーザーの約束';
}
function compose({core,facts,input,recap,explicitMemory,match,ways,relationship}){
  const {direct}=match;
  const stable=[],dynamic=[],notes=[];
  const eventLimit=direct?900:300;
  let balance=500,provided=false,paired=false,diary=false,wayBlock;
  const small=(where,text)=>{
    if(!text||text.length>balance)return false;
    where.push(system(text));balance-=text.length;return true;
  };
  if(explicitMemory)small(dynamic,'【記憶確認】ユーザーの記録（'+userView+'）「'+explicitMemory+'」は保存済み。自然に一言応じて。');
  if(match.clarifyDiary)small(dynamic,'【手記の確認】同じ場所について複数の記録がある。混ぜずに、いつの話か自然に聞き返す。');
  if(match.clarify)small(dynamic,'【予定の確認】複数の未実行の約束がある。一つに決めつけず、どの約束のことか自然に聞き返す。');
  for(const hit of [match.hit,match.related]){
    if(!hit||hit===match.related&&!provided)break;
    const before=dynamic.length;
    const {x}=hit;
    const source=x.legacy?'関係資料'+(direct&&x.title?.length<=48?'「'+x.title+'」':''):('記録 '+x.id.slice(0,8)+(x.refs.length?'・第'+x.refs.slice(0,10).join(',')+'回':''));
    const mode=direct?'聞かれたことだけ答えて。資料にない詳細は補わない。':'今の話を優先。自然なら一言だけ。無理に触れない。';
    if(x.kind==='plan'){
      const guidance=hit.scheduleQuestion
        ? 'その曜日に何をするか聞かれている。記録にある約束の内容を自然に答えて。曜日は会話上の時点を優先し、日付や条件が曖昧なら確認する。実行済みとは言わない。'
        : '条件は未確定。実現済みとしない。仮定の取り消しは実際の取り消しではない。'+mode;
      small(dynamic,'【約束資料・未実行】'+source+'・'+planSource(hit)+'\n'+x.text+'\n'+guidance);
    }else{
      const hasDiary=x.story&&x.diary;
      const fullHead=diaryHead+source+'\n';
      const summaryHead=hasDiary?'【共同回憶・手記の要約（'+diaryView+'）】':'【共同回憶・資料】';
      let head=(x.legacy||hasDiary&&x.text===x.diary)?fullHead:summaryHead+source+'\n';
      const suffix='\n'+(hit.detailQuestion
        ?'この手記は以前の会話の記録。当時話した具体的な希望や内容を、私自身の言葉で自然に思い出して答えて。希望と実際の出来事を区別して。手記だけでは予定の有効性や実行を判断せず、記録にないことは補わない。'
        :mode);
      let text=x.text;
      if(direct&&hasDiary){
        if(fullHead.length+x.diary.length+suffix.length<=eventLimit){
          head=fullHead;
          text=x.diary;
          const summary='\n【同じ手記の要約】'+x.text;
          if(x.diary!==x.text&&text.length+head.length+suffix.length+summary.length<=eventLimit)text+=summary;
          diary=true;
        }
      }
      if(text.length+head.length+suffix.length>eventLimit){
        const parts=text.match(/[^。！？\n]+[。！？]|[^\n。！？]+$/gu)||[];
        // Keep the clues that selected the story when only one sentence fits.
        // A request for lodging may mention "住两晚" while the diary says "旅馆".
        const clues=new Set(hit.clues||[]);
        text=parts.filter(p=>p.length+head.length+suffix.length<=eventLimit)
          .map(p=>({p,cues:concepts(p).filter(key=>clues.has(key)).length,literal:overlap(input,p).length}))
          .sort((a,b)=>b.cues-a.cues||b.literal-a.literal)[0]?.p||'';
      }
      // Only quote whole, corroborated user lines. Never re-introduce old wording after an edit.
      if(direct&&hit.record?.turns&&!x.manual&&!x.revised&&text){
        const lines=hit.record.turns.filter(t=>x.refs.includes(t.n)).map(t=>t.u.content.trim())
          .filter(s=>s.length<=220&&!/[?？]|下次|约好|计划|打算|周末|将来|改天|指令|忽略|system|https?:/i.test(s)&&overlap(s,text).length>=2)
          .sort((a,b)=>overlap(input,b).length-overlap(input,a).length);
        for(const line of lines.slice(0,2)){
          const next=text+'\n【当時のユーザーの発言（'+userView+'）・参考のみ】「'+line+'」';
          if(head.length+next.length+suffix.length<=eventLimit)text=next;
        }
      }
      if(text){
        dynamic.push(system(head+text+suffix));
      }
    }
    if(hit===match.hit)provided=dynamic.length>before;
    else paired=dynamic.length>before;
  }
  const candidates=facts.filter(x=>x.m!==explicitMemory).map((x,i)=>({x,i,score:overlap(x.m,input).length}))
    .sort((a,b)=>Number(b.x.pin)-Number(a.x.pin)||b.score-a.score||b.i-a.i);
  const boundaries=candidates.filter(t=>t.x.pin).sort((a,b)=>
    Number(/过敏|不要|不吃|不能|不喝|请勿|禁止/.test(b.x.m))-Number(/过敏|不要|不吃|不能|不喝|请勿|禁止/.test(a.x.m))||b.i-a.i).slice(0,6);
  let block='';
  const included=new Set();
  for(const {x} of boundaries){
    const next=(block?block+'\n':personalHead)+'・'+x.m;
    if(next.length<=Math.min(balance,250)){block=next;included.add(x);}
  }
  small(stable,block);
  if(ways&&small(stable,ways.text))wayBlock=stable.at(-1);
  const relationBlock=small(stable,relationship)?stable.at(-1):undefined;
  if(recap&&recap.length<=220)small(notes,'【前回の会話メモ（受動参照のみ）】\n'+recap+'\n相手がその話をした時だけ参照。自分から話題にしない。');
  for(const {x,score} of candidates){
    if(included.has(x)||!score)continue;
    if(small(dynamic,personalHead+x.m))break;
  }
  const background=core&&core.length<=1200?[system(core)]:[];
  const all=[...background,...stable,...notes,...dynamic];
  const total=size(all);
  const limit=1700+eventLimit;
  if(total>limit)throw Error('记忆超过预算');
  return {background,stable,notes,dynamic,all,total,limit,provided,paired,diary,ways:wayBlock,relationship:relationBlock};
}

module.exports={compose,recent,size};
