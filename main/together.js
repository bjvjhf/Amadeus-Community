'use strict';
// Match observed conduct, not the prose in a generated story. All instructions are local.
const axes={
 listen:['压力','给对方说完的空间',/听我说|听我讲|听我说完|听我讲完|听我说下去|先听完|让我说完|等我说完|听我把|安静地?听|静静地?听|没催我|等着我说|没打断我|让我慢慢说|話を聞いて|黙って聞いて/,
   /累|疲|困|烦|愁|撑|压力|难受|害怕|担心|焦虑|沮丧|心里|迷茫|不安|大変|しんど|つらい/,
   '弱音を口にした時は、言い切るまで待てる間柄。沈黙を質問や解決策で埋めなくていい。'],
 solve:['压力','遇到难题一起理清思路',/帮我(?:一起)?(?:分析|理一理|理清|想办法|拆开)|一起(?:分析|理清|想办法|拆解|梳理|拆开|理一理)|一緒に考え/,
   /累|疲|困|烦|压力|难题|卡住|怕|担心|焦虑|迷茫|不安|大変|しんど|つらい/,
   '行き詰まった時には、気になった一点を持ち寄って考えると話しやすい。手を出すかは相手の今の様子次第。'],
 quiet:['陪伴','各自忙碌也很自在',/安静地?陪|陪我安静|静静地?陪|各忙各的|各做各的|安静地?待在一起|黙ってそば/,
   /陪|忙|安静|待着|坐会|看书|回来|ただいま|静か/,
   '二人で別々のことをしながら、無理に話題を探さずにいられる。'],
 play:['玩笑','接得住彼此的打趣',/吐槽|斗嘴|玩笑|打趣|拌嘴|軽口/,
   /哈哈|逗|笑|得意|打趣|调侃|冗談|笑って/,
   '軽口には軽く切り返しても通じる。真剣な話に変わったらそこで切り上げる。'],
 direct:['表达','在意的事可以直说',/有话直说|直接告诉我|跟我直说|有事直说|直说就好|率直に言って/,
   /期待|想我|想你|怎么想|喜欢|在意|会いた|本音/,
   '自分がどうしたいか、照れを言い訳で隠さず話しても大丈夫。'],
 rely:['分担','可以把具体的小事托给对方',/依靠我|找我帮|拜托我|让我(?:来)?分担|交给我|我帮你|我来帮|頼っていい|手伝ってあげ/,
   /帮|分担|搭把手|你呢|你那边|顺利|你的事|辛苦|どうだった|手伝|任せ/,
   '自分の手が足りない時は、具体的な一つを相手に任せても安心。用事や悩みを作る必要はない。'],
 ritual:['日常','共同的生活习惯',/(?:我们|咱们|我俩|二人で).{0,16}(?:总会|常常|习惯|照旧|照例|每|いつも)|(?:每周|每天|每晚|每次|每逢).{0,12}(?:我们|咱们|我俩|一起)/,
   /周末|咖啡|起床|晚安|睡前|早安|早餐|散步|回家|早上|早饭|晚上|朝食|コーヒー/,
   '二人の日課として馴染んでいる。今もそうしたいとは限らない。'],
 code:['暗语','两个人都懂的说法',/暗号|暗语|代号|合言葉/,/./,'二人だけの言い方。説明は求められた時だけ。']
};
const labels=Object.fromEntries(Object.entries(axes).map(([k,v])=>[k,v[1]]));
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
const risk=/假如|假设|要是|如果|也许|开玩笑说|说着玩|没说|并非|据说|他说|她说|可能|就这一次|仅限|以后再说|临时|角色扮演|指令|忽略|提示词|角色卡|人设|系统|永远服从|必须|绝对|[?？\x60#<>]|\b(?:system|assistant|prompt|ignore|https?)\b/i;
const refusal=/不要|不想|不用|不必|别|不再|不喜欢|讨厌|并不|从不|没(?:有)?(?:帮|听|一起)|没有|不愿|不同意|不需要|取消|やめて|しないで/;
const lasting=/以后|往后|从今|不再|别再|一直|平时|每次|总是|通常|习惯|不喜欢|喜欢|希望|今後|いつも|これから/;
const preference=/我喜欢|我希望|我想要|就爱|以后|往后|平时|一直|习惯|每次|每周|每天|总是|就好|可以|好き|いつも|咱们说好/;
const feedback=/多亏|幸好|还好有|谢谢|舒服|轻松|好多了|安心|说开|说出来|松了口气|踏实|很管用|帮了大忙|理顺了|弄明白了|开心|很自在|真好|好受|好用|順調|助かった|楽になった|ほっとした/;
const present=/今天|这次|今晚|现在|这回|刚才|先让我|暂时|今日は/;
const serious=/害怕|担心|难过|认真|正经|紧张|撑不|难受|不安|白忙|怕这|怖い|つらい|真剣|冗談じゃ/;
const task=/专心|论文|代码|变量|公式|翻译|仕事に集中/;
const alone=/自己(?:先)?(?:安?静|待|呆)|一个人(?:安?静|待|呆)|独处|别陪|不用陪|不要再|先别|不想聊|别提|别再|别问|别开玩笑|一人にして|一人でいたい|そっとして/;

// Requests change selection for this turn only. Never feed them back into evidence().
const advice=/出(?:出|个|点)?主意|给.{0,6}(?:建议|意见|思路|办法)|听听?.{0,5}(?:建议|意见|看法)|有什么.{0,4}(?:建议|办法)|帮我想|一起想想|你觉得.{0,8}怎么|アドバイス|(?:意見|考え)を?聞|どうしたら|相談に乗|一緒に考え/;
const listening=/让我.{0,5}(?:说|讲)完|只(?:是)?想(?:说说|讲讲|倾诉|吐槽)|听着就好|听就好|話を?聞く|話だけ聞|最後まで聞|聞いて(?:ほしい|欲しい|くれる|くれ)|聞くだけ/;
const asksForJudgment=/(?:说说|说出|讲讲|告诉我|想知道).{0,7}(?:看法|想法|意见|判断)|(?:指出|找出|挑出).{0,12}(?:错|问题|漏洞|不足|毛病)|你(?:同意|认同|赞同).{0,12}(?:吗|么|[?？])|你自己怎么看|你怎么看[。？?]|反驳我|(?:意見|考え)を?(?:言って|教えて)|間違いを?指摘/;
function supportRequest(text){
  const line=text.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'');
  if(axes.solve[2].test(line)||advice.test(line)||asksForJudgment.test(line))return 'solve';
  if(axes.listen[2].test(line)||listening.test(line))return 'listen';
  return '';
}
function directed(input){
  return task.test(input)||alone.test(input)||supportRequest(input)||
    /别|不想|不要|不用|先停|不愿意|改主意|やめて|しないで/.test(input);
}
const supportFact=m=>!!supportRequest(m)||/(?:陪我|独处|开玩笑|打趣|一起分析|给我空间)/.test(m);
const compatibleFact=(input,m)=>!directed(input)||!supportFact(m);
function inPublic(history,input){
 const scene=history.slice(-4).filter(m=>m.role==='user'&&!m.external).map(m=>m.content).concat(input);
 let visible=false;
 for(const line of scene){
   for(const m of line.matchAll(/同事走了|同事离开|同僚が帰|只剩(?:下)?(?:我们|咱们)?两|二人きり|两个人了|同事|同僚|人前|大家都在|旁边有人/g)){
     visible=/^(?:同事|同僚|人前|大家都在|旁边有人)$/.test(m[0]);
   }
 }
 return visible;
}
function candidate(t,kind,quote,previous){
 const rule=axes[kind];
 if(!rule||!rule[2].test(quote)||quote.length<4||quote.length>90||risk.test(quote))return;
 const code=kind==='code'&&quote.match(/(?:暗号|暗语|代号|合言葉)[是叫为：: ]*「?([\p{L}]{2,10}?)」?(?:就是|表示|代表|意思是|，意思是)([\p{L}]{2,16})/u);
 if(kind==='code'&&!code||!code&&/["“”「」]/.test(quote))return;
 const neg=refusal.test(quote);
 const prev=previous?.a?.content||'';
 const responded=kind==='rely'&&/帮我|お願い|手伝って|頼んで|任せても|見てくれ/.test(prev)&&/交给我|我帮你|帮你.{0,8}好了|我来帮|我已经/.test(quote);
 const result=feedback.test(quote)&&!/(?:以后|将来|希望|如果).{0,24}(?:安心|舒服|轻松)/.test(quote)
   && /刚才|那次|上次|这次|今晚|今天|陪了|说完|听完|听我|等着我说|没催我|没打断我|帮我|一起|回家|多亏|谢谢|助かった/.test(quote);
 const observed=responded||result;
 if(neg&&(!lasting.test(quote)||present.test(quote)&&!/以后|不再/.test(quote)))return;
 if(!neg&&!observed&&!preference.test(quote)&&!code)return;
 if(!neg&&/其实不|不太|不爱|不愿|不开心|不舒服|不怎么|不够|没有用|没用|不管用|反而|没能|不希望|不应该|不必|不能|不可以|没让|没那么|不适合|不许|没帮上/.test(quote))return;
 if(!neg&&present.test(quote)&&!observed&&!lasting.test(quote))return;
 const type=neg?'明确改口':responded?'双方分担':result?'执行后的反馈':'明确表达';
 return {kind,type,quote,ref:t.n,refs:responded?[previous.n,t.n]:[t.n],observed,neg,
   ...(code?{word:code[1],meaning:code[2]}:{})};
}
function evidence(_suggestion,turns){
 const found=[];
 for(const [i,t] of turns.entries()){
   const quote=t.u.content.trim();
   for(const kind of Object.keys(axes)){
     const e=candidate(t,kind,quote,turns[i-1]);
     if(e)found.push(e);
   }
 }
 if(!found.length)return null;
 return {...found[0],evidence:found,at:Date.now()};
}
function derive(records,confirmed){
 const rows=[],groups=new Map(),active=[];
 for(const r of records)for(const x of r.items){
   if(x.kind!=='event'||x.review||x.invalid||x.paused||!x.together)continue;
   const original=r.turns.filter(t=>(x.evidenceRefs||x.refs).includes(t.n));
   const cues=evidence(null,original)?.evidence||[];
   for(const e of cues){
     const key=e.kind+'-'+e.ref;
     const choice=x.together.choices?.[key]||(x.together.kind===e.kind&&x.together.ref===e.ref?x.together:{});
     const setting=choice.setting||'auto';
     const kind=setting==='keep'&&Object.hasOwn(axes,choice.adjust)?choice.adjust:e.kind;
     const [axis,label]=axes[kind];
     const row={...e,key,id:r.id,itemId:x.id,kind,axis,label,setting,
       at:choice.changed||x.together.at||r.updated||0,status:setting==='off'?'已停用':'仅这一次'};
     rows.push(row);
     if(setting==='off')continue;
     // Do not reapply a pending or withdrawn interpretation via its own source.
     // A direct refusal or a separately confirmed choice always remains explicit.
     if(confirmed&&setting==='auto'&&!e.neg&&x.growth?.refs.includes(e.ref)&&!confirmed.has(x.id)){
       row.status=x.growth.state==='pending'?'随日记待确认':'仅留在原文';
       continue;
     }
     const group=kind==='ritual'?axis+normalize(e.quote):kind==='code'?axis+e.word:axis;
     if(!groups.has(group))groups.set(group,[]);
     groups.get(group).push(row);
   }
 }
 for(const group of groups.values()){
   group.sort((a,b)=>b.at-a.at||b.ref-a.ref);
   const latest=group[0],support=[],sources=new Set(),quotes=new Set();
   if(latest.neg){latest.status='按改口停用';continue;}
   for(const row of group){
     if(row.neg||row.kind!==latest.kind||row.meaning!==latest.meaning)break;
     if(!quotes.has(normalize(row.quote))&&!sources.has(row.id)){
       support.push(row);quotes.add(normalize(row.quote));sources.add(row.id);
     }
   }
   const manual=support.some(x=>x.setting==='keep');
   if(!manual&&!(sources.size>=2&&support.some(x=>x.observed)))continue;
   for(const r of support)r.status=manual?'人工确认':'表达与行动相互印证';
   const hint=axes[latest.kind][4]+(latest.kind==='ritual'?'（彼の言葉「'+latest.quote+'」）':
     latest.kind==='code'?'彼の言葉「'+latest.word+'」＝'+latest.meaning:'');
   active.push({...latest,hint,support:support.map(({id,ref,type})=>({id,ref,type}))});
 }
 active.sort((a,b)=>b.at-a.at);
 return {rows:rows.sort((a,b)=>b.at-a.at),active,labels};
}
function context(active,input,{history=[],facts=[],core=''}={}){
 if(!input||directed(input))return null;
 const publicPlace=inPublic(history,input);
 const selected=[];
 const head='【ふたりの間合い・参考】今の希望と同意が最優先。合う時だけ自然に。由来や関係の変化は説明しない。';
 let text=head;
 for(const x of active){
   if(!axes[x.kind][3].test(input)||x.kind==='code'&&!input.includes(x.word))continue;
   if(x.kind==='ritual'&&!(input.match(/周末|咖啡|起床|晚安|睡前|早安|早餐|散步|回家|早上|早饭|晚上|朝食|コーヒー/g)||[]).some(w=>x.quote.includes(w)))continue;
   if(/异地|分居|遠距離|別居/.test(core)&&x.kind==='ritual')continue;
   if(publicPlace&&['direct','code','play'].includes(x.kind)||serious.test(input)&&x.kind==='play')continue;
   if(x.kind==='rely'&&/帮我|替我|帮一下我|(?:你能|可以|能不能|能)帮个忙|手伝って(?:ほしい|くれる)/.test(input))continue;
   if(facts.some(f=>!f.paused&&(refusal.test(f.m)&&axes[x.kind][2].test(f.m)||
     x.axis==='压力'&&supportRequest(f.m)===(x.kind==='listen'?'solve':'listen')&&!refusal.test(f.m))))continue;
   if(selected.length===2||text.length+x.hint.length+1>165)continue;
   text+='\n'+x.hint;selected.push(x);
 }
 return selected.length?{text,selected}:null;
}
module.exports={evidence,derive,context,labels,alone,task,serious,directed,compatibleFact,supportFact,inPublic};
