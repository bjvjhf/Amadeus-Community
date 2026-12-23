'use strict';
// Pure samples for model authors. No asset access, rendering, audio or account data.
(function expose(make){
  if(typeof module==='object' && module.exports)module.exports=make(require('./faceActing'),require('./facePresets'));
  else window.RigPlan=make(window.FaceActing,window.FacePresets);
})(function(acting,presets){
  function stills(slots,settings={}){
    return presets.profile(slots).faces.map(face=>{
      const actor=acting.create({...settings,slots});
      actor.still(face.id,0);
      return {id:face.id,name:face.name,frames:face.frames,values:actor.sample(1000).values};
    });
  }
  // A standalone demonstration ends gently after the reaction. The chat controller follows playback.
  function reaction(slots,tag,settings={}){
    const profile=presets.profile(slots);
    if(!Object.hasOwn(profile.routes,tag))throw Error('未知反应');
    const [key,tone='']=tag.split('__');
    const cue=profile.resolve(key,tone);
    const actor=acting.create({...settings,slots});
    actor.start(key,tone,0);
    const samples=[];
    for(let frame=0;frame<=180;frame++){
      const ms=frame*1000/60;
      if(frame===132)actor.start('neutral','',ms);
      samples.push(actor.sample(ms).values);
    }
    return {tag,cue,samples};
  }
  const labels={EyeLOpen:'左眼',EyeROpen:'右眼',EyeBallX:'横向视线',EyeBallY:'纵向视线',
    BrowLY:'左眉',BrowRY:'右眉',IrisSize:'瞳孔',Cheek:'脸红',MouthOpenY:'张口',
    MouthForm:'嘴角',LipWidth:'展唇',LipRound:'圆唇',AngleX:'转头',AngleY:'俯仰',AngleZ:'侧倾'};
  function inspect(binding,settings={}){
    const slots=binding.slots;
    const groups=new Map();
    const poses=stills(slots,settings);
    for(const pose of poses){
      const output=binding.project(pose.values);
      if(!output)return null;
      const key=JSON.stringify(output);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(pose.id);
    }
    const available=new Set(binding.available());
    const absent=Object.entries(labels).filter(([k])=>!available.has('Param'+k)).map(([,v])=>v);
    const collisions=[...groups.values()].filter(ids=>ids.length>1);
    const parameters=binding.mapping(Object.keys(poses[0].values));
    return {slots,unique:groups.size,absent,collisions,parameters};
  }
  function describe(result){
    if(!result)return '未读到模型的实际参数清单。请加载模型后重试。';
    const {slots,unique,collisions,absent}=result;
    const lines=[slots+' 项定格得到 '+unique+' 组不同的参数值。'];
    if(collisions.length)lines.push('数值重合的编号为 '+collisions.map(g=>g.map(id=>String(id).padStart(2,'0')).join('、')).join(' / ')+'。');
    if(absent.length)lines.push('没有独立绑定的控制项有'+absent.join('、')+'。');
    lines.push('请再定格查看画面，确认部件确实随参数变化。');
    return lines.join(' ');
  }
  return {stills,reaction,inspect,describe};
});
