'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const delivery = require('../main/delivery');
const {buildTtsItems,renderSpeech} = require('../main/speechPlan');
const presets = require('../renderer/facePresets');
const acting = require('../renderer/faceActing');
const bindings = require('../main/stageBindings');
const speech = require('../renderer/speechShape');

const plan = s => delivery.plan(buildTtsItems(delivery.checked(s)));
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a + ' vs ' + b);
function recording(values) {
  const pcm = Float32Array.from(values.flatMap(([seconds,level]) => Array(Math.round(seconds*1000)).fill(level)));
  return {sampleRate:1000, numberOfChannels:1, duration:pcm.length/1000, getChannelData:()=>pcm};
}

test('one S3 request can carry two face beats without leaking direction text into chat', () => {
  const line = '[EMO smile__wry] 私ったら、曜日を間違えたわ。集合は明日の九時ね。';
  const items = plan(line);
  assert.equal(items.length,1);
  const item = items[0], beats = delivery.stageParts(item);
  assert.equal(item.emotion,'smile');
  assert.deepEqual(beats,[{end:'私ったら、曜日を間違えたわ。'.length,tone:'wry'},{end:item.text.length,tone:''}]);
  assert.equal(renderSpeech(item,'s3-pro-free'),'[wry, rueful] 私ったら、曜日を間違えたわ。 [warm smile] 集合は明日の九時ね。');
  assert.equal(renderSpeech(item,'s2.1-pro-free'),'[warm smile] '+item.text);
  assert.equal(renderSpeech(item,'s1'),item.text);
  assert.equal(delivery.forDisplay(line),line.replace('__wry',''));
  let visible = '';
  const append = delivery.stream(s => visible += s);
  for (const c of line) append(c);
  assert.doesNotMatch(visible,/wry|__/);
  assert.equal(visible.trim(),delivery.forDisplay(line));
  for (const bad of [
    '[EMO smile__wry] 君は間違えたわ。次を見て。',
    '[EMO smile__wry] 私ったら、間違えたわ。',
    '[EMO sad__wry] 私ったら、間違えたわ。次を見て。',
    '間に合った。[EMO smile__wry] 私ったら、間違えたわ。次を見て。',
    '[EMO smile__unlisted] まあ、いいわ。'
  ]) {
    const [safe] = plan(bad);
    assert.doesNotMatch(renderSpeech(safe,'s3-pro'),/wry|unlisted|EMO/);
    assert.equal(delivery.stageParts(safe)[0].tone,'');
  }
  assert.throws(()=>delivery.checked('あの、__wry いい？'));
  assert.doesNotMatch(delivery.checked('[wry, rueful] いいわ。'),/wry/);
});

test('same face, new tone stays together, changed face splits; silence returns no speech', () => {
  const items = plan('あの、[EMO shy__flustered] まだよ。[EMO shy warm] 助かったわ。[EMO joy] できた！');
  assert.equal(items.length,2);
  assert.deepEqual(items.map(i=>i.emotion),['shy','joy']);
  assert.match(renderSpeech(items[0],'s3-pro-free'),/^\[flustered, embarrassed\].+\[warm\]/);
  assert.deepEqual(delivery.stageParts(items[0]).map(b=>b.tone),['flustered','warm']);
  assert.deepEqual(plan('[EMO sad] ……'),[]);
  assert.deepEqual(delivery.stageParts({parts:[{text:'あ',tone:'unsafe'}]}),[{end:1,tone:''}]);
  assert.doesNotMatch(renderSpeech({text:'[custom]あ。',emotion:'unlisted'},'s3-pro-free'),/\[custom\]/);
});

