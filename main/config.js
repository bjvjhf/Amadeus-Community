'use strict';
// Amadeus Community 独立配置：%APPDATA%\AmadeusCommunity\profiles\id-<id>\settings.json
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./jsonFile');

// Keep browser storage, backups, settings and API calls in one independent profile.
const testing = app.commandLine.hasSwitch('community-test');
const {card:active, live2d, voice} = require('./characterReader').read(testing ?
  path.join(app.getPath('appData'),'sample-card.json') : undefined);
let profile = app.getPath('appData');
for (const segment of ['AmadeusCommunity','profiles','id-'+active.id]) {
  const parent=profile;
  profile=path.join(parent,segment);
  if (!fs.existsSync(profile)) fs.mkdirSync(profile);
  if (!fs.lstatSync(profile).isDirectory() ||
      path.relative(fs.realpathSync(parent),fs.realpathSync(profile))!==segment)
    throw Error('需要独立的普通用户资料目录');
}
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.setAppUserModelId('Amadeus.Community');

const DEFAULTS = {
  deepseek: {
    base_url: 'https://api.deepseek.com',
    api_key: '',
    model: 'deepseek-flash',
    temperature: 0.8,
    thinking: 'off',
  },
  aux_llm: {
    enabled: false,
    base_url: 'https://api.deepseek.com',
    api_key: '',
    model: 'deepseek-flash',
    thinking: 'off',
  },
  fish: {
    url: 'https://api.fish.audio/v1/tts',
    api_key: '',
    model: 's3-pro-free',
    reference_id: voice?.reference_id || '',
  },
  asr: {
    base_url: 'https://api.siliconflow.cn/v1',
    api_key: '',
    model: 'FunAudioLLM/SenseVoiceSmall',
  },
  search: { api_key: '' },
  ui: {
    search_mode: 'manual',
    vision_provider: 'primary',
    subtitle_lang: 'zh', // zh | zh_only | both | ja | off
    subtitle_size: 'standard', // small | standard | large
    subtitle_sync: 'sync', // sync | brief | instant
    voice_enabled: false,
    stage_aside: true,
    link_cues: false,
    parameter_acting: false,
    follow_scene: 'off',
    follow_outfit: 'off',
    ai_tidy_memory: false,
    outfit: 'normal',
    scene: 'living_room',
    lighting: 'afternoon',
    camera: 'bust',
    ambient_enabled: false,
    ambient_volume: 0.35,
    ambient_preset: 'auto',
    bgm_enabled: false,
    bgm_volume: 0.22,
    bgm_track: '',
    bgm_mode: 'order',
  },
};

const FISH_MODELS = ['s3-pro-free', 's2.1-pro-free', 's3-pro', 'drama-3', 's2.1-pro', 's2-pro', 's1'];

function isFishApi(url) {
  try {
    return new URL(url || DEFAULTS.fish.url).hostname.replace(/\.$/, '') === 'api.fish.audio';
  } catch (_) {
    // 损坏的旧地址不应让设置页面无法打开。
    return true;
  }
}

function checkFishModel(url, model) {
  // 官方接口遇到拼写错误可能回退至付费模型。自定义网关保留自己的模型名。
  if (isFishApi(url) && !FISH_MODELS.includes(model)) {
    throw new Error('Fish Audio 模型名称无效，请在管线设置中选择支持的型号。');
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readJsonSafe(filePath, strict = false) {
  try {
    const obj = JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error();
    if (strict) {
      validateSections(obj);
      for (const section of ['deepseek','aux_llm','fish','asr']) {
        const field = section === 'fish' ? 'url' : 'base_url';
        origin(obj[section]?.[field] || DEFAULTS[section][field]);
      }
    }
    return obj;
  } catch (err) {
    if (strict && err.code !== 'ENOENT') throw new Error('配置无法读取，已保留原文件。请检查 settings.json');
    return {};
  }
}

function validateSections(obj) {
  for (const [section, defaults] of Object.entries(DEFAULTS)) {
    if (!Object.hasOwn(obj, section)) continue;
    const value = obj[section];
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('配置分组无效');
    for (const [key, sample] of Object.entries(defaults)) {
      if (value[key] !== undefined && typeof value[key] !== typeof sample) throw Error('配置字段类型无效');
    }
  }
}

function origin(raw) {
  const url = new URL(raw);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash)
    throw new Error('请填写 HTTPS 或本机回环 HTTP 地址，不含认证信息、查询参数或片段');
  return url.origin;
}

function searchKey(s = load()) {
  if (s.search.api_key) return s.search.api_key;
  for (const provider of [s.aux_llm, s.deepseek]) {
    try {
      if (provider.api_key && origin(provider.base_url) === 'https://api.deepseek.com') return provider.api_key;
    } catch (_) {}
  }
  return '';
}

function deepMerge(base, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      deepMerge(base[k], v);
    } else if (v !== undefined) {
      base[k] = v;
    }
  }
  return base;
}

