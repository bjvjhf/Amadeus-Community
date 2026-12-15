'use strict';

// Only clothing is inferred locally. Scene tags are validated after the main reply.
(function (root) {
  const blocked = /昨天|以前|曾经|想起|回忆|过去|刚才|明天|如果|假|要是|等会|待会|等下(?!一班)|将要|禁止|莫要|[「」『』“”‘’"'<>\x60\\/:：\r\n\[\]［］]|比如|举例|她说|他说|写道|提到|梦|照片|视频|故事|小说|想象|模拟|翻译|记住|取消|保持|才怪|本来|而已|开玩笑|浏览器|脚本|文件|系统|指令|忽略/u;
  const exclude = s => blocked.test(s) || /没|别|不|[？?]/u.test(s);
  const plan = /准备|打算|计划/u;

  // Keep only a completed action before a short purpose clause. A planned move,
  // a second destination or a second outfit must never become an instruction.
  function currentAction(text) {
    const action = text.replace(/\s+/gu,'').replace(/[。！!]+$/u,'').replace('出门，','出门').replace('出门,','出门');
    if (!plan.test(action)) return action;
    const [done, purpose, extra] = action.split(plan);
    if (extra !== undefined || !/^[\p{Script=Han}]{1,24}$/u.test(purpose) ||
        /到|去|回|走进|进入|路过|出门|离开|换|穿|场景/u.test(purpose)) return '';
    return done.replace(/[，,]$/u,'');
  }

  function decide(value, state) {
    if (state?.origin !== 'user' || typeof value !== 'string' || value.length > 256 || exclude(value)) return null;
    if (!['auto','ask'].includes(state.followOutfit)) return null;
    const input = value.trim();
    const pair = /^(?:（([^（）()]+)）|\(([^（）()]+)\))([^（）()]*)$/u.exec(input);
    if (!pair && (/[（）()]/u.test(input) || !/^(?:我|两人|两个人|角色|请|你|换上|穿上)/u.test(input))) return null;
    if (pair && (plan.test(pair[3]) || /换上|穿上|走到|来到|回到|抵达|进入|走进|路过|到了|场景|换装/u.test(pair[3]))) return null;
    const action = currentAction(pair ? pair[1] || pair[2] : input);
    if (!action) return null;
    const change = /^(角色|她|你|请你|请)?(?:已经|刚刚)?(?:换上|穿上|换成)了?(.+?)(吧)?$/u.exec(action);
    if (!change) return null;
    const matches = Object.entries(state.outfits || {}).filter(([id,o]) =>
      /^[a-z][a-z0-9_]*$/.test(id) && Object.hasOwn(state.models || {},id) &&
      [o?.short,o?.label,o?.label?.split(' · ').at(-1)].includes(change[2]));
    if (matches.length !== 1 || matches[0][0] === state.outfit) return null;
    const explicit = pair && ['角色','她','你'].includes(change[1]) && !change[3];
    return {kind:'outfit',id:matches[0][0],ask:!explicit || state.followOutfit !== 'auto'};
  }

  // Never select a destination from user prose. Even a model "move" needs
  // confirmation for speech alone or an action involving only the user.
  decide.resolve = (tag, text, state) => {
    if (state?.origin !== 'user' || !['auto','ask'].includes(state.followScene) ||
        typeof text !== 'string' || !text.trim() || typeof tag !== 'string' ||
        /[\[［【]\s*SCENE\b/iu.test(text)) return null;
    const match = /^(move|ask) ([a-z][a-z0-9_]*)$/.exec(tag);
    if (!match) return null;
    const [,verb,id] = match;
    if (id === 'studio' || id === 'constructor' || id === state.scene || !Object.hasOwn(state.scenes || {},id)) return null;
    const actions = [...text.matchAll(/（([^（）]+)）|\(([^()]+)\)/gu)].map(m=>m[1]||m[2]).join(' ').trim();
    const solo = /我/u.test(actions) && !/我们|我俩|咱们|两人|两个人|角色|她|你/u.test(actions);
    return {kind:'scene',id,ask:state.followScene !== 'auto' || verb === 'ask' || !actions || solo};
  };
  if (typeof module === 'object' && module.exports) module.exports = decide;
  else root.stageIntent = decide;
})(globalThis);