test('static rows and dynamic reactions remain bounded at different frame rates', () => {
  for (const slots of [39,28]) {
    const {faces,routes,resolve} = presets.profile(slots);
    assert.equal(faces.length,slots);
    assert.equal(Object.keys(routes).length,34);
    const unique = new Set();
    for (const face of faces) {
      const stage = acting.create({slots});
      stage.still(face.id,0);
      const fixed = stage.sample(1100);
      assert.equal(fixed.locked,true);
      assert.equal(fixed.id,face.id);
      assert.deepEqual(fixed,stage.sample(9000));
      assert.equal(fixed.values.ParamMouthOpenY,0);
      unique.add(JSON.stringify(fixed.values));
    }
    assert.equal(unique.size,slots);
    for (const tag of Object.keys(routes)) {
      const [base,tone] = tag.split('__');
      const cue = resolve(base,tone);
      const a = acting.create({slots}), b = acting.create({slots});
      a.start(base,tone,0);
      b.start(base,tone,0);
      assert.equal(a.sample(0).id,cue.face.id);
      for (let t=0;t<=3000;t+=10) {
        const sample = a.sample(t);
        for (const [axis,n] of Object.entries(sample.values)) {
          if (axis.endsWith('Style') || /^ParamC[A-Z]/.test(axis)) {
            assert.ok(Number.isInteger(n) && n>=0 && n<28);
            continue;
          }
          const bound = axis.startsWith('ParamAngle') ? 30 : axis.startsWith('ParamBody') ? 10 : 1;
          assert.ok(Number.isFinite(n) && Math.abs(n)<=bound+1e-6, tag+' '+axis+' '+n);
        }
      }
      assert.deepEqual(a.sample(3000),b.sample(3000));
      assert.equal(a.sample(3000).id,cue.hold ? resolve(cue.release).face.id : cue.face.id);
      assert.equal(a.sample(3000).values.ParamEyeBallX,0);
      a.end(3000);
      assert.equal(a.sample(13000).id,0);
    }
    assert.equal(resolve('constructor').key,'neutral');
  }
});

test('one-shots release once; interruption and the first turn after a pause start on the current pose', () => {
  const a = acting.create();
  a.start('joy','',0,{preview:true});
  assert.equal(a.sample(3500).id,23);
  a.start('joy','',3500);
  assert.equal(a.sample(4309).id,23);
  assert.equal(a.sample(4310).id,19);
  a.start('joy','',5000,{continuation:true});
  assert.equal(a.sample(5100).id,19);
  const v=a.sample(5210).values;
  a.start('angry','',5210);
  assert.deepEqual(a.sample(5210).values,v);
  a.end(6200);
  const rest=a.sample(8100).values;
  a.start('shy','warm',8100);
  assert.deepEqual(a.sample(8100).values,rest);
  const still = acting.create({pitch:-4,motion:0,gaze:0,cheek:0});
  still.start('shy','flustered',0);
  const f=still.sample(400).values;
  assert.equal(f.ParamCheek,0);
  assert.equal(f.ParamEyeBallX,0);
  assert.equal(f.ParamAngleY,-4);
});

test('optional axes are discovered by physical ID, remapped, reversed or omitted', () => {
  const writes = {};
  const core={_model:{parameters:{ids:['Lip','Cheek','ParamMouthForm']}},
    setParameterValueById:(id,n)=>writes[id]=n};
  const config={motions:{},parameters:{ParamCheek:{id:'Cheek',min:100,max:0},ParamLipWidth:{id:'Lip',min:0,max:20},
    ParamMouthForm:null}, performance:{pitch:-4,slots:28,readings:{地図:'ちず'}}};
  bindings.validate(config);
  const map=bindings.bind(core,config);
  map.setParameterValueById('ParamCheek',.75);
  map.setParameterValueById('ParamLipWidth',.4);
  map.setParameterValueById('ParamMouthForm',.5);
  map.setParameterValueById('ParamIrisSize',.7);
  assert.deepEqual(writes,{Cheek:25,Lip:14});
  for (const performance of [{slots:20},{pitch:16},{readings:{空:'[bad]'}},{gaze:Infinity},{other:1}])
    assert.throws(()=>bindings.validate({...config,performance}));
  assert.doesNotThrow(()=>bindings.validate({motions:{},parameters:{ParamMouthOpenY:'ParamLipWidth'}}));
  const bank = Object.keys(presets.selectors(28,3));
  const rig = {...core, _model:{parameters:{ids:[...bank,'ParamBrowAngleL','ParamLipCorners','ParamIrisRadius']}}};
  const adapted=bindings.bind(rig,{});
  assert.equal(adapted.slots,28);
  adapted.setParameterValueById('ParamMouthForm',.45);
  adapted.setParameterValueById('ParamBrowLAngle',.4);
  adapted.setParameterValueById('ParamIrisSize',.3);
  close(writes.ParamLipCorners,.45);
  close(writes.ParamBrowAngleL,.4);
  close(writes.ParamIrisRadius,.3);
  assert.equal(bindings.bind(rig,{performance:{slots:39}}).slots,39);
  assert.ok(!bindings.bind(rig,{parameters:{ParamMouthForm:null}}).available().includes('ParamMouthForm'));
  const old=bindings.bind({...core,_model:{parameters:{ids:['ParamMouthStyle'],maximumValues:[5]}}},{});
  old.setParameterValueById('ParamMouthStyle',8);
  assert.equal(writes.ParamMouthStyle,5);
});

