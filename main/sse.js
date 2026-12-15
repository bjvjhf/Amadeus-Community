'use strict';
// 双端共用的 OpenAI 兼容 SSE 读取器：终止标记是完成边界，网络 EOF 本身不是成功证明。
(function (root) {
  async function read(body, onDelta, opts = {}) {
    if (!body) throw new Error('LLM response body missing');
    const allowLength = Boolean(opts && opts.allowLength);
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = '', data = [], full = '', done = false, finished = false;
    const dispatch = () => {
      if (!data.length) return;
      const payload = data.join('\n').trim(); data = [];
      if (!payload) return;
      if (payload === '[DONE]') { done = true; return; }
      const event = JSON.parse(payload);
      if (event.usage) opts.onUsage?.(event.usage);
      if (event.error) throw new Error('LLM stream error');
      const choice = event.choices && event.choices[0];
      if (!choice) return;
      const delta = choice.delta && choice.delta.content;
      if (typeof delta === 'string' && delta) { full += delta; if (onDelta) onDelta(delta); }
      if (choice.finish_reason === 'content_filter') {
        const err = new Error('LLM response incomplete: content_filter');
        err.deterministic = true;
        throw err;
      }
      if (choice.finish_reason === 'length') {
        if (allowLength && full.trim()) {
          finished = true;
          return;
        }
        const err = new Error('LLM response incomplete: length');
        if (full.trim()) err.deterministic = true;
        throw err;
      }
      if (choice.finish_reason && choice.finish_reason !== 'stop') {
        throw new Error('LLM response interrupted');
      }
      // This client consumes a single choice. Some relays keep the connection
      // open for usage metadata after the final content has already arrived.
      if (choice.finish_reason === 'stop') { finished = true; done = true; }
    };
    const line = (text) => {
      text = text.replace(/\r$/, '');
      if (!text) dispatch();
      else if (text.startsWith('data:')) data.push(text.slice(5).replace(/^ /, ''));
    };
    try {
      while (!done) {
        const chunk = await reader.read();
        buf += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
        let end;
        while (!done && (end = buf.indexOf('\n')) >= 0) { const text = buf.slice(0, end); buf = buf.slice(end + 1); line(text); }
        if (chunk.done) { if (!done) { if (buf) line(buf); dispatch(); } break; }
      }
      if (!done && !finished) throw new Error('LLM stream ended before completion');
      return full;
    } finally {
      try { await reader.cancel(); } catch (_) {}
      reader.releaseLock();
    }
  }
  const api = { read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AmadeusSse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
