'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {read,readTemplate,validateCard,validateStage,parseDocument}=require('../main/characterReader');
const bundled=readTemplate();
const base=require('../characters/template.json');
const recall=require('../main/recall');
const scene=require('../main/sceneReply');
const stage=require('../renderer/stageIntent');
const sse=require('../main/sse');
const {inspect}=require('../main/modelFiles');
function temporary(fn){
  const root=path.resolve(__dirname,'..');
  const dir=fs.mkdtempSync(path.join(root,'.test-'));
  try { return fn(dir); }
  finally {
    if(path.dirname(dir)===root&&/^\.test-\w{6}$/.test(path.basename(dir)))
      fs.rmSync(dir,{recursive:true,force:true});
  }
}
test('custom cards cannot silently reuse the sample profile',()=>temporary(dir=>{
  const file=path.join(dir,'card.json');
  assert.deepEqual(read(file),bundled);
  assert.deepEqual(bundled.card,base);
  assert.deepEqual(Object.keys(base),['id','name','persona','examples','greeting','greetingZh']);
  assert.ok(bundled.voice.reference_id);
  for(const id of ['../x','User',base.id,'',null]){
    fs.writeFileSync(file,JSON.stringify({...base,id}));
    assert.throws(()=>read(file));
  }
  assert.throws(()=>validateCard({...base,persona:''}));
  assert.deepEqual(bundled.live2d.models,{});
  assert.equal(new Set(Object.values(bundled.live2d.expressions).filter(Boolean)).size,13);
  assert.equal(bundled.live2d.idle_motion,0);
  assert.equal(bundled.live2d.motions.nod,1);
  assert.equal(bundled.live2d.motions.flustered,8);
  assert.ok(bundled.live2d.skip_blink.includes(bundled.live2d.expressions.happy));
}));
test('new characters start neutral and explicit template copies keep their dialogue',()=>temporary(dir=>{
  const {spawnSync}=require('node:child_process');
  for(const sub of ['main','scripts','characters','config'])fs.mkdirSync(path.join(dir,sub));
  for(const name of ['main/characterReader.js','main/stageBindings.js','scripts/create-card.cjs','characters/template.json','config/live2d.md','config/voice.md'])
    fs.copyFileSync(path.resolve(__dirname,'..',name),path.join(dir,name));
  const reader=require(path.join(dir,'main','characterReader.js'));
  assert.deepEqual(reader.read().live2d.models,{});
  const model=path.join(dir,'assets','live2d','normal');
  fs.mkdirSync(model,{recursive:true});
  fs.writeFileSync(path.join(model,'model.model3.json'),'{}');
  assert.equal(reader.read().card.id,base.id);
  assert.deepEqual(reader.read().live2d.models,{normal:'normal/model.model3.json'});
  const file=path.join(dir,'characters','local.json');
  const create=(...args)=>spawnSync(process.execPath,[path.join(dir,'scripts','create-card.cjs'),...args],{cwd:dir}).status;
  assert.equal(create('sora','空'),0);
  const neutral=reader.read().card;
  assert.deepEqual(reader.read().live2d.models,{});
  assert.equal(neutral.id,'sora');
  assert.equal(neutral.name,'空');
  assert.deepEqual(neutral.examples,[]);
  assert.equal(neutral.voice,undefined);
  assert.equal(reader.read().voice.reference_id,'');
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),neutral);
  assert.ok(!neutral.persona.includes(base.name));
  assert.notEqual(neutral.greeting,base.greeting);
  assert.equal(create('sample','--from-template'),1);
  assert.deepEqual(reader.read().card,neutral);
  assert.equal(fs.existsSync(path.join(dir,'config','id-sample')),false);
  fs.renameSync(file,path.join(dir,'characters','sora.json'));
  assert.equal(create('sora','空'),1);
  assert.equal(fs.existsSync(file),false);
  assert.equal(create('sample','--from-template'),0);
  assert.deepEqual(reader.read(),{...bundled,card:{...base,id:'sample'}});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{...base,id:'sample'});
  const voiceFile=path.join(dir,'config','id-sample','voice.md');
  const custom=fs.readFileSync(voiceFile,'utf8').replace(bundled.voice.reference_id,'other-voice');
  fs.writeFileSync(voiceFile,custom);
  assert.equal(reader.read().voice.reference_id,'other-voice');
  assert.equal(reader.readTemplate().voice.reference_id,bundled.voice.reference_id);
  assert.deepEqual(reader.read().live2d,bundled.live2d);
}));
test('Markdown reads one data block and never imports prose or service keys',()=>{
  const block = value => '```json\r\n'+JSON.stringify(value)+'\r\n```\r\n';
  const voice={reference_id:'demo'};
  const valid=block({voice});
  assert.deepEqual(parseDocument('\uFEFF# 本地说明\r\n'+valid+'文字说明','voice'),voice);
  for(const bad of [valid+valid,'',valid.replace('demo','"'),valid.replace(/\n```\r\n$/,''),
      block({voice:{...voice,api_key:'demo'}}),block({voice,live2d:{}}),block({live2d:bundled.live2d})]){
    assert.throws(()=>parseDocument(bad,'voice'));
  }
  assert.throws(()=>parseDocument(block({live2d:{...bundled.live2d,performance:{slots:24}}}),'live2d'));
});
test('a text-only card has isolated defaults; previous inline cards are read without being modified',()=>temporary(dir=>{
  const file=path.join(dir,'profile.json');
  const card={...base,id:'local_actor'};
  fs.writeFileSync(file,JSON.stringify(card));
  const isolated=read(file);
  assert.equal(isolated.voice,undefined);
  assert.deepEqual(isolated.live2d.expressions,{});
  assert.deepEqual(isolated.card,card);
  const old={...card,live2d:bundled.live2d,voice:{reference_id:'demo-v1'}};
  const original=JSON.stringify(old);
  fs.writeFileSync(file,original);
  const legacy=read(file);
  assert.deepEqual(legacy.card,card);
  assert.deepEqual(legacy.live2d,bundled.live2d);
  assert.equal(legacy.voice.reference_id,'demo-v1');
  assert.equal(fs.readFileSync(file,'utf8'),original);
  fs.writeFileSync(file,JSON.stringify({...old,voice:undefined}));
  assert.equal(read(file).voice,undefined);
  const folder=path.join(dir,'config','id-local_actor');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'voice.md'),'bad json');
  fs.writeFileSync(file,JSON.stringify(card));
  assert.throws(()=>read(file),/voice\.md/);
  fs.writeFileSync(path.join(folder,'voice.md'),'```json\n{"voice":{"reference_id":"local-only"}}\n```\n');
  assert.equal(read(file).voice.reference_id,'local-only');
  fs.writeFileSync(path.join(folder,'live2d.md'),'no data');
  assert.throws(()=>read(file),/live2d\.md/);
}));
test('missing or outside model references fail closed',()=>temporary(root=>{
  const dir=path.join(root,'assets','live2d');
  fs.mkdirSync(dir,{recursive:true});
  const entry='sample.model3.json';
  const file=path.join(dir,entry);
  const config={models:{normal:entry}};
  fs.writeFileSync(file,JSON.stringify({FileReferences:{Moc:'missing.moc3',Textures:[]}}));
  assert.equal(inspect(root,config).problems.length,1);
  for(const name of ['../sample.model3.json','file:///remote.model3.json','a%20b.model3.json']){
    assert.deepEqual(inspect(root,{models:{normal:name}}).models,{});
  }
}));
test('fresh memory has no history; later recall respects review, pause and ambiguity',()=>{
  const make=id=>({id,items:[{id,kind:'event',text:'一起阅读了星图手册。',refs:[1]}]});
  const query=records=>recall.search(recall.build([],records),{input:'还记得星图手册吗？'}).hit;
  assert.equal(query([]),undefined);
  const first=make('first');
  assert.equal(query([first]).source,first.id);
  assert.equal(query([first,make('second')]),undefined);
  first.items[0].paused=true;
  assert.equal(query([first]),undefined);
  first.items[0].paused=false;
  first.items[0].review='待复核';
  assert.equal(query([first]),undefined);
});
test('scene decisions must match the installed catalog and explicit mode',()=>{
  assert.equal(scene.read('はい。[SCENE move living_room]').tag,'move living_room');
  assert.equal(scene.read('はい。[SCENE move unavailable]').tag,null);
  assert.equal(scene.read('はい。[SCENE move restaurant]').tag,'ask neighborhood_bistro');
  assert.equal(scene.read('はい。[SCENE move studio]').tag,null);
  assert.equal(scene.read('[SCENE stay]はい。[SCENE move living_room]').tag,null);
  assert.equal(stage.resolve('move living_room','（我们到了客厅）',{origin:'user',followScene:'off',scenes:{living_room:{}},scene:'studio'}),null);
});
test('truncated SSE is never saved as a complete reply',async()=>{
  const event='data: '+JSON.stringify({choices:[{delta:{content:'こんにちは'}}]})+'\r\n\r\n';
  await assert.rejects(sse.read(new Response(event).body),/before completion/);
  assert.equal(await sse.read(new Response(event+'data: [DONE]\n\n').body),'こんにちは');
});
test('diary proposals require matching sources and friend perspective',()=>{
  const {snapshot,segment,parse}=require('../main/episodeSource');
  const {turns}=snapshot({id:'x',messages:[{role:'user',content:'今天看了星图手册。'},{role:'assistant',content:'星図だね。'}]});
  const part=segment(turns,[]);
  const result=(diary,refs)=>parse(JSON.stringify({event:{text:'对方看了星图手册。',diary,refs,tags:['星图']},plans:[]}),part,[])[0];
  const line='对方看了星图手册，我也和对方聊了几句。';
  assert.ok(!result(line,[1]).review);
  assert.ok(result(line,[2]).review);
  assert.ok(result('对方说“没有说过的句子”，我看了星图手册。',[1]).review);
});
test('stage config rejects impossible parameters and validates each motion group including index zero',()=>temporary(root=>{
  const checked=options=>validateStage({...bundled.live2d,...options});
  for(const invalid of [
    {parameters:{ParamMouthOpenY:{id:'Jaw',min:1,max:1}}},
    {parameters:{ParamEyeBallX:'Duplicate',ParamEyeBallY:'Duplicate'}},
    {parameters:{Unknown:null}},{lip_sync:{rate:0}},{lip_sync:{threshold:2}},
    {motions:{nod:{group:'Nod',index:-1}}},{idle_motion:'0'}
  ])assert.throws(()=>checked(invalid));
  const dir=path.join(root,'assets','live2d');
  fs.mkdirSync(dir,{recursive:true});
  for(const name of ['body.moc3','page.png','yes.motion3.json','joy.exp3.json'])
    fs.writeFileSync(path.join(dir,name),'');
  fs.writeFileSync(path.join(dir,'sample.model3.json'),JSON.stringify({
    Groups:[{Target:'Parameter',Name:'LipSync',Ids:['Jaw']}],FileReferences:{
    Moc:'body.moc3',Textures:['page.png'],Motions:{Gestures:[{File:'yes.motion3.json'}]},
    Expressions:[{Name:'Joy',File:'joy.exp3.json'}]
  }}));
  const config=checked({models:{normal:'sample.model3.json'},expressions:{smile:'Joy'},
    motions:{nod:{group:'Gestures',index:0}},idle_motion:null});
  const ok=inspect(root,config);
  assert.ok(ok.models.normal);
  assert.deepEqual(ok.warnings,[]);
  assert.deepEqual(ok.inventory,[{id:'normal',expressions:['Joy'],motions:[{group:'Gestures',indices:[0]}],
    lipSync:['Jaw'],eyeBlink:[]}]);
  assert.equal(inspect(root,{...config,idle_motion:0}).warnings.length,1);
  assert.equal(inspect(root,{...config,expressions:{smile:'Missing'}}).warnings.length,1);
}));
test('default and alternate rigs use their own voice timing, tags and actions without loading artwork',async()=>{
  const vm=require('node:vm');
  const bindings=require('../main/stageBindings');
  let now=9000,update,step,level=0.8;
  const values=new Map(),played=[];
  const coreModel={getParameterValueById:k=>values.get(k)??0,setParameterValueById:(k,v)=>values.set(k,v)};
  const defaults=bindings.bind(coreModel,{});
  defaults.setParameterValueById('ParamMouthOpenY',.4);
  assert.equal(values.get('ParamMouthOpenY'),.4);
  values.clear();
  const flip=bindings.bind(coreModel,{parameters:{ParamEyeLOpen:{id:'Lid',min:100,max:0}}});
  flip.setParameterValueById('ParamEyeLOpen',.75);
  assert.equal(values.get('Lid'),25);
  assert.equal(flip.getParameterValueById('ParamEyeLOpen'),.75);
  const face={expressions:['Joy'],getExpressionIndex:s=>s==='Joy'?0:-1,
    resetExpression(){this.currentExpression=null;},restoreExpression(){}};
  const model={
    anchor:{set(){}},scale:{set(){}},motion:async(...args)=>played.push(args),
    internalModel:{coreModel,on:(event,fn)=>{assert.equal(event,'beforeModelUpdate');update=fn;},
      motionManager:{definitions:{Idle:[{}],Gestures:[{}]},isFinished:()=>false,expressionManager:face}}
  };
  const PIXI={live2d:{Live2DModel:{registerTicker(){},from:async()=>model}},
    Application:class {stage={addChild(){}};ticker={add:fn=>{step=fn;}};}};
  const context={window:{PIXI,StageBindings:bindings},PIXI,performance:{now:()=>now},
    document:{createElement:()=>({}),head:{appendChild:el=>el.onload()}},ResizeObserver:class{observe(){}}};
  const source=fs.readFileSync(path.resolve(__dirname,'../renderer/live2d_stage.js'),'utf8');
  vm.runInNewContext(source,context);
  let stage=context.window.StageL2D;
  const live2d={parameters:{ParamMouthOpenY:{id:'Jaw',min:0,max:100},ParamAngleY:'Pitch',ParamEyeBallX:null},
    lip_sync:{gain:1.5,threshold:.2,rate:.9},expressions:{smile:'Joy'},idle_motion:{group:'Idle',index:0},
    motions:{smile:{group:'Gestures',index:0,duration_ms:750}}};
  await stage.init({models:{normal:'fixture'}},{addEventListener(){}},{},{character:{live2d},getMouthLevel:()=>level});
  stage.setSpeaking(true,'relieved');
  assert.equal(face.currentExpression,'Joy');
  assert.deepEqual(played,[['Idle',0,1],['Gestures',0,3]]);
  const advance=n=>{for(let i=0;i<n;i++){now+=30;step();update();}};
  advance(8);
  assert.ok(values.has('Pitch')&&!values.has('ParamAngleY')&&!values.has('ParamEyeBallX'));
  assert.ok(!values.has('ParamArmPose')&&!values.has('ParamMouthOpenY'));
  assert.ok(values.get('Jaw')>1&&values.get('Jaw')<=100);
  level=.1;
  advance(60);
  assert.ok(values.get('Jaw')<.01);
  stage.setSpeaking(false);
  values.set('Jaw',27);
  advance(5);
  assert.equal(values.get('Jaw'),27);
  stage.applyEmotionTag('missing');
  assert.equal(stage.getState().activeExpr,null);

  // Simulate the included control table. No character model, artwork or audio is loaded.
  const preset=bundled.live2d;
  face.expressions=Object.keys(preset.expression_offsets);
  face.getExpressionIndex=name=>face.expressions.indexOf(name);
  model.internalModel.motionManager.definitions={Default:Array.from({length:9},()=>({}))};
  played.length=0;
  vm.runInNewContext(source,context);
  stage=context.window.StageL2D;
  await stage.init({models:{normal:'fixture'}},{addEventListener(){}},{},{character:{live2d:preset},getMouthLevel:()=>level});
  assert.deepEqual(played,[['Default',0,1]]);
  for(const [tag,name] of Object.entries(preset.expressions)){
    stage.applyEmotionTag(tag,{forceMotion:true,allowNeutralMotion:true,autoArms:false});
    assert.equal(stage.getState().activeExpr,name);
    if(name)assert.equal(face.currentExpression,name);
    if(tag in preset.motions)assert.deepEqual(played.at(-1),['Default',preset.motions[tag],3]);
  }
  stage.setArms(true,{manual:true});
  advance(3);
  assert.equal(values.get('ParamArmPose'),0);
  advance(1);
  assert.equal(values.get('ParamArmPose'),1);
  level=.5;
  stage.setSpeaking(true,'smile');
  advance(12);
  assert.ok(values.get('ParamMouthOpenY')>0 && values.get('ParamMouthOpenY')<=1);
});
test('only an eligible unambiguous weekday plan reaches the dialogue prompt',()=>temporary(dir=>{
  const {EpisodeStore}=require('../main/episodeStore');
  const store=new EpisodeStore(dir,{});
  const a='下周日去图书馆',b='周日去公园';
  store.addPlan(a);
  const prepare=(input,history=[])=>{
    const block=store.prepare({input,history,scene:'living_room',session:'example',facts:[],stale:()=>false});
    block.guard(block.all.slice());
    return block.all.map(m=>m.content).join('\n');
  };
  for(const q of ['周日了，今天要去干嘛没忘吧？','到周日了，今天要去干嘛？你没忘吧？','周日我们有什么安排？','下周日做什么？']){
    assert.ok(prepare(q).includes(a),q);
    assert.ok(store.trace.source);
  }
  const prior=[{role:'user',content:'到周日了。'},{role:'assistant',content:'日曜日だね。'}];
  assert.ok(prepare('今天该去哪里？',prior).includes(a));
  for(const q of ['周日了','周六了，今天去哪里？','假如到周日了，今天去哪里？','周日不去了，今天干什么？',
    '“周日了，今天要去干嘛没忘吧？”','现实今天星期几？','上周日做什么？','这周日有什么安排？']){
    assert.ok(!prepare(q).includes(a),q);
  }
  const reloaded=new EpisodeStore(dir,{});
  assert.equal(reloaded.find({input:'周日了，今天干嘛没忘吧？'}).hit.x.text,a);
  store.addPlan(b);
  const ambiguous=prepare('周日了，今天干什么？');
  assert.ok(!ambiguous.includes(a)&&!ambiguous.includes(b)&&ambiguous.includes('複数'));
  assert.ok(prepare('周日去图书馆，你记得吗？').includes(a));
  const q='周日了，今天要去干嘛？';
  for(const patch of [{review:'check'},{invalid:'old'},{paused:true},{status:'cancelled'},
      {status:'done'},{status:'deferred'},{expires:Date.now()-1}]){
    const x={kind:'plan',text:a,id:'a',status:'pending',...patch};
    assert.ok(!recall.search(recall.build([],[{id:'one',items:[x]}]),{input:q}).hit);
  }
}));

test('a pending plan and a conversation can complement each other without reviving completed plans',()=>{
  const {build,search}=require('../main/recall');
  const {compose}=require('../main/memoryBudget');
  const page={kind:'event',id:'journal',story:true,refs:[1],title:'书架前的讨论',
    text:'讨论了图书馆的安排。',diary:'我们谈到了周日去图书馆的事。我想读星图手册，还想看看旧地图。'};
  const plan={kind:'plan',id:'plan',status:'pending',text:'周日去图书馆。',refs:[]};
  const detail='上回说去图书馆，你还记得要到图书馆里干嘛吗？';
  const day='周日了，今天要去干嘛没忘吧？';
  const ask=(input,items,history=[])=>{
    const match=search(build([],items.map(x=>({id:x.id,items:[x]}))),{input,history});
    const block=compose({core:'字'.repeat(1200),facts:[],input,match});
    assert.ok(block.total<=block.limit);
    const text=block.dynamic.map(x=>x.content).join('\n');
    return {text,plan:text.includes('約束資料・未実行'),body:text.includes('星图手册')&&text.includes('旧地图')};
  };
  for(const q of [detail,day,'你之前说去图书馆想看什么？','去图书馆的计划呢？',
    '你还记得图书馆那件事吗？','图书馆那回聊的，你能想起来吗？',
    ...['干嘛','做什么','干什么','干些啥','读啥','办些什么','找哪一类书'].map(v=>'还记得去图书馆要'+v+'吗？')]){
    for(const manual of [true,false]){
      const answer=ask(q,[{...plan,manual},page]);
      assert.ok(answer.plan&&answer.body,q);
    }
  }
  for(const patch of [{paused:true},{review:'check'},{invalid:'stale'},{status:'done'},{status:'cancelled'},{status:'deferred'},{expires:1}]){
    const items=[page,{...plan,...patch}];
    assert.ok(!ask(day,items).plan&&!ask(day,items).body);
    assert.ok(!ask('周日去图书馆看什么？',items).body);
    assert.ok(!ask(detail,items).plan&&ask(detail,items).body);
  }
  for(const patch of [{paused:true},{review:'check'},{invalid:'stale'}]){
    const items=[{...page,...patch},plan];
    assert.ok(ask(day,items).plan&&!ask(day,items).body);
    assert.ok(!ask(detail,items).body);
  }
  const last=(content,external=false)=>[{role:'user',content,external},{role:'assistant',content:'うん。'}];
  assert.ok(ask('你忘了吗？',[plan,page],last(detail)).body);
  assert.ok(!ask('你忘了吗？',[plan,page],last(detail,true)).body);
  assert.ok(!ask('你忘了吗？',[plan,page],last('先别提图书馆。')).body);
  const other={...page,id:'other',diary:'我说我想去图书馆看杂志。'};
  assert.ok(!ask(detail,[page,other,plan]).body);
  assert.ok(!ask(day,[page,other,plan]).body);
  assert.ok(!ask(day,[{...page,diary:'周六我想在图书馆看星图手册和旧地图。'},plan]).body);
  assert.ok(!ask(day,[page,{...plan,text:'周日去公园。'}]).body);
  assert.ok(!ask(detail,[page,{...plan,text:'周六去图书馆。'}]).plan);
  assert.ok(!ask('先别提图书馆的计划。',[page,plan]).body);
});
