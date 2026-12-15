'use strict';
// Amadeus Community 陪伴白噪音与轻 BGM 音轨管理器（纯本地离线 Web Audio API）：
// - 优先加载 assets/audio/ 下的真实开源白噪音（自动无缝交叉循环，无接缝爆音）与 assets/audio/bgm/ 轻 BGM
// - 支持「随场景自动切换」与「手动点播常驻白噪音」（雨声 / 雪风 / 海浪 / 蝉鸣 / 夏夜 / 炉火 / 风铃 / 书店）
// - 场景/频道切换 1.1s 平滑交叉淡入淡出（Crossfade，带取消令牌防重叠泄漏）
// - 角色说话时自动柔和压低环境音与 BGM（Ducking），说完平滑回升
window.AmbientAudio = (() => {
  const TRACK_META = {
    rain:         { label: '窗外细雨', gain: 0.92 },
    snow_wind:    { label: '冬雪微风', gain: 0.85 },
    waves:        { label: '海岸浪声', gain: 0.88 },
    cicadas:      { label: '夏日蝉鸣', gain: 0.62 },
    summer_night: { label: '夏夜虫鸣', gain: 0.78 },
    fireplace:    { label: '暖室炉火', gain: 0.90 },
    wind_chimes:  { label: '窗边风铃', gain: 0.52 },
    cafe:         { label: '书店轻语', gain: 0.72 },
    indoor_day:   { label: '室内静谧', gain: 0.55 },
    indoor_night: { label: '深夜静室', gain: 0.55 },
    silent:       { label: '静默',     gain: 0.0 },
  };

  const VALID_PRESETS = new Set([
    'auto', 'rain', 'snow_wind', 'waves', 'cicadas',
    'summer_night', 'fireplace', 'wind_chimes', 'cafe', 'indoor_day',
  ]);

  const XFADE_SEC = 1.1;
  const DUCK_LEVEL = 0.72; // 说话时轻柔压低约 28%，不突兀断层

  const state = {
    catalog: { ambient: {}, bgm: [] },
    ctx: null,
    duckGain: null,
    ambientMaster: null,
    bgmMaster: null,
    enabled: true,
    volume: 0.35,
    preset: 'auto',
    bgmEnabled: false,
    bgmVolume: 0.22,
    bgmTrackId: '',
    bgmMode: 'order', // 'order' | 'shuffle' | 'single'
    bgmAudio: null,
    bgmTrackGain: null,
    bgmFadeTimer: null,
    onBgmChange: null,
    duckReasons: new Set(),
    scene: 'living_room',
    lighting: 'afternoon',
    sceneAmbient: null,
    resolvedTrack: 'indoor_day',
    ambientToken: 0,
    bgmToken: 0,
    activeAmbient: null, // { trackId, gainNode, stop() }
    activeBgm: null,     // { sourceLabel, gainNode, stop() }
    bufferCache: new Map(),
    pendingUnlock: false,
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function ensureContext() {
    if (!state.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const ctx = new AC();
      const duckGain = ctx.createGain();
      duckGain.gain.value = state.duckReasons.size > 0 ? DUCK_LEVEL : 1.0;
      duckGain.connect(ctx.destination);

      const ambientMaster = ctx.createGain();
      ambientMaster.gain.value = state.enabled ? state.volume : 0;
      ambientMaster.connect(duckGain);

      const bgmMaster = ctx.createGain();
      bgmMaster.gain.value = state.bgmEnabled ? state.bgmVolume : 0;
      bgmMaster.connect(duckGain);

      const bgmTrackGain = ctx.createGain();
      bgmTrackGain.gain.value = 1.0;
      bgmTrackGain.connect(bgmMaster);

      const bgmAudio = new Audio();
      bgmAudio.preload = 'auto';
      bgmAudio.addEventListener('ended', () => {
        if (!state.bgmEnabled || state.bgmMode === 'single') return;
        stepBgm(1);
      });
      const bgmMediaSrc = ctx.createMediaElementSource(bgmAudio);
      bgmMediaSrc.connect(bgmTrackGain);

      state.ctx = ctx;
      state.duckGain = duckGain;
      state.ambientMaster = ambientMaster;
      state.bgmMaster = bgmMaster;
      state.bgmTrackGain = bgmTrackGain;
      state.bgmAudio = bgmAudio;
    }
    if (state.ctx.state === 'suspended') {
      state.ctx.resume().catch(() => {});
      if (!state.pendingUnlock) {
        state.pendingUnlock = true;
        const unlock = () => {
          state.pendingUnlock = false;
          if (state.ctx && state.ctx.state === 'suspended') {
            state.ctx.resume().catch(() => {});
          }
          window.removeEventListener('pointerdown', unlock, true);
          window.removeEventListener('keydown', unlock, true);
        };
        window.addEventListener('pointerdown', unlock, true);
        window.addEventListener('keydown', unlock, true);
      }
    }
    return state.ctx;
  }

  function rampParam(param, target, sec, from) {
    if (!state.ctx || !param) return;
    const now = state.ctx.currentTime;
    try {
      if (Number.isFinite(from)) {
        param.cancelScheduledValues(now);
        param.value = from;
        param.setValueAtTime(from, now);
      } else if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(now);
      } else {
        const cur = param.value;
        param.cancelScheduledValues(now);
        param.setValueAtTime(cur, now);
      }
      param.linearRampToValueAtTime(target, now + Math.max(0.02, sec));
    } catch (_) {
      param.value = target;
    }
  }

  // 把首尾 1.2s 做等功率交叉融合，保证任意本地 MP3/OGG 都能无限无缝循环零咔嗒声
  function makeSeamlessLoopBuffer(ctx, srcBuf) {
    const sr = srcBuf.sampleRate;
    const len = srcBuf.length;
    const xfade = Math.min(Math.floor(sr * 1.2), Math.floor(len * 0.22));
    if (xfade < Math.floor(sr * 0.15) || len <= xfade * 2) return srcBuf;
    const outLen = len - xfade;
    const out = ctx.createBuffer(srcBuf.numberOfChannels, outLen, sr);
    for (let ch = 0; ch < srcBuf.numberOfChannels; ch++) {
      const inp = srcBuf.getChannelData(ch);
      const dst = out.getChannelData(ch);
      for (let i = 0; i < outLen; i++) {
        dst[i] = inp[i];
      }
      for (let i = 0; i < xfade; i++) {
        const t = i / xfade;
        const wIn = Math.sin(t * Math.PI * 0.5);
        const wOut = Math.cos(t * Math.PI * 0.5);
        dst[i] = inp[i] * wIn + inp[outLen + i] * wOut;
      }
    }
    return out;
  }

  function decodeAudio(ctx, arrayBuf) {
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(arrayBuf, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }

  async function loadCachedBuffer(ctx, url) {
    if (!url) return null;
    if (state.bufferCache.has(url)) return state.bufferCache.get(url);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('Audio fetch failed: ' + resp.status);
    const arr = await resp.arrayBuffer();
    const raw = await decodeAudio(ctx, arr);
    const seamless = makeSeamlessLoopBuffer(ctx, raw);
    state.bufferCache.set(url, seamless);
    return seamless;
  }

  // 柔和程序化底噪兜底（用于「室内静谧」「深夜静室」或本地音频缺失时的温暖声景，绝无刺耳电子味）
  function createProceduralAmbient(ctx, trackId) {
    const outGain = ctx.createGain();
    const sr = ctx.sampleRate;
    const durSec = 4;
    const len = sr * durSec;
    const noiseBuf = ctx.createBuffer(2, len, sr);

    // 生成暖色粉红/布朗混合噪声
    for (let ch = 0; ch < 2; ch++) {
      const data = noiseBuf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        const pink = (b0 + b1 + b2 + white * 0.02) * 0.45;
        last = (last + 0.02 * white) / 1.02;
        data[i] = trackId === 'rain' ? pink : (last * 1.8 + pink * 0.35);
      }
    }
    const seamlessNoise = makeSeamlessLoopBuffer(ctx, noiseBuf);
    const src = ctx.createBufferSource();
    src.buffer = seamlessNoise;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    let lfo = null;
    let lfoGain = null;

    if (trackId === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1050;
      filter.Q.value = 0.55;
      outGain.gain.value = 0.42;
    } else if (trackId === 'waves') {
      filter.type = 'lowpass';
      filter.frequency.value = 480;
      outGain.gain.value = 0.45;
      lfo = ctx.createOscillator();
      lfo.frequency.value = 0.12;
      lfoGain = ctx.createGain();
      lfoGain.gain.value = 220;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
    } else if (trackId === 'snow_wind') {
      filter.type = 'lowpass';
      filter.frequency.value = 340;
      outGain.gain.value = 0.36;
      lfo = ctx.createOscillator();
      lfo.frequency.value = 0.09;
      lfoGain = ctx.createGain();
      lfoGain.gain.value = 110;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
    } else {
      // indoor_day / indoor_night：极克制暖室空气感，用于安静的室内场景
      filter.type = 'lowpass';
      filter.frequency.value = trackId === 'indoor_night' ? 210 : 280;
      outGain.gain.value = trackId === 'indoor_night' ? 0.22 : 0.18;
    }

    src.connect(filter);
    filter.connect(outGain);
    src.start();

    return {
      node: outGain,
      stop() {
        try { src.stop(); } catch (_) {}
        try { src.disconnect(); } catch (_) {}
        try { filter.disconnect(); } catch (_) {}
        if (lfo) { try { lfo.stop(); lfo.disconnect(); } catch (_) {} }
        if (lfoGain) { try { lfoGain.disconnect(); } catch (_) {} }
        try { outGain.disconnect(); } catch (_) {}
      },
    };
  }

  // 程序化极轻暖色环境长音和弦（当 assets/audio/bgm/ 未放置自定义曲目时作为轻 BGM 兜底）
  function createProceduralBgm(ctx) {
    const outGain = ctx.createGain();
    outGain.gain.value = 0.55;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    filter.Q.value = 0.6;
    filter.connect(outGain);

    // 温柔夜间 Lo-Fi 和弦进行：Fmaj7 -> Em7 -> Dm9 -> Cmaj7
    const chords = [
      [174.61, 220.00, 261.63, 329.63],
      [164.81, 196.00, 246.94, 293.66],
      [146.83, 220.00, 261.63, 329.63],
      [130.81, 196.00, 246.94, 329.63],
    ];
    let step = 0;
    let stopped = false;
    const liveNodes = new Set();

    function playChord() {
      if (stopped || !state.ctx) return;
      const now = ctx.currentTime;
      const notes = chords[step % chords.length];
      step++;
      for (const freq of notes) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.045, now + 1.8);
        g.gain.setValueAtTime(0.042, now + 4.4);
        g.gain.linearRampToValueAtTime(0.0001, now + 6.4);
        osc.connect(g);
        g.connect(filter);
        osc.start(now);
        osc.stop(now + 6.5);
        liveNodes.add(osc);
        osc.onended = () => {
          liveNodes.delete(osc);
          try { osc.disconnect(); g.disconnect(); } catch (_) {}
        };
      }
    }

    playChord();
    const timer = setInterval(playChord, 5800);

    return {
      node: outGain,
      stop() {
        stopped = true;
        clearInterval(timer);
        for (const osc of liveNodes) {
          try { osc.stop(); osc.disconnect(); } catch (_) {}
        }
        liveNodes.clear();
        try { filter.disconnect(); outGain.disconnect(); } catch (_) {}
      },
    };
  }

  function resolveAutoTrack(scene, lighting, sceneAmbient) {
    if (scene === 'studio') return 'silent';
    if (lighting === 'rain') return 'rain';
    if (lighting === 'snow') return 'snow_wind';
    if (scene === 'seaside_beach' || scene === 'seaside_ryokan') return 'waves';
    if (sceneAmbient === 'cicadas' && lighting === 'night') return 'summer_night';
    if (sceneAmbient === 'indoor_day' || sceneAmbient === 'indoor_night') {
      return lighting === 'night' ? 'indoor_night' : 'indoor_day';
    }
    if (sceneAmbient && Object.hasOwn(TRACK_META, sceneAmbient)) return sceneAmbient;
    if (lighting === 'night') return 'indoor_night';
    return 'indoor_day';
  }

  function resolveCurrentTrack() {
    if (state.preset && state.preset !== 'auto' && Object.hasOwn(TRACK_META, state.preset)) {
      return state.preset;
    }
    return resolveAutoTrack(state.scene, state.lighting, state.sceneAmbient);
  }

  function fadeOutEntry(entry, sec = XFADE_SEC) {
    if (!entry) return;
    rampParam(entry.gainNode.gain, 0.0, sec);
    const cleanupMs = Math.round(sec * 1000) + 120;
    setTimeout(() => {
      try { entry.stop(); } catch (_) {}
      try { entry.gainNode.disconnect(); } catch (_) {}
    }, cleanupMs);
  }

  async function syncAmbientTrack(forceRestart = false) {
    const nextTrack = resolveCurrentTrack();
    state.resolvedTrack = nextTrack;

    if (!state.enabled || nextTrack === 'silent') {
      state.ambientToken++;
      if (state.activeAmbient) {
        const old = state.activeAmbient;
        state.activeAmbient = null;
        fadeOutEntry(old, 0.5);
      }
      return;
    }

    const token = ++state.ambientToken;
    if (!forceRestart && state.activeAmbient && state.activeAmbient.trackId === nextTrack) {
      return;
    }

    const ctx = ensureContext();
    if (!ctx) return;

    const url = state.catalog.ambient && state.catalog.ambient[nextTrack];
    let buffer = null;
    if (url) {
      try {
        buffer = await loadCachedBuffer(ctx, url);
      } catch (err) {
        console.warn('[AmbientAudio] 本地音频加载失败，使用柔化底噪兜底:', nextTrack, err);
      }
    }
    if (token !== state.ambientToken || !state.enabled) return;

    const trackGain = ctx.createGain();
    trackGain.gain.setValueAtTime(0.0, ctx.currentTime);
    trackGain.connect(state.ambientMaster);

    let stopFn;
    if (buffer) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(trackGain);
      src.start();
      stopFn = () => {
        try { src.stop(); } catch (_) {}
        try { src.disconnect(); } catch (_) {}
      };
    } else {
      const proc = createProceduralAmbient(ctx, nextTrack);
      proc.node.connect(trackGain);
      stopFn = () => proc.stop();
    }

    const prev = state.activeAmbient;
    state.activeAmbient = { trackId: nextTrack, gainNode: trackGain, stop: stopFn };
    const targetLevel = (TRACK_META[nextTrack] && TRACK_META[nextTrack].gain) || 0.85;
    rampParam(trackGain.gain, targetLevel, XFADE_SEC, 0.0);
    if (prev) fadeOutEntry(prev, XFADE_SEC);
  }

  function getBgmList() {
    return Array.isArray(state.catalog.bgm) ? state.catalog.bgm : [];
  }

  function findBgmIndex(trackId) {
    const list = getBgmList();
    if (!list.length) return -1;
    if (trackId) {
      const idx = list.findIndex((t) => t.id === trackId);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  function notifyBgmChange() {
    if (typeof state.onBgmChange === 'function') {
      try { state.onBgmChange(getState()); } catch (_) {}
    }
  }

  async function syncBgmTrack(forceSwitch = false) {
    clearTimeout(state.bgmFadeTimer);
    if (!state.bgmEnabled) {
      state.bgmToken++;
      if (state.activeBgm) {
        const old = state.activeBgm;
        state.activeBgm = null;
        fadeOutEntry(old, 0.5);
      }
      if (state.bgmAudio && state.bgmTrackGain) {
        rampParam(state.bgmTrackGain.gain, 0.0, 0.4);
        state.bgmFadeTimer = setTimeout(() => {
          if (!state.bgmEnabled && state.bgmAudio) {
            try { state.bgmAudio.pause(); } catch (_) {}
          }
        }, 440);
      }
      notifyBgmChange();
      return;
    }

    const ctx = ensureContext();
    if (!ctx) return;
    const list = getBgmList();

    // 优先用轻量流式 <audio> + MediaElementSource 播放 assets/audio/bgm/ 真实曲目（低内存、切歌零卡顿、共用 Ducking 总线）
    if (list.length && state.bgmAudio && state.bgmTrackGain) {
      if (state.activeBgm) {
        const old = state.activeBgm;
        state.activeBgm = null;
        fadeOutEntry(old, 0.4);
      }
      const idx = findBgmIndex(state.bgmTrackId);
      const track = list[idx];
      state.bgmTrackId = track.id;
      const sameUrl = state.bgmAudio.dataset.trackId === track.id;
      state.bgmAudio.loop = state.bgmMode === 'single';

      if (sameUrl && !forceSwitch && !state.bgmAudio.paused) {
        rampParam(state.bgmTrackGain.gain, 1.0, 0.45);
        notifyBgmChange();
        return;
      }

      const token = ++state.bgmToken;
      const startPlay = () => {
        if (token !== state.bgmToken || !state.bgmEnabled || !state.bgmAudio) return;
        if (!sameUrl || forceSwitch) {
          state.bgmAudio.dataset.trackId = track.id;
          state.bgmAudio.src = track.url;
          state.bgmAudio.currentTime = 0;
        }
        state.bgmAudio.loop = state.bgmMode === 'single';
        const p = state.bgmAudio.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        rampParam(state.bgmTrackGain.gain, 1.0, 0.65, 0.0);
        notifyBgmChange();
      };

      if (!state.bgmAudio.paused && !sameUrl) {
        rampParam(state.bgmTrackGain.gain, 0.0, 0.24);
        state.bgmFadeTimer = setTimeout(startPlay, 260);
      } else {
        startPlay();
      }
      return;
    }

    // assets/audio/bgm/ 为空时的极轻柔和弦环境音兜底
    if (state.activeBgm) return;
    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.0, ctx.currentTime);
    gainNode.connect(state.bgmMaster);
    const proc = createProceduralBgm(ctx);
    proc.node.connect(gainNode);
    state.activeBgm = { sourceLabel: '柔和环境长音', gainNode, stop: () => proc.stop() };
    rampParam(gainNode.gain, 1.0, 1.2, 0.0);
    notifyBgmChange();
  }

  function stepBgm(delta) {
    const list = getBgmList();
    if (!list.length) return;
    const curIdx = findBgmIndex(state.bgmTrackId);
    let nextIdx;
    if (state.bgmMode === 'shuffle' && list.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * list.length);
      } while (nextIdx === curIdx);
    } else {
      nextIdx = (curIdx + delta + list.length) % list.length;
    }
    state.bgmTrackId = list[nextIdx].id;
    if (state.bgmEnabled) {
      syncBgmTrack(true);
    } else {
      notifyBgmChange();
    }
  }

  function setBgmTrack(trackId, autoPlay = false) {
    const list = getBgmList();
    if (!list.length) return;
    const idx = findBgmIndex(trackId);
    state.bgmTrackId = list[idx].id;
    if (autoPlay && !state.bgmEnabled) {
      state.bgmEnabled = true;
      if (state.bgmMaster) rampParam(state.bgmMaster.gain, state.bgmVolume, 0.35);
    }
    if (state.bgmEnabled) {
      syncBgmTrack(true);
    } else {
      notifyBgmChange();
    }
  }

  function setBgmMode(mode) {
    const next = ['order', 'shuffle', 'single'].includes(mode) ? mode : 'order';
    state.bgmMode = next;
    if (state.bgmAudio) {
      state.bgmAudio.loop = next === 'single';
    }
    notifyBgmChange();
  }

  function init(audioCatalog, opts = {}) {
    state.catalog = {
      ambient: (audioCatalog && audioCatalog.ambient) || {},
      bgm: Array.isArray(audioCatalog && audioCatalog.bgm) ? audioCatalog.bgm : [],
    };
    if (typeof opts.enabled === 'boolean') state.enabled = opts.enabled;
    if (Number.isFinite(opts.volume)) state.volume = clamp(opts.volume, 0, 1);
    if (typeof opts.preset === 'string' && VALID_PRESETS.has(opts.preset)) state.preset = opts.preset;
    if (typeof opts.bgmEnabled === 'boolean') state.bgmEnabled = opts.bgmEnabled;
    if (Number.isFinite(opts.bgmVolume)) state.bgmVolume = clamp(opts.bgmVolume, 0, 1);
    if (typeof opts.bgmTrack === 'string') state.bgmTrackId = opts.bgmTrack;
    if (typeof opts.bgmMode === 'string' && ['order', 'shuffle', 'single'].includes(opts.bgmMode)) state.bgmMode = opts.bgmMode;
    if (typeof opts.onBgmChange === 'function') state.onBgmChange = opts.onBgmChange;
    if (opts.scene) state.scene = opts.scene;
    if (opts.lighting) state.lighting = opts.lighting;
    if (opts.sceneAmbient !== undefined) state.sceneAmbient = opts.sceneAmbient;

    const list = getBgmList();
    if (list.length && findBgmIndex(state.bgmTrackId) >= 0) {
      state.bgmTrackId = list[findBgmIndex(state.bgmTrackId)].id;
    }

    syncAmbientTrack(true);
    syncBgmTrack(false);
  }

  function setSceneContext(scene, lighting, sceneAmbient = null) {
    state.scene = scene || state.scene;
    state.lighting = lighting || state.lighting;
    state.sceneAmbient = sceneAmbient || null;
    if (state.preset === 'auto') {
      syncAmbientTrack(false);
    }
  }

  function setEnabled(on) {
    state.enabled = !!on;
    if (state.ambientMaster) {
      rampParam(state.ambientMaster.gain, state.enabled ? state.volume : 0, 0.35);
    }
    syncAmbientTrack(false);
  }

  function setVolume(vol) {
    state.volume = clamp(Number(vol) || 0, 0, 1);
    if (state.ambientMaster && state.enabled) {
      rampParam(state.ambientMaster.gain, state.volume, 0.08);
    }
  }

  function setPreset(preset) {
    const next = VALID_PRESETS.has(preset) ? preset : 'auto';
    state.preset = next;
    syncAmbientTrack(false);
  }

  function setBgmEnabled(on) {
    state.bgmEnabled = !!on;
    if (state.bgmMaster) {
      rampParam(state.bgmMaster.gain, state.bgmEnabled ? state.bgmVolume : 0, 0.45);
    }
    syncBgmTrack();
  }

  function setBgmVolume(vol) {
    state.bgmVolume = clamp(Number(vol) || 0, 0, 1);
    if (state.bgmMaster && state.bgmEnabled) {
      rampParam(state.bgmMaster.gain, state.bgmVolume, 0.08);
    }
  }

  function setDucking(active, reason = 'default') {
    const key = String(reason || 'default');
    const wasDucked = state.duckReasons.size > 0;
    if (active) {
      state.duckReasons.add(key);
    } else if (key === '*') {
      state.duckReasons.clear();
    } else {
      state.duckReasons.delete(key);
    }
    const next = state.duckReasons.size > 0;
    if (next === wasDucked) return;
    if (state.duckGain) {
      rampParam(state.duckGain.gain, next ? DUCK_LEVEL : 1.0, next ? 0.42 : 0.85);
    }
  }

  function getState() {
    const meta = TRACK_META[state.resolvedTrack] || { label: state.resolvedTrack };
    const bgmList = getBgmList();
    const curBgm = bgmList.length ? bgmList[findBgmIndex(state.bgmTrackId)] : null;
    return {
      enabled: state.enabled,
      volume: state.volume,
      preset: state.preset,
      resolvedTrack: state.resolvedTrack,
      trackLabel: state.enabled ? meta.label : '已关闭',
      bgmEnabled: state.bgmEnabled,
      bgmVolume: state.bgmVolume,
      bgmTrackId: curBgm ? curBgm.id : '',
      bgmMode: state.bgmMode,
      bgmCount: bgmList.length,
      bgmSource: curBgm ? curBgm.name : (state.activeBgm ? state.activeBgm.sourceLabel : '柔和环境长音'),
      ducked: state.duckReasons.size > 0,
      duckReasons: [...state.duckReasons],
      hasLocalTrack: Boolean(state.catalog.ambient && state.catalog.ambient[state.resolvedTrack]),
      availableLocalTracks: Object.keys(state.catalog.ambient || {}),
    };
  }

  return {
    init,
    setSceneContext,
    setEnabled,
    setVolume,
    setPreset,
    setBgmEnabled,
    setBgmVolume,
    setBgmTrack,
    setBgmMode,
    nextBgm: () => stepBgm(1),
    prevBgm: () => stepBgm(-1),
    setDucking,
    getState,
    TRACK_META,
  };
})();
