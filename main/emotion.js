'use strict';
// A missing tag is a speech classification problem. No renderer state, character
// parameters, past label counts or invented events participate in this decision.
function infer(text,user='',aside=''){
  const line=String(text)+' '+aside;
  if(/(?:^|[。！？「\s])(?:な|べ|ちょ|い|そ|ち|ど)、(?=\s*[なべちいそど])|慌て|狼狽|動揺|急にそんな|耳まで赤|……っ.{0,8}(?:待って|見ないで)/.test(line))return 'flustered';
  if(/恥ずかし|見ないで|顔が赤|耳先が赤|頬が赤|頬を染/.test(line))return 'blush';
  if(/妬ける|やきもち|ヤキモチ|ずるい|もう、やめて|いい加減にして/.test(line))return 'unhappy';
  if(/心配して|無理しないで|無理しなくて|話を聞く|一緒に考え|定義|根拠|検証|違うと思|賛成できない/.test(line))return 'serious_speaking';
  if(/私の勝ち|図星|お見通し|引っかかった|得意げ|どんなもん/.test(line))return 'smug';
  if(/えっ|はぁ！？|目を見開|嘘でしょ|本当[？!！?]|まさか[！、。]/.test(line))return 'surprise';
  if(/どういう仕組み|どうなってる|興味深い|気になるわ|もっと聞かせ/.test(line))return 'puzzled';
  if(/やった[、。！]|楽しみ|嬉しくて|待ちきれない|大成功/.test(line))return 'happy';
  if(/照れ隠し|別に.{0,14}(?:じゃない|ないわよ)|そんなつもりじゃ/.test(line))return 'shy';
  const close=/抱抱|抱住|亲亲|喜欢你|爱你|想你了|会いた|大好き|抱きしめ/.test(user);
  if(/照れ笑|はにか|照れくさ/.test(line)||close&&/私も(?:好き|会いた|大好き)|ぎゅっ|そばにいて|くっつ|おいで/.test(line))return 'soft_blush';
  if(/ふふ|くすっ|ありがとう|嬉しい|よかった|楽しい|微笑|おやすみ|おはよう/.test(line))return 'smile';
  if(/どうしよう|考えてみ|そうね、|うーん/.test(line))return 'thinking';
  return 'neutral';
}
module.exports={infer};
