'use strict';
// 硅基流动 SenseVoiceSmall 语音转写
const { net } = require('electron');
const { load: loadSettings } = require('./config');

async function transcribe(wavBuffer, signal) {
  const s = loadSettings().asr || {};
  if (!s.api_key) throw new Error('ASR API Key 未配置（请前往「管线设置」填写）');
  if (wavBuffer.length > 50000000) throw Error('录音过长，请缩短后重试');
  const form = new FormData();
  form.append('model', s.model || 'FunAudioLLM/SenseVoiceSmall');
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
  const base = (s.base_url || 'https://api.siliconflow.cn/v1').replace(/\/+$/, '');
  const url = base + (base.endsWith('/v1') ? '' : '/v1') + '/audio/transcriptions';
  const res = await net.fetch(url, {
    redirect: 'error',
    method: 'POST',
    headers: { Authorization: `Bearer ${s.api_key}` },
    body: form,
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  });
  if (!res.ok) throw new Error(`ASR HTTP ${res.status}`);
  const data = await res.json();
  if (typeof data?.text !== 'string') throw Error('无效的转写结果');
  const clean = data.text.replace(/<\|[^|>]+\|>/g, '').trim();
  return { text: clean };
}

module.exports = { transcribe };
