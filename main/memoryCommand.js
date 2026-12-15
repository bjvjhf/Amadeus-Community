'use strict';

// Only the leading command can request a local pin. Ambiguous text remains ordinary dialogue.
function parse(text) {
  const match = text.match(/^(?:帮我记住|幫我記住|记住|記住|记一下|記一下|覚えておいて|覚えとく)([：:，,、\s]*)([\s\S]*)$/u);
  if (!match) return null;
  const [, separator, body] = match;
  const value = body.trim();
  const question = /[?？]|(?:吗|嗎|么|麼|呢|了没|了沒|了没有|了沒有|でしょうか|ですか|ますか|かな)[。！!…]*$/u.test(value);
  const quoted = /^["'“‘「『《]|^(?:他说|她说|原话|例句|引用)[：:，,]/u.test(value);
  const negated = /^(?:请|請)?(?:不要|别|別|不用|不必|无需|勿)(?:再)?(?:把[^，。！？]*?)?(?:记|記|存|保存|置顶)|(?:覚えないで|記録しないで|忘れてください)/u.test(value);
  if (question || quoted || negated || value.length < 2 || !/[\p{L}\p{N}]/u.test(value)) {
    return { action:'chat' };
  }
  // A missing separator or a fact that would be truncated must be reviewed before storage.
  if (!separator || value.length > 98) return { action:'review', value };
  return { action:'pin', value };
}

module.exports = { parse };
