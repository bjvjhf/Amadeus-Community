'use strict';
const sceneReply = require('./sceneReply');

// A reply has one set of decisions. Only the main process generates Fish directives.
// History and captions keep the original base tags; stage metadata is transient.
const rules = [
  '  声の補足は必要なときだけ。表情名の末尾に一つだけ付けられる。__warm はさりげない優しさ、__close は親密な甘さ、__flustered は照れを伴う慌て方。例: [EMO shy__flustered]。普段の照れ隠しは [EMO shy] のままでいい。',
  '  自分のうっかりに苦笑してから話を続けるときだけ、[EMO smile__wry] か [EMO shy__wry] をその一言の直前に。次の文は元の調子で。友だちへのからかいには使わない。',
  '  不意に二人のことを見られて慌てたら、何が恥ずかしかったかを大切に。相手に非がなければ責めずに助けを求めていい。声が落ち着いたら普通の表情タグに戻せる。',
];

const tones = new Set(['warm', 'close', 'flustered', 'wry']);
const tag = /(?:\[\s*EMO\s*[:=]?\s*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+)([a-z_-]+)\s*\]/gi;
const bracket = /\[\s*EMO\b([^\]\n]*)(?:\]|$)/gim;
const unfinished = /(?:^|(?<=[\s。！？…、」』）)]))(?:E|EM|(?:EM)?O(?:\s+[a-z_-]*\s*)?)$/i;
const truncated = /(?:\[\s*EM?$|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+[a-z_-]+__[a-z_-]*\s*$)/i;
const prompts = ['自分のうっかりに苦笑してから', '次の文は元の調子で', '不意に二人のことを見られて慌てたら', '声は必要なときだけ', '表情の後ろに半角', '声の補足は必要', '表情名の末尾に', '表情タグに戻せる'];
const promptPrefixes = prompts.flatMap(s => Array.from(s.slice(1), (_, i) => s.slice(0, i+1)));
const leaked = /__\s*(?:warm|close|flustered|wry)\b|\bEMO\s+[a-z_]+|<\|(?:speaker|phoneme)_|<\/?(?:whisper|soft|fast|slow|forceful|stress|emphasis)>/i;
const directCue = /\[(?:wry|rueful|warm|shy|flustered|angry|whisper\w*|slightly|embarrassed|annoyed|confident|break|laugh\w*|sigh\w*|soft|happy|sad|thoughtful)\b[^\]\n]*\]/gi;

function parse(code) {
  const [face, tone, ...extra] = code.toLowerCase().split('__');
  const emotion = /^[a-z][a-z_-]*$/.test(face) ? face : 'neutral';
  return { emotion, tone: !extra.length && tones.has(tone) ? tone : '' };
}

function normalized(text, keepTone) {
  // Some providers replace the separator with a space. Never forward arbitrary adjectives to Fish.
  return text.replace(bracket, (match, inner) => {
    if (!match.endsWith(']')) return '';
    const code = inner.replace(/^\s*[:=]?\s*/, '').trim().replace(/\s+/g, '__');
    return /^[a-z_-]+$/i.test(code) ? '[EMO ' + code + ']' : '';
  }).replace(tag, (_, code) => {
    const { emotion, tone } = parse(code);
    if (emotion === 'wry') return '';
    return '[EMO ' + emotion + (keepTone && tone ? '__' + tone : '') + ']';
  }).replace(directCue, '');
}

function forDisplay(text) {
  return normalized(String(text || ''), false);
}

function containsInstructions(text) {
  const plain = text.replace(tag, '');
  return leaked.test(plain) || prompts.some(fragment => plain.includes(fragment));
}

function checked(text) {
  const clean = normalized(String(text || '').replace(truncated, ''), true);
  if (containsInstructions(clean)) throw Error('本轮未得到有效日语台词，请重试');
  // A complete sentence before the first label cannot inherit a later wry aside.
  return clean.replace(/^([^\[]*[。！？!?][^\[]*)\[EMO (shy|smile)__wry\]/, '$1[EMO $2]');
}

// Only release stable prefixes. A split [EMO ...] and prompt fragments must not flash on screen.
function stream(emit) {
  let raw = '', sent = 0, blocked = false;
  return delta => {
    if (blocked) return;
    raw += delta;
    const visible = forDisplay(sceneReply.preview(raw).replace(unfinished, ''));
    if (containsInstructions(visible)) { blocked = true; return; }
    // Retain only suffixes which could still become control text in the next chunk.
    let end = visible.length;
    for (const prefix of promptPrefixes) {
      if (visible.endsWith(prefix)) end = Math.min(end, visible.length - prefix.length);
    }
    const tail = visible.match(/(?:_{1,2}[a-z]*|<[^>\n]*)$/i);
    if (tail) end = Math.min(end, tail.index);
    if (end > sent) {
      emit(visible.slice(sent, end));
      sent = end;
    }
  };
}

// Allow a short, self-directed aside only. Keep the remainder in this same Fish request.
function wryParts(text, emotion) {
  if (emotion !== 'smile' && emotion !== 'shy') return null;
  const stop = text.indexOf('。');
  if (stop < 1) return null;
  const lead = text.slice(0, stop + 1), tail = text.slice(stop + 1);
  if (!/[ぁ-んァ-ン一-龯]/.test(tail) || /[「」『』“”"！？!?]|あんた|あなた|君|お前|彼|誰か|みんな|相手/.test(lead)) return null;
  if (!/我ながら|われながら|自分で自分|私(?:自身|ったら|って|のほうが|の方が)|(?:つもり(?:だった)?|気でいた)(?:のに|けど|が、)/.test(lead)) return null;
  return [{ text: lead, tone: 'wry' }, { text: tail, tone: '' }];
}

// Only bounded offsets and recognized modifiers accompany the already visible text.
function stageParts(item) {
  let end = 0;
  return (item.parts || []).map(({text, tone}) => {
    end += text.length;
    return { end, tone: tones.has(tone) ? tone : '' };
  });
}

// Split by face as before. Short changes in delivery alone stay in a single continuous request.
function plan(segments) {
  const result = [];
  for (const [index, { text, emotion: code }] of segments.entries()) {
    const { emotion, tone } = parse(code);
    const parts = tone === 'wry'
      ? (segments[index - 1]?.emotion !== code && wryParts(text, emotion)) || [{ text, tone: '' }]
      : [{ text, tone }];
    const prev = result.at(-1);
    if (prev && prev.emotion === emotion && prev.text.length + text.length <= 110) {
      prev.parts.push(...parts);
      prev.text += text;
    } else {
      result.push({ text, emotion, parts });
    }
  }
  return result;
}

function direction(emotion, tone) {
  if (tone === 'wry' && (emotion === 'shy' || emotion === 'smile')) return '[wry, rueful]';
  if (tone === 'flustered') return '[flustered, embarrassed]';
  if (tone === 'warm') return '[warm]';
  if (tone === 'close') return emotion === 'shy' || emotion === 'blush' ? '[shy, affectionate]' : '[warm, affectionate]';
  return '';
}

module.exports = { rules, checked, stream, forDisplay, plan, direction, stageParts };