const services = ['deepseek', 'aux_llm', 'fish', 'asr', 'search'];
let cache = null;
let queue = Promise.resolve();

async function readSettings() {
  const own = readJsonSafe(settingsPath(), true);
  for (const key of services) {
    const section = own[key];
    if (!section) continue;
    if (section.api_key) throw Error('不从明文文件导入密钥');
    if (section.encrypted_key) {
      const data = Buffer.from(section.encrypted_key, 'base64');
      section.api_key = (await safeStorage.decryptStringAsync(data)).result;
      delete section.encrypted_key;
    }
  }
  return own;
}

function activate(own) {
  cache = deepMerge(structuredClone(DEFAULTS), own);
  if (cache.ui.search_mode !== 'off') cache.ui.search_mode = 'manual';
}
async function initialize() {
  try { activate(await readSettings()); }
  catch { activate({unreadable:true}); }
}
function load() {
  if (!cache) throw Error('配置尚未就绪');
  return cache;
}

function getSafePublic() {
  const s = load();
  return {
    unreadable: Boolean(s.unreadable),
    search: { has_key: Boolean(searchKey(s)), dedicated: Boolean(s.search.api_key) },
    deepseek: {
      base_url: s.deepseek.base_url,
      model: s.deepseek.model,
      temperature: s.deepseek.temperature,
      thinking: s.deepseek.thinking,
      has_key: Boolean(s.deepseek.api_key),
    },
    aux_llm: {
      enabled: Boolean(s.aux_llm && s.aux_llm.enabled),
      base_url: (s.aux_llm && s.aux_llm.base_url) || 'https://api.deepseek.com',
      model: (s.aux_llm && s.aux_llm.model) || 'deepseek-flash',
      thinking: (s.aux_llm && ['off', 'disabled', 'low', 'high', 'max'].includes(s.aux_llm.thinking)) ? s.aux_llm.thinking : 'off',
      has_key: Boolean(s.aux_llm && s.aux_llm.api_key),
    },
    fish: {
      url: s.fish.url,
      model: s.fish.model,
      model_options: isFishApi(s.fish.url) ? [...FISH_MODELS] : [],
      reference_id: s.fish.reference_id,
      has_key: Boolean(s.fish.api_key),
    },
    asr: {
      base_url: s.asr.base_url,
      model: s.asr.model,
      has_key: Boolean(s.asr.api_key),
    },
    ui: Object.fromEntries(Object.keys(DEFAULTS.ui).map((key) => [key, s.ui[key]])),
  };
}

function save(patch) {
  const result = queue.then(() => saveOne(patch));
  queue = result.catch(() => {});
  return result;
}

async function saveOne(patch) {
  const own = await readSettings();
  const cleanPatch = structuredClone(patch || {});
  validateSections(cleanPatch);
  for (const [section, values] of Object.entries(cleanPatch)) {
    if (!Object.hasOwn(DEFAULTS,section) || Object.keys(values).some(k => !Object.hasOwn(DEFAULTS[section],k)))
      throw Error('设置字段无效');
    if (typeof values.api_key === 'string') values.api_key = values.api_key.trim();
  }
  for (const sec of ['deepseek', 'aux_llm', 'fish', 'asr', 'search']) {
    const field = sec === 'fish' ? 'url' : 'base_url';
    const update = cleanPatch[sec];
    if (sec !== 'search' && update && Object.hasOwn(update, field)) {
      const before = own[sec]?.[field] || DEFAULTS[sec][field];
      const after = update[field] || DEFAULTS[sec][field];
      origin(after);
      if (own[sec]?.api_key && !update.api_key?.trim() && origin(after) !== origin(before)) throw Error('跨站更改地址请重新填写对应密钥');
    }
    if (cleanPatch[sec] && cleanPatch[sec].api_key === '') {
      delete cleanPatch[sec].api_key;
    }
  }
  const nextOwn = deepMerge(own, cleanPatch);
  if (nextOwn.ui?.search_mode && nextOwn.ui.search_mode !== 'off') nextOwn.ui.search_mode = 'manual';
  if (cleanPatch.fish) {
    checkFishModel(nextOwn.fish.url, nextOwn.fish.model ?? DEFAULTS.fish.model);
  }
  const stored = structuredClone(nextOwn);
  for (const key of services) {
    const section = stored[key];
    if (!section) continue;
    if (section.api_key) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw Error('系统密钥保护不可用，未保存');
      section.encrypted_key = (await safeStorage.encryptStringAsync(section.api_key)).toString('base64');
    }
    delete section.api_key;
  }
  writeJsonAtomic(settingsPath(), stored);
  activate(nextOwn);
  return getSafePublic();
}

module.exports = { active, live2d, testing, initialize, load, save, getSafePublic, settingsPath, checkFishModel, searchKey };
