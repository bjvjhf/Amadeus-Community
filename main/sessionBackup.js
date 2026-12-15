'use strict';
const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('crypto');
const { app, dialog, session } = require('electron');
const { portable } = require('./sessionData');
const transcript = require('./sessionTranscript');

const file = () => path.join(app.getPath('userData'), 'sessions.last-good.json');
function archive(raw, single = false) {
  const sessions = portable(JSON.parse(raw), single);
  return {
    version: 1,
    sessionCount: sessions.length,
    messageCount: sessions.reduce((n, s) => n + s.messages.length, 0),
    sha256: createHash('sha256').update(JSON.stringify(sessions)).digest('hex'),
    sessions,
  };
}

function read() {
  try {
    const saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const checked = archive(JSON.stringify(saved.sessions));
    if (saved.version !== 1 || saved.sha256 !== checked.sha256 ||
        saved.sessionCount !== checked.sessionCount || saved.messageCount !== checked.messageCount) throw Error();
    return { sessions: checked.sessions };
  } catch (err) {
    return { failed: err.code !== 'ENOENT' };
  }
}

// Exports must never replace an existing file, even if the save dialog allows it.
function writeNew(target, text) {
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, text, 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (fs.readFileSync(target, 'utf8') !== text) throw Error('incomplete');
  } catch (err) {
    try { fs.unlinkSync(target); } catch (_) {}
    throw err;
  }
}

// Keep this mirror outside the localStorage quota. Serialize checkpoints in IPC order.
function checkpoint(raw, seed) {
  const target = file();
  const tmp = target + '.' + randomUUID() + '.tmp';
  try {
    if (seed && fs.existsSync(target)) return !read().failed;
    session.defaultSession.flushStorageData();
    writeNew(tmp, JSON.stringify(archive(raw)));
    fs.renameSync(tmp, target);
    return true;
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    return false;
  }
}

async function saveCopy(win, raw, mode) {
  try {
    if (!['single','all','original'].includes(mode)) return {error:'请选择导出范围'};
    const original = mode === 'original', single = mode === 'single';
    const data = original ? null : archive(raw, single);
    const selected = single && data.sessions[0];
    if (single && !selected.messages.length) return {error:'这篇会话还没有消息'};
    const title = single ? '导出单篇会话（含私人文字）' :
      original ? '另存会话原件（未经整理的私人文字）' : '导出全部会话（含私人文字）';
    const filters = single ? [
      {name:'Markdown 对话记录', extensions:['md']},
      {name:'纯文本对话记录', extensions:['txt']},
      {name:'单篇会话存档', extensions:['json']},
    ] : [{name:title, extensions:[original ? 'txt' : 'json']}];
    let name = original ? 'original' : 'sessions';
    if (single) {
      name = (selected.title || '').replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ')
        .replace(/\s+/g,' ').trim().slice(0,48).toWellFormed() || '会话';
    }
    let defaultPath = 'Amadeus-' + name + '-' + Date.now() + '.' + filters[0].extensions[0];
    {
      const folder = path.join(app.getPath('userData'), 'exports');
      // A portable copy may be read-only. Leave the normal Save As dialog available.
      try {
        if (!fs.existsSync(folder)) fs.mkdirSync(folder);
        if (fs.lstatSync(folder).isDirectory()) defaultPath = path.join(folder, defaultPath);
      } catch { /* keep the filename */ }
    }
    const { canceled, filePath } = await dialog.showSaveDialog(win, { title, defaultPath, filters });
    if (canceled || !filePath) return { canceled:true };
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const allowed = filters.flatMap(f=>f.extensions);
    if (!allowed.includes(ext)) return { error:'请使用 .' + allowed.join('、.') + ' 扩展名' };
    const text = original ? raw : ext === 'json' ? JSON.stringify(data, null, 2) : transcript(selected, ext === 'md');
    writeNew(filePath, text);
    return { ok:true, ext };
  } catch (err) {
    return { error:err.code === 'EEXIST' ? '文件已存在，请换一个新文件名' : '导出失败，请检查可用空间或选择其他位置' };
  }
}
module.exports = { read, checkpoint, saveCopy };
