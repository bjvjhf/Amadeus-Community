'use strict';
// Fish Audio 对话语音合成与播放确认。
const { net } = require('electron');
const { load: loadSettings, checkFishModel } = require('./config');
const delivery = require('./delivery');

let queue = [];
let speaking = false;
let holdFlag = false;
let heldMeta = null;
let batchPending = false;
let pendingBatchMeta = null;
let send = null;
let seq = 0;
let playedResolve = null;
let epoch = 0;
let epochAbort = new AbortController();

function playbackError(err) {
  const message=String(err?.message||'');
  return /^(Fish HTTP \d{3}$|Fish Audio (模型|API)|请先填写|语音服务返回)/.test(message)
    ? message : '语音服务不可用，请核对服务和网络设置';
}
function bind(fn) { send = fn; }

// Fish Audio S3 Pro / S2 / Drama 3 原生 [方括号] 自然语言情感控制映射（自然人味 · 声线平衡版）
// 原则：
// 1. 去掉压死语速和能量的 quiet / flat / restrained，也避开拔高变声的 cheerful / shouting / protesting；
// 2. 严禁写入 breathy / sighing / nervous 等气声词，防止句首重喘噪音；
// 3. 每种情绪保留中度自然口语修饰，让情绪层次连贯鲜活的同时稳守原参考声纹。
const FISH_EMOTION_TAG = {
  shy: '[slightly shy, defensive]',
  tsundere: '[slightly shy, defensive]',
  blush: '[embarrassed, warm]',
  flustered: '[flustered, embarrassed]',
  soft_blush: '[warm, affectionate]',
  smile: '[warm smile]',
  nod: '[warm, natural]',
  happy: '[genuinely happy, warm]',
  joy: '[genuinely happy, warm]',
  wink: '[playfully teasing]',
  smug: '[confident, teasing]',
  angry: '[firm, controlled]',
  unhappy: '[slightly annoyed, conversational]',
  sad: '[gentle, slightly sad]',
  surprise: '[surprised, natural]',
  puzzled: '[curious]',
  thinking: '[thoughtful]',
  serious: '[earnest, clear]',
  serious_speaking: '[earnest, clear]',
  closed: '[calm, warm]',
};