test('kana, contractions and dictionary hints move the lips by speech time, never loudness', () => {
  assert.deepEqual(speech.morae('キョウ、地図とペン！', {地図:'ちず'}),['o','u','i','u','o','e','n']);
  assert.deepEqual(speech.morae('あいうえおんっー星'),['a','i','u','e','o','n','stop','stop','x']);
  const item={text:'いお',beats:[{end:1,tone:'warm'},{end:2,tone:''}]};
  const track = level => speech.prepare(item,recording([[.1,0],[.4,level],[.6,0],[.4,level],[.1,0]]));
  const soft=track(.05), loud=track(.8);
  for (const t of [-1,.07,.75,1.57,2]) assert.equal(soft(t).open,0);
  for (const t of [.21,.3,.41,1.24,1.3,1.4]) assert.deepEqual(soft(t),loud(t));
  assert.ok(soft(.3).width>0 && soft(1.3).width<0);
  close(soft(.3).open,.42);
  close(soft(1.3).open,.72);
  assert.equal(soft(.3).tone,'warm');
  assert.equal(soft(1.3).tone,'');
  const silent = speech.prepare(item,recording([[.2,0]]));
  assert.equal(silent(.1).voiced,false);
  const base = acting.create().sample(0).values;
  const open = {...base};
  acting.lips(open,soft(.3),soft(.3).open,1);
  assert.ok(open.ParamLipWidth>.8 && open.ParamMouthForm>0);
  const paused = {...base};
  acting.lips(paused,soft(.8),0,0);
  assert.deepEqual(paused,base);
});

function source(name) {
  return fs.readFileSync(path.join(__dirname,'../renderer',name+'.js'),'utf8');
}

