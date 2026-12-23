'use strict';
const {app,net,BrowserWindow,dialog}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const base=app.commandLine.getSwitchValue('user-data-dir');
assert.equal(path.dirname(base),path.resolve(__dirname,'..'));
assert.match(path.basename(base),/^\.test-\w{6}$/);
app.setPath('appData',base);
const switching=process.argv.includes('switch');
const restart=process.argv.includes('restart')||process.argv.includes('return');
const template=require('../characters/template.json');
const {voice}=require('../main/characterReader').readTemplate();
const selectedVoice=voice.reference_id;
const fixture=path.join(base,'sample-card.json');
if(switching){
  fs.writeFileSync(fixture,JSON.stringify({...template,id:'other',name:'遥',persona:'あなたは遥です。',examples:[],greeting:'やあ。',greetingZh:'嗨。'}));
}
if(process.argv.includes('return'))fs.unlinkSync(fixture);
const profile=path.join(base,'AmadeusCommunity','profiles',switching?'id-other':'id-'+template.id);
const calls=[], errors=[];
const sample='今天读了星图手册。我们聊聊图书馆的北斗七星插图吧。';
const answer='へえ、[EMO smile__warm] 星図を読んだんだね。';
const zh='原来你读了星图呀。';
const diary='今天，对方说读了星图手册。我们聊到图书馆，我说想看北斗七星的插图。';
const token=require('node:crypto').randomUUID();
function wav(){
  const buf=Buffer.alloc(44+3200);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(16000,24);buf.writeUInt32LE(32000,28);buf.writeUInt16LE(2,32);
  buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(3200,40);
  for(let i=0;i<1600;i++)buf.writeInt16LE(Math.round(800*Math.sin(i/6)),44+2*i);
  return buf;
}
const reply=content=>Response.json({choices:[{message:{content},finish_reason:'stop'}]});
net.fetch=async(url,options)=>{
  const dest=new URL(url);
  if(dest.pathname.endsWith('/audio/transcriptions')){
    calls.push('asr');
    return Response.json({text:sample});
  }
  const body=JSON.parse(options.body);
  if(dest.pathname.endsWith('/tts')){
    calls.push('tts');
    if(!body.text.startsWith('[warm] ') || body.text.includes('__') || body.prosody?.speed!==1.06 ||
      options.headers.Model!=='s3-pro-free' || body.language!=='ja')errors.push('S3 acting plan');
    if(body.reference_id!==selectedVoice||dest.hostname!=='api.fish.audio'||/EMO/.test(body.text))errors.push('speech input');
    return new Response(wav(),{headers:{'content-type':'audio/wav'}});
  }
  if(!dest.pathname.endsWith('/chat/completions'))throw Error('Unexpected URL');
  const prompt=JSON.stringify(body.messages);
  if((selectedVoice&&prompt.includes(selectedVoice))||prompt.includes('ParamArmPose')||
      prompt.includes('expression_offsets')||prompt.includes('reference_id'))errors.push('configuration in prompt');
  if(!body.stream){
    if(dest.origin!=='https://api.deepseek.com'||body.model!=='deepseek-flash'||
       body.response_format?.type!=='json_object'||body.thinking?.type!=='disabled')errors.push('diary route');
    calls.push('diary');
    return reply(JSON.stringify({event:{title:'星图与手册',altTitle:'读书时间',text:'对方今天读了星图手册。',
      diary,refs:[1],tags:['星图','手册'],together:null,relationship:null},plans:[]}));
  }
  const chat=body.messages.at(-1).content.includes('言語ロック');
  calls.push(chat?'chat':'translation');
  if(chat){
    const first=body.messages[0];
    const turn=calls.filter(s=>s==='chat').length;
    if(turn>=3){
      const system=body.messages.filter(m=>m.role==='system');
      const plan=system.some(m=>m.content.includes('下周日去图书馆')&&m.content.includes('約束資料'));
      const page=system.some(m=>m.content.includes(diary)&&m.content.includes('共同回憶'));
      if(plan!==(turn===3||turn===4)||page!==(turn!==5))errors.push('incorrect plan/diary context at turn '+turn);
      if(turn===4&&body.messages.filter(m=>m.role==='user').length!==1)errors.push('history in new session');
    }
    if(first.role!=='system'||!first.content.startsWith(template.persona)||!first.content.includes('友人')||
        !template.examples.length||!template.examples.every(example=>first.content.includes(example)))
      errors.push('character prompt');
    if(body.messages.slice(1).some(m=>template.examples.some(example=>m.content.includes(example))))
      errors.push('example repeated in history');
  }
  if (body.effort||body.reasoning_effort||body.thinking) errors.push('optional parameters');
  if(dest.hostname==='example.invalid'){
    if(dest.pathname!=='/v1/chat/completions'||body.model!=='test-model') errors.push('compatible route');
    return reply(chat?answer:zh);
  }
  if(dest.hostname!=='api.deepseek.com'||body.model!=='deepseek-flash')errors.push('DeepSeek route');
  const chunk=JSON.stringify({choices:[{delta:{content:chat?answer:zh},finish_reason:'stop'}]});
  return new Response('data: '+chunk+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
dialog.showSaveDialog=async(_win,{defaultPath})=>{
  assert.equal(path.dirname(defaultPath),path.join(profile,'exports'));
  return {canceled:true};
};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label){
  for(let i=0;i<160;i++){ if(await fn())return; await wait(60); }
  throw Error('Timeout at '+label+' ('+calls.join(',')+')');
}
async function run(win){
  const wc=win.webContents;
  const js=code=>wc.executeJavaScript(code);
  const records="JSON.parse(localStorage.getItem('amadeus_community_sessions_v1')||'[]')";
  const api='window.amadeus2';
  assert.equal(app.getPath('userData'),profile);
  assert.equal(app.getPath('sessionData'),profile);
  await until(()=>js("document.getElementById('modelHint')?.hidden===false"),'model-free startup');
  assert.equal(await js("document.getElementById('stage').dataset.nativeLight"),'1');
  assert.equal(await js("document.getElementById('stage').dataset.outdoor"),'0');
  if(!switching&&!restart){
    const visited=await js('('+ (async()=>{
      const rooms=(await amadeus2.getPaths()).scenes;
      const stage=document.getElementById('stage'),bg=document.getElementById('sceneBg');
      const location=id=>document.querySelector('#sceneBtns [data-scene="'+id+'"]').click();
      const light=id=>document.querySelector('#lightBtns [data-lighting="'+id+'"]').click();
      let native=0,combinations=0;
      for(const [id,room] of Object.entries(rooms)){
        location(id);
        if(stage.dataset.scene!==id||stage.dataset.outdoor!==(room.outdoor?'1':'0'))throw Error('room '+id);
        if(id==='studio'){
          if(bg.style.backgroundImage!=='none')throw Error('studio');
          continue;
        }
        for(const slot of ['morning','noon','afternoon','dusk','night','rain','snow']){
          light(slot);
          const url=room.urls[slot],actual=url||room.urls[room.fallbacks[slot]];
          if(!actual||stage.dataset.lighting!==slot||!bg.style.backgroundImage.includes(actual)||
              stage.dataset.nativeLight!==(url?'1':'0'))throw Error('scene '+id+' '+slot);
          if(url){
            const img=new Image();img.src=url;await img.decode();
            if(!img.naturalWidth||!img.naturalHeight)throw Error('image size');
            native++;
          }
          combinations++;
        }
      }
      location('living_room');light('afternoon');
      return [Object.keys(rooms).length,native,combinations];
    }).toString()+')()');
    assert.deepEqual(visited,[12,56,77]);
    console.log('PASS 56 scene images, 11 locations x 7 lighting choices, indoor/outdoor flags, black stage and return to living room');
  }
  assert.equal(calls.length,0);
  const shown=await js(api+'.getCharacter()');
  assert.equal(shown.name,switching?'遥':template.name);
  assert.equal(shown.greeting,switching?'やあ。':template.greeting);
  assert.equal(shown.greetingZh,switching?'嗨。':template.greetingZh);
  assert.ok(await js('document.title.includes('+JSON.stringify(shown.name)+')'));
  await js("document.getElementById('licensePanel').open=true");
  await until(()=>js("document.getElementById('licenseText').dataset.ready==='1'"),'license text');
  assert.equal(await js("document.getElementById('licenseText').textContent"),
    fs.readFileSync(path.resolve(__dirname,'../LICENSE.md'),'utf8'));
  await js("document.getElementById('licensePanel').open=false");
  const state=await js(api+'.archiveList()');
  if(restart){
    const saved=await js(api+'.getSettings()');
    assert.ok(!saved.unreadable && saved.deepseek.has_key && saved.asr.has_key);
    assert.equal(state.records.length,2);
    assert.ok(state.records.some(r=>r.items.some(x=>x.diary===diary&&!x.review)));
    assert.equal(await js(records+'[0].messages.length'),6);
    assert.equal(await js(records+'[1].messages.length'),6);
    assert.ok(state.records.some(r=>r.items.some(x=>x.kind==='plan'&&x.status==='done')));
    assert.equal((await js(api+'.memoryList()')).length,1);
    assert.equal(calls.length,0);
    console.log('PASS restart: conversations, diary, memory, no request');
    return;
  }
  const safe=await js(api+'.getSettings()');
  assert.ok(safe.fish.reference_id===(switching?'':selectedVoice),'independent voice reference');
  assert.equal(safe.ui.voice_enabled,false);
  for(const engine of [safe.deepseek,safe.aux_llm]){
    assert.equal(engine.base_url,'https://api.deepseek.com');
    assert.equal(engine.model,'deepseek-flash');
  }
  assert.ok(['deepseek','aux_llm','fish','asr','search'].every(k=>safe[k].has_key===false));
  assert.deepEqual(state.records,[]);
  assert.equal(state.profile.text,'');
  assert.equal(await js(records+'.flatMap(s=>s.messages).length'),0);
  assert.equal(state.local,false);
  assert.deepEqual(await js(api+'.memoryList()'),[]);
  if(switching){
    assert.equal((await js('amadeus2.getCharacter()')).id,'other');
    assert.equal(await js(records+'.flatMap(s=>s.messages).length'),0);
    assert.ok(await js("document.title.includes('遥')"));
    console.log('PASS character switch: separate settings, credentials, memory, diary and browser storage');
    return;
  }
  await js("document.querySelector('#settingsBtn').click(); document.querySelector('[data-pref=models]').click()");
  assert.ok(await js("!document.querySelector('#saveSettingsBtn').hidden"));
  await js("for(const id of ['cfgDsKey','cfgFishKey','cfgAsrKey'])document.getElementById(id).value="+JSON.stringify(token)+
    ";document.getElementById('saveSettingsBtn').click()");
  await until(()=>js("document.getElementById('settingsFeedback').textContent==='设置已保存'"),'settings form');
  assert.ok(await js("['cfgDsKey','cfgFishKey','cfgAsrKey'].every(id=>!document.getElementById(id).value)"));
  await js("document.querySelector('#voiceToggleBtn').click()");
  await until(()=>js("amadeus2.getSettings().then(s=>s.ui.voice_enabled)"),'voice on');
  const settings=await js(api+'.getSettings()');
  assert.ok(!JSON.stringify(settings).includes(token));
  assert.ok(!fs.readFileSync(path.join(profile,'settings.json'),'utf8').includes(token));
  const config=require('../main/config');
  await assert.rejects(config.save({deepseek:{base_url:'https://example.invalid/v1'}}),/跨站/);
  await assert.rejects(config.save({deepseek:{base_url:'http://example.invalid/v1'}}),/HTTPS/);
  await Promise.all([config.save({ui:{ambient_volume:0.22}}),config.save({ui:{bgm_volume:0.31}})]);
  assert.equal(config.load().ui.ambient_volume,0.22);
  assert.equal(config.load().ui.bgm_volume,0.31);
  const later=new Promise(resolve=>wc.once('did-finish-load',resolve));
  wc.reload();await later;
  await until(()=>js("document.getElementById('modelHint')?.hidden===false"),'reload');
  assert.ok(await js("document.getElementById('manualPose').hidden && !document.getElementById('parameterActing').checked"));
  await js("window.toneChecks=[]; amadeus2.onTtsBatch(({items})=>window.toneChecks.push(items[0]?.beats?.[0]?.tone)); void 0;");
  await js("window.played=0;amadeus2.onTtsStart(()=>window.played++);window.MicLib.startCapture=async()=>({stop:async()=>({peak:.2,buf:new Uint8Array(3200)})});document.getElementById('micBtn').click()");
  await wait(100);
  await js("document.getElementById('micBtn').click()");
  await until(()=>js('window.played===1'),'audio playback');
  assert.equal(await js('window.toneChecks[0]'),'warm');
  assert.equal(await js("JSON.stringify("+records+").includes('__warm')"),false);
  await until(()=>js(records+'[0]?.messages[1]?.zh==='+JSON.stringify(zh)),'translation');
  assert.ok(['asr','chat','translation','tts'].every(x=>calls.includes(x)));
  await js("document.querySelector('#settingsBtn').click();document.querySelector('[data-pref=memory]').click()");
  await until(()=>js("!document.querySelector('#localArchive').checked && !document.querySelector('#archivePrefs').disabled"),'default online diary');
  const initial=await js('amadeus2.archiveState('+records+'[0])');
  assert.ok(initial.can&&initial.writer.route==='primary'&&initial.writer.model==='deepseek-flash');
  await js("document.getElementById('localArchive').click()");
  await until(()=>js("amadeus2.archiveList().then(r=>r.local&&!document.querySelector('#rememberSession').disabled)"),'local only');
  await js("document.getElementById('rememberSession').click()");
  await until(()=>js("document.getElementById('rememberSession').textContent==='查看回忆'&&document.getElementById('archiveHint').textContent.includes('仅保存原文')"),'receipt');
  assert.equal(calls.includes('diary'),false);
  await js("document.getElementById('localArchive').click()");
  await until(()=>js('amadeus2.archiveList().then(r=>!r.local)'),'enable diary');
  const approval=await js('amadeus2.archiveState('+records+'[0])');
  assert.ok(approval.can&&approval.approval);
  await until(()=>js("!document.querySelector('#rememberSession').disabled && document.querySelector('#rememberSession').textContent==='整理已存原文'"),'collect saved text');
  assert.equal(calls.includes('diary'),false);
  await js("document.getElementById('rememberSession').click()");
  await until(()=>js("amadeus2.archiveList().then(s=>s.records[0]?.items?.length===1)"),'diary from button');
  const archive=await js(api+'.archiveList()');
  assert.ok(archive.records[0]?.items.some(x=>x.diary===diary&&!x.review),'diary');
  await js('amadeus2.exportSession(JSON.stringify(['+records+'[0]]))');
  await js('amadeus2.saveSettings('+JSON.stringify({deepseek:{base_url:'https://example.invalid/v1',model:'test-model',api_key:token},ui:{voice_enabled:false}})+')');
  await js("document.getElementById('chatInput').value='记住：我喜欢看星图。';document.getElementById('sendBtn').click()");
  await until(()=>js(records+'[0]?.messages[3]?.zh==='+JSON.stringify(zh)),'compatible completion');
  assert.equal(calls.filter(x=>x==='tts').length,1);
  assert.equal(calls.filter(x=>x==='diary').length,1);
  await js("amadeus2.archiveChange({action:'addPlan',value:'下周日去图书馆'})");
  await js("document.getElementById('chatInput').value='周日了，今天我们要去哪儿？';document.getElementById('sendBtn').click()");
  await until(()=>js(records+'[0]?.messages[5]?.zh==='+JSON.stringify(zh)),'weekday recall');
  assert.ok(await js("amadeus2.archiveTrace().then(t=>t.message.includes('下周日去图书馆'))"));
  await js("document.getElementById('newSessionBtn').click()");
  await until(()=>js(records+'[0]?.messages.length===0'),'new session');
  const say=async(text,n)=>{
    await js("document.getElementById('chatInput').value="+JSON.stringify(text)+";document.getElementById('sendBtn').click()");
    await until(()=>js(records+'[0]?.messages['+(n*2-1)+']?.zh==='+JSON.stringify(zh)),'conversation '+n);
  };
  const detail='还记得去图书馆要干什么吗？';
  await say(detail,1);
  const joined=await js('amadeus2.archiveTrace()');
  assert.ok(joined.relatedSource&&joined.message.includes(detail)&&joined.message.includes('同时提供')&&joined.message.includes('随笔正文'));
  const plan=(await js('amadeus2.archiveList()')).records.find(r=>r.standalone);
  await js('amadeus2.archiveChange('+JSON.stringify({action:'status',id:plan.id,version:plan.version,itemId:plan.items[0].id,value:'done'})+')');
  assert.equal(await js('amadeus2.archiveTrace()'),null);
  await say('周日了，今天我们要去哪儿？',2);
  await say(detail,3);
  assert.equal(calls.filter(s=>s==='chat').length,6);
  assert.equal(calls.filter(s=>s==='diary').length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS actual outbound messages: new chat pairs a plan and journal, completion removes the plan but preserves conversation details');
  console.log('PASS local AGPL text, character prompt, empty profile, no model, mock ASR, DeepSeek SSE, translation, TTS playback, local-only, DeepSeek diary retry, export, compatible JSON, pin, weekday recall');
}
let launched=false;
app.on('browser-window-created',(_event,win)=>{
  if(launched)return;
  launched=true;
  win.webContents.on('console-message',event=>{
    if(event.level==='error')errors.push('renderer error at line '+event.lineNumber);
  });
  win.webContents.once('did-finish-load',()=>run(win).then(()=>app.exit(0),err=>{
    console.error(err.message,err.stack?.split('\n')[1]);app.exit(1);
  }));
});
require('../main/main');
