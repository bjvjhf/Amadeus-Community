'use strict';
// Shared by the desktop stage, card validator and offline preflight.
(function expose(factory){
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else window.StageBindings=api;
})(function(){
  // Extended axes are optional. Cubism can fabricate indices for absent names, so use
  // the physical parameter inventory where available and never detect axes by writing.
  const selects={
    ParamBrowStyle:[0,3],ParamMouthStyle:[0,8],ParamCStance:[0,19],ParamCHead:[0,19],
    ParamCLip:[0,25],ParamCLid:[0,25],ParamCGaze:[0,21],ParamCBrow:[0,27]
  };
  const alternatives={
    ParamBrowLAngle:'ParamBrowAngleL',ParamBrowRAngle:'ParamBrowAngleR',
    ParamMouthForm:'ParamLipCorners',ParamLipRound:'ParamLipVowel',ParamIrisSize:'ParamIrisRadius'
  };
  const extra={
    ...selects,ParamCIncline:[0,1],ParamEyeHappy:[0,1],
    ParamBrowLY:[-1,1],ParamBrowRY:[-1,1],ParamBrowLAngle:[-1,1],ParamBrowRAngle:[-1,1],
    ParamEyeLSmile:[0,1],ParamEyeRSmile:[0,1],ParamIrisSize:[-1,1],ParamCheek:[0,1],
    ParamMouthForm:[-1,1],ParamLipWidth:[-1,1],ParamLipRound:[-1,1]
  };
  const spans={
    ...extra,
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
    const explicit=new Set(Object.values(map).map(v=>typeof v==='string'?v:v?.id));
    for(const [name,[lo,hi]] of Object.entries(spans)){
      // An old card may already use one of the new IDs for a different control.
      if(Object.hasOwn(extra,name)&&!Object.hasOwn(map,name)&&explicit.has(name))continue;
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
    if(config.performance!==undefined){
      const o=config.performance;
      const ranges={pitch:[-15,15],motion:[0,2],gaze:[0,2],cheek:[0,2]};
      if(!object(o)||Object.keys(o).some(k=>!['readings','slots'].includes(k)&&!Object.hasOwn(ranges,k)))
        throw Error('请检查 live2d.performance 设置');
      if(o.slots!==undefined&&![39,28].includes(o.slots))
        throw Error('神态编号表请选 39 或 28');
      for(const [key,[lo,hi]] of Object.entries(ranges)){
        if(o[key]!==undefined&&(!Number.isFinite(o[key])||o[key]<lo||o[key]>hi))
          throw Error('神态参数超出范围 '+key);
      }
      if(o.readings!==undefined&&(!object(o.readings)||Object.keys(o.readings).length>256||
        Object.entries(o.readings).some(([k,v])=>!validName(k)||typeof v!=='string'||!/^[ぁ-ゖァ-ヺー]{1,80}$/u.test(v))))
        throw Error('请给 live2d.performance.readings 填写词语和对应的日语假名');
    }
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
  function convert(name,axis,value){
    const t=Math.max(0,Math.min(1,(value-axis.lo)/(axis.hi-axis.lo)));
    let output=axis.min+t*(axis.max-axis.min);
    if(Object.hasOwn(selects,name)){
      output=Math.round(output);
      if(Number.isFinite(axis.limit))output=Math.min(axis.limit,output);
    }
    return output;
  }
  // The modelling tools and the renderer share this conversion, including reversed axes.
  function specification(config={}){
    return Array.from(axes(config),([name,a])=>({name,...a,step:Object.hasOwn(selects,name)||name==='ParamCIncline'}));
  }
  function bind(core,config){
    const map=axes(config);
    const raw=core._model?.parameters ?? core.getModel?.()?.parameters;
    const ids=raw?.ids ? Array.from(raw.ids,String) : null;
    const reserved=new Set(Array.from(map.values(),a=>a.id));
    for(const [name,axis] of map){
      const explicit=Object.hasOwn(config.parameters||{},name);
      const alt=alternatives[name];
      if(ids && !ids.includes(axis.id) && !explicit && alt && ids.includes(alt) && !reserved.has(alt))
        axis.id=alt;
      const i=ids?.indexOf(axis.id);
      if(ids ? i<0 : Object.hasOwn(extra,name)&&!explicit){
        map.delete(name);
        continue;
      }
      if(Object.hasOwn(selects,name) && ids){
        axis.limit=raw.maximumValues?.[i];
      }
    }
    const banked=['Stance','Head','Lid','Lip','Gaze','Brow','Incline'].every(k=>map.has('ParamC'+k));
    return {
      available(){return Array.from(map.keys());},
      // Explicit bindings for offline players, which cannot resolve aliases at run time.
      mapping(names){
        const explicit={...config.parameters};
        for(const name of names){
          const a=map.get(name);
          if(!a)explicit[name]=null;
          else if(a.id!==name && !Object.hasOwn(explicit,name))explicit[name]=a.id;
        }
        return explicit;
      },
      // Project without writing to Cubism. Do not invent physical axes on legacy wrappers.
      project(values){
        if(!ids)return null;
        const output=[];
        for(const [name,a] of map){
          if(!Number.isFinite(values[name]))continue;
          const i=ids.indexOf(a.id);
          const lower=raw.minimumValues?.[i] ?? -Infinity;
          const upper=raw.maximumValues?.[i] ?? Infinity;
          output.push([a.id,Math.fround(Math.min(upper,Math.max(lower,convert(name,a,values[name]))))]);
        }
        return output;
      },
      slots:config.performance?.slots ?? (banked ? 28 : 39),
      getParameterValueById(name){
        const a=map.get(name);
        if(!a)return 0;
        const v=core.getParameterValueById(a.id);
        return Number.isFinite(v)?a.lo+(v-a.min)/(a.max-a.min)*(a.hi-a.lo):0;
      },
      setParameterValueById(name,value){
        const a=map.get(name);
        if(!a||!Number.isFinite(value))return;
        core.setParameterValueById(a.id,convert(name,a,value));
      }
    };
  }
  return {bind,motion,validate,specification,convert};
});
