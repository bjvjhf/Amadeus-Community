'use strict';

// Only validated scene choices and local wardrobe actions can reach the selectors.
window.StageFollow = function createStageFollow({state, preload, setScene, setOutfit, save}) {
  const el = id => document.getElementById(id);
  const controls = {scene:el('followScene'),outfit:el('followOutfit')};
  const box = el('followNotice'), action = el('followAction');
  const previous = {scene:null, outfit:null};
  const changedAt = {scene:-Infinity, outfit:-Infinity};
  let version = 0, pending = null, restoring = null, lastChange = null;
  let awaitingScene = null, arrivedFrom = null, contextSession = null;

  // This is the only copy of the latest result. Never display input, raw
  // model output or an unvalidated target, and never store it with history.
  function trace(result = '') {
    const node = el('sceneTrace');
    node.hidden = !result || controls.scene.value === 'off';
    node.textContent = node.hidden ? '' : '切景 · '+result;
  }

  function invalidate() {
    if (awaitingScene || pending?.kind === 'scene') trace('本轮已取消，忽略迟到结果');
    version++;
    pending?.cancel();
    pending = null;
    awaitingScene = null;
    contextSession = null;
    lastChange = null;
    box.hidden = true;
    action.onclick = null;
  }

  function show(text, label, handler) {
    if (state.theatreMode) return;
    el('followText').textContent = text;
    action.hidden = !label;
    action.textContent = label || '';
    action.onclick = handler || null;
    box.hidden = false;
  }

  function restore(kind, id = previous[kind]) {
    if (kind === 'scene') arrivedFrom = null;
    if (!id || state[kind] === id) return;
    if (kind === 'scene') setScene(id);
    else {
      let timeout;
      const task = Promise.race([setOutfit(id), new Promise(resolve => {
        timeout = setTimeout(() => {
          if (restoring === task) window.StageL2D.cancelOutfitLoad();
          resolve(false);
        },4000);
      })]);
      restoring = task;
      task.then(ok => {
        clearTimeout(timeout);
        if (task !== restoring) return;
        restoring = null;
        if (!ok) show('原衣装未能恢复，可在衣橱中重新选择');
      });
    }
  }

  function recallChange() {
    const change = lastChange;
    lastChange = null;
    return () => { if (change) restore(change.kind, change.before); };
  }
  function rollback() {
    const restoreChange = recallChange();
    invalidate();
    restoreChange();
  }

  function leave() {
    invalidate();
    trace();
    restore('scene');
    restore('outfit');
    previous.scene = previous.outfit = null;
    changedAt.scene = changedAt.outfit = -Infinity;
  }
  function manual(kind) {
    invalidate();
    if (kind === 'outfit') restoring = null;
    if (kind) {
      if (kind === 'scene') previous.scene = arrivedFrom = null;
      changedAt[kind] = performance.now();
    }
  }

  let manualSwap = null;
  async function selectOutfit(id) {
    manual('outfit');
    const task = manualSwap = setOutfit(id, true);
    const ok = await task;
    if (manualSwap === task) {
      manualSwap = null;
      if (ok) previous.outfit = null;
    }
  }

  function configure(ui) {
    for (const [kind, control] of Object.entries(controls)) {
      const value = ui['follow_' + kind];
      control.value = ['ask','auto'].includes(value) ? value : 'off';
      control.onchange = () => {
        invalidate();
        if (kind === 'scene' && control.value === 'off') trace();
        if (control.value === 'off') {
          restore(kind);
          previous[kind] = null;
        }
        save({['follow_' + kind]:control.value});
      };
    }
  }
  el('followDismiss').onclick = invalidate;

  async function apply(kind, id, name, undo, live, automatic = false) {
    if (!live() || pending) return;
    const before = state[kind];
    box.hidden = true;
    const url = kind === 'scene' ? sceneImage(state.paths.scenes[id],state.lighting) : null;
    let timeout, expired = false;
    const canceled = new Promise(resolve => {
      pending = {kind,cancel() {
        if (kind === 'outfit') window.StageL2D.cancelOutfitLoad();
        resolve(false);
      }};
      timeout = setTimeout(() => { expired = true; job.cancel(); }, 4000);
    });
    const job = pending;
    let ok;
    try {
      ok = await Promise.race([canceled, kind === 'scene' ? Boolean(url) && preload(url) : setOutfit(id)]);
    } catch {
      ok = false;
    } finally {
      clearTimeout(timeout);
      if (pending === job) pending = null;
    }
    if (!live()) return;
    if (!ok || expired) {
      if (kind === 'scene') trace(expired ? '场景加载超时，保留原地' : '场景加载失败，保留原地');
      show(kind === 'scene' ? '场景加载失败，保留原地' : '换装未完成，保留原衣装');
      return;
    }
    if (kind === 'scene') {
      setScene(id);
      arrivedFrom = automatic ? before : null;
      trace(undo ? '已撤销切换' : (automatic ? '已自动切到' : '已确认切到')+name);
    }
    previous[kind] ??= before;
    changedAt[kind] = performance.now();
    if (undo) return invalidate();
    lastChange = {kind,before};
    show((kind === 'scene' ? '已到' : '已换上') + name, '撤销',
      () => apply(kind, before, '', true, live));
  }

  async function beforeSend(text, replyId, canRefer) {
    trace(text ? '等待主模型判断' : '本轮不参与切景');
    const token = version, session = state.currentSessionId;
    const live = () => token === version && state.currentSessionId === session && !state.theatreMode;
    if (restoring) await restoring;
    if (manualSwap && controls.outfit.value !== 'off') await waitForManual();
    if (!live() || !text || !state.paths || !state.character) return;
    const intent = window.stageIntent(text,{
      origin:'user',followOutfit:controls.outfit.value,
      outfit:state.outfit,models:state.paths.models,
      outfits:state.character?.live2d?.outfits,
    });
    // Preserve the single-action limit and existing local clothing behavior.
    if (intent) {
      trace('本轮处理换装，跳过切景');
      await propose(intent,live);
      if (manualSwap && controls.outfit.value !== 'off') await waitForManual();
      return;
    }
    if (!['ask','auto'].includes(controls.scene.value)) return;
    awaitingScene = {replyId,text,live,scene:state.scene};
    return canRefer ? 'continuation' : 'current';
  }

  function afterReply(replyId, tag, normalized) {
    const job = awaitingScene;
    if (!job || job.replyId !== replyId) return;
    awaitingScene = null;
    if (!job.live() || job.scene !== state.scene || controls.scene.value === 'off') return;
    contextSession = typeof tag === 'string' ? state.currentSessionId : null;
    const intent = window.stageIntent.resolve(tag,job.text,{
      origin:'user',followScene:controls.scene.value,scene:state.scene,scenes:state.paths.scenes,
    });
    if (!intent) {
      if (tag === undefined) trace('本轮未请求地点判断');
      else if (tag === '') trace('主模型未返回切景标记');
      else if (tag === null) trace('标记格式或目标无效，已忽略');
      else if (tag === 'stay') trace('主模型选择留在原地');
      else if (tag.endsWith(' '+state.scene)) trace('目标就是当前地点');
      else trace('未通过本地校验，已忽略');
      return;
    }
    // A joint journey may continue to a third location. Keep protection
    // after manual changes, undo and immediate returns to the previous room.
    const onward = arrivedFrom && intent.id !== arrivedFrom;
    void propose(intent,job.live,onward,normalized);
  }

  async function propose(intent,live,onward = false,normalized = false) {
    const {kind,id,ask} = intent;
    const name = kind === 'scene' ? state.paths.scenes[id].label.split(' · ')[0]
      : state.character.live2d.outfits[id].short;
    if (ask || controls[kind].value !== 'auto' || (!onward && performance.now() - changedAt[kind] < 45000)) {
      if (kind === 'scene') {
        const reason = normalized ? '标记格式有偏差' : controls.scene.value === 'ask' ? '仅建议模式'
          : ask ? '需要确认' : '45 秒保护期';
        trace(reason+'，已询问是否切到'+name);
      }
      show((kind === 'scene' ? '切到' : '换上') + name + '？', '确认', () => apply(kind,id,name,false,live));
    } else {
      if (kind === 'scene') trace('正在加载'+name);
      await apply(kind,id,name,false,live,true);
    }
  }

  async function waitForManual() {
    let timer;
    await Promise.race([manualSwap, new Promise(resolve => { timer = setTimeout(resolve, 4000); })]);
    clearTimeout(timer);
  }

  function sceneImage(room, light) {
    return room.urls[light] || room.urls[room.fallbacks[light]] || room.urls[room.defaultLighting] ||
      Object.values(room.urls)[0];
  }
  return {configure, beforeSend, afterReply, invalidate, rollback, recallChange, leave, manual, selectOutfit,
    get canRefer() { return contextSession !== null && contextSession === state.currentSessionId; },
    get outfitContext() { return controls.outfit.value !== 'off' ? state.outfit : undefined; }};
};
