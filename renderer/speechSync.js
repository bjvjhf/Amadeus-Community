'use strict';

// The renderer owns both the audio clock and the stage. The main process
// keeps translating and synthesizing concurrently, even while playback waits.
window.SpeechSync = (() => {
  const label = document.getElementById('timingText');
  const policy = document.getElementById('cfgSubSync');
  const lang = document.getElementById('cfgSubLang');
  let latest, pending;

  function begin() {
    latest = {sent:performance.now()};
    label.textContent = '等待本轮回复…';
    return latest;
  }

  function mark(meta, key) {
    const t = meta?.timing;
    if (!t || t !== latest || t[key] != null) return;
    t[key] = performance.now();
    const seconds = (end, start = 'sent') => t[end] == null || t[start] == null
      ? '—' : ((t[end] - t[start]) / 1000).toFixed(2) + ' 秒';
    const lines = [
      '发送后　首字 ' + seconds('first') + '　定稿 ' + seconds('reply'),
    ];
    if (meta.languageRetries) lines.push('日语重新生成 ' + meta.languageRetries + ' 次');
    if (meta.rewriteAttempted) lines.push('本轮尝试过口语重写');
    if (t.reply != null) {
      lines.push('定稿后　翻译首字 ' + seconds('token','reply') + '　首句 ' + seconds('sentence','reply'),
        '译文完成 ' + seconds('translated','reply') + (meta.translationFailed ? '（翻译失败）' : ''));
    }
    if (t.decoded != null) {
      lines.push('定稿后　配音就绪 ' + seconds('decoded','reply'),
        '配音等字幕 ' + seconds('released','decoded') + (meta.syncTimeout ? '（超时）' : ''),
        '发送后　中文上屏 ' + seconds('visible') + '　开口 ' + seconds('start'));
    }
    label.textContent = lines.join('\n');
  }

  function wait(meta, page, signal, onWait) {
    mark(meta, 'decoded');
    return new Promise(resolve => {
      const began = performance.now();
      let timer;
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        if (pending === check) pending = null;
        if (!signal.aborted) mark(meta, 'released');
        resolve();
      };
      function check() {
        clearTimeout(timer);
        if (signal.aborted || meta.transDone || meta.speechComplete || meta.segments?.[page] ||
            lang.value === 'ja' || lang.value === 'off' || policy.value === 'instant') return finish();
        const budget = policy.value === 'brief' ? 1000 : 12000;
        const remaining = budget - (performance.now() - began);
        if (remaining <= 0) {
          meta.syncTimeout = true;
          return finish();
        }
        timer = setTimeout(check, Math.ceil(remaining));
      }
      signal.addEventListener('abort', finish, {once:true});
      pending = check;
      check();
      if (pending === check) onWait();
    });
  }

  return {begin, mark, wait, update: () => pending?.()};
})();