test('audio uses the real per-clip clock, skips a decode failure, and invalidates tracks on stop', async () => {
  const timers = new Map(), buffer = recording([[1,.1]]);
  let next = 1, clock = 4, calls = 0;
  const point = {connect(){}, disconnect(){}, start(){}, stop(){}};
  const audio = {
    state:'running', get currentTime(){return clock;}, destination:{},
    createAnalyser:()=>({...point}), createBufferSource:()=>({...point}),
    createGain:()=>({...point,gain:{setValueAtTime(){},linearRampToValueAtTime(){}}}),
    decodeAudioData:async bytes=>{ if (!new Uint8Array(bytes)[0]) throw Error('bad'); return buffer; }
  };
  const context = {window:{AudioContext:class{constructor(){return audio;}}},atob,
    setTimeout(fn,ms){timers.set(next,{fn,ms});return next++;},clearTimeout:id=>timers.delete(id)};
  vm.runInNewContext(source('audioTimeline'),context);
  const started=[];
  const timeline=context.window.AudioTimeline.create({
    prepareSpeech(item,pcm){
      assert.equal(pcm,buffer);
      calls++;
      return elapsed=>elapsed;
    },
    onStart(item,index,track){started.push([index,track]);}
  });
  const promise=timeline.play([{b64:'AQ=='},{b64:'AA=='},{b64:'Ag=='}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  const events=Array.from(timers.values());
  close(events[0].ms,60);
  close(events[1].ms,1020);
  clock=4.26;events[0].fn();
  close(started[0][1](),.2);
  clock=5.12;events[1].fn();
  close(started[1][1](),.1);
  assert.deepEqual(started.map(x=>x[0]),[0,2]);
  timeline.clear();
  assert.equal(await promise,false);
  assert.equal(started[1][1](),null);
  events[0].fn();
  assert.equal(started.length,2);
  assert.equal(timers.size,0);
});

test('opt-in stage drives the real update hook, returns the jaw at pauses, and restores legacy mode', async () => {
  let now=10000, step, update, level=.1;
  const values=new Map(), motions=[];
  const ids=Object.keys(acting.create().sample(0).values);
  const core={_model:{parameters:{ids}},getParameterValueById:k=>values.get(k)??0,
    setParameterValueById:(k,n)=>{assert.ok(ids.includes(k));values.set(k,n);}};
  const face={expressions:['Smile'],getExpressionIndex:n=>n==='Smile'?0:-1,
    resetExpression(){this.currentExpression=null;},restoreExpression(){}};
  const model={anchor:{set(){}},scale:{set(){}},motion:async(...args)=>motions.push(args),
    internalModel:{coreModel:core,on:(event,fn)=>{assert.equal(event,'beforeModelUpdate');update=fn;},
      motionManager:{definitions:{Idle:[{}]},isFinished:()=>true,expressionManager:face}}};
  const PIXI={live2d:{Live2DModel:{registerTicker(){},from:async()=>model}},
    Application:class {stage={addChild(){}};ticker={add:fn=>{step=fn;}};}};
  const context={window:{PIXI,StageBindings:bindings},PIXI,performance:{now:()=>now},
    document:{createElement:()=>({}),head:{appendChild:el=>el.onload()}},ResizeObserver:class{observe(){}}};
  for (const file of ['facePresets','faceActing','speechShape','live2d_stage'])
    vm.runInNewContext(source(file),context);
  const stage=context.window.StageL2D;
  const live2d={expressions:{smile:'Smile'},motions:{},idle_motion:{group:'Idle',index:0},
    performance:{pitch:-2,readings:{胃:'い'}}};
  await stage.init({models:{normal:'fixture'}},{addEventListener(){}},{},{
    character:{live2d},parameterActing:true,getMouthLevel:()=>level});
  const advance=ms=>{for(let i=0;i<ms;i+=10){now+=10;step();update();}};
  advance(50);
  close(values.get('ParamAngleY'),-2);
  stage.setCamera('closeup',{instant:true});
  const before=stage.getState();
  stage.setCamera('closeup',{instant:true,zoom:1.75});
  const after=stage.getState();
  close(after.modelY-720*.32, (before.modelY-720*.32)*1.75);
  assert.equal(stage.previewParameter(8),true);
  advance(900);
  close(values.get('ParamCheek'),1);
  stage.onNewUserTurn();
  const voice=recording([[.6,.1],[.4,0],[.6,.1]]);
  const sample=stage.prepareSpeech({text:'胃お',beats:[{end:1,tone:'flustered'},{end:2,tone:'warm'}]},voice);
  const start=now;
  stage.setSpeaking(true,'shy',{track:()=>sample((now-start)/1000)});
  assert.equal(stage.previewParameter(0),false);
  advance(330);
  assert.ok(values.get('ParamMouthOpenY')>.2);
  assert.ok(values.get('ParamLipWidth')>.5);
  assert.ok(values.get('ParamCheek')>.6);
  level=0;advance(610);
  assert.ok(values.get('ParamMouthOpenY')<.002);
  level=.1;advance(410);
  assert.ok(values.get('ParamLipWidth')<-.4);
  assert.ok(values.get('ParamLipRound')>.5);
  assert.ok(values.get('ParamMouthOpenY')>.45);
  advance(210);
  assert.ok(values.get('ParamCheek')<.65);
  assert.equal(motions.length,0);
  stage.setSpeaking(false);
  advance(1000);
  assert.equal(values.get('ParamMouthOpenY'),0);
  close(values.get('ParamEyeBallX'),0);
  close(values.get('ParamEyeBallY'),0);
  stage.setParameterActing(false);
  stage.applyEmotionTag('smile');
  assert.equal(face.currentExpression,'Smile');
  assert.equal(stage.prepareSpeech({},voice),null);
  assert.equal(stage.getState().parameterActing,false);
  stage.setParameterActing(true);
  stage.previewParameter(null,'surprise');
  advance(450);
  assert.ok(values.get('ParamIrisSize')<-.3);
  stage.cancelCues(true);
  advance(600);
  close(values.get('ParamIrisSize'),0);
});