function sanitizeForSpeech(text) {
  return String(text || '')
    // 兜底剔除任何残余的 [EMO ...] 或截断的 O xxx] 标签，绝不送进 TTS
    .replace(/(?:\[\s*EMO\s*[:=]?\s*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+)[a-zA-Z_-]+\s*\]/gi, ' ')
    // Keep literal brackets out of the control channel. Only the tags added below are instructions.
    .replace(/\[/g, '［').replace(/\]/g, '］')
    // 去掉句首连续省略号/破折号（Fish Audio 遇到句首「……っ、」或「……」容易生成长喘气空拍）
    .replace(/^[\s…・—―.。、]+/, '')
    // 把超长省略号压成自然短停顿，避免 TTS 拖出诡异换气停顿
    .replace(/[…]{2,}/g, '、')
    .replace(/…/g, '、')
    .replace(/、{2,}/g, '、')
    .replace(/^、+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function supportsBracketTags(model) {
  return /^(?:s[23]|drama-?3)/i.test(String(model || '').trim());
}

function isS3Model(model) {
  return /^s3/i.test(String(model || '').trim());
}

function decorateTextForFish(text, emotion, model) {
  const clean = sanitizeForSpeech(text);
  if (!clean || /^[\s。、！？…・—―,.!?「」『』（）()]+$/.test(clean)) return '';
  // 仅对 Fish S3 / S2 / Drama 3 系列启用 [方括号] 自然语言情感标签（避免老 S1 模型误读）
  if (!supportsBracketTags(model)) return clean;
  const key = String(emotion || 'neutral').toLowerCase();
  const tag = Object.hasOwn(FISH_EMOTION_TAG, key) && FISH_EMOTION_TAG[key];
  if (!tag) return clean;
  return `${tag} ${clean}`;
}

function finishPlayed(decodeFailures = 0) {
  if (!playedResolve) return;
  const p = playedResolve; playedResolve = null;
  clearTimeout(p.timer);
  p.resolve({ hadAudio: p.started, decodeFailures });
}

function renderSpeech(item, model) {
  const { text, emotion, parts } = item;
  // Models without the auditioned S3 controls retain their existing request shape and tags.
  if (!isS3Model(model) || !parts?.some(p => p.tone)) return decorateTextForFish(text, emotion, model);
  return parts.map(part => {
    const cue = delivery.direction(emotion, part.tone);
    if (!cue) return decorateTextForFish(part.text, emotion, model);
    const spoken = decorateTextForFish(part.text, 'neutral', model);
    return spoken ? cue + ' ' + spoken : '';
  }).filter(Boolean).join(' ');
}

function notifyPlayed(payload) {
  if (!payload || !playedResolve || payload.epoch !== epoch || payload.batchId !== playedResolve.batchId) return;
  if (payload.phase === 'start') {
    playedResolve.started = true;
    send && send('tts:start', { text: payload.text, emotion: payload.emotion, epoch, batchId: payload.batchId });
  } else if (payload.phase === 'end') {
    const failed = payload.decodeFailed ? playedResolve.count : payload.decodeFailures;
    finishPlayed(Number.isInteger(failed) && failed > 0 ? Math.min(failed, playedResolve.count) : 0);
  }
}

function waitForPlayed(timeoutMs, batchId, count = 1) {
  return new Promise((resolve) => {
    const p = playedResolve = { resolve, batchId, count, started: false, timer: null };
    p.timer = setTimeout(() => { if (playedResolve === p) finishPlayed(); }, timeoutMs || 25000);
  });
}

function fishConf() {
  const s = loadSettings().fish || {};
  return {
    url: s.url || 'https://api.fish.audio/v1/tts',
    key: s.api_key || '',
    model: s.model || 's3-pro-free',
    reference_id: s.reference_id?.trim() || '',
  };
}

function audioHeader(buf) {
  return buf.length > 12 && (['ID3', 'RIF', 'Ogg', 'fLa'].includes(buf.toString('ascii', 0, 3)) ||
    (buf[0] === 255 && (buf[1] & 224) === 224));
}

async function synthesize(item, signal) {
  const c = fishConf();
  if (signal && signal.aborted) return '';
  const payloadText = renderSpeech(item, c.model);
  if (!payloadText) return '';
  const reqBody = {
    text: payloadText,
    reference_id: c.reference_id,
    format: 'mp3',
    // 按日语规则规范化数字、日期、单位等。
    language: 'ja',
  };
  // S3 Pro 服务端自动托管采样参数，使用 prosody.speed 微提 6% 保持利落自然语速；仅对 S2 等旧模型保留 temperature / top_p
  if (isS3Model(c.model)) {
    reqBody.prosody = { speed: 1.06 };
  } else {
    reqBody.temperature = 0.78;
    reqBody.top_p = 0.8;
  }
  if (!c.key) throw new Error('Fish Audio API Key 未配置（请前往「管线设置」填写）');
  if (!c.reference_id) throw Error('请先填写有权使用的声线 ID');
  checkFishModel(c.url, c.model);
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    if (signal && signal.aborted) return '';
    try {
      const reqSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000);
      const res = await net.fetch(c.url, {
        redirect: 'error',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.key}`, Model: c.model },
        body: JSON.stringify(reqBody),
        signal: reqSignal,
      });
      if (!res.ok) {
        const err = new Error(`Fish HTTP ${res.status}`);
        err.deterministic = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw err;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (signal && signal.aborted) return '';
      if (!audioHeader(buf)) {
        const e = Error('语音服务返回空音频或不支持的格式');
        e.deterministic = true;
        throw e;
      }
      return buf.toString('base64');
    } catch (err) {
      if (signal && signal.aborted) return '';
      lastErr = err;
      if (err && err.deterministic) throw err;
      if (i + 1 < 3) {
        await new Promise((r) => setTimeout(r, 900 * (i + 1)));
      }
    }
  }
  if (signal && signal.aborted) return '';
  throw lastErr || new Error('语音合成失败');
}

async function synthesizeAll(batch, my, signal, onFirst) {
  const out = new Array(batch.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < batch.length && my === epoch && !(signal && signal.aborted)) {
      const i = next++;
      try {
        const b64 = await synthesize(batch[i], signal);
        if (b64) {
          const { id, text, emotion } = batch[i];
          const item = { id, text, emotion, b64, segment: i };
          if (i === 0 && onFirst && !out[1]) onFirst(item);
          else out[i] = item;
        }
      } catch (err) {
        if (my === epoch && !(signal && signal.aborted)) {
          send && send('tts:error', { id: batch[i].id, message: playbackError(err) });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, batch.length) }, worker));
  return my === epoch ? out.filter(Boolean) : null;
}

function batchTimeoutMs(items) {
  let bytes = 0, chars = 0;
  for (const it of items || []) {
    bytes += ((it && it.b64) || '').length * 0.75;
    chars += ((it && it.text) || '').length;
  }
  const sec = Math.max(chars * 0.3, bytes / 8000);
  return Math.round(20000 + sec * 1500);
}

function enqueue(text, emotion, parts) {
  const t = (text || '').trim();
  if (!t) return;
  queue.push({ text: t, emotion: emotion || 'neutral', parts, id: ++seq });
  if (!holdFlag) pump();
}

function hold(meta = null) {
  holdFlag = true;
  heldMeta = meta && typeof meta === 'object' ? { ...meta } : null;
}

async function runBatch(meta = null) {
  speaking = true;
  const my = epoch;
  const sig = epochAbort.signal;
  const batch = queue.splice(0);
  let firstPlayback;
  let batchId;
  const play = (items, more) => {
    batchId = items[0].id;
    const played = waitForPlayed(batchTimeoutMs(items), batchId, items.length);
    send?.('tts:batch', { epoch: my, batchId, items, more, replyId: meta?.replyId });
    return played;
  };
  const early = meta?.replyId && batch.length > 1 ? item => {
    if (my === epoch) firstPlayback = play([item], true);
  } : null;
  const ready = await synthesizeAll(batch, my, sig, early);
  const receipts = [];
  if (firstPlayback) receipts.push(await firstPlayback);
  if (my !== epoch) return;
  if (ready.length) receipts.push(await play(ready, false));
  if (my !== epoch) return;
  speaking = false;
  const stoppedPayload = { epoch: my, batchId, replyId: meta?.replyId,
    hadAudio: receipts.some(r => r.hadAudio),
    decodeFailures: receipts.reduce((n, r) => n + r.decodeFailures, 0) };
  send && send('tts:stopped', stoppedPayload);
  pump();
}

async function release() {
  if (!holdFlag) return;
  holdFlag = false;
  const meta = heldMeta;
  heldMeta = null;
  if (speaking) { batchPending = true; pendingBatchMeta = meta; return; }
  runBatch(meta);
}

async function pump() {
  if (speaking || holdFlag) return;
  if (batchPending) {
    batchPending = false;
    const meta = pendingBatchMeta;
    pendingBatchMeta = null;
    runBatch(meta);
    return;
  }
  const item = queue.shift();
  if (!item) return;
  speaking = true;
  const my = epoch;
  const sig = epochAbort.signal;
  let ready = null;
  try {
    const b64 = await synthesize(item, sig);
    if (b64) ready = { id: item.id, text: item.text, emotion: item.emotion, b64 };
  } catch (err) {
    if (my === epoch && !sig.aborted) send && send('tts:error', { id: item.id, message: playbackError(err) });
  }
  if (my !== epoch) return;
  let receipt = { hadAudio: false, decodeFailures: 0 };
  if (ready) {
    const played = waitForPlayed(batchTimeoutMs([ready]), ready.id);
    send && send('tts:batch', { epoch: my, batchId: ready.id, items: [ready] });
    receipt = await played;
  }
  if (my !== epoch) return;
  speaking = false;
  send && send('tts:stopped', { epoch: my, batchId: ready && ready.id, ...receipt });
  pump();
}

function clear() {
  queue = [];
  epoch++;
  try { epochAbort.abort(); } catch (_) {}
  epochAbort = new AbortController();
  speaking = false;
  holdFlag = false;
  heldMeta = null;
  batchPending = false;
  pendingBatchMeta = null;
  finishPlayed();
  send && send('tts:stopped', { epoch, cleared: true });
}

function status() { return { busy: speaking, pending: queue.length, epoch }; }

module.exports = { bind, enqueue, hold, release, clear, notifyPlayed, status, decorateTextForFish, supportsBracketTags };
