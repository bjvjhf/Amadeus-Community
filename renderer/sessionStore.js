'use strict';
// localStorage v1 is still authoritative. The separate checkpoint is for explicit recovery only.
window.SessionStore = function createSessionStore(current, onUnlock) {
  const key = 'amadeus_community_sessions_v1';
  const $ = id => document.getElementById(id);
  const api = window.amadeus2;
  let original, recovery, locked = true, dirty = false, damaged = false;
  let checkpointId = 0, revision = 0;
  function lock(value) {
    locked = value;
    for (const id of ['sendBtn','newSessionBtn','micBtn','retryTurn','searchRetry','recallTurn','rememberSession']) {
      $(id).disabled = value;
    }
    document.querySelectorAll('.session-del, .session-rename').forEach(el=>{ el.disabled = value; });
  }
  function warn(message) {
    $('historyWarning').textContent = message;
    $('historyAlert').hidden = !message;
    $('exportResult').textContent = '';
  }
  function checkpoint(raw, seed = false) {
    const id = ++checkpointId;
    api.backupSessions(raw, seed).catch(()=>false).then(ok=>{
      if (id !== checkpointId || locked) return;
      if (!ok) {
        warn('会话已写入本地，恢复副本未更新。请导出全部会话并检查磁盘空间。');
        $('retryHistory').textContent = '重试备份';
        $('retryHistory').hidden = false;
      }
    });
  }
  async function load() {
    lock(true);
    let valid;
    try {
      original = localStorage.getItem(key);
      if (original !== null) valid = window.SessionData.validate(JSON.parse(original));
    } catch (_) { damaged = true; }
    if (!damaged && valid) {
      lock(false);
      // Never rewrite the primary on boot. Exclude orphaned derived notes from use and export.
      const sessions = window.SessionData.pruneRecaps(valid);
      if (sessions.length) checkpoint(JSON.stringify(sessions), true);
      return sessions;
    }
    const copy = await api.readSessionBackup().catch(()=>({failed:true}));
    if (!damaged && !copy.sessions && !copy.failed) {
      lock(false);
      return [];
    }
    damaged = true;
    recovery = copy.sessions && window.SessionData.pruneRecaps(copy.sessions);
    const unreadable = original === undefined;
    const cause = unreadable ? '无法读取会话存档' : original === null ? '未找到主存档' : '会话存档损坏，原件已保留';
    warn(cause + (recovery ? '。正在只读显示最近的可读副本。' : '。已暂停写入，没有可用的恢复副本。') +
      (unreadable || copy.failed ? '请重启后重试。' : ''));
    $('exportHistory').hidden = $('exportSessions').disabled = !recovery;
    $('exportOriginal').hidden = typeof original !== 'string';
    $('restoreHistory').hidden = unreadable || (!recovery && copy.failed);
    $('restoreHistory').textContent = recovery ? '恢复副本' : '另存后重建';
    return recovery || [];
  }

  // Replacements and destructive edits pass a proposed array. Only publish it after the write.
  function save(proposed, retry = false) {
    if (!proposed) {
      revision++;
      if (locked && !dirty) {
        $('historyWarning').textContent += '另有未保存的更新，请先导出全部会话。';
        $('retryHistory').textContent = '重试保存';
      }
      dirty = true;
    }
    if (locked && !retry) return false;
    let raw;
    try {
      if (localStorage.getItem(key) !== original) {
        warn('存档已在别处更改，写入已暂停。请导出当前会话后重新打开程序。');
        lock(true);
        $('retryHistory').hidden = true;
        return false;
      }
      raw = JSON.stringify(window.SessionData.validate(proposed || current()));
      localStorage.setItem(key, raw);
    } catch (err) {
      lock(true);
      const reason = err.name === 'QuotaExceededError' ? '会话存储空间不足' : '会话保存失败';
      warn(reason + (dirty ? '，有内容尚未保存。请先导出全部会话，关闭会丢失未保存内容。' : '，本次变更未提交。原记录保留，请检查存储空间。'));
      $('retryHistory').textContent = dirty ? '重试保存' : '恢复编辑';
      $('retryHistory').hidden = damaged;
      return false;
    }
    // setItem is the atomic v1 commit. A later UI or checkpoint failure cannot roll it back.
    original = raw;
    const restored = damaged;
    if (proposed) revision++;
    dirty = damaged = false;
    $('retryHistory').hidden = $('exportOriginal').hidden = $('restoreHistory').hidden = true;
    $('exportHistory').hidden = $('exportSessions').disabled = false;
    warn('');
    if (locked) {
      lock(false);
      onUnlock(restored);
    }
    checkpoint(raw);
    return true;
  }

  function reportExport(note) {
    if (locked || !$('historyAlert').hidden) $('exportResult').textContent = note;
    else $('contextHint').textContent = note;
  }

  async function exportOne(session) {
    if (!session?.messages.length) return;
    // Snapshot only the chosen record. A retry preview or another session's recap must stay out.
    const snapshot = s => JSON.stringify(window.SessionData.portable([s], true));
    const text = snapshot(session);
    const result = await api.exportSession(text).catch(()=>({error:'导出失败，请更换保存位置'}));
    if (!result.ok) return reportExport(result.error || '已取消导出');
    const latest = current().find(s=>s.id === session.id);
    reportExport(latest && snapshot(latest) === text ? '已导出单篇会话（.' + result.ext + '）' :
      '已导出保存前的内容。该会话有变化，如需最新内容请重新导出。');
  }

  async function exportCopy(raw) {
    const atStart = revision;
    const isOriginal = typeof raw === 'string';
    const text = isOriginal ? raw : JSON.stringify(damaged ? recovery : current());
    const result = await api.exportSessions(text, isOriginal).catch(()=>({error:'导出失败，请更换保存位置'}));
    const note = !result.ok ? result.error || '已取消导出' : isOriginal ? '已另存原件' :
      atStart === revision ? '已导出全部会话' : '已导出。保存期间有新内容，请再次导出以包含更新。';
    reportExport(note);
    return result.ok;
  }
  $('exportSessions').onclick = $('exportHistory').onclick = () => exportCopy();
  $('exportOriginal').onclick = () => exportCopy(original);
  $('restoreHistory').onclick = async () => {
    const message = recovery ? '用当前显示的副本恢复会话？' : '没有可用的副本。确定重建空会话？';
    if (!window.confirm(message + (original !== null ? '必须先将原件另存为新文件。' : ''))) return;
    $('restoreHistory').disabled = true;
    try {
      if (original !== null && !await exportCopy(original)) return;
      save(current(), true);
    } finally { $('restoreHistory').disabled = false; }
  };
  $('retryHistory').onclick = () => save(dirty ? null : current(), true);
  window.addEventListener('beforeunload', event => {
    if (dirty) { event.preventDefault(); event.returnValue = false; }
  });
  return { load, save, exportOne, get locked() { return locked; }, get damaged() { return damaged; } };
};
