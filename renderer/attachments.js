'use strict';
window.ChatTools = (() => {
  const el = id => document.getElementById(id);
  let image = '', forceSearch = false, generation = 0, pending = false;
  let mode = 'manual', available = false, provider = '';
  function render() {
    el('quickSearch').value = mode;
    el('searchRetry').hidden = mode === 'off';
    el('searchOnce').hidden = mode === 'off';
    el('searchOnce').setAttribute('aria-pressed', String(forceSearch));
    el('searchOnce').setAttribute('aria-label', forceSearch ? '取消本次联网搜索' : '仅本次联网搜索');
    el('imageRemove').hidden = !image;
    if (image) el('imagePreview').src = image;
    else el('imagePreview').removeAttribute('src');
    el('contextHint').textContent = pending ? '处理图片中…' : [
      image ? '发至' + provider : '',
      forceSearch ? '输入文字将用于检索' : '',
    ].filter(Boolean).join(' · ');
  }
  function clear() {
    generation++;
    pending = false;
    image = '';
    forceSearch = false;
    render();
  }
  async function attach(file) {
    if (!file) return;
    const token = ++generation;
    image = '';
    pending = true;
    render();
    let bitmap;
    try {
      if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024)
        throw Error();
      bitmap = await createImageBitmap(file);
      if (token !== generation) return;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      image = canvas.toDataURL('image/jpeg', 0.88);
      pending = false;
      render();
    } catch (_) {
      if (token !== generation) return;
      pending = false;
      render();
      el('contextHint').textContent = '请选 12 MB 内的 JPG、PNG 或 WebP';
    } finally { bitmap?.close(); }
  }
  el('attachImage').title = '选择图片（Ctrl+Shift+P），也可以在输入框粘贴截图';
  el('attachImage').onclick = () => el('imageFile').click();
  el('imageFile').onchange = event => {
    attach(event.target.files[0]);
    event.target.value = '';
  };
  el('chatInput').addEventListener('paste', event => {
    const file = event.clipboardData?.files[0];
    if (file?.type.startsWith('image/')) { event.preventDefault(); attach(file); }
  });
  el('imageRemove').onclick = () => { generation++; image = ''; render(); };
  el('searchOnce').onclick = () => {
    if (!available) {
      el('contextHint').textContent = '请在设置中填写 DeepSeek 官方密钥';
      return;
    }
    forceSearch = !forceSearch;
    render();
    el('chatInput').focus();
  };
  return {
    clear,
    restore(data) {
      clear();
      image = data || '';
      render();
    },
    get: () => ({ image, forceSearch, pending, mode, available }),
    configure(settings) {
      mode = settings.ui.search_mode;
      provider = settings.ui.vision_provider === 'deepseek' ? 'DeepSeek' : '主模型';
      available = settings.search.has_key;
      if (!available || mode === 'off') forceSearch = false;
      render();
    },
  };
})();
