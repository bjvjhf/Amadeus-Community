'use strict';
window.ArchivePanel=function(current,store,show,lookup){
  const $=id=>document.getElementById(id),api=window.amadeus2;
  const action=$('rememberSession'),hint=$('archiveHint'),list=$('archiveList');
  const busy=new Set();
  const states={pending:'待完成',deferred:'延期',done:'已完成',cancelled:'已取消'};
  let kind='event',focus='',version=0,view,loading=0,preview=false,generating=false,online=false;
  let currentWriter;
  let selectedStory='',reading='',editing='',reviewOpen=false,openPlan='',pastOpen=false,showAllPlans=false;
  function put(parent,tag,text,cls){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    el.textContent=text;
    parent.append(el);
    return el;
  }
  function button(parent,label,fn,cls=''){
    const el=put(parent,'button',label,'mini-btn '+cls);
    el.onclick=fn;
    return el;
  }
  const writerName=w=>(w.route==='primary'?'主聊':'辅助')+' · '+(w.provider||'未配置')+' · '+w.model;
  function revisionLabel({local,selected}){
    // Show only a recognizable configured model name, never infer it from the route.
    if(!local&&selected.available){
      const family=selected.model?.match(/(?:^|[/:_-])(deepseek)(?=$|[/:._-])/i)?.[1].toLowerCase();

      if(family==='deepseek')return 'DeepSeek 改稿';
    }
    return 'AI 改稿';
  }
  function receipt(r){
    if(r.busy)return '正在整理';
    if(r.error){
      const reason=r.error==='整理失败，已保留原文和可用版本'?'整理失败 · 旧版未记录原因':r.error;
      const kept=r.items.some(x=>!x.invalid&&!x.paused&&!x.review)?'已生效的条目仍可使用':'这篇还不能用于聊天';
      return '已保存 '+r.total+' 轮原文。'+reason+'。'+kept+'。';
    }
    if(!r.done)return '原文已保留，还没交给日记模型整理。';
    if(r.done<r.total)return '已整理第 '+r.rounds.join('、')+' 轮，还剩 '+(r.total-r.done)+' 轮';
    const items=r.items.filter(x=>!x.review&&!x.invalid&&!x.paused);
    const count=items.filter(x=>x.kind==='event').length;
    const plans=items.filter(x=>x.status==='pending').length;
    const review=r.items.filter(x=>x.review).length;
    if(!count&&r.items.some(x=>x.kind==='event'&&x.diary&&x.review&&!x.invalid)){
      const plansToCheck=r.items.filter(x=>x.kind==='plan'&&x.review).length;
      return '日记待核对 · 已保存 '+r.total+' 轮原文'+(plans?' · '+plans+' 个待完成约定':'')+
        (plansToCheck?' · '+plansToCheck+' 个约定待核对':'')+(r.notice?'。'+r.notice:'');
    }
    const state=items.some(x=>x.kind==='event'&&x.diary)?'日记已保存':count?'仅有摘要':plans?'仅有约定':'原文已保留';
    return [state,plans&&plans+' 件约定',review&&review+' 项待核对'].filter(Boolean).join(' · ')+(r.notice?'。'+r.notice:'');
  }
  const portable=s=>window.SessionData.portable([s],true)[0];
  function error(){
    $('archiveWarning').textContent=hint.textContent='回忆未能更新，请检查磁盘空间，重新打开记忆页核对。';
  }
  async function refresh(isPreview=preview,isGenerating=generating){
    preview=isPreview;generating=isGenerating;
    const s=current(),ticket=++version;
    if(!s)return;
    action.disabled=true;
    if(store.locked||preview||busy.has(s.id)){
      action.textContent=store.locked?'存档只读':preview?'等待重答提交':'正在整理';
      hint.textContent=store.locked?'请先处理会话存档提示':preview?'提交重答后可更新回忆':'原会话已锁定范围，可以继续聊天。';
      return;
    }
    try{
      const data=await api.archiveState(portable(s));
      if(ticket!==version||current()!==s||store.locked)return;
      action.textContent=data.label;action.disabled=data.disabled;
      const r=data.record;
      online=data.approval;
      currentWriter=data.writer.token+String(data.can);
      const who=writerName(data.writer);
      const fee=!online?(data.local?'仅保存原文。需要 AI 日记时，请在「设置 → 记忆与存档」关闭「仅在本地保存原文」。':'日记模型不可用，仅保留原文。请在「模型与服务」配置密钥。'):
        data.label==='重试整理'?'重试会再次发送原文，可能产生费用。':
        data.label!=='查看回忆'?'交给'+who+'整理时会发送相关片段，可能计费。':'';
      action.title=online?'日记由'+who+'整理，设置中可改为仅保存在本地。':'';
      hint.textContent=data.warning||'';
      if(generating&&data.last)hint.append(' 本次收录至第 '+data.last+' 轮。');
      if(r){
        put(hint,'span',receipt(r),r.error?'archive-error':'');
        if(data.label!=='查看回忆')button(hint,'查看',()=>openRecord(s.id));
        if(r.undo&&!r.busy)button(hint,'撤销',()=>change(r,'undo'));
      }
      if(fee&&data.count&&(data.label!=='查看回忆'||(r&&!r.done&&!r.error))){
        const line=put(hint,'div',fee);
        if(online&&!data.disabled){
          const draft=button(line,'先看初稿',()=>{
            if(current()===s&&!action.disabled)submit(s,portable(s),data.approval,false,true);
          },'preview-diary');
          draft.title='先留原文，日记和约定等你确认后再用于聊天';
        }
      }
    }catch{error();}
  }
  function openRecord(id){
    focus=id;kind='event';selectedStory='journal-'+id;
    reading='';editing='';reviewOpen=true;show();
  }
  action.onclick=async()=>{
    const s=current();
    if(action.disabled||store.locked||busy.has(s.id)||preview)return;
    if(action.textContent==='查看回忆')return openRecord(s.id);
    await submit(s,portable(s),online);
  };
  async function submit(s,data,approval,retry=false,firstLook=false){
    if(busy.has(s.id)||preview||store.locked)return;
    busy.add(s.id);refresh();
    let failed=false;
    let changed=false;
    try{
      const result=await api.archiveCollect(data,approval,retry,firstLook);
      changed=result.changed;
      if(!changed){
        selectedStory='journal-'+s.id;reading='';editing='';
        reviewOpen=!!result.record?.items.some(x=>x.review&&!x.invalid);
        if(result.record?.firstLook&&reviewOpen&&!result.record.error&&current()===s&&
          !$('tab-chat').classList.contains('hidden'))openRecord(s.id);
      }
    }catch{failed=true;}
    finally{
      busy.delete(s.id);
      if(current()?.id===s.id)await refresh();
      if(!$('tab-memory').classList.contains('hidden'))await open();
      if(failed)error();
      if(changed)$('archiveWarning').textContent=hint.textContent='原文或日记设置已变化，未发送。请打开原会话核对后点「更新回忆」。';
    }
  };
  async function shortcut(s,expected){
    if(store.locked||busy.has(s.id)||preview||current()!==s)return;
    const data=portable(s);
    try{
      const state=await api.archiveState(data);
      if(current()!==s||preview||state.disabled||busy.has(s.id))return;
      if(!['更新回忆','记录当前会话'].includes(state.label)){await refresh();return;}
      if(expected!==state.writer.token+String(state.can)){hint.textContent='日记设置已变化，未发送。请手动记录。';return;}
      await submit(s,data,state.approval);
    }catch{error();}
  }
  async function change(r,op,x,value){
    try{
      loading++;
      view=await api.archiveChange({id:r?.id,version:r?.version,action:op,itemId:x?.id,value});
      if(['confirm','title','journal','adoptProse','restoreProse'].includes(op)&&x?.story){
        selectedStory='journal-'+r.id;editing='';
      }
      if(op==='status')openPlan='';
      render();refresh();
    }catch{
      if(op==='growth'){
        await open();
        $('archiveWarning').textContent='关系记录已变化或未能保存，请核对当前内容。';
      }else error();
    }
  }
  // Preferences save immediately, separately from service credentials. Never submit
  // a diary or replace the reader's current draft while editing settings.
  let prefVersion=0;
  async function preferences(op,value){
    const ticket=++prefVersion;
    $('archivePrefs').disabled=true;
    $('prefError').textContent='';
    if(op)action.disabled=true;
    try{
      const prefs=await (op?api.archiveChange({action:op,value}):api.archiveList());
      if(ticket!==prefVersion)return;
      $('localArchive').checked=prefs.local;
      $('archiveWriter').value=prefs.writer;
      $('writerField').hidden=prefs.local;
      $('writerName').textContent=prefs.selected.available?writerName(prefs.selected):'';
      $('writerHint').textContent=prefs.local?'只保存聊天原文，不发送给日记模型。':
        !prefs.selected.available?'所选模型不可用，暂时只保存原文。':
        '记录会话或发送「（存档）」时，会向日记模型发送相关对话和已确认的相处变化。分批续写还会附上前一段日记末尾至多 120 字。每次可能计费。';
      $('archivePrefs').disabled=false;
    }catch{
      if(ticket===prefVersion)$('prefError').textContent='未能读取或保存，请重新打开此页核对。';
    }finally{if(op)refresh();}
  }
  $('localArchive').onchange=e=>preferences('local',e.target.checked);
  $('archiveWriter').onchange=e=>preferences('writer',e.target.value);
  function filter(value){
    focus='';kind=value;render();
    $('tab-memory').querySelector('.panel-scroll').scrollTop=0;
  }
  for(const tab of $('archiveTabs').children)tab.onclick=()=>filter(tab.dataset.kind);
  $('archiveFilters').querySelector('button').onclick=()=>{reviewOpen=!reviewOpen;render();};
  function source(parent,r,refs){
    const details=put(parent,'details','','source');
    put(details,'summary',refs?.length?'来源 · 第 '+refs.join('、')+' 轮':'查看保存的原文（'+r.total+' 轮）');
    details.ontoggle=async()=>{
      if(!details.open||details.children.length>1)return;
      const turns=await api.archiveSource(r.id);
      for(const t of turns){
        if(refs?.length&&!refs.includes(t.n))continue;
        put(details,'p','第 '+t.n+' 轮 · 我\n'+t.u.content);
        put(details,'p',[t.a.asideJa,t.a.content,t.a.asideZh,t.a.zh].filter(Boolean).join('\n'));
      }
    };
  }
  // The published page (or initial review) stays intact until explicit adoption.
  function revise(box,bar,r,x){
    const writer=view.selected;
    let draft=r.preview?.itemId===x.id?r.preview.result:null;
    bar.hidden=true;
    const editor=put(box,'div','','prose-editor');
    const params={id:r.id,version:r.version,itemId:x.id,token:writer.token};
    const result=put(editor,'div','','prose-candidate');
    const label=put(editor,'label','这篇想怎么改？');
    const note=put(label,'textarea','','prose-note');
    note.placeholder='比如，出门前的琐事略写，留下那句玩笑和她被看穿时的反应。';
    note.maxLength=400;note.rows=3;
    const scope=put(editor,'details','','prose-range');
    const span=x.sourceRange||[r.rounds[0],r.rounds.at(-1)];
    put(scope,'summary','原文范围 · 第 '+span.join('–')+' 轮');
    const range=put(scope,'input','');
    range.placeholder='留空用本段，或填 2-15';range.maxLength=22;
    range.setAttribute('aria-label','本次改稿使用的原文轮号');
    put(editor,'div','改稿模型 · '+writerName(writer),'hint');
    put(editor,'div','发送本段原文、上稿和修改意见，每次可能计费。意见只用于改稿，不进入聊天。','hint');
    const status=put(editor,'div','','hint');status.setAttribute('role','status');
    const buttons=put(editor,'div','','archive-actions');
    const adopt=button(buttons,x.review?'采用并收录':'采用新稿',async()=>{
      if(!draft||adopt.disabled)return;
      lock(true);
      await change(r,'adoptProse',x,draft.key);
      lock(false);
    },'active adopt-prose');
    const send=button(buttons,'改一稿',async()=>{
      if(send.disabled||!note.value.trim()||store.locked)return;
      lock(true);status.textContent='正在改稿，原稿仍保留。';
      try{
        const answer=await api.archiveRevise({...params,note:note.value.trim(),range:range.value.trim(),base:draft?.key});
        if(!editor.isConnected)return;
        if(answer.error){status.textContent=answer.error;return;}
        draft=answer.result;r.preview={itemId:x.id,result:draft};
        note.value='';showDraft();
        status.textContent='未采用的改稿只保留到本次退出或这篇记录发生变化。'+
          (answer.usage?' 本次输入 '+(answer.usage.input??'未知')+' / 输出 '+(answer.usage.output??'未知')+' tokens。':'');
        result.scrollIntoView({block:'nearest'});
      }catch{status.textContent='暂时没能改稿，原稿仍保留。请重新打开核对。';}
      finally{lock(false);}
    },'send-prose');
    const back=button(buttons,'取消',async()=>{
      if(draft){
        lock(true);
        try{await api.archiveRevise({...params,discard:true,base:draft.key});r.preview=null;}
        catch{status.textContent='请重新打开这篇核对。';lock(false);return;}
      }
      editor.remove();bar.hidden=false;
    },'cancel-prose');
    function showDraft(){
      result.replaceChildren();result.hidden=adopt.hidden=!draft;
      back.textContent=draft?'放弃改稿':'取消';
      if(!draft)return;
      put(result,'strong','新稿 · 尚未采用');
      put(result,'p',draft.diary,'diary-text');
      const detail=put(result,'details','');
      put(detail,'summary','核对新摘要');put(detail,'p',draft.text);
      source(result,r,draft.refs);
      if(draft.review)put(result,'div',draft.review+'。请核对后再采用。','archive-error');
    }
    function lock(busy){
      note.disabled=range.disabled=adopt.disabled=back.disabled=busy;
      send.disabled=busy||!note.value.trim();
      send.textContent=busy?'改稿中…':draft?'继续改稿':'改一稿';
      send.classList.toggle('active',!draft);
    }
    note.oninput=()=>lock(false);
    showDraft();lock(false);note.focus();
  }
  function item(card,r,x,compact=false){
    const box=put(card,'section','','episode');
    const label=x.kind==='plan'?'约定':x.story?(x.title||'日记'):'回忆摘要';
    const status=[!compact&&label,x.invalid,x.review,x.paused&&'已暂停'].filter(Boolean).join(' · ');
    if(status)put(box,'strong',status);
    const p=put(box,'p',compact?'':x.story?x.diary:x.text,x.story?'diary-text':'');
    p.hidden=compact;
    if(x.story&&x.text!==x.diary){
      const d=put(box,'details','');
      const mixed=x.review==='请核对已发生和未来的事';
      put(d,'summary',mixed?'请看摘要，确认有没有把计划写成已经发生的事':'查看摘要');put(d,'p',x.text);
      d.open=mixed;
    }else if(x.diary&&!x.story){
      const d=put(box,'details','');
      put(d,'summary','读随笔');put(d,'p',x.diary);
    }
    if(x.refs.length)source(box,r,x.refs);
    if(x.changes?.length){
      const changes=put(box,'details','','source');
      put(changes,'summary','查看聊天中的变更');
      for(const e of x.changes)put(changes,'p',e.before+'\n'+e.user+'\n'+e.answer);
    }
    const bar=put(box,'div','','archive-actions');
    if(x.kind==='plan'&&!x.review){
      const select=put(bar,'select','');
      select.setAttribute('aria-label','约定状态');
      for(const [v,label] of Object.entries(states))put(select,'option',label).value=v;
      select.value=x.status;
      select.onchange=()=>change(r,'status',x,select.value);
    }
    if(x.review&&x.refs.length)button(bar,x.kind==='plan'?'确认约定':'确认收录',()=>change(r,'confirm',x),'confirm-item');
    if(x.story&&!x.invalid){
      const btn=button(bar,r.preview?.itemId===x.id?'查看改稿':revisionLabel(view),()=>{
        if(view.local||!view.selected.available||r.staleSource||r.busy||store.locked){
          const info=box.querySelector('.rewrite-help')||put(box,'div','','hint rewrite-help');
          info.textContent=r.staleSource?'原文已更改，请先在原会话更新回忆。':r.busy||store.locked?'请先等待整理或存档完成。':
            '请在「设置 → 记忆与存档」关闭仅存本地，并选用可用的日记模型。';
          return;
        }
        revise(box,bar,r,x);
      },'revise-diary');
      btn.title='由日记模型按你的意见改写，采用前保留原稿';
      if(x.previousProse)button(bar,'恢复上一稿',()=>{
        if(confirm('恢复上一次采用前的日记正文和摘要？题名与约定保持不变。'))change(r,'restoreProse',x);
      },'restore-prose');
    }
    button(bar,x.story?'手动编辑':'编辑',()=>{
      const area=document.createElement('textarea');
      area.value=x.story?x.diary:x.text;area.maxLength=x.story?r.diaryLimit:x.kind==='plan'?120:200;
      p.replaceWith(area);area.focus();bar.replaceChildren();
      if(x.together||x.growth)put(bar,'div','改写后，这篇对应的默契和基于它的关系变化会撤下。','hint');
      button(bar,x.review?'保存并确认':'保存',()=>{if(area.value.trim())change(r,x.story?'journal':'edit',x,area.value);},'active save-episode');
      button(bar,'取消',render);
    },'edit-episode');
    if(x.diary&&!x.invalid)button(bar,'改题名',()=>{
      bar.replaceChildren();
      const input=put(bar,'input','','diary-title-input');
      input.type='text';input.maxLength=40;input.value=x.title||'';
      input.placeholder='日记题名，最多 40 字';input.setAttribute('aria-label','日记题名');
      const save=button(bar,'保存题名',()=>change(r,'title',x,input.value),'active save-title');
      const validate=()=>{
        const title=input.value.trim().replace(/^《(.*)》$/u,'$1').trim();
        save.disabled=!title||title===x.title||title.length>40||/[<>#\[\]\x00-\x1f]/.test(title);
      };
      input.oninput=validate;validate();
      input.onkeydown=e=>{
        if(e.isComposing)return;
        if(e.key==='Enter')save.click();
        if(e.key==='Escape')render();
      };
      button(bar,'取消',render);
      put(bar,'div','只改日记题名，保留原聊天标题和收录状态。','hint');
      input.focus();input.select();
    },'rename-diary');
    if(!x.review&&!x.invalid)button(bar,x.paused?'恢复用于聊天':'暂停用于聊天',()=>change(r,'pause',x));
    button(bar,x.review?'不收录':'移除',()=>{if(confirm('移除此条内容？本篇保存的原文会保留。'))change(r,'remove',x);});
  }
  function showTrace(trace){
    $('archiveTrace').querySelector('div').textContent=trace?
      trace.message+'\n'+(trace.usage||'服务未返回用量'):'发一条聊天消息后，这里会显示本轮提供的回忆。';
  }
  async function updateTrace(){
    if(!$('archiveTrace').open||$('pref-advanced').hidden||$('tab-settings').classList.contains('hidden'))return;
    try{showTrace(await api.archiveTrace());}
    catch{$('archiveTrace').querySelector('div').textContent='本轮记录暂时无法读取。';}
  }
  $('archiveTrace').ontoggle=()=>{if($('archiveTrace').open)updateTrace();};
  function mark(parent,kind){
    const paths={
      book:'M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Zm0 0v14',
      calendar:'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2-3v6m10-6v6M3 11h18m-14 5h2m4 0h4',
      down:'m6 9 6 6 6-6',back:'m15 6-6 6 6 6',next:'m9 6 6 6-6 6'
    };
    const ns='http://www.w3.org/2000/svg';
    const icon=document.createElementNS(ns,'svg');
    icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');
    icon.classList.add('memory-icon',kind);
    const line=document.createElementNS(ns,'path');
    line.setAttribute('d',paths[kind]);icon.append(line);parent.append(icon);
  }
  const pagesOf=r=>r.items.filter(x=>x.kind==='event'&&x.diary&&!x.invalid&&!x.review);
  const sessionTitle=r=>pagesOf(r)[0]?.title||r.title;
  // Resolve the current chat name for source links, without renaming the diary.
  const sourceTitle=r=>lookup(r.standalone?r.origin:r.id)?.title||r.title;
  function allStories(){
    const stories=[];
    let order=Math.max(0,...stories.map(x=>x.order));
    for(const r of [...view.records].reverse().sort((a,b)=>(a.date||0)-(b.date||0))){
      const entries=pagesOf(r);
      if(entries.length)stories.push({id:'journal-'+r.id,order:++order,r,entries,
        title:sessionTitle(r),text:entries.map(x=>x.diary).join('\n\n')});
    }
    return stories;
  }
  function storyGuide(drawer,page){
    if(!page.entries)return;
    const panel=put(drawer,'details','','fold-row story-guide');
    put(panel,'summary','这一篇留下了什么');
    const field=(label,value)=>{
      put(panel,'strong',label);
      put(panel,'p',value);
    };
    const {current,pending,history}=view.bond.growth;
    for(const x of page.entries){
      if(page.entries.length>1)put(panel,'h4',x.title||'第 '+x.refs.join('、')+' 轮');
      const here=row=>row.id===page.r.id&&row.itemId===x.id;
      const habits=view.bond.rows.filter(row=>here(row)&&['人工确认','表达与行动相互印证'].includes(row.status));
      const tags=[...new Set(x.tags||[])];
      field('那天的事',x.text===x.diary?'和正文一起保留，未另写摘要。':x.text);
      field('留下的细节',tags.join('、')||'细节保留在正文里。');
      const changes=habits.map(row=>row.label);
      if(current&&here(current))changes.push(current.note);
      else if(pending.some(here))changes.push('相处默契里有一段话等你确认。');
      else if(history.some(here))changes.push('后来有了新的写法。');
      field('那时的我们',x.paused?'这段日记已暂停用于聊天。':changes.join('\n')||'这次只记在日记里。');
    }
  }
  function relationshipDrawer(stories){
    const index=stories.findIndex(x=>x.id===selectedStory);
    const i=index>=0?index:stories.length-1;
    const page=stories[i];
    selectedStory=page.id;
    const drawer=put(list,'article','','card journal-reader');
    drawer.id='relationshipDrawer';
    const top=put(drawer,'div','','journal-toolbar');
    const menu=put(top,'label','','journal-menu');
    mark(menu,'book');put(menu,'span','日记目录');mark(menu,'down');
    const select=put(menu,'select','');
    select.id='relationshipSelect';
    select.setAttribute('aria-label','选择日记，共 '+stories.length+' 篇');
    for(const x of stories)put(select,'option',String(x.order).padStart(2,'0')+' · '+x.title).value=x.id;
    select.value=page.id;
    const jump=n=>{
      if(!stories[n])return;
      selectedStory=stories[n].id;reading='';editing='';render();
    };
    select.onchange=()=>jump(select.selectedIndex);
    const nav=put(top,'div','','story-nav');
    const prev=button(nav,'',()=>jump(i-1));
    prev.disabled=i===0;prev.setAttribute('aria-label','上一篇');mark(prev,'back');
    put(nav,'span',(i+1)+' / '+stories.length);
    const next=button(nav,'',()=>jump(i+1));
    next.disabled=i===stories.length-1;next.setAttribute('aria-label','下一篇');mark(next,'next');
    const story=put(drawer,'div','','story');
    story.setAttribute('aria-live','polite');
    put(story,'h4',page.title,'journal-heading');
    const prose=put(story,'p',page.text,'reader-text');
    const foot=put(drawer,'div','','journal-foot');
    const expand=button(foot,'',()=>{
      reading=reading===page.id?'':page.id;
      fold();
    },'read-more');
    function fold(){
      const full=reading===page.id;
      prose.classList.toggle('preview',!full);
      expand.hidden=!full&&prose.scrollHeight<=prose.clientHeight+1;
      expand.textContent=full?'收起正文':'阅读全文';
      expand.setAttribute('aria-expanded',String(full));
    }
    fold();
    // The number of lines depends on the actual font, window width and paragraph breaks.
    readerSize=new ResizeObserver(fold);
    readerSize.observe(prose);
    storyGuide(drawer,page);
    if(page.r){
      if(page.entries.some(x=>x.paused))put(foot,'span','有内容已暂停','hint');
      const manage=button(foot,'管理这篇',()=>{
        editing=editing===page.id?'':page.id;
        tools.hidden=editing!==page.id;
        manage.setAttribute('aria-expanded',String(!tools.hidden));
        manage.textContent=tools.hidden?'管理这篇':'收起管理';
      },'manage-diary');
      const tools=put(drawer,'div','','journal-tools');
      tools.hidden=editing!==page.id;
      manage.setAttribute('aria-expanded',String(!tools.hidden));
      if(!tools.hidden)manage.textContent='收起管理';
      for(const x of page.entries){
        if(page.entries.length>1)put(tools,'strong',x.title||'第 '+x.refs.join('、')+' 轮');
        item(tools,page.r,x,true);
      }
      archiveInfo(tools,page.r);
    }
    if(stories.length>1){
      const shelf=put(drawer,'nav','','journal-shelf');
      shelf.setAttribute('aria-label','翻阅其他日记');
      const neighbors=[i-1,i+1,i-2,i+2].filter(n=>stories[n]).slice(0,2);
      for(const n of neighbors){
        const link=button(shelf,'',()=>jump(n));
        put(link,'small',String(n+1).padStart(2,'0'));
        put(link,'span',stories[n].title);
        mark(link,'next');
      }
    }
  }
  function renderPlans(records){
    const upcoming=[],past=[];
    for(const r of records)for(const x of r.items){
      if(x.kind!=='plan'||x.review||x.invalid)continue;
      (x.status==='pending'?upcoming:past).push({r,x});
    }
    const card=put(list,'section','','card promises');
    const header=put(card,'div','','promise-header');
    mark(header,'calendar');put(header,'h3','说好一起做的事');
    const add=put(card,'details','','new-plan');
    put(add,'summary','添加约定');
    const input=put(add,'textarea','');
    input.placeholder='写下时间、条件和说好的事';input.maxLength=120;
    input.setAttribute('aria-label','新约定');
    const bar=put(add,'div','','archive-actions');
    button(bar,'保存约定',()=>{
      if(input.value.trim())change(null,'addPlan',null,input.value);
    },'save-plan');
    if(!upcoming.length)put(card,'p','暂时没有等着兑现的约定。','hint');
    if(upcoming.length)put(header,'span','还有 '+upcoming.length+' 件','hint');
    function entry(parent,{r,x}){
      const line=put(parent,'div','','promise-line');
      if(x.status==='pending'){
        const done=button(line,'',()=>change(r,'status',x,'done'),'fulfil');
        done.title='标为已兑现';done.setAttribute('aria-label','标为已兑现 · '+x.text);
      }else put(line,'span',x.status==='done'?'已兑现':states[x.status],'promise-state');
      const detail=put(line,'details','','promise');
      detail.open=openPlan===x.id;
      detail.ontoggle=()=>{if(detail.isConnected){
        if(detail.open)openPlan=x.id;
        else if(openPlan===x.id)openPlan='';
      }};
      const summary=put(detail,'summary','');
      const lead=x.text.match(/^(.{4,}?[。！？])(.+)$/s);
      const text=put(summary,'span',lead?lead[1]:x.text,'promise-text');
      if(lead)put(text,'span',lead[2],'promise-extra');
      mark(summary,'down');
      put(detail,'div',r.standalone?sourceTitle(r):'来自「'+sessionTitle(r)+'」','hint');
      item(detail,r,x,true);
    }
    for(const pair of upcoming.slice(0,showAllPlans?upcoming.length:3))entry(card,pair);
    if(upcoming.length>3)button(card,showAllPlans?'收起':'另有 '+(upcoming.length-3)+' 件约定',()=>{
      showAllPlans=!showAllPlans;render();
    },'more-promises');
    if(past.length){
      const older=put(card,'details','','past-plans');
      put(older,'summary','已兑现、延期与取消 · '+past.length);
      older.open=pastOpen;
      older.ontoggle=()=>{if(older.isConnected)pastOpen=older.open;};
      for(const pair of past)entry(older,pair);
    }
  }
  function archiveInfo(parent,r){
    const info=put(parent,'details','','archive-details');
    put(info,'summary','收录详情与管理');
    const title=sourceTitle(r);
    if(title!==sessionTitle(r))put(info,'div','原会话 · '+title,'hint');
    if(r.missing)put(info,'div','原会话已删除，当前为保留副本。','hint');
    if(r.delivery)put(info,'div',(r.delivery.sent?'已尝试发送 · 可能计费 · ':'未发送 · ')+writerName(r.delivery),'hint');
    if(pagesOf(r).length)put(info,'div','episodes/'+r.file,'hint').style.overflowWrap='anywhere';
    source(info,r);
    const bar=put(info,'div','','archive-actions');
    if(r.undo)button(bar,'撤销本次收录',()=>change(r,'undo'));
    const keep=r.items.some(x=>x.kind==='plan'&&x.manual)&&r.items.some(x=>x.kind==='event');
    button(bar,'删除回忆',()=>{
      if(confirm(keep?'删除回忆和自动约定？人工维护的约定及其原文副本会保留。':'删除本篇收录、原文副本及关联约定？原聊天保留。'))
        change(r,'delete',null,keep?'keep':'includePlans');
    },'danger');
    const u=r.usage;
    if(u)put(info,'div','整理用量 · 输入 '+(u.input??'未知')+' / 输出 '+(u.output??'未知')+' / 缓存命中 '+(u.cached??'未知')+' tokens','hint');
    else if(!r.busy&&!r.oversize&&(r.error||r.done))put(info,'div','本次整理用量未知','hint');
    if(r.savedDraft)put(info,'p','另存的本地副本 · episodes/'+r.savedDraft,'hint');
  }
  function renderRecord(r,parent=list){
    const others=r.items.filter(x=>x.invalid||(!x.review&&x.kind==='event'&&!x.diary));
    const incomplete=r.error||!r.done||r.done<r.total||r.busy;
    const visible=incomplete||r.conflict||r.notice||others.length;
    if(!visible&&pagesOf(r).length)return;
    const card=put(parent,visible?'article':'details','','card archive-extra');
    if(!visible){
      put(card,'summary',sourceTitle(r)+' · 收录记录');
      card.open=r.id===focus;
    }else put(card,'h3',sourceTitle(r));
    if(incomplete||r.notice)put(card,'div',receipt(r),r.error?'hint archive-error':'hint');
    if(!r.done&&!r.error&&!r.busy&&r.total&&!r.oversize&&!r.missing&&!r.retry){
      put(card,'div',view.local?'在「设置 → 记忆与存档」关闭「仅在本地保存原文」后，回到这里点「整理已存原文」。':'请在「设置 → 模型与服务」配置日记所用的模型。','hint');
    }
    if(r.retry&&lookup(r.id)){
      const retry=button(card,r.error?'重试整理这篇':r.done?'继续整理这篇':'整理已存原文',async()=>{
        const s=lookup(r.id);
        if(!s||store.locked||busy.has(r.id)||preview)return;
        retry.disabled=true;retry.textContent='正在整理';focus=r.id;
        await submit(s,portable(s),r.retry,true);
      },'retry-episode');
      retry.disabled=store.locked||busy.has(r.id)||preview;
      put(card,'div','仅处理已存 '+r.total+' 轮中未完成的部分 · '+writerName(view.selected)+' · 可能计费','hint');
    }
    if(r.external){
      const preview=put(card,'details','');
      put(preview,'summary','发现外部修改 · 展开核对');
      put(preview,'p',r.external.text);
      put(preview,'p','目前使用应用版本。采用外部全文会合并当篇正文，保留双方副本，撤下旧默契。','hint');
      if(r.items.some(x=>x.kind==='event'&&!x.invalid&&!x.review))
        button(preview,'确认采用外部全文',()=>change(r,'external',null,r.external.token));
    }
    for(const x of others)item(card,r,x);
    if(!pagesOf(r).length)archiveInfo(card,r);
  }
  function renderTogether(){
    const {current,history,pending}=view.bond.growth;
    const {rows,active}=view.bond;
    const prior=current;
    const byId=new Map(view.records.map(r=>[r.id,r]));
    const showEvidence=(card,row)=>{
      const r=byId.get(row.id);
      const x=r.items.find(x=>x.id===row.itemId);
      put(card,'div','来自「'+row.title+'」','hint');
      source(card,r,row.refs);
      const bar=put(card,'div','','archive-actions');
      const decide=(text,value,cls)=>button(bar,text,()=>change(r,'growth',x,value),cls);
      if(row===current)decide('撤回这次变化','revoked','growth-revoke');
      if(row.state==='pending'){
        decide('确认变化','accepted','active growth-accept');
        decide('不采用','declined','growth-decline');
      }
    };
    for(const row of pending){
      const card=put(list,'article','','card growth-pending');
      put(card,'strong','这段话，要留下来吗？');
      put(card,'p',row.note);
      if(prior){
        const before=put(card,'details','');
        put(before,'summary','看看之前的写法');
        put(before,'p',prior.note);
      }
      put(card,'div','确认后，这段话会'+(prior?'替换上一段，':'')+'用于聊天和下次日记整理。','hint');
      showEvidence(card,row);
    }
    // The readable page and the editor share the same source. Never save the
    // presentation text back to the profile or copy an accepted note into it.
    const page=put(list,'article','','card shared-life');
    if(current||active.length)put(page,'h3','我们现在的相处方式');
    if(current)put(page,'p',current.note,'accepted-note');
    for(const row of active)put(page,'p',row.label,'active-habit');
    put(page,'h3','自定义背景');
    let section=page;
    const body=view.profile.text.trim();
    for(const line of body.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)){
      const heading=line.match(/^#{1,3}\s+(.+)/);
      if(heading)section=put(page,'details','','fold-row');
      put(section,heading?'summary':'p',(heading?heading[1]:line).replace(/\*\*(.+?)\*\*/g,'$1'));
    }
    if(!body&&!current)put(page,'p','还没有自定义背景。可以在下方填写，留空时沿用角色卡。','hint');
    if(!current&&!rows.length)return;
    const details=put(list,'details','','card together-sources');
    put(details,'summary','查看来处与调整');
    details.open=expandedSources;
    details.ontoggle=()=>{if(details.isConnected)expandedSources=details.open;};
    if(current)showEvidence(details,current);
    if(history.length>1){
      const earlier=put(details,'details','');
      put(earlier,'summary','以前写下的几段话');
      for(const row of history.slice(0,-1).reverse()){
        put(earlier,'p',row.note);
        showEvidence(earlier,row);
      }
    }
    if(rows.length)put(details,'p','下面是从对话里留下的相处细节。不同经历能相互印证，或经你确认，才会在合适的时候用到。','hint');
    for(const row of rows){
      const r=byId.get(row.id);
      const x=r.items.find(x=>x.id===row.itemId);
      const card=put(details,'section','','bond-card');
      const heading=put(card,'div','','bond-title');
      put(heading,'strong',row.label);
      put(heading,'span',row.status,'bond-state');
      put(card,'p',row.quote,'bond-quote');
      put(card,'div',x.title||r.title,'hint');
      put(card,'div',row.type+' · 第 '+row.ref+' 轮','hint');
      source(card,r,row.refs);
      const bar=put(card,'div','','archive-actions');
      const set=(setting,adjust)=>change(r,'together',x,{key:row.key,setting,adjust});
      if(!row.neg){
        const select=put(bar,'select','');
        select.setAttribute('aria-label','调整相处方式');
        put(select,'option','调整为…').value='';
        for(const [key,label] of Object.entries(view.bond.labels))if(!['code','ritual'].includes(key))put(select,'option',label).value=key;
        select.onchange=()=>{if(select.value)set('keep',select.value);};
      }
      if(!row.neg&&row.setting!=='keep')button(bar,'确认为默契',()=>set('keep'),'active');
      if(row.setting!=='off')button(bar,'不采用这条',()=>set('off'));
      if(row.setting!=='auto')button(bar,'恢复自动判断',()=>set('auto'));
    }
  }
  function renderProfile(profile){
    const area=$('profileText'),versions=$('profileVersions'),status=$('profileReceipt');
    if(area.dataset.token===profile.token)return;
    area.dataset.token=profile.token;
    versions.replaceChildren();
    profile.entries.forEach(({source,at},i)=>{
      put(versions,'option',(i+1)+' · '+source+(at?' · '+new Date(at).toLocaleString():'')).value=i;
    });
    area.maxLength=profile.max;
    versions.selectedIndex=profile.entries.length-1;
    const update=()=>{status.textContent='背景已用 '+area.value.length+' / '+profile.max+' 字符，剩余 '+(profile.max-area.value.length)+'。日记另存。';};
    versions.onchange=()=>{area.value=profile.entries[versions.selectedIndex].text;update();};
    versions.onchange();area.oninput=update;
    $('profileSave').onclick=async()=>{
      const i=versions.selectedIndex;
      if(!area.value.trim())return;
      if(area.value===profile.text){status.textContent='背景没有变化，无需保存。';return;}
      const from=area.value===profile.entries[i].text?i:null;
      await change(null,'profile',null,{token:profile.token,text:area.value,from});
      status.textContent=view.profile.token!==profile.token?'已保存，下轮生效':'未保存，请重新打开核对';
    };
  }
  let expandedSources=false;
  let readerSize;
  function render(){
    if(!view)return;
    readerSize?.disconnect();
    readerSize=null;
    const records=[...view.records].sort((a,b)=>Number(b.id===focus)-Number(a.id===focus));
    const reviews=records.flatMap(r=>r.items.filter(x=>x.review&&!x.invalid).map(x=>({r,x})));
    if(!reviews.length)reviewOpen=false;
    for(const b of $('archiveTabs').children){
      const active=kind===b.dataset.kind;
      b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));
    }
    const review=$('archiveReview');
    const trigger=$('archiveFilters').querySelector('button');
    const canReview=kind==='event'||kind==='plan';
    $('archiveFilters').hidden=!canReview||!reviews.length;
    trigger.textContent=reviewOpen?'收起待核对内容':'有 '+reviews.length+' 项待核对';
    trigger.setAttribute('aria-expanded',String(reviewOpen));
    review.hidden=!canReview||!reviewOpen;
    review.replaceChildren();
    if(!review.hidden)for(const {r,x} of reviews){
      const card=put(review,'article','','card');
      put(card,'div','来自「'+sourceTitle(r)+'」','hint');
      item(card,r,x);
    }
    $('currentProfile').hidden=kind!=='together';
    $('personalPanel').hidden=kind!=='personal';
    list.hidden=kind==='personal';
    list.replaceChildren();
    const pending=view.bond.growth.pending;
    const togetherTab=$('archiveTabs').querySelector('[data-kind=together]');
    togetherTab.toggleAttribute('data-pending',pending.length>0);
    togetherTab.title=pending.length?'有 '+pending.length+' 段话等你确认':'相处默契';
    togetherTab.setAttribute('aria-label','相处默契'+(pending.length?'，'+togetherTab.title:''));
    for(const tab of $('archiveTabs').querySelectorAll('[data-kind=event],[data-kind=plan]')){
      tab.toggleAttribute('data-pending',reviews.some(({x})=>x.kind===tab.dataset.kind));
    }
    renderProfile(view.profile);
    const warning=$('archiveWarning');
    warning.textContent=view.warning||'';
    for(const key of view.bad)button(warning,'回忆文件损坏，另存原件并恢复副本',()=>change(null,'restore',null,key));
    if(list.hidden)return;
    if(kind==='together')return renderTogether();
    if(kind==='plan')return renderPlans(records);
    for(const r of records)if(r.error||r.busy||r.conflict||r.done<r.total)renderRecord(r);
    const stories=allStories();
    if(pending.length)button(list,'相处默契 · 有新的变化等你确认',()=>filter('together'),'growth-link');
    if(stories.length)relationshipDrawer(stories);
    const extra=records.filter(r=>!r.standalone&&!r.error&&!r.busy&&!r.conflict&&r.done>=r.total&&
      (!pagesOf(r).length||r.notice||r.items.some(x=>x.invalid||(!x.review&&x.kind==='event'&&!x.diary))));
    if(extra.length){
      const records=put(list,'details','','extra-records');
      put(records,'summary','其他收录 · '+extra.length);
      records.open=extra.some(r=>r.id===focus||r.notice||r.items.some(x=>x.invalid));
      for(const r of extra)renderRecord(r,records);
    }
    if(!stories.length&&!view.records.length)put(list,'p','点对话标题旁的「记录当前会话」，写下第一篇日记。','hint');
  }
  async function open(){
    const id=++loading;
    try{
      const next=await api.archiveList();
      if(id!==loading)return;
      view=next;render();$('tab-memory').querySelector('.panel-scroll').scrollTop=0;
    }catch{error();}
  }
  async function beforeDelete(s){
    let state;
    try{state=await api.archiveState(portable(s));}catch{error();return;}
    if(!state.record&&!state.linked)return ()=>{};
    const dialog=document.createElement('dialog');
    dialog.className='card';
    put(dialog,'h3','删除这篇会话？');
    put(dialog,'p','回忆和聊天中记下的约定含有原句副本。个人置顶条目会保留。');
    const bar=put(dialog,'div','','archive-actions');
    button(bar,'取消',()=>dialog.close('cancel'));
    button(bar,'删除会话，保留回忆',()=>dialog.close('missing'));
    button(bar,'一并删除回忆和约定',()=>dialog.close('delete'),'danger');
    document.body.append(dialog);
    const result=new Promise(resolve=>dialog.onclose=()=>resolve(dialog.returnValue));
    dialog.showModal();
    const op=await result;dialog.remove();
    if(!['missing','delete'].includes(op))return;
    return async()=>{
      const latest=await api.archiveState(portable(s));
      if(latest.record)await change(latest.record,op,null,'includePlans');
      if(latest.linked)await change({id:s.id},'linked',null,op);
    };
  }
  function parseShortcut(input){
    if(/^(?:存档|保存当前记录|记录当前会话|记住这次|（存档）|\(存档\))$/.test(input))return '';
    const m=input.match(/^([\s\S]+?)(?:（存档）|\(存档\))$/);
    if(!m||/[?？“”‘’"'「」『』]|引用|口令|存档|保存|不要|先别|别记|不必|无需|不想|能否|(?:吗|么|呢)[。！!\s]*$/.test(m[1]))return null;
    return m[1].trim()||null;
  }
  return {shortcut,parseShortcut,writer:()=>currentWriter,refresh,open,filter,beforeDelete,updateTrace,preferences,sync:s=>api.archiveSync(portable(s)).catch(error)};
};
