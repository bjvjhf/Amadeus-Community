'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function on(channel, handler) {
  const fn = (_ev, payload) => handler(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
}

contextBridge.exposeInMainWorld('amadeus2', {
  getLicense: () => ipcRenderer.invoke('about:license'),
  getPaths: () => ipcRenderer.invoke('app:paths'),
  getCharacter: () => ipcRenderer.invoke('character:get'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),

  readSessionBackup: () => ipcRenderer.invoke('history:read'),
  backupSessions: (raw, seed) => ipcRenderer.invoke('history:backup', raw, seed),
  exportSessions: (raw, original) => ipcRenderer.invoke('history:export', raw, original ? 'original' : 'all'),
  exportSession: raw => ipcRenderer.invoke('history:export', raw, 'single'),

  // 聊天与会话梗概
  chatSend: (payload) => ipcRenderer.invoke('chat:send', payload),
  rememberTurn: payload=>ipcRenderer.invoke('chat:remember',payload),
  discardTurn: payload => ipcRenderer.invoke('chat:discard', payload),
  commitRetry: payload => ipcRenderer.invoke('chat:commit-retry', payload),
  chatAbort: () => ipcRenderer.invoke('chat:abort'),
  recapSession: (messages, link) => ipcRenderer.invoke('chat:recap', messages, link),

  // 长期记忆管理
  archiveState: s=>ipcRenderer.invoke('archive:state',s),
  archiveList: ()=>ipcRenderer.invoke('archive:list'),
  archiveTrace: ()=>ipcRenderer.invoke('archive:trace'),
  archiveSource: id=>ipcRenderer.invoke('archive:source',id),
  archiveCollect: (s,online,retry,firstLook)=>ipcRenderer.invoke('archive:collect',s,online,retry,firstLook),
  archiveRevise: args=>ipcRenderer.invoke('archive:revise',args),
  archiveChange: args=>ipcRenderer.invoke('archive:change',args),
  archiveSync: s=>ipcRenderer.invoke('archive:sync',s),
  memoryList: () => ipcRenderer.invoke('memory:list'),
  memoryEdit: data=>ipcRenderer.invoke('memory:edit',data),
  memoryPause: data=>ipcRenderer.invoke('memory:pause',data),
  memoryRestore: ()=>ipcRenderer.invoke('memory:restore'),
  memoryAdd: (payload) => ipcRenderer.invoke('memory:add', payload),
  memoryRemove: (text) => ipcRenderer.invoke('memory:remove', text),
  memoryClear: () => ipcRenderer.invoke('memory:clear'),
  undoPin: replyId => ipcRenderer.invoke('memory:undo-pin', replyId),

  // 对话语音与转写
  ttsStop: () => ipcRenderer.invoke('tts:stop'),
  ttsPlayed: (payload) => ipcRenderer.invoke('tts:played', payload),
  forgetSession: id => ipcRenderer.invoke('session:forget', id),
  asrAbort: () => ipcRenderer.invoke('asr:abort'),
  onChatProgress: cb => on('chat:progress', cb),
  asrTranscribe: (wavArrayBuffer) => ipcRenderer.invoke('asr:transcribe', wavArrayBuffer),

  // 监听事件
  onChatDelta: (cb) => on('chat:delta', cb),
  onChatDone: (cb) => on('chat:done', cb),
  onChatTranslation: (cb) => on('chat:translation', cb),
  onChatError: (cb) => on('chat:error', cb),
  onMemoryUpdated: (cb) => on('memory:updated', cb),
  onTtsBatch: (cb) => on('tts:batch', cb),
  onTtsStart: (cb) => on('tts:start', cb),
  onTtsStopped: (cb) => on('tts:stopped', cb),
  onTtsError: (cb) => on('tts:error', cb),
});
