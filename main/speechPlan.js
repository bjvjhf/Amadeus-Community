'use strict';
// Pure functions shared by the main process, offline examples and regression tests.
const delivery = require('./delivery');

// 兼容标准 [EMO xxx] 与流式/代理偶发截断的 O xxx] / EMO xxx] 变体，绝不漏标签、绝不念入语音
const EMO_RE = /(?:\[\s*EMO\s*[:=]?\s*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+)([a-zA-Z_-]+)\s*\]/gi;

function normalizeEmoTags(text) {
  return String(text || '').replace(EMO_RE, (_m, tag) => `[EMO ${String(tag || '').trim().toLowerCase()}]`);
}

function stripEmo(text) {
  return String(text || '')
    .replace(EMO_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function splitSentences(text) {
  const cleanText = String(text || '').replace(/\r?\n+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  if (!cleanText) return [];
  const parts = [];
  let buf = '';
  const chars = [...cleanText];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    buf += ch;
    // 仅在真正句末标点（。！？）处切分，绝不在省略号「……」中间硬切导致 Fish Audio 莫名喘气/停顿
    if ('。！？'.includes(ch)) {
      while (i + 1 < chars.length && '」』）)…！？!?'.includes(chars[i + 1])) {
        buf += chars[++i];
      }
      if (buf.trim().length >= 16) {
        // Preserve an explicit pause or word boundary when adjacent sentences merge again.
        parts.push(buf);
        buf = '';
      }
    }
  }
  if (buf.trim()) parts.push(buf);
  const out = [];
  for (const p of parts) {
    // 过滤纯标点/空白碎片，避免送给 Fish Audio 产生空喘气
    if (/^[\s。、！？…・—―,.!?「」『』（）()]+$/.test(p)) continue;
    if (p.length <= 95) { out.push(p); continue; }
    // Keep composed kana, variation selectors and emoji in the same synthesis request.
    const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' });
    let chunk = '';
    for (const { segment } of graphemes.segment(p)) {
      if (chunk && chunk.length + segment.length > 85) {
        if (chunk.trim()) out.push(chunk);
        chunk = '';
      }
      chunk += segment;
    }
    if (chunk.trim()) out.push(chunk);
  }
  return out;
}

function buildTtsItems(full) {
  const matches = [...String(full || '').matchAll(EMO_RE)];
  const firstTag = matches.length ? matches[0][1].toLowerCase() : null;
  const items = [];
  let emotion = 'neutral';
  let buf = '';
  let seenFirstTag = false;
  const flush = () => {
    const cleaned = stripEmo(buf);
    if (!cleaned) { buf = ''; return; }
    // 开头在首个 [EMO] 之前的引子（遵守 STYLE_RULES「首个句读前不放标签」）直接继承首个情绪，避免一开口先面瘫再突变
    const segEmotion = (!seenFirstTag && firstTag && items.length === 0 && cleaned.length <= 60) ? firstTag : emotion;
    for (const s of splitSentences(cleaned)) items.push({ text: s, emotion: segEmotion });
    buf = '';
  };
  let last = 0;
  for (const m of matches) {
    buf += full.slice(last, m.index);
    last = m.index + m[0].length;
    flush();
    seenFirstTag = true;
    emotion = m[1].toLowerCase();
  }
  buf += full.slice(last);
  flush();
  // 合并相邻且同情绪的连续句（总长不超过 110 字），让同情绪台词一口气连贯合成，减少句间冷启动断层；不同情绪之间仍切分以配合 Live2D 切表情
  const merged = [];
  for (const it of items.filter((i) => i.text.trim())) {
    const prev = merged[merged.length - 1];
    if (prev && prev.emotion === it.emotion && (prev.text.length + it.text.length) <= 110) {
      prev.text = prev.text + it.text;
    } else {
      merged.push({ ...it });
    }
  }
  return merged;
}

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

module.exports = {
  EMO_RE, stripEmo, normalizeEmoTags, buildTtsItems,
  isS3Model, decorateTextForFish, supportsBracketTags, renderSpeech
};
