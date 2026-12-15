'use strict';

// A cue can only affect the existing gaze and head channels. No timer, IPC or model load.
(function (root) {
  const forms = [
    ['down', /^(?:(?:視線|目線|目|瞳)を(?:伏せる|落とす)|俯く|うつむく)$/u],
    ['away', /^(?:視線|目線|目|瞳)を(?:逸らす|そらす)$/u],
    ['back', /^(?:(?:視線|目線|目)を(?:こちらに)?戻す|こちらを(?:見る|見つめる|見つめ返す))$/u],
    ['nod', /^(?:頷く|うなずく)$/u],
  ];
  function identify(note) {
    const text = String(note || '').trim().replace(/。$/u, '')
      .replace(/^(?:そっと|ふと|ほんの|少し(?:だけ)?|わずかに|軽く|ゆっくりと?|小さく|静かに|すっと|さっと|思わず){1,3}/u, '');
    return forms.find(([, rule]) => rule.test(text))?.[0] || '';
  }

  const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  function sample(cue, elapsed) {
    if (elapsed < 0) return null;
    if (cue === 'nod') {
      if (elapsed >= 620) return null;
      return { look:0, pitch:-4 * smooth(elapsed / 245) * smooth((620 - elapsed) / 375) };
    }
    if (!['down','away','back'].includes(cue) || elapsed >= 1650) return null;
    // The eyes arrive first. Head and pointer influence settle gradually.
    const look = smooth(elapsed / 190) * smooth((1650 - elapsed) / 720);
    const pitch = cue === 'down' ? -2.5 * smooth((elapsed - 85) / 300) * smooth((1650 - elapsed) / 780) : 0;
    return { look, pitch };
  }
  const api = { identify, sample };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StageCues = api;
})(globalThis);
