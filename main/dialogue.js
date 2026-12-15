'use strict';

const splitAsides = require('./asides');

// Detect an unsolicited written report, not the length of a normal answer or a single emphasis.
function needsRewrite(raw, spoken, question) {
  const request = String(question || '').replace(/（[^）]*）/g, '');
  if (/详细|具体分析|展开|仔细讲|深入|逐[项步条]|列出|清单|对比|写一|方案|计划书|推导|证明|代码|详解|詳しく|比較して|順に説明|書いて|列挙|解説して|手順|in detail/i.test(request)) return false;
  const draft = String(raw).replace(/\\(?=\*)/g, '');
  const bullets = draft.match(/(?:^|[\s。！？：:])(?:[-*•]|\d{1,2}[.)、])\s+(?=\S)/gm) || [];
  const headings = draft.match(/\*\*[^*\n]{1,70}\*\*|^#{1,6}\s+.+$/gm) || [];
  const lecture = /まず結論から|結論から(?:言|い)うと|構造から整理|以下の(?:通り|とおり|点)|順番に解説/.test(spoken);
  const soundingBoard = /参谋|你觉得|想法|支持我|可行吗|怎么看|聊聊|どう思う|どうかな/.test(request);
  return (bullets.length >= 2 && (headings.length > 0 || lecture || spoken.length > 160)) ||
    (headings.length >= 2 && (lecture || spoken.length > 150)) ||
    (soundingBoard && spoken.length > 360 && (lecture || spoken.length > 580));
}

// Use complete spoken sentences for reading. A voice or expression change may
// fall in the middle of a sentence, and one audio file may cover several sentences.
const lengthOf = text => text.replace(/\s/g, '').length;
function captions(items, spoken) {
  const voice = items.map(it=>it.text).join('');
  // The voice input keeps the pause left by a removed gesture. Use the
  // dialogue's typography when non-whitespace offsets agree.
  const source = typeof spoken === 'string' && spoken.replace(/\s/g,'') === voice.replace(/\s/g,'')
    ? spoken : voice;
  const sentences = [];
  let start = 0;
  for (const m of source.matchAll(/[。！？!?]+[」』”’）)]*/gu)) {
    const end = m.index + m[0].length;
    if (/[」』”’]$/.test(m[0]) && /^[っとがはをに]/.test(source[end] || '')) continue;
    sentences.push(source.slice(start,end));
    start = end;
  }
  if (source.slice(start).trim()) sentences.push(source.slice(start));

  const pages = [];
  let offset = 0;
  for (const sentence of sentences) {
    const prev = pages.at(-1);
    const size = lengthOf(sentence);
    const prior = prev ? lengthOf(prev.text) : 0;
    // Keep a short reaction with the words it introduces, without a timer or extra TTS.
    if (prev && (prior <= 5 || size <= 3 || prior + size <= 11)) {
      prev.text += sentence;
    } else {
      pages.push({start:offset, text:sentence});
    }
    offset += size;
  }
  return pages.map(p=>({ ...p, text:p.text.trim() }));
}

// Audio cues and reading cues share only a position in the original speech.
// Keep a gesture active until another gesture starts, including across audio batches.
function playbackSteps(items, pages, cues = []) {
  const steps = [];
  let start = 0, page = 0, note = -1;
  const total = items.reduce((n,item)=>n+lengthOf(item.text),0);
  // A closing gesture belongs near the end, even in a single-sentence reply.
  const actions = cues.map(cue => Math.min(cue.at, Math.max(0, total - 1)));
  for (const [clip,item] of items.entries()) {
    const end = start + lengthOf(item.text);
    const cuts = new Set([start,end]);
    for (const p of pages) if (p.start > start && p.start < end) cuts.add(p.start);
    for (const at of actions) if (at > start && at < end) cuts.add(at);
    const ordered = [...cuts].sort((a,b)=>a-b);
    for (let i=0; i<ordered.length-1; i++) {
      const at = ordered[i];
      while (pages[page+1]?.start <= at) page++;
      while (actions[note+1] <= at) note++;
      const weight = ordered[i+1] - at;
      let first = note;
      while (first > 0 && actions[first - 1] === actions[note]) first--;
      steps.push({clip, page, note, weight, ...(first < note ? {first} : {})});
    }
    start = end;
  }
  return steps;
}

// One translation for all pages, with an explicit boundary even when punctuation differs.
const boundary = '¦';
function translationInput(text, items, willSpeak) {
  if (!willSpeak || items.length < 2 || text.includes(boundary)) return text;
  const clips = items.map(it => it.text.trim());
  if (clips.join('').replace(/\s/g, '') !== text.replace(/\s/g, '')) return text;
  return clips.join(boundary);
}

// With a slow or missing separator, a complete sentence can still be used.
// Only infer a prefix when its sentence counts match the source groups.
function sentencePrefix(raw, pages, final) {
  const completed = text => text.match(/[^。！？!?]+[。！？!?]+[」』”’）)]*/gu) || [];
  const target = completed(raw);
  const result = [];
  let cursor = 0;
  for (const page of pages) {
    const sentences = completed(page.text);
    if (!sentences.length || sentences.join('').trim() !== page.text.trim() ||
        cursor + sentences.length > target.length) break;
    result.push(target.slice(cursor, cursor + sentences.length).join('').trim());
    cursor += sentences.length;
  }
  if (final && (cursor !== target.length || target.join('').trim() !== raw.trim())) return [];
  return result;
}

function translation(result, count, streaming, pages = []) {
  const {zh='', asideZh=''} = result;
  const raw = splitAsides.plain(zh).replace(/^\s*台词[：:]\s*/, '');
  const closed = !streaming || !!asideZh || result.speechComplete;
  let parts = count > 1 ? raw.split(boundary).map(splitAsides.plain) : [raw];
  if (!closed) {
    const tail = parts.pop();
    if (pages.length && tail) {
      const more = sentencePrefix(tail, pages.slice(parts.length), false);
      parts.push(...more);
    }
  } else if (parts.length === 1 && pages.length > 1) {
    parts = sentencePrefix(raw, pages, true);
  }
  const aligned = count > 0 && parts.length > 0 && parts.every(Boolean) &&
    (closed ? parts.length === count : parts.length <= count);
  return {
    zh: splitAsides.plain(count > 1 ? raw.split(boundary).join('') : raw),
    asideZh: splitAsides.plain(asideZh).replace(/\s*[／¦]\s*/g, ' ／ '),
    ...(aligned ? {segments:parts} : {}),
    ...(streaming && closed && raw ? {speechComplete:true} : {}),
    streaming,
  };
}

module.exports = { needsRewrite, captions, playbackSteps, translationInput, translation };
