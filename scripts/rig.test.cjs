'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {build}=require('./rig.cjs');
const {parseDocument}=require('../main/characterReader');
const bindings=require('../main/stageBindings');
const plan=require('../renderer/rigPlan');
const presets=require('../renderer/facePresets');

for(const n of [39,28]){
  test('export '+n+' poses and all 34 independently playable reactions from the live controller',()=>{
    const files=build(n);
    const json=name=>JSON.parse(files.get(name));
    const links=json('file-references.json');
    const poses=plan.stills(n);
    assert.equal(links.Expressions.length,n);
    assert.equal(new Set(links.Expressions.map(x=>x.Name)).size,n);
    assert.equal(parseDocument(files.get('live2d.md'),'live2d').performance.slots,n);
    assert.equal(files.get('faces.csv').trim().split(/\r?\n/).length,n+1);
    assert.equal(files.get('reactions.csv').trim().split(/\r?\n/).length,35);
    for(const [i,e] of links.Expressions.entries()){
      const exp=json(e.File);
      assert.equal(e.Name,'F'+String(i).padStart(2,'0'));
      assert.equal(exp.Type,'Live2D Expression');
      const ids=new Set(exp.Parameters.map(p=>p.Id));
      assert.equal(ids.size,exp.Parameters.length);
      assert.equal(ids.has('ParamMouthOpenY'),false);
      assert.ok(ids.has('ParamLipWidth') && ids.has('ParamCheek'));
      for(const p of exp.Parameters){
        assert.equal(p.Blend,'Overwrite');
        assert.ok(Math.abs(p.Value-poses[i].values[p.Id])<1e-5,p.Id);
      }
    }
    const tags=Object.keys(presets.profile(n).routes);
    assert.equal(links.Motions.Reactions.length,34);
    for(const [i,ref] of links.Motions.Reactions.entries()){
      const {Meta,Curves}=json(ref.File);
      assert.equal(Meta.Duration,3);
      assert.equal(Meta.Loop,false);
      assert.equal(Meta.Fps,60);
      assert.equal(Meta.CurveCount,Curves.length);
      assert.equal(Meta.TotalPointCount,Meta.TotalSegmentCount+Meta.CurveCount);
      const {samples}=plan.reaction(n,tags[i]);
      let count=0;
      for(const {Id,Segments:s} of Curves){
        assert.ok(!['ParamMouthOpenY','ParamArmPose','ParamBreath'].includes(Id));
        assert.equal(s[0],0);
        assert.equal(s.at(-2),3);
        assert.equal((s.length-2)%3,0);
        const step=Id.endsWith('Style')||/^ParamC[A-Z]/.test(Id);
        let prev=0;
        for(let j=2;j<s.length;j+=3){
          assert.equal(s[j],step?2:0);
          const frame=Math.round(s[j+1]*60);
          assert.ok(frame>prev);
          for(let f=prev;f<=frame;f++){
            const start=s[j-1], end=s[j+2];
            const decoded=step&&f<frame?start:start+(end-start)*(f-prev)/(frame-prev);
            assert.ok(Math.abs(samples[f][Id]-decoded)<1e-5,Id+' / '+tags[i]+' / '+f);
          }
          prev=frame; count++;
        }
      }
      assert.equal(Meta.TotalSegmentCount,count);
    }
    const ids=Object.keys(poses[0].values);
    const api=bindings.bind({_model:{parameters:{ids}}},{performance:{slots:n}});
    const result=plan.inspect(api);
    assert.equal(result.unique,n);
    assert.deepEqual(result.collisions,[]);
  });
}
test('binding inspection respects physical IDs, clamping, missing controls and the export mapping',()=>{
  const ids=['ParamMouthOpenY','ParamLipVowel','ParamMouthStyle','JawLine','ParamBrowAngleL'];
  const core={_model:{parameters:{ids,minimumValues:[0,-1,0,0,-1],maximumValues:[1,1,2,100,1]}},
    setParameterValueById(){throw Error('inspection must never write');}};
  const config={parameters:{ParamMouthForm:{id:'JawLine',min:100,max:0}}};
  const binding=bindings.bind(core,config);
  const report=plan.inspect(binding);
  const onlyStyles=bindings.bind({_model:{parameters:{ids:['ParamMouthStyle'],maximumValues:[2]}}},{});
  const limited=plan.inspect(onlyStyles);
  assert.equal(limited.unique,3);
  assert.deepEqual(limited.collisions.flat().sort((a,b)=>a-b),Array.from({length:39},(_,i)=>i));
  assert.ok(report.absent.includes('脸红'));
  assert.ok(plan.describe(limited).includes('重合'));
  assert.equal(report.parameters.ParamCheek,null);
  assert.equal(report.parameters.ParamLipRound,'ParamLipVowel');
  assert.equal(report.parameters.ParamBrowLAngle,'ParamBrowAngleL');
  assert.equal(binding.project({ParamMouthStyle:8})[0][1],2);
  assert.equal(plan.inspect(bindings.bind({},{})),null);
  const files=build(39,{parameters:report.parameters});
  const face=JSON.parse(files.get('expressions/F23.exp3.json'));
  const selected=Object.fromEntries(face.Parameters.map(x=>[x.Id,x.Value]));
  assert.equal(selected.JawLine,0);
  assert.equal(selected.ParamLipVowel,-.29);
  assert.ok(!Object.hasOwn(selected,'ParamCheek'));
  assert.ok(!Object.hasOwn(selected,'ParamLipRound'));
  assert.equal(build(39,{parameters:{ParamLipRound:null}}).get('faces.csv').includes('ParamLipRound'),false);
  assert.throws(()=>build(40));
});
