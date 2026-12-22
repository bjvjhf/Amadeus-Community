'use strict';
// No Electron, settings, network or model files. Inspect the same code used by chat and playback.
const {profile} = require('../renderer/facePresets');
const {create} = require('../renderer/faceActing');
const delivery = require('../main/delivery');
const {buildTtsItems, renderSpeech} = require('../main/speechPlan');
const [count = '39', selection = 'demo'] = process.argv.slice(2);
if (!['39','28'].includes(count)) throw Error('用法 npm run performance -- 39 demo、28 all 或 39 joy');
const slots = Number(count);
const {faces, routes, resolve} = profile(slots);
const samples = {
  joy:'間に合った！',
  surprise:'えっ、今日なの？',
  shy__flustered:'あ、まだ開かないで！',
  smile__wry:'私ったら、曜日を間違えたわ。集合は明日の九時ね。',
  puzzled:'どっちの地図を見てるの？',
};
function show(tag) {
  if (!Object.hasOwn(routes, tag)) throw Error('没有该标签，可用 all 查看');
  const input = '[EMO ' + tag + '] ' + (samples[tag] || (tag.endsWith('__wry') ? samples.smile__wry : 'もう一度見てみよう。'));
  for (const item of delivery.plan(buildTtsItems(delivery.checked(input)))) {
    console.log('\n' + tag + '  ' + renderSpeech(item, 's3-pro-free'));
    for (const part of item.parts) {
      const cue = resolve(item.emotion, part.tone);
      const after = cue.release ? ' → ' + cue.hold + ' ms 后转为 ' + resolve(cue.release).face.name : '';
      console.log('  ' + cue.face.id + ' ' + cue.face.name + after + '   ' + part.text);
    }
  }
}
console.log('离线预览 · ' + slots + ' 个神态 · ' + Object.keys(routes).length + ' 条映射');
if (selection === 'demo') Object.keys(samples).forEach(show);
else if (selection === 'all') {
  console.table(faces.map(({id,name,frames,form,blush,iris}) => ({id,name,frames,form,blush,iris})));
  Object.keys(routes).forEach(show);
} else if (/^\d+$/.test(selection)) {
  const id = Number(selection);
  if (!faces[id]) throw Error('静态编号超出范围');
  const actor = create({slots});
  actor.still(id, 0);
  console.log(faces[id].name, actor.sample(1000).values);
} else {
  show(selection);
  const actor = create({slots});
  const [face,tone] = selection.split('__');
  actor.start(face, tone, 0);
  console.log('单独触发的参数变化，时间单位为毫秒');
  console.table([0,150,350,600,950,1500,2000].map(ms => {
    const {id,values:v} = actor.sample(ms);
    const n = x => Number(x.toFixed(2));
    return {ms,id,pitch:n(v.ParamAngleY),eye:n(v.ParamEyeLOpen),brow:n(v.ParamBrowLY),
      iris:n(v.ParamIrisSize),cheek:n(v.ParamCheek),smile:n(v.ParamMouthForm)};
  }));
}
