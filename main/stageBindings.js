'use strict';
// Shared by the desktop stage, card validator and offline preflight.
(function expose(factory){
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else window.StageBindings=api;
})(function(){
  const spans={
    ParamAngleX:[-30,30],ParamAngleY:[-30,30],ParamAngleZ:[-30,30],
    ParamBodyAngleX:[-10,10],ParamBodyAngleY:[-10,10],ParamBodyAngleZ:[-10,10],
    ParamEyeBallX:[-1,1],ParamEyeBallY:[-1,1],ParamEyeLOpen:[0,1],ParamEyeROpen:[0,1],
    ParamMouthOpenY:[0,1],ParamBreath:[0,1],ParamArmPose:[0,1]
  };
  const object=v=>v && typeof v==='object' && !Array.isArray(v);
  const validName=v=>typeof v==='string' && v.trim().length>0 && v.length<=128 &&
    !/[\x00-\x1f]/.test(v) && !['__proto__','constructor','prototype'].includes(v);
  function motion(value){
    if(Number.isSafeInteger(value) && value>=0)return {group:'Default',index:value};
    if(!object(value) || !validName(value.group) || !Number.isSafeInteger(value.index) || value.index<0 ||
        (value.duration_ms!==undefined && !(Number.isFinite(value.duration_ms) &&
          value.duration_ms>=100 && value.duration_ms<=30000))) return null;
    return value;
  }
  function axes(config){
    const map=config.parameters===undefined ? {} : config.parameters;
    if(!object(map)||Object.keys(map).some(k=>!Object.hasOwn(spans,k)))
      throw Error('请检查 live2d.parameters 中的标准参数名');
    const result=new Map(),seen=new Set();
    for(const [name,[lo,hi]] of Object.entries(spans)){
      // The two-pose arm control is an opt-in convention, not a Cubism requirement.
      const item=Object.hasOwn(map,name)?map[name]:name==='ParamArmPose'?null:name;
      if(item===null) continue;
      const {id,min=lo,max=hi}=typeof item==='string'?{id:item}:item;
      if(!validName(id)||seen.has(id)||!Number.isFinite(min)||!Number.isFinite(max)||
          !Number.isFinite(max-min)||max===min|| !Number.isFinite((hi-lo)/(max-min)))
        throw Error('请检查 live2d.parameters 参数 ID、重复绑定和取值范围');
      seen.add(id);
      result.set(name,{id,lo,hi,min,max});
    }
    return result;
  }
  function validate(config){
    axes(config);
    if(Object.values(config.motions).some(v=>!motion(v))||
        (config.idle_motion!=null&&!motion(config.idle_motion)))
      throw Error('请检查动作组、从 0 开始的动作索引和可选时长');
    if(config.lip_sync!==undefined){
      const o=config.lip_sync;
      if(!object(o)||Object.keys(o).some(k=>!['gain','threshold','rate'].includes(k)))
        throw Error('请检查 live2d.lip_sync 参数');
      for(const [key,lo,hi] of [['gain',0,4],['threshold',0,1],['rate',0.1,4]]){
        if(o[key]!==undefined && (!Number.isFinite(o[key])||o[key]<lo||o[key]>hi))
          throw Error('口型参数超出范围 '+key);
      }
    }
  }
  function bind(core,config){
    const map=axes(config);
    return {
      getParameterValueById(name){
        const a=map.get(name);
        if(!a)return 0;
        const v=core.getParameterValueById(a.id);
        return Number.isFinite(v)?a.lo+(v-a.min)/(a.max-a.min)*(a.hi-a.lo):0;
      },
      setParameterValueById(name,value){
        const a=map.get(name);
        if(!a||!Number.isFinite(value))return;
        const t=Math.max(0,Math.min(1,(value-a.lo)/(a.hi-a.lo)));
        core.setParameterValueById(a.id,a.min+t*(a.max-a.min));
      }
    };
  }
  return {bind,motion,validate};
});
