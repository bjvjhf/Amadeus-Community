'use strict';
// Kana are timing hints, not recognition. Audio contributes an activity mask, never jaw amplitude.
(function expose(factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SpeechShape = api;
})(function () {
  // opening, width, roundness
  const targets = {
    a: [.79, .18, .5], i: [.42, .97, -.53], u: [.44, -.83, .31],
    e: [.62, .72, -.12], o: [.72, -.68, .75], n: [.19, -.17, -.31],
    stop: [.13, -.05, 0], x: [.53, 0, 0]
  };
  const sounds = new Map();
  for (const [key, letters] of Object.entries({
    a:'あかがさざただなはばぱまやらわぁゃゎ', i:'いきぎしじちぢにひびぴみりぃゐ',
    u:'うくぐすずつづぬふぶぷむゆるぅゅゔ', e:'えけげせぜてでねへべぺめれぇゑ',
    o:'おこごそぞとどのほぼぽもよろをぉょ', n:'ん', stop:'っ'
  })) for (const c of letters) sounds.set(c, key);

  function morae(text, readings = {}) {
    // Longest match, one pass. Dictionary replacements never rewrite the text sent to speech.
    const words = Object.keys(readings).sort((a,b) => b.length - a.length);
    let normalized = '';
    for (let i = 0; i < text.length;) {
      const word = words.find(k => k.length && text.startsWith(k, i));
      normalized += word ? readings[word] : text[i];
      i += word ? word.length : 1;
    }
    const result = [];
    for (let c of normalized.normalize('NFKC')) {
      if (/[ァ-ヶ]/u.test(c)) c = String.fromCharCode(c.charCodeAt(0) - 96);
      if (c === 'ー') result.push(result.at(-1) || 'x');
      else if (/[ゃゅょぁぃぅぇぉ]/u.test(c) && result.length && !['n','stop','x'].includes(result.at(-1)))
        result[result.length - 1] = sounds.get(c);
      else if (sounds.has(c)) result.push(sounds.get(c));
      else if (/[\p{L}\p{N}]/u.test(c)) result.push('x');
    }
    return result.length ? result : ['x'];
  }

  function units(item, readings) {
    const text = item.text || '';
    const result = [];
    let start = 0;
    for (const beat of [...(item.beats || []), { end: text.length, tone: '' }]) {
      if (!Number.isSafeInteger(beat.end) || beat.end <= start || beat.end > text.length) continue;
      const part = text.slice(start, beat.end);
      for (const sound of morae(part, readings)) result.push({sound, tone: beat.tone || ''});
      start = beat.end;
    }
    return result.length ? result : [{sound:'x', tone:''}];
  }

  // Prefix counts let a slow animation frame sample the *current* audio position directly.
  function prepare(item, buffer, {threshold = .018, rate = 1, readings = {}} = {}) {
    const tokens = units(item, readings);
    const stride = Math.max(1, Math.round(buffer.sampleRate / 100));
    const channels = Array.from({length: Math.max(1, buffer.numberOfChannels || 1)}, (_, i) => buffer.getChannelData(i));
    const count = Math.ceil(channels[0].length / stride);
    const active = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) {
      const end = Math.min(channels[0].length, (i + 1) * stride);
      let sum = 0;
      for (const samples of channels) {
        for (let j = i * stride; j < end; j += 4) sum += samples[j] ** 2;
      }
      const level = Math.sqrt(sum / (channels.length * Math.ceil((end - i*stride) / 4))) * 3.5;
      active[i + 1] = active[i] + Number(Math.min(1, level) > threshold);
    }
    const hz = buffer.sampleRate / stride;
    const total = Math.max(1, active[count]);
    return seconds => {
      const frame = Math.max(0, Math.min(count, seconds * hz));
      const i = Math.floor(frame);
      const voiced = seconds >= 0 && i < count && active[i + 1] > active[i];
      const progress = (active[i] + (voiced ? frame - i : 0)) / total;
      const position = Math.min(tokens.length - 1e-6, progress * tokens.length);
      const index = Math.floor(position), phase = position - index;
      const {sound, tone} = tokens[index];
      if (!voiced) return { voiced: false, tone, sound, open: 0, width: 0, round: 0 };
      const near = tokens[index + (phase < .5 ? -1 : 1)] || tokens[index];
      const blend = Math.max(0, Math.abs(phase - .5) * 2 - .6) * 1.25;
      const [peak, width, round] = targets[sound].map((v,k) => v + (targets[near.sound][k] - v) * blend);
      const beat = .5 - .5 * Math.cos(2 * Math.PI * (sound === 'x' ? seconds * 4.1 * rate : phase));
      return {voiced, tone, sound, open: peak * (.47 + .53 * beat), width, round};
    };
  }
  return { targets, morae, prepare };
});
