'use strict';
// v1 stays an array. Accept older records with no turnId, dates or translation.
(function (root) {
  // Keep the original key order for checksums of existing v1 backups.
  const sessionFields = ['id','title','createdAt','updatedAt','recap','recapSource','recapAt','editRevision','recapRevision','customTitle'];
  const ownFields = sessionFields.filter(key => !key.startsWith('recap'));
  const messageFields = ['role','turnId','input','content','raw','zh','asideJa','asideZh','notice','external','imageAttached'];
  function validFields(record, fields) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
    return fields.every(key => {
      if (!Object.hasOwn(record, key)) return true;
      const value = record[key];
      if (key === 'editRevision' || key === 'recapRevision') return Number.isSafeInteger(value) && value >= 0;
      if (key.endsWith('At')) return Number.isFinite(value);
      if (key === 'imageAttached' || key === 'external' || key === 'customTitle') return typeof value === 'boolean';
      if (key === 'recapSource' && value === null) return true;
      return typeof value === 'string';
    });
  }
  function validate(sessions) {
    const ids = new Set();
    if (!Array.isArray(sessions)) throw Error('无效的会话列表');
    for (const s of sessions) {
      if (!validFields(s, sessionFields) || !s.id?.trim() || ids.has(s.id) || !Array.isArray(s.messages)) {
        throw Error('无效的会话');
      }
      ids.add(s.id);
      for (const m of s.messages) {
        if (!validFields(m, messageFields) || !['user','assistant'].includes(m.role) || typeof m.content !== 'string') {
          throw Error('无效的消息');
        }
      }
    }
    return sessions;
  }
  // Never include settings, other storage keys, unknown properties or image payloads.
  const pick = (obj, keys) => Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
  function portable(sessions, single = false) {
    // A recap belongs to the previous chat, even when stored on the selected one.
    if (single && sessions?.length !== 1) throw Error('请选择一篇会话');
    return validate(sessions).map(s=>({
      ...pick(s, single ? ownFields : sessionFields), messages:s.messages.map(m=>pick(m, messageFields))
    }));
  }
  // Old v1 records predate revision tracking. Their linked snapshots start at revision zero.
  const revision = session => session.editRevision ?? 0;
  function pruneRecaps(sessions) {
    const sources = new Map(sessions.map(s => [s.id, s]));
    return sessions.map(s => {
      if (!s.recap && !s.recapSource) return s;
      const source = sources.get(s.recapSource);
      if (source && source !== s && revision(source) === (s.recapRevision ?? 0)) return s;
      const clean = { ...s, recap:'', recapSource:null };
      delete clean.recapAt;
      delete clean.recapRevision;
      return clean;
    });
  }
  const api = { validate, portable, revision, pruneRecaps };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SessionData = api;
})(globalThis);
