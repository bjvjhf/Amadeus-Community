'use strict';

// 主进程与聊天气泡共享台词清理。只处理模型输出，保留公式、数值与 EMO。
(function (root) {
  const PAIRED = /(?:（([^（）()\n]{2,180})[）)]|(?<![A-Za-z0-9_])\(([^（）()\n]{2,180})[）)])/g;
  const ORPHAN = /(^|[。！？!?…\n」』\uE001])([^。！？!?…\n「」『』（）()\uE000\uE001]{1,180}[。！？!?]?)\s*[）)]/g;
  const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/;
  // 缺左括号时只提取有明确动作起句和叙述结尾的片段。
  const ACTION = /^(?:(?:そっと|ふと|少しだけ|わずかに|軽く|ゆっくり|小さく|思わず|静かに|すっと|さっと)\s*)*(?:(?:視線|目|瞳|顔)を(?:逸ら|そら|伏せ|落と|背け|向け)|(?:耳先|耳|頬|顔)を赤く|(?:耳先|耳|頬|顔)が赤く|(?:肩|眉|唇|口元|口角|指先|袖口|マグカップ|カップ|手)を|(?:指先|片手|両手)で|うつむ|俯|頷|うなず|首を(?:傾|かし)|息を(?:吐|つ|呑))/;
  const ACTION_END = /(?:す|る|く|う|む|ぐ|ぶ|た|だ|り|まま)。?$/;

  function plain(value) {
    return String(value || '')
      .replace(/\\(?=[*#~>`])/g, '')
      .replace(/^[ \t]*(?:#{1,6}|>{1,3}|[-+*•・]|\d{1,2}[.)、])[ \t]+/gm, '')
      .replace(/(^|[。！？!?：:]\s*|\s{2,})(?:[-•*]|\d{1,2}[.)])[ \t]+(?=\S)/g, '$1')
      .replace(/(^|\s)(?:-|\d{1,2}[.)])\s+(?=\*{2})/g, '$1')
      .replace(/```(?:[a-z]+\b[ \t]*\n)?|`/gi, '')
      .replace(/(?<![a-z\d_])__([^_\n]+)__(?![a-z\d_])|~~([^~\n]+)~~/gi, '$1$2')
      .replace(/(?<![a-z\d])\*{2,}|\*{2,}(?![a-z\d])/gi, '')
      .replace(/(^|[\s。！？、：「」])\*(?!\s)([^*\n]*?\S)\*(?=$|[\s、。！？：」])/g, '$1$2')
      .replace(/(?:…{3,}|\.{3,}|。{3,})/g, '……')
      .replace(/(?:……\s*){2,}/g, '……')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  // Require a stage direction to occupy its own clause. A question, request, quotation
  // or a discussion of the same action is still dialogue.
  const GESTURE = /^(?:(?:そっと|ふと|ほんの|少し(?:だけ)?|わずかに|軽く|ゆっくり(?:と)?|小さく|思わず|静かに|すっと|さっと|照れくさそうに|(?:拗|す)ねたように|不満そうに|恥ずかしそうに|笑いながら)\s*)*(?:視線を|目を|瞳を|目線を|顔を|頬を|頬が|耳(?:先|まで)?が|口元を|唇を|眉を|首を|肩を|指先で|手を|片手で|両手で|袖口を|うつむ|俯|頷|うなず|息を|ため息を|伸び上が|背伸びし|身を乗り出|こちらを|微笑|苦笑|小声で|小さな声で|声を落と)/;
  const DIRECTION_END = /(?:逸らす|そらす|落とす|伏せる|見つめる|見上げる|見つめ返す|向ける|つぶる|閉じる|細める|丸くする|赤らめる|染める|赤くなる|上げる|寄せる|尖らせる|すくめる|傾げる|傾ける|振る|俯く|うつむく|頷く|うなずく|息を(?:吐く|つく|呑む)|笑う|微笑む|苦笑する|キスをする|口づける|(?:小さな声|小声|囁き声|低い声|かすれた声)で|声を(?:落として|潜めて|ひそめて)|つぶやく|呟く|囁く|ささやく)$/;
  function direction(text) {
    return GESTURE.test(text) && DIRECTION_END.test(text) &&
      !/[「」『』“”"？?！!]|(?:自分|私|あなた|あんた|君|相手|誰|人)(?:は|が|なら)|ときは|時は|場合は|という|としたら|どうして|どうやって|なぜ|たとえば|例えば/.test(text);
  }

  function split(source, strip, streaming = false) {
    // Temporary anchors let every extraction pass retain the original position.
    // They are removed before the text leaves the parser.
    const anchor = /\uE000(\d+)\uE001/g;
    const asides = [];
    function extract(inner, clean) {
      const id = asides.push(clean) - 1;
      const tags = inner.match(/\[EMO [a-z_-]+\]/g);
      return '\uE000' + id + '\uE001' + (tags ? ' ' + tags.join(' ') + ' ' : '');
    }
    let rest = plain(source).replace(/[\uE000\uE001]/g,'').replace(PAIRED, (match, wide, narrow, offset, text) => {
      const inner = wide ?? narrow;
      const clean = strip(inner);
      if (!clean || !CJK.test(clean)) return match;
      // Inline qualifications such as 条件（温度一定） belong to the spoken sentence.
      if (/[\p{L}\p{N}]/u.test(text[offset-1] || '') && !GESTURE.test(clean) && !ACTION.test(clean) &&
          !/仕草|視線|表情|目元|頬|微笑|笑い|眉|耳先|指先|声で|息を/.test(clean)) return match;
      return extract(inner, clean);
    });
    rest = rest.replace(ORPHAN, (match, boundary, inner, offset, text) => {
      const clean = strip(inner);
      if (!CJK.test(clean)) return match;
      // 不拆掉 f(...) 等表达式或嵌套括号的闭合符。
      const before = text.slice(0, offset);
      if (Math.max(before.lastIndexOf('('), before.lastIndexOf('（')) >
          Math.max(before.lastIndexOf(')'), before.lastIndexOf('）'))) return match;
      if (ACTION.test(clean) && ACTION_END.test(clean)) return boundary + extract(inner, clean);
      return boundary + inner + ' ';
    });
    {
      const open = rest.match(/(?:（([^（）()\n]*)|(?<![A-Za-z0-9_])\(([^（）()\n]*))$/);
      if (open) {
        const partial = strip(open[1] ?? open[2]);
        if (streaming ? (open[1] !== undefined || CJK.test(partial)) : ACTION.test(partial)) {
          rest = rest.slice(0, open.index) + (partial ? extract(open[0], partial) : '');
        }
      }
    }
    rest = rest.replace(/(?:^|(?<=[。！？!?…\n\]）)\uE001]))[ \t]*([^。！？!?…\n「」『』（）()\[\]\uE000\uE001]{1,160}?)[ \t]*(。|(?=…|\n|\[EMO |\uE000|$))/gi,
      (match, fragment, period) => {
        const text = fragment.trim();
        if (direction(text)) return extract(fragment, text + period);
        // A spoken lead-in may precede a gesture after a comma and a separating space.
        const lead = text.match(/^(.*?、)[ \t]+(.+)$/);
        return lead && direction(lead[2]) ? lead[1] + extract(lead[2], lead[2] + period) : match;
      });
    const cues = [];
    let previous = 0, at = 0;
    const normalized = rest.replace(anchor, (_, id, offset) => {
      at += strip(rest.slice(previous,offset)).replace(/\s/g,'').length;
      previous = offset + _.length;
      cues.push({at, text:asides[id]});
      return '（' + asides[id] + '）';
    });
    const spokenRaw = rest.replace(anchor,' ').replace(/[ \t]{2,}/g, ' ').replace(/\n{2,}/g, '\n').trim();
    const spokenClean = strip(spokenRaw)
      .replace(/(?<=[、。！？…」』])\s+(?=[^\x00-\x7f])/g, '');
    return { spokenRaw, spokenClean, normalized, cues, asideJa:cues.map(c=>c.text).join(' ／ ') };
  }

  split.plain = plain;
  if (typeof module !== 'undefined' && module.exports) module.exports = split;
  else root.splitAmadeusAsides = split;
})(globalThis);
