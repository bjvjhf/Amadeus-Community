'use strict';

const diaryLimit=600;

// Accept one complete document. Never guess the missing end of a truncated response.
function document(raw){
  let text=raw.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i,'');
  if(!text)throw Error('episode-empty');
  if(text.startsWith('"')){
    try{text=JSON.parse(text).trim();}catch{throw Error('episode-json');}
  }
  const start=text.search(/[\[{]/);
  const end=Math.max(text.lastIndexOf('}'),text.lastIndexOf(']'));
  if(start<0){
    const plain=text.replace(/^\x60{3}(?:text|markdown)?\s*([\s\S]+?)\s*\x60{3}$/i,'$1');
    const title=plain.match(/^#\s+([^\n]{1,40})\n+/);
    const diary=plain.slice(title?.[0].length||0).trim();
    if(diary.length>=20&&diary.length<=diaryLimit&&diary.includes('我')&&diary.includes('对方')&&
       !/[{}[\]\x60]|标题[:：]|摘要[:：]|(?:system|assistant|user|event|diary|plans)\b/i.test(diary))
      return {event:{title:title?.[1],diary}};
    throw Error('episode-structure');
  }
  if(end<start||/[}\]]/.test(text.slice(0,start)))throw Error('episode-json');
  const json=text.slice(start,end+1);
  // Preserve quotation marks, escape sequences and commas inside the diary.
  try{return JSON.parse(json.replace(/"(?:[^"\\]|\\.)*"|,\s*(?=[}\]])/g,m=>
    m.startsWith(',')?'':m.replace(/\r?\n/g,'\\n').replace(/\t/g,'\\t')));}
  catch{throw Error('episode-json');}
}
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
function decode(raw){
  let obj=document(raw);
  if(Array.isArray(obj)&&obj.length===1)obj=obj[0];
  if(!object(obj))throw Error('episode-structure');
  let event=Object.hasOwn(obj,'event')?obj.event:obj.events??obj['共同经历']??obj['事件'];
  if(event===undefined&&object(obj.diary)&&typeof obj.diary.body==='string')
    event={...obj.diary,diary:obj.diary.body};
  if(event===undefined&&(obj.diary||obj['日记']||obj['随笔']))event=obj;
  if(Array.isArray(event)&&event.length===1)event=event[0];
  if(event!==null&&!object(event))throw Error('episode-structure');
  if(event){
    event={...event,title:event.title??event['标题'],text:event.text??event.summary??event['摘要'],
      diary:event.diary??event['日记']??event['随笔'],refs:event.refs??event['轮次']??event['来源轮次']};
  }
  let plans=obj.plans??obj['约定']??[];
  if(object(plans)&&typeof plans.text==='string')plans=[plans];
  const badPlans=!Array.isArray(plans)||plans.length>6;
  if(!event&&badPlans)throw Error('episode-plans');
  return {event,plans:badPlans?[]:plans,badPlans};
}
function numbers(input){
  const values=Array.isArray(input)?input:typeof input==='string'?input.split(/[，,、]/):input==null?[]:[input];
  return [...new Set(values.map(n=>{
    if(typeof n==='string'&&/^第?\s*\d+\s*轮?$/.test(n.trim()))return Number(n.replace(/\D/g,''));
    return n;
  }))];
}
module.exports={decode,numbers,diaryLimit};
