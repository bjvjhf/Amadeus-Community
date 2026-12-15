'use strict';
// Replay only completed turns plus this submission. Nothing is written to a session.
(function(root){
 const weekdays='日一二三四五六';
 const dayOf=text=>{
   const cn=text.match(/(?:周|星期|礼拜|週)([日天一二三四五六])/);
   if(cn)return weekdays.indexOf(cn[1]==='天'?'日':cn[1]);
   const ja=text.match(/([日月火水木金土])曜/);
   return ja?'日月火水木金土'.indexOf(ja[1]):null;
 };
 const real=/现实|真实日期|实际日期|电脑时间|现在几点|今天(?:是)?(?:星期几|周几|几号|几月)|現実|実際の|今日(?:は)?何曜|今何時/;
 const quoted=/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’/gu;
 const conditional=/如果|假如|假设|要是|等到|等(?:下)?周|还没|不到|并非|不是|下周|下个星期|那天|上周|他说|她说|你说过|引用|比如|剧本|なったら|ならば|もし|来週|先週/;
 function advance(state,line){
   const text=line.replace(quoted,'').trim();
   if(real.test(text)||conditional.test(text))return state;
   const m=text.match(/(?:^|[（(，,。！\s])(?:一?转眼|时间一晃|一晃|时间来到|已经|现在|终于|今天|时间跳到|时间快进到|もう|いつの間にか)*[，,、\s]*(到(?:了)?(?:周|星期|礼拜)[日天一二三四五六]了?|(?:周|星期|礼拜)[日天一二三四五六]了|[日月火水木金土]曜日になった|(?:到(?:了)?|来到)?(?:第二天|次日|翌日)(?:了|になった)?)(?=$|[早晚午夜下上，。！、）)\s,]|的(?:早晨|早上|晚上))/);
   if(!m||/^(?:到周.|到星期.|到礼拜.)$/.test(m[1]))return state;
   const day=dayOf(m[1]);
   return day!==null?{day,offset:0}:{day:state?.day==null?null:(state.day+1)%7,offset:(state?.offset||0)+1};
 }
 function read(history=[],input=''){
   if(real.test(input))return null;
   let state=null;
   for(let i=0;i+1<history.length;i++){
     const u=history[i],a=history[i+1];
     if(u.role==='user'&&a.role==='assistant'&&!u.external&&!a.external&&!u.imageAttached&&!a.notice&&a.content?.trim())
       state=advance(state,u.content);
   }
   return advance(state,input);
 }
 function description(state){
   if(!state)return '';
   const day=Number.isInteger(state.day)&&state.day>=0&&state.day<7?'日月火水木金土'[state.day]+'曜日':'';
   const offset=Number.isSafeInteger(state.offset)&&state.offset>0?state.offset+'日後':'';
   return day||offset?'\n【この会話の物語上の時点】'+[offset,day].filter(Boolean).join('・')+'（上記の現在時刻は現実の時計）':'';
 }
 const api={read,dayOf,description,real};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
 else root.StoryTime=api;
})(globalThis);
