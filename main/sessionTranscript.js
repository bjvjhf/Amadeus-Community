'use strict';

// Render the saved dialogue, not the model's raw tagged response or the streaming preview.
function transcript(session, markdown) {
  const plain = value => String(value || '').replace(/\r\n?/g, '\n');
  const literal = value => markdown ? plain(value)
    .replace(/([\\`*_~\[\]<>|])/g, '\\$1')
    .replace(/^([ \t]*)(#{1,6}|[-+]|[-=]{2,})(?=\s|$)/gm, '$1\\$2')
    .replace(/^([ \t]*\d+)([.)])(?=\s|$)/gm, '$1\\$2')
    .replace(/\n/g, '  \n') : plain(value);
  const title = session.title?.replace(/\s+/g, ' ').trim() || '未命名会话';
  const blocks = [(markdown ? '# ' : '') + literal(title)];
  if (Number.isFinite(session.createdAt)) {
    const date = new Date(session.createdAt);
    if (Number.isFinite(date.getTime())) blocks.push(date.toLocaleString('zh-CN', {hour12:false}));
  }
  for (const message of session.messages) {
    const user = message.role === 'user';
    const speaker = user ? '我' : '角色';
    const lines = [markdown ? '**' + speaker + '**' : '【' + speaker + '】'];
    if (user) {
      lines.push(literal((message.imageAttached ? '［图片］' : '') + message.content));
    } else {
      const aside = message.asideZh || message.asideJa;
      if (aside) {
        const note = '（' + literal(aside) + '）';
        lines.push(markdown ? '*' + note + '*' : note);
      }
      lines.push(literal(message.content.replace(/\[\s*EMO\s*[:=]?\s*[a-z_-]+\s*\]/gi, '').trim()));
      if (message.zh) lines.push(literal(message.zh));
    }
    blocks.push(lines.join(markdown ? '\n\n' : '\n'));
  }
  return blocks.join('\n\n') + '\n';
}

module.exports = transcript;
