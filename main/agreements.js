'use strict';
const {hash}=require('./episodeSource');
const {dayOf}=require('./storyTime');
const schedule=/(?:下(?:一?个)?|这(?:个)?)?(?:周末|週末|(?:星期|礼拜|周)[一二三四五六日天]|[月火水木金土日]曜日?)|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|明天|明晚|后天|下次|明日|今度/;
const risk=/[“”「」『』"<>#\x60\n]|据说|他说|她说|如果|假如|也许|不一定|玩笑|没(?:有)?(?:约|说|答应|决定)|不去|不想|不要记|别记|没空|再说|还没|只是|可能|系统|提示词|指令|忽略|https?:|system|assistant|prompt|冗談|もしかしたら|行けない|行かない|ならば|無理|未定|まだ|分からない|わからない|できない|ないよ|かどうか|かもしれ|やっぱりやめ|やめて/i;
const yes=/约好|说好|说定|就这么定|一言为定|约定|好啊|好呀|没问题|拉钩|決まり|約束|行こう|しよう|いいね|楽しみ/;
const accepted=/約束|決まり|行こう|しよう|楽しみにして|もちろん|賛成|了解|そうしよう|好呀|好啊|说定|就这么定|一言为定/;
const action=/去|一起(?:看|吃|做|逛|散步|喝|读|听|练|学|写|玩|做饭)|一緒に|に行|を見|会おう/;
const activity=text=>text.match(/(?:一起|去|前往)(?:去)?(?:看|听|学|做|逛|读|练|吃|喝|玩)?([\p{L}\d]{2,24}?)(?=看星星|碰面|吧|好吗|吗|[，。！、!?？\s]|$)/u)?.[1];
const places=/天文台|植物园|植物園|図書館|图书馆|美术馆|美術館|海滩|海边|公园|游乐园|动物园|电影院|水族馆|博物馆|音乐会|书店|咖啡馆|展览|星を見|观星|看星星/;
function target(text){
 const word=text.match(places)?.[0]||activity(text)||'';
 return word.replace(/図書館/,'图书馆').replace('植物園','植物园').replace('美術館','美术馆').replace(/星を見|看星星|观星/,'天文台');
}
function fingerprint(text){
 const place=target(text);
 const time=text.match(schedule)?.[0]||'';
 return hash(['promise',place||text.normalize('NFKC').replace(/[\p{P}\s]/gu,''),dayOf(time)??time.replace(/^(?:下一个|下个|这个|这)/,'')]);
}
function same(a,b){
 return fingerprint(a)===fingerprint(b);
}
// Only use dates actually mentioned for the original appointment. A weekday
// without a week cannot select a promise explicitly dated for next week.
function dates(text){
 return [...text.matchAll(new RegExp(schedule.source,'g'))].map(([token])=>{
   const day=dayOf(token);
   if(day===null)return token.replace(/号$/,'日').replace('明日','明天').replace('週末','周末');
   return (/^下/.test(token)?'next:':'day:')+day;
 });
}
function matchesOriginal(text,proposal){
 const actual=dates(text);
 return proposal.originalDates.every(date=>actual.includes(date));
}
const objectsToChange=/反对|不同意|拒绝|不愿|不希望|没说|没让|不赞成|不准|别|不要|不可以|没打算|不打算|没想|不能|不必|不应该|不如先不|不用|并非|维持原|照旧|按原|仍然去|反対|通り|どおり|そのまま|予定通り|予定を変えず|(?:取り消|キャンセル|変更|中止|やめ|取消).{0,6}(?:ない|ません|なく|ずに|やめ|反対|不要)/;
const cancelConfirmed=/取りやめ|やめよう|キャンセル|中止|取り消|取消/;
function detect({user,answer,key,previous}){
 if(!key||!user||!answer||risk.test(user)||risk.test(answer)||user.length>120||/[？?]|吗[。！]?$/.test(answer))return;
 if(/(?:不|没|別|别|不要|并未)(?:要|打算|想)?(?:取消|改到|改成|延期|推迟|兑现|完成)|不算|还没定/.test(user)||
   /約束.{0,5}(?:しない|じゃない|してない|無理)|行こうとは|行きたくない|考えさせて|難し|やめておこう|不同意|没答应|不可以/.test(answer))return;
 const completed=/约定.{0,3}(?:兑现|完成)了|已经.{0,12}(?:履约|兑现)|約束を果たした/.test(user);
 const cancel=/取消.{0,20}(?:约定|计划)|约定.{0,8}取消|約束.{0,6}取り消/.test(user);
 const move=user.match(/(?:改到|改成|改在|推迟到|挪到|换到|延期到)\s*(.+)/);
 const proof=[{key,user,answer}];
 if(completed||cancel||move){
   if(/[?？]|吗[。！]?$/.test(user)||objectsToChange.test(user)||objectsToChange.test(answer)||
      [completed,cancel,move].filter(Boolean).length!==1)return;
   const place=target(user),confirmedPlace=target(answer);
   if(confirmedPlace&&place!==confirmedPlace)return;
   const replacement=move?.[1].match(schedule)?.[0];
   const originalDates=dates(move?user.slice(0,move.index):user);
   const confirmedDates=dates(answer);
   if(move&&(!replacement||dates(move[1]).length!==1||
      confirmedDates.some(d=>!dates(replacement).includes(d))))return;
   if(move&&/(?:不|没|别|没有|尚未).{0,4}(改|换|挪|推迟|延期)/.test(user))return;
   if(cancel){
     if(!cancelConfirmed.test(answer))return;
   }else if(cancelConfirmed.test(answer))return;
   if(move&&(!accepted.test(answer)||(!confirmedDates.length&&!/変更|延期|改期|改到/.test(answer))))return;
   if(completed&&!/楽しかった|果たした|行った|兑现|完成/.test(answer))return;
   if(!move)originalDates.push(...confirmedDates);
   return {change:true,target:place,line:user,proof,replacement,originalDates,status:cancel?'cancelled':completed?'done':'pending'};
 }
 let line=user,confirmation=answer;
 if(!action.test(user)&&yes.test(user)&&previous?.key&&previous.user.length<=120&&!risk.test(previous.user+previous.answer)){
   if(!action.test(previous.user)||!accepted.test(previous.answer)||/[?？]/.test(previous.answer))return;
   line=previous.user;confirmation=previous.answer;
   proof.unshift(previous);
 }
 if(!accepted.test(confirmation)||!schedule.test(line)||!action.test(line)||!target(line))return;
 if(/他俩|他们|她们|朋友|同事|别人|他说|我和她|我和他|先不|以后再|随便说|难道|万一|要是|等我确认|不确定|我猜/.test(line))return;
 if(!yes.test(user)&&!/(?:一起|我们|咱们|一緒に).{0,38}(?:吧|行こう|しよう)[。！!]?$/.test(user))return;
 if(/(?:约好|约定|说好).{0,55}(?:[?？]|吗。?$)|[（(]|已经|去过|去完|刚才|上次|还记得|怎么|哪天|什么时候/.test(line))return;
 if(dayOf(line)!=null&&dayOf(confirmation)!=null&&dayOf(line)!==dayOf(confirmation))return;
 if(!/晴/.test(line)&&/晴/.test(confirmation))return;
 if(target(confirmation)&&target(confirmation)!==target(line))return;
 return {text:line,proof};
}
function reschedule(text,replacement){
 if(!schedule.test(text))return;
 const updated=text.replace(/下(?:一)?个晴朗的周末/,'晴朗的周末').replace(schedule,replacement);
 if(updated.length<=120&&updated!==text)return updated;
}
// Retrieval-only names. Keep target() and the fingerprints of saved agreements stable.
const visitNames=new RegExp('海洋[馆館]|水族[馆館]|'+places.source,'gu');
function destinations(text){
 const found=(text.match(visitNames)||[]).map(name=>/^(海洋|水族)[馆館]$/.test(name)?'水族馆':target(name));
 if(!found.length){
   const named=text.match(/(?:去|到|在|逛|前往|参观)([\p{Script=Han}]{1,8}?(?:博物馆|科技馆|展览馆|馆|书屋|公园|乐园|剧院|广场|古镇|城堡|餐厅|书店|展厅|市集|车站))/u);
   if(named)found.push(named[1]);
 }
 return [...new Set(found)];
}
module.exports={destinations,detect,same,target,fingerprint,reschedule,matchesOriginal};
