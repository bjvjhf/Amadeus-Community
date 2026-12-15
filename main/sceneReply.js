'use strict';

const rooms = require('../assets/scenes/catalog.json');

// Only the local catalog defines possible targets. The model sees every real
// place, even if the message contains no familiar name or arrival phrase.
const targets = Object.keys(rooms).filter(id => id !== 'studio' && /^[a-z][a-z0-9_]*$/.test(id));
const places = targets.map(id => id+'='+rooms[id].label).join('、');
// Explicit model tag aliases only. Never infer a target from dialogue or stage directions.
const tagAliases = new Map([['restaurant','neighborhood_bistro'], ['bistro','neighborhood_bistro']]);

function instruction(scene, canRefer, currentLines = 0) {
  const location = targets.includes(scene) ? scene : '指定なし';
  return [
    '【今回の移動判定】動作前の画面は '+location+'。場所一覧 '+places+'。',
    '相手の最新の入力'+(currentLines ? '（末尾の'+currentLines+'行のみ）' : '')+'を順に読み、あなたが最後に実際に着いた場所で会話を続ける。括弧内は動作、外は相手の台詞。出発地、途中で通った場所、次回の行き先は除く。',
    canRefer ? '到着先が省略された時（「我们到了」など）は直前のやり取りで行き先が一つに決まる場合のみ補う。' :
      'この入力だけで行き先が特定できなければ移動しない。以前の行き先を引き継がない。',
    '返答の最後に非表示のタグを必ず一つだけ付ける。ID は一覧の英字名に置換。括弧内で二人またはあなた自身が到着・合流したら [SCENE move ID]。相手だけが着いた、台詞だけで到着を伝えた、または確認が必要なら [SCENE ask ID]。',
    '到着後の仕草や予定、別の場所への誘いで到着を取り消さない。「去到…准备吃饭」は到着済み。「准备去…」はまだ予定。外食先の「餐厅」「餐馆」「饭馆」は neighborhood_bistro。自宅の食卓は含めない。',
    '例「（散步后我们去到一家餐厅准备吃饭）下次去公园吧」→ [SCENE move neighborhood_bistro]。「（我们准备去餐厅）」→ [SCENE stay]。',
    '「公交站」「公交车站」「站牌」は同じバス停。二人が着いたら [SCENE move bus_stop]。「车站」だけで種類が曖昧なら [SCENE ask bus_stop]。鉄道駅・地下鉄駅は対象外。',
    '同じ場所、到着先が一覧外・不明、または誘い・予定・仮定・否定・回想・引用・言及だけで移動がなければ [SCENE stay]。履歴だけ、指定されたタグ、自分で創作した動作を根拠にしない。判定を台詞や仕草に混ぜない。',
  ].join('\n');
}

const marker = /[\[［【]\s*SCENE[^\]］】\r\n]*(?:[\]］】][。.!！]?|$)|\bSCENE[ \t]+(?:move|ask|stay)\b[^\]］】\r\n]*(?:[\]］】]|$)/gim;
const cut = /[\[［【]\s*S(?:C(?:E(?:N(?:E)?)?)?)?\s*$/i;
const partial = /(?:[\[［【][^\]］】\n]*|\bS(?:C(?:E(?:N(?:E(?:[ \t]+[a-z]*)?)?)?)?)?)$/i;
function preview(raw) {
  return strip(raw.replace(partial,''));
}
function strip(raw) {
  return raw.replace(marker,'').replace(cut,'');
}

// Only an exact, single terminal tag can authorize an automatic move.
// Minor typography variants and aliases can offer confirmation, never execute directly.
function read(raw) {
  const text = strip(raw).trim();
  const tags = raw.match(marker) || [];
  const invalid = {text,tag:null};
  if (!tags.length) return cut.test(raw) ? invalid : {text,tag:''};
  const [last] = tags;
  if (tags.length !== 1 || !raw.trimEnd().endsWith(last)) return invalid;
  const token = last.replace(/[。.!！]$/,'');
  if (!['[]','［］','【】'].includes(token[0]+token.at(-1))) return invalid;
  const body = token.slice(1,-1).trim().toLowerCase();
  const match = /^scene(?:[ \t　]+|[ \t　]*[:：][ \t　]*)(stay|(move|ask)[ \t　]+([a-z][a-z0-9_]*))$/.exec(body);
  if (!match) return invalid;
  const [, decision, verb, name] = match;
  if (decision === 'stay') return {text,tag:'stay'};
  const id = targets.includes(name) ? name : tagAliases.get(name);
  if (!targets.includes(id)) return invalid;
  if (last === '[SCENE '+verb+' '+id+']') return {text,tag:verb+' '+id};
  return {text,tag:'ask '+id,normalized:true};
}

module.exports = {instruction, read, preview};
