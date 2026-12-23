'use strict';
// Amadeus Community 桌面主控制器：
// 串联 Live2D、居家实景、多会话对话、长期记忆与纯陪伴。
(() => {
  const $ = (id) => document.getElementById(id);
  const DEFAULT_OUTFIT_GROUPS = [{ id:'classic', label:'默认' }];
  const DEFAULT_OUTFITS = {normal:{label:'默认',short:'默认',stage:'DEFAULT',group:'classic'}};
  let outfitGroups = [...DEFAULT_OUTFIT_GROUPS];
  let outfitsCatalog = { ...DEFAULT_OUTFITS };
  let activeOutfitGroup = 'classic';
  const preloadedSceneUrls = new Map();
  let bgTransitionToken = 0;
  let hasInitialScene = false;
  let audioSaveTimer = null;
  let audioPatch = {};
  let micGeneration = 0;
  let transcribing = false;
  let speakingReply = 0;
  let moreAudio = false;
  let activeCaption = null;

  const appState = {
    paths: null,
    character: null,
    settings: null,
    activeTab: 'chat',
    scene: 'living_room',
    lighting: 'afternoon',
    outfit: 'normal',
    camera: 'bust',
    voiceEnabled: true,
    stageAside: true,
    subtitleLang: 'zh',
    theatreMode: false,
    ambientEnabled: true,
    ambientVolume: 0.35,
    ambientPreset: 'auto',
    bgmEnabled: false,
    bgmVolume: 0.22,
    bgmTrack: '',
    bgmMode: 'order',

    // 多会话状态
    sessions: [],
    currentSessionId: null,
    chatBusy: false,
    replyCounter: Date.now() * 1000,
    activeReplyId: 0,
    pendingReplyEl: null,
    subtitleMessage: null,
    lastJa: '',
    lastZh: '',
    lastAside: '',

    // 长期记忆
    memories: [],

    // 麦克风录音
    micActive: null,
    micOpening: false,
    micCancelPending: false,
  };

  const followStage = window.StageFollow({
    state:appState, preload:preloadSceneImage, save:saveUiPatch,
    setScene:id => applyScene(id, false, {applySceneCamera:false}),
    setOutfit:applyOutfit,
  });

  // ── 音频时间线（与 Amadeus 1.0 同款 40ms 交叉淡化 + 停顿闸门）────
  let currentTtsEpoch = 0;
  let currentTtsBatch = 0;
  let releaseDuckTimer;
  function speechDucking(active, betweenClips = false) {
    clearTimeout(releaseDuckTimer);
    if (betweenClips) {
      // Keep background audio steady across a short decode gap. Long waits release it.
      releaseDuckTimer = setTimeout(() => window.AmbientAudio?.setDucking(false, 'tts'), 420);
    } else {
      window.AmbientAudio?.setDucking(active, 'tts');
    }
  }
  const sync = window.SpeechSync;
  // Use the original Japanese anchor once. Translation, scrolling and subtitle redraws never replay it.
  function cueAt(meta, index) {
    const step = meta.steps[index];
    if (!step || step.note < 0 || step.note <= (meta.lastCue ?? -1)) return;
    meta.lastCue = step.note;
    if (appState.stageAside && step.first == null) window.StageL2D.cueAside(meta.notesJa[step.note]);
  }
  const timeline = window.AudioTimeline.create({
    async beforeStart(item, signal) {
      const meta = replyMeta.get(speakingReply);
      if (!meta || meta.started || activeCaption?.meta !== meta) return;
      const index = item.pages?.[0]?.id ?? 0;
      const page = meta.steps[index]?.page ?? 0;
      await sync.wait(meta, page, signal, () => setStatus('busy', '正在等首句中文…'));
      if (signal.aborted || activeCaption?.meta !== meta || meta !== replyMeta.get(speakingReply)) return;
      // Paint the first line during the audio scheduler's short lead time.
      meta.primed = true;
      activeCaption.index = index;
      refreshSpokenCaption();
    },
    prepareSpeech: (item, buffer) => window.StageL2D.prepareSpeech(item, buffer),
    onStart(item, index, track) {
      setStatus('speaking', '角色说话中');
      const meta = replyMeta.get(speakingReply);
      window.StageL2D.setSpeaking(true, item.emotion || 'neutral', {
        continuation: Boolean(meta?.started), track, tone:item.beats?.[0]?.tone
      });
      if (meta) {
        meta.started = true;
        sync.mark(meta, 'start');
        meta.pendingPreviewCommit = false;
        if (appState.subtitleMessage === meta.msgObj) {
          activeCaption = { meta, index: item.pages?.[0]?.id ?? item.segment ?? index };
          cueAt(meta, activeCaption.index);
          refreshSpokenCaption();
        }
      }
      speechDucking(true);
      window.amadeus2.ttsPlayed({ epoch: currentTtsEpoch, batchId: currentTtsBatch, phase: 'start', index, text: item.text, emotion: item.emotion });
    },
    onCaption(index) {
      if (!activeCaption || activeCaption.meta !== replyMeta.get(speakingReply) ||
          activeCaption.meta.msgObj !== appState.subtitleMessage || index <= activeCaption.index) return;
      activeCaption.index = index;
      cueAt(activeCaption.meta, index);
      refreshSpokenCaption();
    },
    onDone(decodeFailures) {
      window.StageL2D.setSpeaking(false, null, { more: moreAudio });
      speechDucking(false, moreAudio);
      window.amadeus2.ttsPlayed({ epoch: currentTtsEpoch, batchId: currentTtsBatch, phase: 'end', decodeFailures });
      if (moreAudio) setStatus('busy', '等待后续配音…');
      else setStatus('ready', '在线待机');
    },
  });

  let statusTimer;
  function setStatus(kind, text) {
    const badge = $('statusBadge');
    badge.className = 'status-badge' + (kind === 'busy' ? ' busy' : kind === 'speaking' ? ' speaking' : '');
    $('statusText').textContent = text;
    clearTimeout(statusTimer);
    badge.hidden = kind === 'ready' && (text.startsWith('在线待机') || text === '待机');
    if (!badge.hidden && kind === 'ready') statusTimer = setTimeout(() => { badge.hidden = true; }, 4600);
    const recording = $('micBtn').classList.contains('recording');
    $('micBtn').setAttribute('aria-pressed', String(recording));
    $('micBtn').setAttribute('aria-label', recording ? '结束录音并发送' : '开始录音');
    $('stopSpeakBtn').hidden = kind === 'ready' && !appState.chatBusy && !recording;
    $('sendBtn').hidden = appState.chatBusy || recording || transcribing;
  }

  const lightLabels = { morning: '清晨', noon: '正午', afternoon: '午后', dusk: '黄昏', night: '夜晚', rain: '雨天', snow: '雪天' };
  function updateStageMeta() {
    const sceneName = appState.paths?.scenes[appState.scene]?.stageLabel || 'STAGE';
    const outfitName = outfitsCatalog[appState.outfit]?.stage || outfitsCatalog.normal?.stage || 'CASUAL';
    const lightName = appState.lighting.toUpperCase();
    $('stageMeta').textContent = `AMADEUS · ${outfitName} · ${sceneName} · ${lightName}`;
    const room = appState.paths?.scenes[appState.scene];
    if (room) {
      const place = room.label.split(' · ')[0];
      $('locationLabel').textContent = appState.scene === 'studio' ? '纯黑舞台' : place + ' · ' + lightLabels[appState.lighting];
      $('locationBtn').title = sceneLabel(appState.scene, room) + ' · 切换场景、时段与天气';
    }
  }

  function syncSubtitleModeUi() {
    const mode = appState.subtitleLang || 'zh';
    const btn = $('subtitleToggleBtn');
    if (btn) {
      const labels = {
        zh: '字幕：双语',
        zh_only: '字幕：仅中',
        both: '字幕：日中',
        ja: '字幕：日文',
        off: '字幕：隐藏',
      };
      btn.textContent = labels[mode] || '字幕：双语';
      btn.classList.toggle('active', mode !== 'off');
    }
    if ($('cfgSubLang') && $('cfgSubLang').value !== mode) {
      $('cfgSubLang').value = mode;
    }
  }

  function refreshSpokenCaption() {
    setSubtitle(appState.lastJa, appState.lastZh, appState.lastAside, appState.subtitleMessage);
  }

  // Hold the last audible line. Only revert to text mode if playback never began.
  function cancelPendingCaption() {
    if (activeCaption && !activeCaption.meta.started) {
      activeCaption = null;
      refreshSpokenCaption();
    }
  }

  const translationFailures = new WeakSet();

  function setSubtitle(ja, zh, aside = '', message = null) {
    // 仅当前占用舞台的那条消息可以用迟到的译文更新字幕。
    if (activeCaption && activeCaption.meta.msgObj !== message) activeCaption = null;
    appState.subtitleMessage = message;
    appState.lastJa = ja || '';
    appState.lastZh = zh || '';
    appState.lastAside = aside || '';
    window.CaptionView.render({
      message, active: activeCaption, mode: appState.subtitleLang || 'zh',
      ja: appState.lastJa, zh: appState.lastZh, note: appState.lastAside,
      failed: translationFailures.has(message) || activeCaption?.meta.syncTimeout,
    });
    if (activeCaption?.meta.primed && zh && !['ja','off'].includes(appState.subtitleLang) &&
        !$('captionText').hidden && !$('subtitle').classList.contains('empty')) {
      sync.mark(activeCaption.meta, 'visible');
    }
  }

  // ── 实景房间与原画光影保护（含预载与平滑淡切） ──────────────────
  function preloadSceneImage(url) {
    if (!url) return Promise.resolve(false);
    if (preloadedSceneUrls.has(url)) return preloadedSceneUrls.get(url);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (typeof img.decode === 'function') img.decode().then(() => resolve(true), () => resolve(false));
        else resolve(true);
      };
      img.onerror = () => resolve(false);
      img.src = url;
    });
    preloadedSceneUrls.set(url, p);
    p.then(ok => { if (!ok) preloadedSceneUrls.delete(url); });
    return p;
  }

  function sceneLabel(id, room) {
    return id === 'studio' ? '纯黑背景' : room.label;
  }

  function buildSceneButtons() {
    const container = $('sceneBtns');
    container.innerHTML = '';
    // 只为进入可见范围的地点加载一张固定预览，切换天气时无需重读整组原画。
    const previews = new IntersectionObserver(entries => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        target.src = target.dataset.preview;
        previews.unobserve(target);
      }
    });
    const entries = Object.entries(appState.paths.scenes);
    const badge = $('sceneCountBadge');
    if (badge) badge.textContent = `${entries.length} 场景`;

    const sections = [
      { key: 'home', title: '居家公寓' },
      { key: 'outing', title: '外出与旅途' },
    ];
    for (const sec of sections) {
      const items = entries.filter(([, room]) => (room.group || 'home') === sec.key);
      if (!items.length) continue;
      const heading = document.createElement('div');
      heading.className = 'scene-group-label';
      heading.textContent = sec.title;
      const grid = document.createElement('div');
      grid.className = 'grid-2';
      for (const [id, room] of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'opt-btn scene-tile';
        button.dataset.scene = id;
        button.title = sceneLabel(id, room);
        const preview = room.urls[room.defaultLighting] || Object.values(room.urls)[0];
        if (id !== 'studio' && preview) {
          const image = new Image();
          image.alt = '';
          image.decoding = 'async';
          image.dataset.preview = preview;
          image.addEventListener('error', () => image.remove(), { once:true });
          button.append(image);
          previews.observe(image);
        }
        const label = document.createElement('span');
        label.textContent = button.title;
        button.append(label);
        button.addEventListener('click', () => {
          followStage.manual('scene');
          const light = room.urls[appState.lighting] ? appState.lighting : room.defaultLighting;
          applyEnvironment(id, light || appState.lighting, true);
        });
        grid.append(button);
      }
      container.append(heading, grid);
    }
  }

  function applyEnvironment(sceneKey, lightKey, persist, opts = {}) {
    const catalog = appState.paths.scenes;
    if (!Object.hasOwn(catalog, sceneKey)) sceneKey = 'living_room';
    if (!document.querySelector('#lightBtns [data-lighting="' + CSS.escape(lightKey) + '"]')) {
      lightKey = catalog[sceneKey].defaultLighting || 'afternoon';
    }

    const prevScene = appState.scene;
    const room = catalog[sceneKey];
    const nativeUrl = room.urls[lightKey];
    const url = nativeUrl || room.urls[room.fallbacks[lightKey]] || room.urls[room.defaultLighting] ||
      Object.values(room.urls)[0] || catalog.living_room?.urls.afternoon;
    const stage = $('stage');
    const bg = $('sceneBg');
    const bgPrev = $('sceneBgPrev');

    const prevBgImage = bg.style.backgroundImage;
    const prevBgPos = bg.style.backgroundPositionX;
    const prevStudio = bg.classList.contains('studio-mode');
    const prevFilter = getComputedStyle(bg).filter;
    const nextBgImage = sceneKey !== 'studio' && url ? 'url(' + JSON.stringify(url) + ')' : 'none';
    const nextBgPos = room.focusX + '%';
    const nextStudio = sceneKey === 'studio';
    const changed = hasInitialScene && (prevBgImage !== nextBgImage || prevStudio !== nextStudio || prevBgPos !== nextBgPos);

    if (changed && bgPrev) {
      bgPrev.style.transition = 'none';
      bgPrev.classList.toggle('studio-mode', prevStudio);
      bgPrev.style.backgroundImage = prevBgImage;
      bgPrev.style.backgroundPositionX = prevBgPos;
      bgPrev.style.filter = prevFilter && prevFilter !== 'none' ? prevFilter : 'none';
      bgPrev.style.opacity = '1';
      void bgPrev.offsetWidth;
    }

    appState.scene = sceneKey;
    appState.lighting = lightKey;
    stage.dataset.scene = sceneKey;
    stage.dataset.lighting = lightKey;
    stage.dataset.nativeLight = nativeUrl ? '1' : '0';
    stage.dataset.outdoor = room.outdoor ? '1' : '0';
    bg.classList.toggle('studio-mode', nextStudio);
    bg.style.backgroundPositionX = nextBgPos;
    bg.style.backgroundImage = nextBgImage;
    const wasInitial = hasInitialScene;
    hasInitialScene = true;

    const token = ++bgTransitionToken;
    const ready = nextStudio ? Promise.resolve() : preloadSceneImage(url);
    if (changed && bgPrev) {
      ready.then(() => {
        if (token !== bgTransitionToken) return;
        requestAnimationFrame(() => {
          if (token !== bgTransitionToken) return;
          bgPrev.style.transition = 'opacity .55s var(--ease)';
          bgPrev.style.opacity = '0';
        });
      });
    } else if (bgPrev) {
      bgPrev.style.transition = 'none';
      bgPrev.style.opacity = '0';
    }

    for (const button of document.querySelectorAll('#sceneBtns button, #lightBtns button')) {
      const selected = button.dataset.scene === sceneKey || button.dataset.lighting === lightKey;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    const curSceneBadge = $('currentSceneBadge');
    if (curSceneBadge) curSceneBadge.textContent = sceneLabel(sceneKey, room);
    $('lightSource').textContent = nextStudio ? '纯黑背景' : nativeUrl ? '独立原画' : '舞台光效';
    $('lightLegend').hidden = nextStudio;
    for (const button of document.querySelectorAll('#lightBtns button')) {
      const key = button.dataset.lighting;
      const native = Boolean(room.urls[key]);
      button.classList.toggle('native', native);
      button.title = lightLabels[key] + (nextStudio ? ' · 纯黑背景' : native ? ' · 独立原画' : ' · 同场景底图配合光效');
      button.setAttribute('aria-label', button.title);
    }
    updateStageMeta();

    // 切换不同房间时平滑衔接该场景的默认机位与微偏移（同房间仅切时段时不打断用户当前镜头）
    if (wasInitial && prevScene !== sceneKey && opts.applySceneCamera !== false) {
      const off = room.cameraOffset || {};
      applyCamera(room.defaultCamera || appState.camera, false, {
        zoom: Number.isFinite(off.zoom) ? off.zoom : 1.0,
        panX: Number.isFinite(off.panX) ? off.panX : 0,
        panY: Number.isFinite(off.panY) ? off.panY : 0,
        durationMs: 620,
      });
    }

    // 联动场景环境白噪音（随场景自动模式下平滑淡切）
    if (window.AmbientAudio) {
      window.AmbientAudio.setSceneContext(sceneKey, lightKey, room.ambient || null);
      syncAmbientUi();
    }

    if (persist) saveUiPatch({ scene: sceneKey, lighting: lightKey });
  }

  function applyScene(sceneKey, persist = true, opts = {}) {
    applyEnvironment(sceneKey, appState.lighting, persist, opts);
  }

  function applyLighting(lightKey, persist = true, opts = {}) {
    followStage.manual();
    applyEnvironment(appState.scene, lightKey, false, opts);
    if (persist) saveUiPatch({ lighting:appState.lighting });
  }

  function initOutfitCatalog() {
    const live2d = appState.character?.live2d || {};
    outfitGroups = Array.isArray(live2d.outfit_groups) && live2d.outfit_groups.length
      ? live2d.outfit_groups
      : [...DEFAULT_OUTFIT_GROUPS];
    const fromCard = live2d.outfits && typeof live2d.outfits === 'object' ? live2d.outfits : {};
    const merged = { ...DEFAULT_OUTFITS, ...fromCard };
    const modelKeys = Object.keys(appState.paths?.models || {});
    for (const key of modelKeys) {
      if (!Object.hasOwn(merged, key)) {
        merged[key] = { label: key, short: key, stage: key.toUpperCase(), group: outfitGroups[0].id };
      }
    }
    outfitsCatalog = merged;

    const badge = $('outfitCountBadge');
    if (badge) badge.textContent = `${modelKeys.length} 套`;

    // 构建分组标签栏
    const tabs = $('outfitGroupTabs');
    if (tabs) {
      tabs.innerHTML = '';
      for (const grp of outfitGroups) {
        const hasAny = Object.entries(outfitsCatalog)
          .some(([k, v]) => v.group === grp.id && Object.hasOwn(appState.paths.models, k));
        if (!hasAny) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outfit-group-tab';
        btn.role = 'tab';
        btn.dataset.outfitGroup = grp.id;
        btn.textContent = grp.label;
        btn.addEventListener('click', () => {
          if (grp.id === activeOutfitGroup) return;
          activeOutfitGroup = grp.id;
          renderOutfitGroupButtons();
          $('outfitDrawer').closest('.panel-scroll').scrollTop = 0;
        });
        tabs.append(btn);
      }
    }
    for (const option of $('outfitView').querySelectorAll('button')) {
      option.addEventListener('click', () => {
        // 只改变缩略图取景，不影响主画面镜头、穿着或偏好。
        $('outfitBtns').dataset.view = option.dataset.view;
        for (const button of $('outfitView').querySelectorAll('button')) {
          button.setAttribute('aria-pressed', String(button === option));
        }
      });
    }
  }

  function renderOutfitGroupButtons() {
    const tabs = $('outfitGroupTabs');
    if (tabs) {
      for (const btn of tabs.querySelectorAll('button')) {
        const active = btn.dataset.outfitGroup === activeOutfitGroup;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      }
    }
    const list = $('outfitBtns');
    if (!list) return;
    // 同组换装只更新选中状态，保留焦点、滚动位置及已解码的图片。
    if (list.dataset.outfitCategory === activeOutfitGroup && list.childElementCount) {
      for (const button of list.children) {
        const selected = button.dataset.outfit === appState.outfit;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
      return;
    }
    list.dataset.outfitCategory = activeOutfitGroup;
    list.innerHTML = '';
    const items = Object.entries(outfitsCatalog)
      .filter(([k, v]) => v.group === activeOutfitGroup && Object.hasOwn(appState.paths?.models || {}, k));
    for (const [key, meta] of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn outfit-tile';
      btn.dataset.outfit = key;
      btn.title = meta.label;
      btn.setAttribute('aria-label', meta.label || meta.short || key);
      const photo = document.createElement('span');
      photo.className = 'outfit-photo';
      const image = new Image();
      image.alt = '';
      image.draggable = false;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('error', () => {
        photo.textContent = '暂无预览';
        photo.classList.add('missing');
      }, {once:true});
      image.src = '../assets/outfit-previews/' + encodeURIComponent(key) + '.png';
      photo.append(image);
      const label = document.createElement('span');
      label.className = 'outfit-title';
      label.textContent = meta.short || meta.label || key;
      btn.append(photo, label);
      const season = /^(春|夏|秋|冬)\s*·/.exec(meta.label);
      if (season) {
        const mark = document.createElement('span');
        mark.className = 'outfit-season';
        mark.textContent = season[1];
        btn.append(mark);
      }
      const selected = key === appState.outfit;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
      btn.addEventListener('click', () => followStage.selectOutfit(key));
      list.append(btn);
    }
  }

  function updateOutfitButtons() {
    const cur = outfitsCatalog[appState.outfit] || outfitsCatalog.normal || DEFAULT_OUTFITS.normal;
    $('quickOutfitBtn').title = `当前穿着${cur.label}，点击换下一套`;
    const curOutfitBadge = $('currentOutfitBadge');
    if (curOutfitBadge) {
      curOutfitBadge.textContent = cur.short || cur.label;
      curOutfitBadge.title = cur.label;
    }
    if (cur.group && cur.group !== activeOutfitGroup) {
      activeOutfitGroup = cur.group;
    }
    renderOutfitGroupButtons();
    updateStageMeta();
  }

  async function applyOutfit(outfitKey, persist = false) {
    if (!appState.paths || !Object.hasOwn(appState.paths.models, outfitKey)) return;
    try {
      if (!(await window.StageL2D.loadOutfit(outfitKey))) return false;
      appState.outfit = window.StageL2D.getState().outfit;
      refreshActingPanel();
      updateOutfitButtons();
      updateStageMeta();
      if ($('outfitBtns').offsetWidth) $('outfitBtns').querySelector('.active')?.scrollIntoView({block:'nearest'});
      if (persist) saveUiPatch({ outfit: appState.outfit });
      return true;
    } catch (err) {
      console.warn('Live2D outfit load failed:', err);
      if (persist) setStatus('ready', '服装加载失败');
      return false;
    }
  }

  function syncArmsUi(crossed) {
    const btn = $('armsToggleBtn');
    if (!btn) return;
    btn.textContent = crossed ? '双臂：抱胸' : '双臂：自然垂手';
    btn.classList.toggle('active', !!crossed);
  }

  function applyCamera(cam, persist = true, opts = {}) {
    const mode = ['bust', 'closeup', 'full'].includes(cam) ? cam : appState.camera;
    appState.camera = mode;
    window.StageL2D.setCamera(mode, opts);
    document.querySelectorAll('#camBtns .opt-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cam === mode);
    });
    if (persist) saveUiPatch({ camera: mode });
  }

  function syncAmbientUi() {
    const st = window.AmbientAudio ? window.AmbientAudio.getState() : null;
    const ambBtn = $('ambientToggleBtn');
    const ambSlider = $('ambientVolRange');
    const ambVal = $('ambientVolVal');
    const bgmBtn = $('bgmToggleBtn');
    const bgmSlider = $('bgmVolRange');
    const bgmVal = $('bgmVolVal');
    const badge = $('ambientStatusBadge');

    if (ambBtn) {
      ambBtn.textContent = appState.ambientEnabled ? '白噪音：开' : '白噪音：关';
      ambBtn.classList.toggle('active', appState.ambientEnabled);
      ambBtn.setAttribute('aria-pressed', String(appState.ambientEnabled));
    }
    const ambPct = Math.round(appState.ambientVolume * 100);
    if (ambSlider && Number(ambSlider.value) !== ambPct) ambSlider.value = String(ambPct);
    if (ambVal) ambVal.textContent = `${ambPct}%`;

    document.querySelectorAll('#ambientPresetBtns [data-ambient]').forEach((btn) => {
      const selected = btn.dataset.ambient === appState.ambientPreset;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    if (bgmBtn) {
      bgmBtn.textContent = appState.bgmEnabled ? '音乐：开' : '音乐：关';
      bgmBtn.classList.toggle('active', appState.bgmEnabled);
      bgmBtn.setAttribute('aria-pressed', String(appState.bgmEnabled));
    }
    const bgmPct = Math.round(appState.bgmVolume * 100);
    if (bgmSlider && Number(bgmSlider.value) !== bgmPct) bgmSlider.value = String(bgmPct);
    if (bgmVal) bgmVal.textContent = `${bgmPct}%`;

    const bgmSel = $('bgmTrackSelect');
    const bgmList = (appState.paths && appState.paths.audio && appState.paths.audio.bgm) || [];
    if (bgmSel) {
      if (st && st.bgmTrackId) appState.bgmTrack = st.bgmTrackId;
      if (bgmSel.dataset.count !== String(bgmList.length)) {
        bgmSel.innerHTML = '';
        if (!bgmList.length) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = '柔和环境长音（可在 bgm/ 放歌）';
          bgmSel.append(opt);
        } else {
          for (const t of bgmList) {
            const opt = document.createElement('option');
            opt.value = t.id;
            opt.textContent = formatBgmLabel(t.name);
            bgmSel.append(opt);
          }
        }
        bgmSel.dataset.count = String(bgmList.length);
      }
      if (appState.bgmTrack && bgmSel.value !== appState.bgmTrack) {
        bgmSel.value = appState.bgmTrack;
      }
      bgmSel.disabled = bgmList.length === 0;
    }
    const prevBtn = $('bgmPrevBtn');
    const nextBtn = $('bgmNextBtn');
    if (prevBtn) prevBtn.disabled = bgmList.length < 2;
    if (nextBtn) nextBtn.disabled = bgmList.length < 2;

    const modeBtn = $('bgmModeBtn');
    if (modeBtn) {
      const labels = { order: '顺序', shuffle: '随机', single: '单曲' };
      modeBtn.textContent = labels[appState.bgmMode] || '顺序';
      modeBtn.classList.toggle('active', appState.bgmMode !== 'order');
    }

    if (badge) {
      if (!appState.ambientEnabled) {
        badge.textContent = appState.bgmEnabled ? '仅音乐' : '已关闭';
      } else {
        const trackLabel = st ? st.trackLabel : '室内静谧';
        badge.textContent = appState.ambientPreset === 'auto' ? `随场景 · ${trackLabel}` : trackLabel;
      }
    }
  }

  function formatBgmLabel(name) {
    return String(name || '').replace(/^(\d+)_/, '$1 · ').replace(/_/g, ' · ');
  }

  function saveAudioPatchDebounced(patch) {
    clearTimeout(audioSaveTimer);
    Object.assign(audioPatch, patch);
    audioSaveTimer = setTimeout(flushAudioPatch, 180);
  }

  function flushAudioPatch() {
    if (!Object.keys(audioPatch).length) return;
    saveUiPatch(audioPatch);
    audioPatch = {};
  }

  function saveUiPatch(uiPatch) {
    if (!appState.settings) return;
    window.amadeus2.saveSettings({ ui: uiPatch }).then((s) => {
      appState.settings = s;
    }).catch(() => { $('contextHint').textContent = '设置保存失败，请检查配置文件'; });
  }

  // No timer or background request. Only a deliberate return from a long quiet interval can draw a glance.
  let quietSince = null;
  function toggleTheatreMode(force) {
    if (!appState.theatreMode && (appState.micActive || appState.micOpening || transcribing)) return;
    appState.theatreMode = typeof force === 'boolean' ? force : !appState.theatreMode;
    document.body.classList.toggle('theatre-mode', appState.theatreMode);
    $('theatreBtn').setAttribute('aria-pressed', String(appState.theatreMode));
    if (appState.theatreMode) {
      followStage.invalidate();
      quietSince = performance.now();
    } else {
      const tools = window.ChatTools.get();
      if (quietSince != null && performance.now() - quietSince >= 300000 &&
          !appState.chatBusy && !speakingReply && !$('chatInput').value && !tools.image && !tools.pending) {
        window.StageL2D.lookBack();
      }
      quietSince = null;
    }
    if (!appState.theatreMode && appState.activeTab === 'chat') scrollChatToEnd();
  }

  // ── 粒子画布（午后尘埃浮光 / 窗外冬雨）──────────────────────────
  function startAmbientFx() {
    const canvas = $('fxCanvas');
    const ctx = canvas.getContext('2d');
    const stage = $('stage');
    const resize = () => {
      canvas.width = stage.clientWidth || 960;
      canvas.height = stage.clientHeight || 720;
    };
    resize();
    new ResizeObserver(resize).observe(stage);

    const dusts = Array.from({ length: 28 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.9 + Math.random() * 1.8,
      vx: 0.004 + Math.random() * 0.008,
      vy: -0.002 + Math.random() * 0.005,
      a: 0.14 + Math.random() * 0.25,
    }));
    const drops = Array.from({ length: 75 }, () => ({
      x: Math.random(),
      y: Math.random(),
      len: 14 + Math.random() * 20,
      spd: 0.42 + Math.random() * 0.36,
      a: 0.14 + Math.random() * 0.22,
    }));
    const flakes = Array.from({ length: 52 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 1.1 + Math.random() * 2.1,
      spd: 0.055 + Math.random() * 0.075,
      drift: (Math.random() - 0.5) * 0.035,
      phase: Math.random() * Math.PI * 2,
      a: 0.22 + Math.random() * 0.34,
    }));

    let last = performance.now();
    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const room = appState.paths && appState.paths.scenes && appState.paths.scenes[appState.scene];
      const isOutdoor = Boolean(room && room.outdoor);
      if (appState.scene !== 'studio') {
        // 严禁在室内房间画面中绘制雨滴/雪花（雨雪仅允许在室外场景未命中原画时兜底，室内完全交由窗外原画表现）
        if (isOutdoor && appState.lighting === 'rain' && stage.dataset.nativeLight !== '1') {
          ctx.strokeStyle = 'rgba(186, 206, 232, 0.35)';
          ctx.lineWidth = 1;
          for (const d of drops) {
            d.y += d.spd * dt;
            d.x -= d.spd * 0.12 * dt;
            if (d.y > 1.08) { d.y = -0.08; d.x = Math.random() * 1.15; }
            ctx.globalAlpha = d.a;
            ctx.beginPath();
            ctx.moveTo(d.x * w, d.y * h);
            ctx.lineTo(d.x * w - d.len * 0.14, d.y * h + d.len);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        } else if (isOutdoor && appState.lighting === 'snow' && stage.dataset.nativeLight !== '1') {
          for (const f of flakes) {
            f.y += f.spd * dt;
            f.x = (f.x + (f.drift + Math.sin(now * 0.001 + f.phase) * 0.014) * dt + 1) % 1;
            if (f.y > 1.04) { f.y = -0.04; f.x = Math.random(); }
            ctx.fillStyle = `rgba(235, 244, 255, ${f.a})`;
            ctx.beginPath();
            ctx.arc(f.x * w, f.y * h, f.r, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (appState.lighting === 'morning' || appState.lighting === 'afternoon' || appState.lighting === 'dusk') {
          const tint = appState.lighting === 'dusk' ? '255, 200, 152' : '255, 244, 220';
          for (const p of dusts) {
            p.x = (p.x + p.vx * dt + 1) % 1;
            p.y = (p.y + p.vy * dt + 1) % 1;
            ctx.fillStyle = `rgba(${tint}, ${p.a})`;
            ctx.beginPath();
            ctx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  // 顶部快捷入口与侧栏共用同一套控件和状态。
  function scrollChatToEnd() {
    $('messages').scrollTop = $('messages').scrollHeight;
  }

  function switchTab(name, requestedSection) {
    const section = requestedSection || 'scene';
    $('chatMore').open = false;
    appState.activeTab = name;
    $('side').classList.remove('hidden');
    document.querySelectorAll('#tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === name);
      b.setAttribute('aria-pressed', String(b.dataset.tab === name));
    });
    document.querySelectorAll('.tab').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== 'tab-' + name);
    });
    if (name === 'scene') {
      document.querySelectorAll('#environmentTabs button').forEach(b => {
        b.setAttribute('aria-pressed', String(b.dataset.section === section));
      });
      document.querySelectorAll('#tab-scene [data-group]').forEach(card => {
        card.hidden = card.dataset.group !== section;
      });
      // 顶部直达入口展开对应列表，侧栏切换保留用户的收折状态。
      if (section === 'outfit' || requestedSection === 'scene') $(section + 'Drawer').open = true;
      document.querySelector('#tab-scene .panel-scroll').scrollTop = 0;
    }
    if (name === 'chat') scrollChatToEnd();
    if (name === 'memory') archive.open();
    if (name === 'settings') openPreference();
    for (const b of document.querySelectorAll('[data-panel]')) {
      b.setAttribute('aria-expanded', String(b.dataset.panel === (name === 'scene' ? section : name)));
    }
  }

  let lastPanelTrigger;
  function closeSide() {
    $('chatMore').open = false;
    $('side').classList.add('hidden');
    appState.activeTab = 'chat';
    document.querySelectorAll('[data-panel]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    lastPanelTrigger?.focus({ preventScroll: true });
  }

  function openShortcut(button) {
    if (button.getAttribute('aria-expanded') === 'true') return closeSide();
    lastPanelTrigger = button;
    const panel = button.dataset.panel;
    if (panel === 'chat' || panel === 'settings') switchTab(panel);
    else switchTab('scene', panel);
  }

  // ── 多会话管理（localStorage + 自动衔接前次梗概）──────────────────
  function makeSession(recap = '') {
    const now = new Date();
    const label = `${now.getMonth() + 1}/${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    return {
      id: 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      title: '新对话 · ' + label,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      recap,
      messages: [], // { role: 'user'|'assistant', content: string, zh?: string }
    };
  }

  const sessionStore = window.SessionStore(() => appState.sessions, restored => {
    if (restored) renderCurrentSessionMessages();
    else syncTurnActions();
  });

  function saveSessions() {
    return sessionStore.save();
  }

  function currentSession() {
    return appState.sessions.find(s => s.id === appState.currentSessionId);
  }
  const archive=window.ArchivePanel(currentSession,sessionStore,()=>switchTab('memory'),id=>appState.sessions.find(s=>s.id===id));

  function renameSession({id, title:oldTitle}) {
    if (sessionStore.locked) return;
    const dialog = $('renameSessionDialog');
    const input = $('sessionName');
    const save = $('saveSessionName');
    input.value = oldTitle || '';
    input.oninput = () => {
      const title = input.value.trim();
      save.disabled = !title || title === oldTitle;
    };
    input.oninput();
    $('renameSessionForm').onsubmit = event => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      dialog.close();
      // A reply may have finished while the dialog was open. Use the latest
      // record, and keep live message references and the content revision intact.
      const index = appState.sessions.findIndex(s => s.id === id);
      const current = appState.sessions[index];
      if (!current || sessionStore.locked || title === current.title) return;
      const proposed = appState.sessions.slice();
      const change = { title, customTitle:true };
      proposed[index] = { ...current, ...change };
      if (!sessionStore.save(proposed)) return;
      Object.assign(current, change);
      renderSessionList();
      $('sessionList').children[index].querySelector('.session-rename').focus();
    };
    dialog.showModal();
    input.select();
  }

  function renderSessionList() {
    const list = $('sessionList');
    list.innerHTML = '';
    for (const s of appState.sessions) {
      const row = document.createElement('div');
      row.className = 'session-row' + (s.id === appState.currentSessionId ? ' active' : '');
      const title = document.createElement('span');
      title.className = 'session-row-title';
      title.textContent = s.title;
      title.title = s.title || '';
      const meta = document.createElement('span');
      meta.className = 'session-row-meta';
      meta.textContent = `${s.messages.length}条`;
      const rename = document.createElement('button');
      rename.className = 'session-rename';
      rename.textContent = '重命名';
      rename.setAttribute('aria-label', '重命名「' + (s.title || '未命名会话') + '」');
      rename.disabled = sessionStore.locked;
      rename.addEventListener('click', e => {
        e.stopPropagation();
        renameSession(s);
      });
      const save = document.createElement('button');
      save.className = 'session-export';
      save.textContent = '导出';
      save.disabled = !s.messages.length;
      save.title = save.disabled ? '这篇会话还没有消息' : '单独导出这篇会话';
      save.setAttribute('aria-label', '导出「' + (s.title || '未命名会话') + '」');
      save.addEventListener('click', e => {
        e.stopPropagation();
        sessionStore.exportOne(s);
      });
      const del = document.createElement('button');
      del.className = 'session-del';
      del.disabled = sessionStore.locked;
      del.title = '删除此会话';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteSession(s.id);
      });
      row.append(title, meta, rename, save, del);
      row.addEventListener('click', () => {
        switchSession(s.id);
        $('sessionDrawer').classList.add('hidden');
      });
      list.appendChild(row);
    }
    $('chatSessionLabel').textContent = currentSession().title;
    $('chatSessionLabel').title = currentSession().title || '';
    $('exportSession').disabled = !currentSession().messages.length;
    archive.refresh();
  }

  function renderCurrentSessionMessages(showGreeting = false) {
    const box = $('messages');
    box.innerHTML = '';
    const sess = currentSession();
    if (!sess.messages.length) {
      const tip = document.createElement('div');
      tip.className = 'msg system-tip';
        tip.textContent = sessionStore.damaged ? '会话写入已暂停，请查看输入框上方的存档提示。' :
          '这里会保留你们的对话。想把一件事存入长期记忆，可以发送「记住：…」。';
      box.appendChild(tip);
      const greeting = appState.character && appState.character.greeting;
      if (greeting && showGreeting) {
        setSubtitle(greeting, appState.character.greetingZh || '');
      } else setSubtitle('', '');
    } else {
      for (const m of sess.messages) {
        if (m.role === 'user') {
          appendMsg('user', (m.imageAttached ? '［图片］' : '') + m.content);
        } else {
          const el = appendMsg('assistant', stripEmoTags(m.content), m.asideZh || m.asideJa || '');
          if (m.notice) showNotice(el, m.notice);
          if (m.zh) el.querySelector('.zh').textContent = m.zh;
          // 若该条消息的后台翻译仍在飞行中，切回会话时恢复 data-reply-id 绑定以便译文直刷气泡
          for (const [rid, meta] of replyMeta.entries()) {
            if (meta.msgObj === m && !meta.transDone && !meta.aborted) {
              el.dataset.replyId = String(rid);
              meta.el = el;
              break;
            }
          }
        }
      }
      const lastAst = [...sess.messages].reverse().find((m) => m.role === 'assistant');
      if (lastAst) setSubtitle(stripEmoTags(lastAst.content), lastAst.zh || '', lastAst.asideZh || lastAst.asideJa || '', lastAst);
      else setSubtitle('', '');
    }
    renderSessionList();
    syncTurnActions();
  }

  function switchSession(id) {
    hideMemoryNotice();
    stopAllPlayback({leaving:true});
    window.StageL2D.cancelCues(true);
    followStage.leave();
    window.ChatTools.clear();
    appState.currentSessionId = id;
    renderCurrentSessionMessages();
  }

  async function deleteSession(id) {
    if (sessionStore.locked) return;
    const source=appState.sessions.find(s=>s.id===id);
    const decision=await archive.beforeDelete(source);
    if(!decision||sessionStore.locked||!appState.sessions.includes(source))return;
    const kept = window.SessionData.pruneRecaps(appState.sessions.filter(s => s.id !== id));
    if (!kept.length) kept.push(makeSession());
    if (!sessionStore.save(kept)) return;
    const current = appState.currentSessionId === id;
    if (current) {
      hideMemoryNotice();
      window.ChatTools.clear();
      stopAllPlayback({leaving:true});
      window.StageL2D.cancelCues(true);
      followStage.leave();
    }
    for (const meta of replyMeta.values()) {
      if (meta.sessionId === id) meta.aborted = true;
    }
    if (lastPicture?.sessionId === id) lastPicture = null;
    window.amadeus2.forgetSession(id).catch(()=>showMemoryNotice('会话已删除，请在记忆页核对个人条目'));
    Promise.resolve(decision()).catch(()=>showMemoryNotice('会话已删除，请在记忆页检查保留的回忆。'));
    appState.sessions = kept;
    if (current) {
      appState.currentSessionId = kept[0].id;
      renderCurrentSessionMessages();
    } else renderSessionList();
  }

  function recapMessages(messages) {
    const turns = [];
    for (let index = messages.length - 1; index > 0 && turns.length < 40; index--) {
      const user = messages[index - 1], answer = messages[index];
      if (user.role !== 'user' || answer.role !== 'assistant') continue;
      if (user.external || user.imageAttached || answer.external || answer.notice) continue;
      turns.push([user, answer]);
    }
    return turns.reverse().flat().map(({role, content}) => ({role, content}));
  }

  function startNewSession() {
    if (sessionStore.locked) return;
    stopAllPlayback({leaving:true});
    const prev = currentSession();
    const prevMsgs = recapMessages(prev.messages);
    const sourceId = prev.id;
    const sourceRevision = window.SessionData.revision(prev);
    const fresh = makeSession('');
    const next = [fresh, ...appState.sessions];
    if (!sessionStore.save(next)) return;
    window.StageL2D.cancelCues(true);
    followStage.leave();
    hideMemoryNotice();
    window.ChatTools.clear();
    appState.sessions = next;
    appState.currentSessionId = fresh.id;
    renderCurrentSessionMessages();

    // Count only complete local exchanges. A late result needs a live target and unchanged source.
    if (prevMsgs.length >= 6) {
      const targetId = fresh.id;
      window.amadeus2.recapSession(prevMsgs, {sourceId, targetId}).then(recap => {
        if (!recap?.trim()) return;
        const source = appState.sessions.find(s => s.id === sourceId);
        const target = appState.sessions.find(s => s.id === targetId);
        if (!source || !target || window.SessionData.revision(source) !== sourceRevision) return;
        Object.assign(target, { recap:recap.trim(), recapAt:Date.now(), recapSource:sourceId, recapRevision:sourceRevision });
        saveSessions();
      }).catch(() => {});
    }
  }

  // ── 对话渲染与发送 ────────────────────────────────────────────
  function atLatestMessage() {
    const box = $('messages');
    return box.scrollHeight - box.clientHeight - box.scrollTop <= 3;
  }
  function appendMsg(role, text, aside = '') {
    const box = $('messages');
    const el = document.createElement('div');
    el.className = 'msg ' + role;
    if (role === 'assistant') {
      el.innerHTML = '<div class="aside"></div><div class="ja"></div><div class="zh"></div>';
      el.querySelector('.aside').textContent = aside ? `（${aside}）` : '';
      el.querySelector('.ja').textContent = text || '';
    } else {
      el.textContent = text || '';
    }
    box.appendChild(el);
    if (role === 'error' && $('side').classList.contains('hidden') && !appState.theatreMode) {
      openShortcut($('historyBtn'));
    }
    box.scrollTop = box.scrollHeight;
    return el;
  }

  // 兼容标准 [EMO xxx] 与流式/代理偶发截断的 O xxx] / EMO xxx] 变体
  const EMO_TAG_RE = /(?:\[\s*EMO\s*[:=]?\s*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+)([a-zA-Z_-]+)\s*\]/gi;

  function normalizeEmoTags(t) {
    return String(t || '').replace(EMO_TAG_RE, (_m, tag) => `[EMO ${String(tag || '').trim().toLowerCase()}]`);
  }

  function stripEmoTags(t) {
    return String(t || '')
      .replace(EMO_TAG_RE, '')
      .replace(/(?:\[\s*EMO\s*[:=]?\s*[a-zA-Z_-]*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+[a-zA-Z_-]*)$/i, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function splitStreamingAsides(raw, extractAside = true) {
    // An unmarked gesture is ambiguous until its end. Preview completed clauses only.
    // Do not show an outline which may be rewritten into a conversational response.
    const prose = raw.split(/(?:\\?\*){2}|(?:^|\n)\s*(?:#{1,6}|[-*•]|\d+[.)])\s/)[0];
    const stable = prose.match(/^[\s\S]*[。！？!?）\n][」』]*/)?.[0] || '';
    const result = window.splitAmadeusAsides(normalizeEmoTags(stable), stripEmoTags, true);
    return { spoken: result.spokenClean, aside: extractAside ? result.asideJa : '' };
  }

  // 追踪每条回复所属会话与消息引用，防止切会话/中止后后台翻译或滞后事件跨会话污染
  const replyMeta = new Map();
  function rememberReplyMeta(replyId, meta) {
    replyMeta.set(replyId, meta);
    if (replyMeta.size > 40) {
      const oldest = replyMeta.keys().next().value;
      if (oldest !== undefined) replyMeta.delete(oldest);
    }
  }

  function showNotice(el, notice) {
    let note = el.querySelector('.context-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'context-note';
      el.appendChild(note);
    }
    note.textContent = notice;
  }

  // Keep only the active image in RAM. Never serialize image data into localStorage.
  let lastPicture = null;

  function syncTurnActions() {
    const messages = currentSession().messages;
    const last = messages.at(-1);
    const user = last?.role === 'assistant' ? messages.at(-2) : last;
    $('turnActions').hidden = user?.role !== 'user';
    const active = replyMeta.get(appState.activeReplyId);
    const generating = appState.chatBusy && !(active?.retry && active.msgObj);
    $('retryTurn').disabled = $('searchRetry').disabled = sessionStore.locked || generating;
    archive.refresh(!!active?.retry,appState.chatBusy);
  }

  // Invalidate summaries only when removal or replacement of a turn actually commits.
  function publishTurn(sess, messages) {
    const edited = { ...sess, messages, updatedAt:Date.now(), editRevision:window.SessionData.revision(sess) + 1 };
    if (!messages.length && !sess.customTitle) edited.title = makeSession().title;
    const next = window.SessionData.pruneRecaps(appState.sessions.map(s => s === sess ? edited : s));
    if (!sessionStore.save(next)) return false;
    appState.sessions = next;
    archive.sync(edited);
    return true;
  }

  function commitRetry(replyId, meta) {
    const { user, answer, previousReplyId, candidate } = meta.retry;
    const sess = currentSession();
    const start = answer ? -2 : -1;
    if (appState.activeReplyId !== replyId || meta.sessionId !== sess.id ||
        sess.messages.at(start) !== user || (answer && sess.messages.at(-1) !== answer)) return false;
    const next = [...sess.messages.slice(0, start), candidate, meta.msgObj];
    if (!publishTurn(sess, next)) return false;
    if (lastPicture?.user === user) lastPicture.user = candidate;
    if (replyMeta.has(previousReplyId)) replyMeta.get(previousReplyId).aborted = true;
    window.amadeus2.commitRetry({ sessionId:sess.id, turnId:candidate.turnId, replyId })
      .catch(() => false).then(ok => {
        if (!ok) $('contextHint').textContent = '新答已保存，记忆队列未能同步';
      });
    meta.retry = null;
    appState.chatBusy = false;
    appState.activeReplyId = 0;
    renderSessionList();
    syncTurnActions();
    if (speakingReply !== replyId) setStatus('ready', '在线待机');
    else $('sendBtn').hidden = transcribing || $('micBtn').classList.contains('recording');
    return true;
  }

  function changeLastTurn(action) {
    if (sessionStore.locked) return;
    const sess = currentSession();
    const messages = sess.messages;
    const answer = messages.at(-1)?.role === 'assistant' ? messages.at(-1) : null;
    const user = messages.at(answer ? -2 : -1);
    if (user?.role !== 'user' || (action !== 'recall' && $('retryTurn').disabled)) return;
    const tools = window.ChatTools.get();
    const image = lastPicture?.user === user ? lastPicture.data : '';
    const search = action === 'search';
    const hint = message => { $('contextHint').textContent = message; };
    if (search && (tools.mode === 'off' || !tools.available)) return hint('请先启用联网并配置官方密钥');
    if (search && (user.content.length > 160 || (user.imageAttached && !user.input))) {
      return hint('请撤回后输入简短的公开搜索词');
    }
    if (action !== 'recall' && user.imageAttached && !image) return hint('图片未保存，请撤回并重新附图');
    if (action === 'recall' && (tools.image || tools.pending || $('chatInput').value.trim())) {
      return hint('请先移走当前草稿，再撤回');
    }
    const id = answer ? [...replyMeta].find(([, m]) => m.msgObj === answer)?.[0] : appState.activeReplyId;
    if (action !== 'recall') {
      return sendChat(user.input ?? user.content, { image, forceSearch: search, user, answer, previousReplyId:id });
    }
    const restoreStage = followStage.recallChange();
    stopAllPlayback();
    if (!publishTurn(sess, messages.slice(0, answer ? -2 : -1))) return;
    restoreStage();
    if (id && replyMeta.has(id)) replyMeta.get(id).aborted = true;
    window.amadeus2.discardTurn({ sessionId: sess.id, turnId: user.turnId, replyId: id });
    renderCurrentSessionMessages();
    window.ChatTools.restore(image);
    $('chatInput').value = user.input ?? user.content;
    $('chatInput').focus();
    if (user.imageAttached && !image) hint('原图未保存，请重新附图');
    if (lastPicture?.user === user) lastPicture = null;
    setStatus('ready', '已撤回');
  }

  async function setQuickSearch(mode) {
    const select = $('quickSearch');
    if (select.disabled) return;
    select.disabled = true;
    try {
      const settings = await window.amadeus2.saveSettings({ ui: { search_mode: mode } });
      appState.settings = settings;
      $('cfgSearchMode').value = settings.ui.search_mode;
      window.ChatTools.configure(settings);
    } catch (_) {
      select.value = window.ChatTools.get().mode;
      $('contextHint').textContent = '保存联网模式失败';
    } finally { select.disabled = false; }
  }

  async function sendChat(text, retry = null, typed = true) {
    if (sessionStore.locked || appState.theatreMode) return;
    const { image, forceSearch, pending } = retry || window.ChatTools.get();
    const input = String(text || '').trim();
    if (pending || (!retry && appState.chatBusy) || (!input && !image)) return;
    if (forceSearch && !input) {
      $('contextHint').textContent = '请输入本次搜索词';
      return;
    }
    const archiveText=!retry&&typed&&!image&&!forceSearch?archive.parseShortcut(input):null;
    const archiveWriter=archive.writer();
    if(archiveText===''){
      $('chatInput').value='';
      await archive.shortcut(currentSession(),archiveWriter);
      return;
    }
    const clean = archiveText || input || '这张图里有什么？';
    if(clean.length>8000&&!retry&&!confirm('本次输入共 '+clean.length+' 字符，将完整发送，可能产生较高费用。继续发送？'))return;
    if (appState.subtitleLang === 'off' && $('side').classList.contains('hidden')) openShortcut($('historyBtn'));
    const canRefer = followStage.canRefer;
    stopAllPlayback();
    if (!retry) {
      hideMemoryNotice();
      window.ChatTools.clear();
    }

    const sess = currentSession();
    if (!sess.messages.length && !sess.customTitle) {
      sess.title = clean.slice(0, 14) + (clean.length > 14 ? '…' : '');
    }
    const turnId = retry?.user.turnId || crypto.randomUUID();
    const user = { ...retry?.user, role:'user', turnId, content:clean, imageAttached:Boolean(image), external:Boolean(image || forceSearch) };
    if (image) user.input = input;
    if (retry) {
      // Only the visible bubble is a preview. History, export and memory still see the old turn.
      renderCurrentSessionMessages();
      if (retry.answer) $('messages').lastElementChild.remove();
    } else {
      lastPicture = image ? { user, data: image, sessionId: sess.id } : null;
      sess.messages.push(user);
      sess.updatedAt = Date.now();
      saveSessions();
      renderSessionList();
      appendMsg('user', (image ? '［图片］' : '') + clean);
      $('chatInput').value = '';
    }

    const replyId = ++appState.replyCounter;
    setSubtitle('', '');
    appState.chatBusy = true;
    syncTurnActions();
    appState.activeReplyId = replyId;
    appState.pendingReplyEl = appendMsg('assistant', '');
    appState.pendingReplyEl.dataset.replyId = String(replyId);
    appState.pendingReplyEl.dataset.raw = '';
    appState.pendingReplyEl.dataset.emoCount = '0';
    rememberReplyMeta(replyId, {
      archiveAfter:archiveText!==null,archiveWriter,
      retry: retry && { user:retry.user, answer:retry.answer, previousReplyId:retry.previousReplyId, candidate:user },
      timing: sync.begin(),
      sessionId: sess.id,
      msgObj: null,
      el: appState.pendingReplyEl,
      aborted: false,
      transDone: false,
    });
    archive.refresh(!!retry,true);
    if (window.StageL2D && typeof window.StageL2D.onNewUserTurn === 'function') {
      window.StageL2D.onNewUserTurn();
    }
    setStatus('busy', '角色思考中…');

    // 发给 LLM 的历史保留并归一为标准 [EMO xxx] 格式，防止历史里残留的畸形 O xxx] 传染后续回合；
    // 同时合并因先前报错/中止遗留的相邻 user 轮次，避免严格端点拒收连续 user 消息
    const historyPayload = [];
    const requestMessages = retry ? [...sess.messages.slice(0, retry.answer ? -2 : -1), user] : sess.messages;
    for (const m of requestMessages) {
      const content = m.role === 'assistant' ? normalizeEmoTags(m.raw || m.content) : String(m.content || '');
      const prev = historyPayload[historyPayload.length - 1];
      if (m.role === 'user' && prev && prev.role === 'user') {
        prev.content = prev.content + '\n' + content;
      } else {
        historyPayload.push({ role: m.role, content, turnId:m.turnId, external:!!(m.external||m.imageAttached||m.notice) });
      }
    }
    // 新会话仅在前 6 个回合且 24 小时内携带上次被动梗概，避免旧话题久留串戏
    const assistantTurns = requestMessages.filter((m) => m.role === 'assistant').length;
    const recapFresh = sess.recap && assistantTurns < 6 && (!sess.recapAt || (Date.now() - sess.recapAt) < 24 * 3600 * 1000);
    // Only this submission can propose a change. Send the place actually on stage.
    const allowFollow = !retry && typed && !image && !forceSearch && !sessionStore.locked;
    const sceneRequest = await followStage.beforeSend(allowFollow ? input : '', replyId, canRefer);
    if (appState.activeReplyId !== replyId || appState.currentSessionId !== sess.id) return;
    await window.amadeus2.chatSend({
      history: historyPayload.slice(-80),
      story: window.StoryTime.read(requestMessages.slice(0,-1),user.external?'':clean),
      sessionId: sess.id,
      turnId,
      retry: retry && { previousReplyId:retry.previousReplyId },
      input: clean,
      image,
      forceSearch,
      replyId,
      scene: appState.scene,
      sceneRequest,
      lighting: appState.lighting,
      outfit: followStage.outfitContext,
      recap: recapFresh ? sess.recap : '',
      recapSource:sess.recapSource, revision:window.SessionData.revision(sess),
      voice: appState.voiceEnabled,
      stageAside: appState.stageAside,
    }).catch(() => failReply({ replyId, message:'发送失败，请稍后重试' }));
  }

  function stopAllPlayback({leaving = false} = {}) {
    const active = replyMeta.get(appState.activeReplyId);
    if (active && !active.retry && !leaving) followStage.rollback();
    else followStage.invalidate();
    window.StageL2D.cancelCues(Boolean(active || speakingReply && !replyMeta.get(speakingReply)?.started));
    cancelPendingCaption();
    speakingReply = 0;
    moreAudio = false;
    micGeneration++;
    if (transcribing) window.amadeus2.asrAbort();
    transcribing = false;
    if (active) active.aborted = true;
    for (const meta of replyMeta.values()) {
      if (!meta.transDone && !meta.msgObj) meta.aborted = true;
    }
    if (appState.pendingReplyEl) {
      const pendingId = Number(appState.pendingReplyEl.dataset.replyId || '0');
      const pendingMeta = replyMeta.get(pendingId);
      if (!pendingMeta || !pendingMeta.msgObj) {
        appState.pendingReplyEl.remove();
      }
      appState.pendingReplyEl = null;
    }
    appState.activeReplyId = 0;
    window.amadeus2.chatAbort();
    timeline.clear();
    if (appState.micOpening) {
      appState.micCancelPending = true;
      $('micBtn').classList.remove('recording');
    }
    if (appState.micActive) {
      const h = appState.micActive;
      appState.micActive = null;
      $('micBtn').classList.remove('recording');
      h.stop({ discard: true }).catch(() => {});
    }
    window.StageL2D.setSpeaking(false);
    speechDucking(false);
    window.AmbientAudio?.setDucking(false, 'mic');
    appState.chatBusy = false;
    if (active?.retry) {
      active.retry = null;
      renderCurrentSessionMessages();
    }
    syncTurnActions();
    setStatus('ready', '已停止');
  }

  // ── 监听主进程聊天 / 语音 / 记忆事件 ────────────────────────────
  function failReply({ replyId, message }) {
    const meta = replyMeta.get(replyId);
    if (!meta || meta.aborted || replyId !== appState.activeReplyId) return;
    const retry = !!meta.retry;
    stopAllPlayback();
    if (!retry) setSubtitle('', '');
    appendMsg('error', (retry ? '重答未完成，已保留原记录。' : '对话管线错误：') + message);
    setStatus('ready', retry ? '已保留原记录' : '连接异常');
  }

  function bindIpcEvents() {
    window.amadeus2.onChatProgress(({ replyId, message, memorySuggestion }) => {
      if (replyId !== appState.activeReplyId) return;
      if (memorySuggestion) {
        showMemoryNotice('这句没有自动置顶', '去记忆页确认', () => {
          switchTab('memory');
          archive.filter('personal');
          const input = $('memInput');
          if (!input.value.trim()) input.value = memorySuggestion;
          else showMemoryNotice('记忆页已有草稿，已为你保留');
          input.focus();
        });
      } else if (message) setStatus('busy', message);
    });
    window.amadeus2.onChatDelta(({ replyId, delta }) => {
      const meta = replyMeta.get(replyId);
      if (!meta || meta.aborted) return;
      if (!appState.pendingReplyEl || Number(appState.pendingReplyEl.dataset.replyId) !== replyId) return;
      if (meta.sessionId !== appState.currentSessionId) return;
      if (meta.timing?.first == null) {
        sync.mark(meta, 'first');
        setStatus('busy', '正在组织回答…');
      }
      const raw = (appState.pendingReplyEl.dataset.raw || '') + delta;
      appState.pendingReplyEl.dataset.raw = raw;
      const { spoken, aside } = splitStreamingAsides(raw, appState.stageAside);
      const showAside = appState.stageAside ? aside : '';
      const follow = atLatestMessage();
      appState.pendingReplyEl.querySelector('.aside').textContent = showAside ? `（${showAside}）` : '';
      appState.pendingReplyEl.querySelector('.ja').textContent = spoken;
      if (follow) $('messages').scrollTop = $('messages').scrollHeight;

      // 流式输出出现新 [EMO] 时的平滑调度：
      // - 语音开启时：流式阶段只对首个 [EMO] 做轻柔表情预览（不抢跑播大动作、不抢切手臂），等真实语音响起时由 timeline.onStart 精准同步动作，彻底消除“发消息连闪几下”的急切感；
      // - 纯文字无语音模式：流式实时演表情与动作（live2d_stage 内部 1.4s 节流防连续硬切）。
      const tags = [...raw.matchAll(EMO_TAG_RE)].map((m) => m[1].toLowerCase());
      const prevCount = Number(appState.pendingReplyEl.dataset.emoCount || '0');
      if (tags.length > prevCount) {
        const latest = tags[tags.length - 1];
        appState.pendingReplyEl.dataset.emoCount = String(tags.length);
        const voiceReady = Boolean(appState.voiceEnabled && appState.settings && appState.settings.fish && appState.settings.fish.has_key && appState.settings.fish.reference_id);
        if (voiceReady) {
          if (prevCount === 0) {
            appState.pendingReplyEl.dataset.lastStreamedEmo = tags[0];
            appState.pendingReplyEl.dataset.previewOnly = '1';
            window.StageL2D.applyEmotionTag(tags[0], { preview: true, skipMotion: true, autoArms: false });
          }
        } else {
          appState.pendingReplyEl.dataset.lastStreamedEmo = latest;
          appState.pendingReplyEl.dataset.previewOnly = '0';
          if (prevCount === 0 || latest !== tags[prevCount - 1]) {
            window.StageL2D.applyEmotionTag(latest, { allowNeutralMotion: true });
          }
        }
      }
    });

    window.amadeus2.onChatDone(({ replyId, notice, full, text, asideJa, emotion, firstEmotion, items, pages, steps,
      willSpeak, languageRetries, rewriteAttempted, sceneTag, sceneNormalized }) => {
      const meta = replyMeta.get(replyId);
      if (!meta || meta.aborted || meta.msgObj || appState.activeReplyId !== replyId) return;
      if (!text?.trim()) return failReply({ replyId, message:'没有收到完整台词' });
      archive.updateTrace();
      meta.languageRetries = languageRetries;
      meta.rewriteAttempted = rewriteAttempted;
      sync.mark(meta, 'reply');
      if (!meta.retry) {
        appState.chatBusy = false;
        appState.activeReplyId = 0;
      }
      const sess = currentSession();
      if (meta.sessionId !== sess.id) return;
      let streamedEmoCount = 0;
      let lastStreamedEmo = '';
      let previewOnly = false;
      const cleanAside = asideJa || '';
      const replyEl = (appState.pendingReplyEl && Number(appState.pendingReplyEl.dataset.replyId) === replyId)
        ? appState.pendingReplyEl
        : (meta && meta.el && meta.el.isConnected ? meta.el : null);
      if (replyEl) {
        if (notice) showNotice(replyEl, notice);
        replyEl.querySelector('.aside').textContent = cleanAside ? `（${cleanAside}）` : '';
        replyEl.querySelector('.ja').textContent = text;
        streamedEmoCount = Number(replyEl.dataset.emoCount || '0');
        lastStreamedEmo = replyEl.dataset.lastStreamedEmo || '';
        previewOnly = replyEl.dataset.previewOnly === '1';
      }
      if (appState.pendingReplyEl && Number(appState.pendingReplyEl.dataset.replyId) === replyId) {
        appState.pendingReplyEl = null;
      }
      meta.msgObj = { role:'assistant', notice:notice || '', external:Boolean(notice), content:text,
        asideJa:cleanAside, asideZh:'', raw:full || text, zh:'' };
      if (!meta.retry) {
        sess.messages.push(meta.msgObj);
        sess.updatedAt = Date.now();
        if(saveSessions())window.amadeus2.rememberTurn({sessionId:sess.id,replyId})
          .catch(()=>showMemoryNotice('聊天已保存，自动记事未完成，请检查记忆页。'));
        renderSessionList();
        if(meta.archiveAfter&&!notice&&!sessionStore.locked)archive.shortcut(sess,meta.archiveWriter);
        if (!sessionStore.locked) followStage.afterReply(replyId,sceneTag,sceneNormalized);
      }
      syncTurnActions();

      const targetEmo = String(emotion || 'neutral').toLowerCase();
      const awaitingVoice = Boolean(willSpeak && appState.voiceEnabled);
      meta.finalEmotion = targetEmo;
      meta.finalTone = items?.at(-1)?.beats?.at(-1)?.tone || '';
      meta.pages = pages || [];
      meta.steps = steps || [];
      meta.notesJa = cleanAside.split(/\s*／\s*/);
      meta.pendingPreviewCommit = awaitingVoice;
      activeCaption = awaitingVoice ? { meta, index: 0 } : null;
      setSubtitle(text, '', cleanAside, meta.msgObj);
      if (awaitingVoice) {
        const initial = items?.[0]?.emotion || firstEmotion || targetEmo;
        if (!previewOnly || lastStreamedEmo !== initial || items?.[0]?.beats?.[0]?.tone) {
          window.StageL2D.applyEmotionTag(initial, { preview: true, skipMotion: true, autoArms: false, tone:items?.[0]?.beats?.[0]?.tone });
        }
      } else if (streamedEmoCount === 0 || previewOnly || targetEmo !== lastStreamedEmo || meta.finalTone) {
        window.StageL2D.applyEmotionTag(targetEmo, { allowNeutralMotion: true, tone:meta.finalTone });
      }
      speakingReply = awaitingVoice ? replyId : 0;
      if (!awaitingVoice) window.StageL2D.finishText(meta.notesJa.length === 1 ? cleanAside : '');
      if (!willSpeak || !appState.voiceEnabled || !(appState.settings && appState.settings.fish.has_key && appState.settings.fish.reference_id)) {
        if (meta.retry) setStatus('busy', '正在等待重答译文…');
        else setStatus('ready', '在线待机');
      } else setStatus('busy', '正在准备语音…');
    });

    window.amadeus2.onChatTranslation(({ replyId, zh, asideZh, segments, speechComplete, streaming = false }) => {
      const meta = replyMeta.get(replyId);
      if (!meta?.msgObj || meta.aborted || meta.transDone) return;
      if (zh && !/^台词?$/.test(zh)) sync.mark(meta, 'token');
      if (segments?.length || (zh && (!streaming || speechComplete))) sync.mark(meta, 'sentence');
      const isCurrentSession = meta.sessionId === appState.currentSessionId;
      const el = isCurrentSession
        ? document.querySelector(`.msg.assistant[data-reply-id="${replyId}"]`)
        : null;
      const finalAside = asideZh || meta.msgObj.asideJa || '';
      if (el) {
        const follow = atLatestMessage();
        el.querySelector('.zh').textContent = zh || '';
        el.querySelector('.aside').textContent = finalAside ? `（${finalAside}）` : '';
        if (follow) $('messages').scrollTop = $('messages').scrollHeight;
      }
      const onStage = isCurrentSession && appState.subtitleMessage === meta.msgObj;
      if (streaming) {
        if (!onStage || activeCaption?.meta !== meta) return;
        const notes = (asideZh || '').split(/\s*／\s*/).slice(0,-1);
        const moreNotes = notes.length > (meta.notes?.length || 0);
        const moreLines = segments?.length > (meta.segments?.length || 0);
        if (!moreLines && !moreNotes && !(speechComplete && !meta.speechComplete)) return;
        if (moreNotes) meta.notes = notes;
        if (moreLines) meta.segments = segments;
        if (speechComplete) meta.speechComplete = true;
        setSubtitle(meta.msgObj.content, meta.speechComplete ? zh : (meta.segments || []).join(''),
          meta.msgObj.asideJa, meta.msgObj);
        sync.update();
        return;
      }
      meta.translationFailed = !zh && !!meta.msgObj.content;
      if (meta.translationFailed) translationFailures.add(meta.msgObj);
      meta.transDone = true;
      meta.segments = segments;
      meta.notes = asideZh ? asideZh.split(/\s*／\s*/) : [];
      meta.msgObj.zh = zh || '';
      meta.msgObj.asideZh = asideZh || '';
      sync.mark(meta, 'translated');
      if (meta.retry) {
        if (!zh?.trim()) return failReply({ replyId, message:'未收到完整译文' });
        if (!commitRetry(replyId, meta)) return failReply({ replyId, message:'新答未能保存' });
      } else if(saveSessions()){
        const s=appState.sessions.find(s=>s.id===meta.sessionId);
        if(s&&zh)archive.sync(s);
      }
      if (onStage) {
        setSubtitle(meta.msgObj.content, zh || '', finalAside, meta.msgObj);
        sync.update();
      }
    });

    window.amadeus2.onChatError(failReply);

    window.amadeus2.onTtsBatch(({ epoch, batchId, items, replyId, more }) => {
      if (replyId && replyId !== speakingReply) {
        window.amadeus2.ttsPlayed({ epoch, batchId, phase: 'end' });
        return;
      }
      moreAudio = Boolean(more);
      currentTtsEpoch = epoch;
      currentTtsBatch = batchId;
      const steps = replyMeta.get(replyId)?.steps || [];
      const playable = items.map(it => ({ ...it,
        pages: steps.flatMap((step,id) => step.clip === it.segment ? [{ id, weight:step.weight }] : []),
      }));
      timeline.play(playable).catch((err) => {
        if (currentTtsEpoch !== epoch || currentTtsBatch !== batchId || (replyId && speakingReply !== replyId)) return;
        console.warn('音频播放受限:', err);
        window.StageL2D.setSpeaking(false);
        speechDucking(false);
        window.amadeus2.ttsPlayed({ epoch, batchId, phase: 'end', decodeFailed: err.message === '音频解码失败' });
        setStatus('ready', '音频受限');
      });
    });

    window.amadeus2.onTtsStopped((payload) => {
      if (payload && typeof payload.epoch === 'number' && payload.epoch < currentTtsEpoch) return;
      if (payload?.replyId && payload.replyId !== speakingReply) return;
      if (typeof payload?.epoch === 'number') currentTtsEpoch = payload.epoch;
      if (payload?.replyId && payload.replyId === speakingReply) {
        const meta = replyMeta.get(payload.replyId);
        if (meta?.started && activeCaption?.meta === meta) {
          meta.finished = true;
          refreshSpokenCaption();
        }
        cancelPendingCaption();
        speakingReply = 0;
        if (moreAudio || payload.hadAudio === false && $('statusBadge').classList.contains('busy')) setStatus('ready', '在线待机');
      }
      if (payload?.decodeFailures > 0) {
        setStatus('ready', payload.hadAudio ? '部分配音无法播放，文字已保留' : '音频解码失败，文字已保留');
      }
      moreAudio = false;
      timeline.clear();
      window.StageL2D.setSpeaking(false);
      speechDucking(false);
      if (payload?.replyId) {
        // 若聊天预览了表情但整批 TTS 失败，补齐最终表情并消费 newTurnPending
        const lastMeta = replyMeta.get(payload.replyId);
        if (lastMeta && lastMeta.pendingPreviewCommit && lastMeta.sessionId === appState.currentSessionId) {
          lastMeta.pendingPreviewCommit = false;
          window.StageL2D.applyEmotionTag(lastMeta.finalEmotion || 'neutral', { allowNeutralMotion: true, tone:lastMeta.finalTone });
          window.StageL2D.finishText(lastMeta.notesJa.length === 1 ? lastMeta.notesJa[0] : '');
        }
      }
    });

    window.amadeus2.onTtsError(({ message }) => {
      console.warn('TTS 错误:', message);
      setStatus('ready', '配音异常（文字正常）');
    });

    window.amadeus2.onMemoryUpdated(({ memories, receipt }) => {
      appState.memories = Array.isArray(memories) ? memories : [];
      renderMemories();
      hideMemoryNotice();
      if (!receipt || receipt.sessionId !== appState.currentSessionId) return;
      if (receipt.duplicate) return showMemoryNotice('这条记忆已置顶');
      showMemoryNotice('已存入长期记忆', '撤销', async () => {
        const ok = await window.amadeus2.undoPin(receipt.replyId).catch(()=>false);
        if (receipt.sessionId === appState.currentSessionId) {
          showMemoryNotice(ok ? '已撤销这次保存' : '无法撤销，请在记忆页核对');
        }
      });
    });
  }

  // ── 麦克风转写（SenseVoiceSmall）────────────────────────────────
  async function toggleMic() {
    const btn = $('micBtn');
    if (appState.theatreMode || appState.micOpening || transcribing) return;
    const generation = ++micGeneration;
    const sessionId = appState.currentSessionId;
    const stale = () => generation !== micGeneration || sessionId !== appState.currentSessionId;
    if (appState.micActive) {
      transcribing = true;
      const handle = appState.micActive;
      appState.micActive = null;
      btn.classList.remove('recording');
      setStatus('busy', '语音转写中…');
      try {
        const res = await handle.stop();
        if (stale()) return;
        if (window.AmbientAudio) window.AmbientAudio.setDucking(false, 'mic');
        if (!res || res.peak < 0.008) {
          setStatus('ready', '未检测到人声');
          return;
        }
        const out = await window.amadeus2.asrTranscribe(new Uint8Array(res.buf));
        if (stale()) return;
        const text = typeof out === 'string' ? out : ((out && out.text) || '');
        setStatus('ready', '在线待机');
        if (text && text.trim()) {
          const tools = window.ChatTools.get();
          if (appState.chatBusy || $('chatInput').value || tools.image || tools.pending || tools.forceSearch) {
            $('chatInput').value += ($('chatInput').value ? ' ' : '') + text.trim();
            setStatus('ready', '转写已加入草稿');
          } else {
            transcribing = false;
            sendChat(text.trim(), null, false);
          }
        } else {
          setStatus('ready', '未识别到文字');
        }
      } catch (err) {
        if (stale()) return;
        if (window.AmbientAudio) window.AmbientAudio.setDucking(false, 'mic');
        appendMsg('error', '语音识别失败：' + (err.message || err));
        setStatus('ready', '语音异常');
      } finally {
        if (!stale()) {
          transcribing = false;
          $('sendBtn').hidden = appState.chatBusy;
        }
      }
      return;
    }

    appState.micOpening = true;
    appState.micCancelPending = false;
    try {
      btn.classList.add('recording');
      setStatus('busy', '正在录音（再次点击发送）…');
      if (window.AmbientAudio) window.AmbientAudio.setDucking(true, 'mic');
      const handle = await window.MicLib.startCapture();
      if (appState.micCancelPending) {
        appState.micCancelPending = false;
        btn.classList.remove('recording');
        if (window.AmbientAudio) window.AmbientAudio.setDucking(false, 'mic');
        handle.stop({ discard: true }).catch(() => {});
        return;
      }
      appState.micActive = handle;
    } catch (err) {
      if (window.AmbientAudio) window.AmbientAudio.setDucking(false, 'mic');
      btn.classList.remove('recording');
      appendMsg('error', '无法打开麦克风：' + (err.message || err));
      setStatus('ready', '在线待机');
    } finally {
      appState.micOpening = false;
    }
  }

  // ── 长期记忆渲染与操作 ────────────────────────────────────────
  let memoryNoticeTimer;
  function hideMemoryNotice() {
    clearTimeout(memoryNoticeTimer);
    $('memoryNotice').hidden = true;
    $('memoryAction').onclick = null;
  }

  function showMemoryNotice(text, label, action) {
    hideMemoryNotice();
    $('memoryNotice').hidden = false;
    $('memoryNote').textContent = text;
    const button = $('memoryAction');
    button.hidden = !action;
    if (action) {
      button.textContent = label;
      button.onclick = () => { hideMemoryNotice(); action(); };
    }
    memoryNoticeTimer = setTimeout(hideMemoryNotice, action ? 15000 : 4000);
  }

  function renderMemories() {
    const list = $('memList');
    const items = appState.memories || [];
    $('memCountBadge').textContent = `${items.length} 条`;
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = '<p class="hint">还没记下什么。聊天时也可以说「记住：我喜欢看科幻小说」。</p>';
      return;
    }
    for (const m of items) {
      const memText = m.m || m.text || '';
      const memAt = m.t || m.at || '';
      if (!memText) continue;
      const row = document.createElement('div');
      row.className = 'mem-item' + (m.pin ? ' pinned' : '');
      const body = document.createElement('div');
      body.className = 'mem-body';
      const actions = document.createElement('details');
      const text = document.createElement('summary');
      text.textContent = (m.paused?'已暂停 · ':'')+memText;
      if (m.pin) text.setAttribute('aria-label','已置顶 · '+memText);
      actions.appendChild(text);
      body.appendChild(actions);
      const meta = document.createElement('div');
      meta.className = 'mem-meta';
      const label={manual:'手动保存',command:'聊天指令',auto:'自动提炼'}[m.source?.kind]||'来源未知';
      meta.textContent = (m.pin ? '已置顶 · ' : '') + (memAt ? memAt + ' · ' : '') + label+' · 版本 '+(m.version||1);
      actions.appendChild(meta);
      if(m.source?.original){
        const details=document.createElement('details');
        const summary=document.createElement('summary');
        const s=appState.sessions.find(a=>a.id===m.source.sessionId);
        summary.textContent=m.source.sessionId?(s?'来源 · '+s.title:'源会话已删除 · 保存时原句'):'保存时原句';
        details.append(summary,document.createTextNode(m.source.original));
        actions.append(details);
      }
      const edit=document.createElement('button');
      edit.className='mini-btn';
      edit.textContent='编辑';
      edit.onclick=()=>{
        const area=document.createElement('textarea');
        area.value=memText;
        area.maxLength=100;
        const cancel=document.createElement('button');
        cancel.className='mini-btn';cancel.textContent='取消';cancel.onclick=renderMemories;
        edit.textContent='保存并置顶';
        edit.onclick=()=>window.amadeus2.memoryEdit({id:m.id,version:m.version,value:area.value})
          .catch(()=>alert('保存失败，请核对内容是否为空、重复或已更新。'));
        body.replaceChildren(area,edit,cancel);
        area.focus();
      };
      actions.appendChild(edit);
      const pause=document.createElement('button');
      pause.className='mini-btn pause-memory';
      pause.textContent=m.paused?'恢复用于聊天':'暂停用于聊天';
      pause.onclick=()=>window.amadeus2.memoryPause({id:m.id,version:m.version})
        .catch(()=>alert('请重新打开记忆页，核对条目。'));
      actions.appendChild(pause);

      const del = document.createElement('button');
      del.className = 'mem-del';
      del.title = '忘掉这条记忆';
      del.textContent = '删除';
      del.addEventListener('click', () => {
        window.amadeus2.memoryRemove(memText).catch(() => alert('删除失败，请检查记忆文件。'));
      });
      actions.appendChild(del);
      row.appendChild(body);
      list.appendChild(row);
    }
  }

  // ── 设置面板渲染 ──────────────────────────────────────────────
  function openPreference(key, focus = false) {
    const entry = key && $('prefMenu').querySelector('[data-pref="' + key + '"]');
    const previous = $('prefMenu').querySelector('[aria-current="page"]');
    previous?.removeAttribute('aria-current');
    $('prefMenu').hidden = !!entry;
    $('prefHeader').hidden = !entry;
    $('saveSettingsBtn').hidden = key !== 'models';
    for (const page of document.querySelectorAll('.pref-page')) page.hidden = page.id !== 'pref-' + key;
    $('tab-settings').querySelector('.panel-scroll').scrollTop = 0;
    if (!entry) {
      if (focus) previous?.focus();
      return;
    }
    entry.setAttribute('aria-current','page');
    $('prefTitle').textContent = entry.querySelector('span').firstChild.textContent;
    if (key === 'memory') archive.preferences();
    if (key === 'advanced') archive.updateTrace();
    $('prefBack').focus({preventScroll:true});
  }

  function syncPersonalHint() {
    $('memTidyHint').hidden = !$('memTidyCheck').checked || !appState.settings?.aux_llm?.enabled;
  }

  function showReadyState(s) {
    const configured = s.fish.has_key && s.fish.reference_id;
    setStatus('ready', !s.deepseek.has_key ? '请在设置中填写主对话密钥' :
      !appState.voiceEnabled ? '文字对话已配置' : configured ? '对话与配音已配置' : '请填写配音密钥和声线 ID');
  }

  function refreshActingPanel() {
    const {parameterActing, axes, slots} = window.StageL2D.getState();
    if ($('stillFace').options.length !== slots) {
      $('stillFace').replaceChildren();
      $('motionFace').replaceChildren();
      const {faces, routes} = window.FacePresets.profile(slots);
      for (const face of faces) {
        $('stillFace').append(new Option(String(face.id).padStart(2, '0') + ' · ' + face.name, face.id));
      }
      for (const [tag, [id]] of Object.entries(routes)) {
        $('motionFace').append(new Option(faces[id].name + ' · ' + tag, tag));
      }
      $('motionFace').value = 'joy';
    }
    $('armsToggleBtn').disabled = !axes.includes('ParamArmPose');
    $('rigReport').hidden = true;
    $('rigIds').hidden = true;
    $('rigIds').open = false;
    $('rigMapping').value = '';
    $('legacyPanel').hidden = parameterActing;
    $('parameterPanel').hidden = !parameterActing;
    const controls = [['MouthOpenY','张口'],['MouthForm','嘴角'],['LipWidth','唇宽'],['LipRound','圆唇'],
      ['BrowLY','左眉'],['BrowRY','右眉'],['IrisSize','瞳孔'],['Cheek','脸红']];
    const available = controls.filter(([name]) => axes.includes('Param' + name)).map(([,label]) => label);
    $('axisHint').textContent = available.length ? '当前绑定了' + available.join('、') + '。' : '请检查模型参数绑定。';
  }

  function renderSettings(s) {
    if(currentSession())archive.refresh();
    appState.settings = s;
    followStage.configure(s.ui);
    const needsSetup = !s.deepseek.has_key || (s.ui.voice_enabled && (!s.fish.has_key || !s.fish.reference_id));
    $('settingsBtn').classList.toggle('needs-setup', needsSetup);
    $('settingsBtn').title = needsSetup ? '设置 · 请确认 API 配置' : '设置';
    const setBadge = (elId, sec) => {
      const el = $(elId);
      if (sec.has_key) {
        el.className = 'badge-own';
        el.textContent = '已配置';
      } else {
        el.className = 'badge-missing';
        el.textContent = '未配置';
      }
    };
    window.ChatTools.configure(s);
    $('cfgSearchMode').value = s.ui.search_mode;
    $('cfgVision').value = s.ui.vision_provider;
    setBadge('searchStatus', s.search);
    if (s.search.has_key && !s.search.dedicated) $('searchStatus').textContent = '复用官方直连密钥';
    setBadge('dsStatus', s.deepseek);
    if ($('auxStatus') && s.aux_llm) setBadge('auxStatus', s.aux_llm);
    setBadge('fishStatus', s.fish);
    setBadge('asrStatus', s.asr);

    $('cfgDsUrl').value = s.deepseek.base_url || '';
    $('cfgDsModel').value = s.deepseek.model || '';
    if ($('cfgDsThinking')) $('cfgDsThinking').value = ['off', 'disabled', 'low', 'high', 'max'].includes(s.deepseek.thinking) ? s.deepseek.thinking : 'off';
    if ($('cfgAuxEnabled') && s.aux_llm) {
      $('cfgAuxEnabled').checked = Boolean(s.aux_llm.enabled);
      $('cfgAuxUrl').value = s.aux_llm.base_url || 'https://api.deepseek.com';
      $('cfgAuxModel').value = s.aux_llm.model || 'deepseek-flash';
      if ($('cfgAuxThinking')) $('cfgAuxThinking').value = ['off', 'disabled', 'low', 'high', 'max'].includes(s.aux_llm.thinking) ? s.aux_llm.thinking : 'off';
    }
    $('cfgFishRef').value = s.fish.reference_id || '';
    $('cfgFishModel').value = s.fish.model || '';
    $('fishModels').replaceChildren(...s.fish.model_options.map((id) =>
      new Option(id.endsWith('-free') ? '免费通道' : '付费模型', id)));
    $('cfgSubLang').value = (s.ui && s.ui.subtitle_lang) || 'zh';
    const syncMode = s.ui?.subtitle_sync;
    $('cfgSubSync').value = ['sync','brief','instant'].includes(syncMode) ? syncMode : 'sync';
    const size = s.ui?.subtitle_size;
    $('cfgSubSize').value = $('subtitle').dataset.size = ['small','large'].includes(size) ? size : 'standard';
    $('memTidyCheck').checked = !(s.ui && s.ui.ai_tidy_memory === false);
    syncPersonalHint();

    appState.subtitleLang = $('cfgSubLang').value;
    syncSubtitleModeUi();
    appState.voiceEnabled = !(s.ui && s.ui.voice_enabled === false);
    $('voiceToggleBtn').textContent = appState.voiceEnabled ? '语音：开' : '语音：关';
    $('voiceToggleBtn').classList.toggle('active', appState.voiceEnabled);
    appState.stageAside = !(s.ui && s.ui.stage_aside === false);
    $('prefVoice').checked = appState.voiceEnabled;
    $('prefAside').checked = appState.stageAside;
    $('parameterActing').checked = s.ui.parameter_acting === true;
    $('linkCues').checked = s.ui.link_cues === true;
    window.StageL2D.setLinkCues($('linkCues').checked);
    if ($('asideToggleBtn')) {
      $('asideToggleBtn').textContent = appState.stageAside ? '微旁白：开' : '微旁白：关';
      $('asideToggleBtn').classList.toggle('active', appState.stageAside);
    }
    appState.ambientEnabled = !(s.ui && s.ui.ambient_enabled === false);
    appState.ambientVolume = Number.isFinite(s.ui && s.ui.ambient_volume) ? s.ui.ambient_volume : 0.35;
    appState.ambientPreset = (s.ui && typeof s.ui.ambient_preset === 'string') ? s.ui.ambient_preset : 'auto';
    appState.bgmEnabled = Boolean(s.ui && s.ui.bgm_enabled === true);
    appState.bgmVolume = Number.isFinite(s.ui && s.ui.bgm_volume) ? s.ui.bgm_volume : 0.22;
    appState.bgmTrack = (s.ui && typeof s.ui.bgm_track === 'string') ? s.ui.bgm_track : '';
    appState.bgmMode = (s.ui && ['order', 'shuffle', 'single'].includes(s.ui.bgm_mode)) ? s.ui.bgm_mode : 'order';
    syncAmbientUi();
  }

  // ── 绑定 UI 交互 ─────────────────────────────────────────────
  function bindUi() {
    $('licensePanel').addEventListener('toggle', async () => {
      if (!$('licensePanel').open || $('licenseText').dataset.ready) return;
      try {
        $('licenseText').textContent = await window.amadeus2.getLicense();
        $('licenseText').dataset.ready = '1';
      } catch { $('licenseText').textContent = '请打开源码目录的 LICENSE.md 查看完整许可。'; }
    });
    window.addEventListener('pagehide', flushAudioPatch);
    for (const b of $('prefMenu').querySelectorAll('button')) {
      b.onclick = () => openPreference(b.dataset.pref);
    }
    $('prefBack').onclick = () => openPreference(null, true);
    $('prefVoice').onchange = () => $('voiceToggleBtn').click();
    $('prefAside').onchange = () => $('asideToggleBtn').click();
    $('pref-models').oninput = () => {
      $('prefMenu').querySelector('[data-pref="models"] small').textContent = '有尚未保存的修改';
    };
    const closeMenu = event => {
      if (!$('chatMore').contains(event.target)) $('chatMore').open = false;
    };
    document.addEventListener('pointerdown', closeMenu);
    document.addEventListener('focusin', closeMenu);
    $('chatMore').addEventListener('click', e => {
      if (e.target.closest('button')) $('chatMore').open = false;
    });
    document.querySelectorAll('#tabs button').forEach((b) => {
      b.addEventListener('click', () => switchTab(b.dataset.tab));
    });
    document.querySelectorAll('[data-panel]').forEach(b => {
      b.addEventListener('click', () => openShortcut(b));
    });
    document.querySelectorAll('#environmentTabs button').forEach(b => {
      b.addEventListener('click', () => switchTab('scene', b.dataset.section));
    });
    $('closeSideBtn').addEventListener('click', closeSide);
    $('wakeBtn').addEventListener('click', () => toggleTheatreMode(false));

    if ($('subtitleToggleBtn')) {
      $('subtitleToggleBtn').addEventListener('click', () => {
        const order = ['zh', 'zh_only', 'off'];
        const cur = appState.subtitleLang || 'zh';
        const next = order[(order.indexOf(cur) + 1) % order.length];
        appState.subtitleLang = next;
        syncSubtitleModeUi();
        setSubtitle(appState.lastJa, appState.lastZh, appState.lastAside, appState.subtitleMessage);
        sync.update();
        saveUiPatch({ subtitle_lang: next });
      });
    }
    $('quickOutfitBtn').addEventListener('click', () => {
      if (!appState.paths) return;
      const available = Object.keys(outfitsCatalog).filter((key) => Object.hasOwn(appState.paths.models, key));
      if (available.length > 1) followStage.selectOutfit(available[(available.indexOf(appState.outfit) + 1) % available.length]);
    });
    $('theatreBtn').addEventListener('click', () => toggleTheatreMode());

    // 在舞台上保留 Tab 快捷键。侧栏和输入区内允许正常键盘导航。
    window.addEventListener('keydown', (e) => {
      if (e.isComposing || e.repeat || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (appState.theatreMode) toggleTheatreMode(false);
        else if ($('chatMore').open) {
          $('chatMore').open = false;
          $('chatMore').querySelector('summary').focus();
        }
        else if (appState.activeTab === 'settings' && !$('prefHeader').hidden) openPreference(null,true);
        else if (!$('sessionDrawer').classList.contains('hidden') && appState.activeTab === 'chat' && !$('side').classList.contains('hidden')) $('sessionDrawer').classList.add('hidden');
        else if (!$('side').classList.contains('hidden')) closeSide();
        else if (!$('stopSpeakBtn').hidden) stopAllPlayback();
        else document.activeElement?.blur();
        return;
      }
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (!appState.theatreMode && (e.shiftKey || document.activeElement?.closest('#side,#stageDock'))) return;
        e.preventDefault();
        toggleTheatreMode();
      }
    });

    // Tab 1: 对话与多会话
    $('recallTurn').onclick = () => changeLastTurn('recall');
    $('retryTurn').onclick = () => changeLastTurn('retry');
    $('searchRetry').onclick = () => changeLastTurn('search');
    $('quickSearch').onchange = event => setQuickSearch(event.target.value);
    window.addEventListener('keydown', event => {
      if (appState.theatreMode || (appState.activeTab !== 'chat' && document.activeElement !== $('chatInput')) || !event.ctrlKey || !event.shiftKey || event.repeat || event.isComposing) return;
      if (event.code === 'KeyP') {
        event.preventDefault();
        $('attachImage').click();
      } else if (event.code === 'KeyS') {
        event.preventDefault();
        setQuickSearch(window.ChatTools.get().mode === 'manual' ? 'off' : 'manual');
      }
    });
    $('sendBtn').addEventListener('click', () => sendChat($('chatInput').value));
    $('chatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) { e.preventDefault(); sendChat($('chatInput').value); }
    });
    $('stopSpeakBtn').addEventListener('click', stopAllPlayback);
    $('micBtn').addEventListener('click', toggleMic);
    $('voiceToggleBtn').addEventListener('click', () => {
      appState.voiceEnabled = !appState.voiceEnabled;
      $('prefVoice').checked = appState.voiceEnabled;
      if (!appState.voiceEnabled) {
        cancelPendingCaption();
        window.StageL2D.cancelCues(Boolean(speakingReply && !replyMeta.get(speakingReply)?.started));
        speakingReply = 0;
        timeline.clear();
        window.amadeus2.ttsStop();
        if (!appState.chatBusy && !transcribing && !appState.micActive && !appState.micOpening) setStatus('ready', '在线待机');
      }
      $('voiceToggleBtn').textContent = appState.voiceEnabled ? '语音：开' : '语音：关';
      $('voiceToggleBtn').classList.toggle('active', appState.voiceEnabled);
      saveUiPatch({ voice_enabled: appState.voiceEnabled });
      if (!appState.chatBusy) showReadyState(appState.settings);
    });
    if ($('asideToggleBtn')) {
      $('asideToggleBtn').addEventListener('click', () => {
        appState.stageAside = !appState.stageAside;
        $('prefAside').checked = appState.stageAside;
        if (!appState.stageAside) window.StageL2D.cancelCues();
        $('asideToggleBtn').textContent = appState.stageAside ? '微旁白：开' : '微旁白：关';
        $('asideToggleBtn').classList.toggle('active', appState.stageAside);
        saveUiPatch({ stage_aside: appState.stageAside });
      });
    }
    $('renameSessionDialog').addEventListener('keydown', event => event.stopPropagation());
    $('renameSessionDialog').addEventListener('close', event => {
      if (event.target.open) return;
      $('renameSessionForm').reset();
      $('renameSessionForm').onsubmit = $('sessionName').oninput = null;
    });
    $('cancelSessionName').addEventListener('click', () => $('renameSessionDialog').close());
    $('sessionDrawerBtn').addEventListener('click', () => {
      $('sessionDrawer').classList.toggle('hidden');
    });
    $('closeDrawerBtn').addEventListener('click', () => {
      $('sessionDrawer').classList.add('hidden');
    });
    $('newSessionBtn').addEventListener('click', startNewSession);
    $('exportSession').addEventListener('click', () => sessionStore.exportOne(currentSession()));

    // 环境与声音
    document.querySelectorAll('#lightBtns .opt-btn').forEach((b) => {
      b.addEventListener('click', () => applyLighting(b.dataset.lighting));
    });
    if ($('ambientToggleBtn')) {
      $('ambientToggleBtn').addEventListener('click', () => {
        appState.ambientEnabled = !appState.ambientEnabled;
        if (window.AmbientAudio) window.AmbientAudio.setEnabled(appState.ambientEnabled);
        syncAmbientUi();
        saveUiPatch({ ambient_enabled: appState.ambientEnabled });
      });
    }
    if ($('ambientVolRange')) {
      $('ambientVolRange').addEventListener('input', (e) => {
        appState.ambientVolume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
        if (window.AmbientAudio) window.AmbientAudio.setVolume(appState.ambientVolume);
        syncAmbientUi();
        saveAudioPatchDebounced({ ambient_volume: appState.ambientVolume });
      });
    }
    document.querySelectorAll('#ambientPresetBtns [data-ambient]').forEach((b) => {
      b.addEventListener('click', () => {
        appState.ambientPreset = b.dataset.ambient || 'auto';
        if (!appState.ambientEnabled) {
          appState.ambientEnabled = true;
          if (window.AmbientAudio) window.AmbientAudio.setEnabled(true);
        }
        if (window.AmbientAudio) window.AmbientAudio.setPreset(appState.ambientPreset);
        syncAmbientUi();
        saveUiPatch({ ambient_enabled: appState.ambientEnabled, ambient_preset: appState.ambientPreset });
      });
    });
    if ($('bgmToggleBtn')) {
      $('bgmToggleBtn').addEventListener('click', () => {
        appState.bgmEnabled = !appState.bgmEnabled;
        if (window.AmbientAudio) window.AmbientAudio.setBgmEnabled(appState.bgmEnabled);
        syncAmbientUi();
        saveUiPatch({ bgm_enabled: appState.bgmEnabled });
      });
    }
    if ($('bgmVolRange')) {
      $('bgmVolRange').addEventListener('input', (e) => {
        appState.bgmVolume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
        if (window.AmbientAudio) window.AmbientAudio.setBgmVolume(appState.bgmVolume);
        syncAmbientUi();
        saveAudioPatchDebounced({ bgm_volume: appState.bgmVolume });
      });
    }
    if ($('bgmTrackSelect')) {
      $('bgmTrackSelect').addEventListener('change', (e) => {
        const trackId = e.target.value || '';
        appState.bgmTrack = trackId;
        appState.bgmEnabled = true;
        if (window.AmbientAudio) window.AmbientAudio.setBgmTrack(trackId, true);
        syncAmbientUi();
        saveUiPatch({ bgm_enabled: true, bgm_track: trackId });
      });
    }
    if ($('bgmPrevBtn')) {
      $('bgmPrevBtn').addEventListener('click', () => {
        if (!window.AmbientAudio) return;
        if (!appState.bgmEnabled) {
          appState.bgmEnabled = true;
          window.AmbientAudio.setBgmEnabled(true);
        }
        window.AmbientAudio.prevBgm();
        const st = window.AmbientAudio.getState();
        appState.bgmTrack = st.bgmTrackId;
        syncAmbientUi();
        saveUiPatch({ bgm_enabled: true, bgm_track: appState.bgmTrack });
      });
    }
    if ($('bgmNextBtn')) {
      $('bgmNextBtn').addEventListener('click', () => {
        if (!window.AmbientAudio) return;
        if (!appState.bgmEnabled) {
          appState.bgmEnabled = true;
          window.AmbientAudio.setBgmEnabled(true);
        }
        window.AmbientAudio.nextBgm();
        const st = window.AmbientAudio.getState();
        appState.bgmTrack = st.bgmTrackId;
        syncAmbientUi();
        saveUiPatch({ bgm_enabled: true, bgm_track: appState.bgmTrack });
      });
    }
    if ($('bgmModeBtn')) {
      $('bgmModeBtn').addEventListener('click', () => {
        const order = ['order', 'shuffle', 'single'];
        const next = order[(order.indexOf(appState.bgmMode) + 1) % order.length];
        appState.bgmMode = next;
        if (window.AmbientAudio) window.AmbientAudio.setBgmMode(next);
        syncAmbientUi();
        saveUiPatch({ bgm_mode: next });
      });
    }
    document.querySelectorAll('#camBtns .opt-btn').forEach((b) => {
      b.addEventListener('click', () => applyCamera(b.dataset.cam, true, { durationMs: 560 }));
    });
    $('armsToggleBtn').addEventListener('click', () => {
      const next = !window.StageL2D.getState().armsCrossed;
      window.StageL2D.setArms(next, { manual: true });
      syncArmsUi(next);
    });
    $('mouseToggleBtn').addEventListener('click', () => {
      const active = !$('mouseToggleBtn').classList.contains('active');
      window.StageL2D.setMouseEnabled(active);
      $('mouseToggleBtn').classList.toggle('active', active);
      $('mouseToggleBtn').textContent = active ? '眼神跟随：开' : '眼神跟随：关';
    });
    $('linkCues').onchange = () => {
      window.StageL2D.setLinkCues($('linkCues').checked);
      saveUiPatch({ link_cues:$('linkCues').checked });
    };
    $('parameterActing').onchange = () => {
      const enabled = $('parameterActing').checked;
      window.StageL2D.setParameterActing(enabled);
      refreshActingPanel();
      saveUiPatch({parameter_acting:enabled});
    };
    function preview(id, code) {
      const ok = window.StageL2D.previewParameter(id, code);
      $('faceHint').textContent = !ok ? '请等这句播放完再预览。' : Number.isInteger(id)
        ? '已定格。点击恢复自动，或直接开始下一轮。' : '下一轮会跟随对话。';
    }
    $('checkRig').onclick = () => {
      const report = window.StageL2D.inspectRig();
      $('rigReport').textContent = window.RigPlan.describe(report);
      $('rigReport').hidden = false;
      $('rigIds').hidden = !report;
      $('rigMapping').value = report ? JSON.stringify(report.parameters, null, 2) : '';
    };
    $('showFace').onclick = () => preview(Number($('stillFace').value));
    $('playFace').onclick = () => preview(null, $('motionFace').value);
    $('autoFace').onclick = () => preview(null, 'neutral');
    $('exprBtns').onclick = event => {
      const button=event.target.closest('[data-expr]');
      if(!button)return;
      for(const b of $('exprBtns').children)b.classList.toggle('active',b===button);
      window.StageL2D.manualPose();
      window.StageL2D.setExpressionRaw(button.dataset.expr||null);
    };
    $('motionBtns').onclick = event => {
      const button=event.target.closest('[data-motion]');
      if(!button)return;
      window.StageL2D.manualPose();
      window.StageL2D.playMotion(appState.character.live2d.motions[button.dataset.motion],{force:true});
    };

    // 长期记忆
    const doAddMemory = async () => {
      const text = $('memInput').value.trim();
      if (!text || $('memAddBtn').disabled) return;
      $('memAddBtn').disabled = true;
      try {
        const saved=await window.amadeus2.memoryAdd({ text, tidy: $('memTidyCheck').checked });
        if(!saved)return;
        if ($('memInput').value.trim() === text) $('memInput').value = '';
      } catch (_) {
        alert('未能保存记忆，请检查记忆文件或磁盘空间。');
      } finally {
        $('memAddBtn').disabled = false;
      }
    };
    $('memAddBtn').addEventListener('click', doAddMemory);
    $('memInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doAddMemory(); }
    });
    $('memTidyCheck').addEventListener('change', () => {
      syncPersonalHint();
      saveUiPatch({ ai_tidy_memory: $('memTidyCheck').checked });
    });
    $('memClearBtn').addEventListener('click', async () => {
      if (!confirm('清空个人记忆并取消待处理的提炼与整理？保留聊天、自定义背景和已收录的日记与约定。')) return;
      await window.amadeus2.memoryClear().catch(() => alert('清空失败，请检查记忆文件。'));
    });

    // 设置
    $('cfgSubSize').addEventListener('change', () => {
      const size = $('cfgSubSize').value;
      $('subtitle').dataset.size = size;
      refreshSpokenCaption();
      saveUiPatch({ subtitle_size: size });
    });
    $('cfgSubSync').addEventListener('change', () => {
      sync.update();
      saveUiPatch({ subtitle_sync: $('cfgSubSync').value });
    });
    $('cfgSubLang').addEventListener('change', () => {
      appState.subtitleLang = $('cfgSubLang').value;
      syncSubtitleModeUi();
      setSubtitle(appState.lastJa, appState.lastZh, appState.lastAside, appState.subtitleMessage);
      sync.update();
      saveUiPatch({ subtitle_lang: appState.subtitleLang });
    });
    $('saveSettingsBtn').addEventListener('click', async () => {
      const patch = {
        search: { api_key: $('cfgSearchKey').value.trim() },
        deepseek: {
          api_key: $('cfgDsKey').value.trim(),
          base_url: $('cfgDsUrl').value.trim() || 'https://api.deepseek.com',
          model: $('cfgDsModel').value.trim() || 'deepseek-flash',
          thinking: ($('cfgDsThinking') && $('cfgDsThinking').value) || 'off',
        },
        aux_llm: $('cfgAuxEnabled') ? {
          enabled: Boolean($('cfgAuxEnabled').checked),
          api_key: $('cfgAuxKey').value.trim(),
          base_url: $('cfgAuxUrl').value.trim() || 'https://api.deepseek.com',
          model: $('cfgAuxModel').value.trim() || 'deepseek-flash',
          thinking: ($('cfgAuxThinking') && $('cfgAuxThinking').value) || 'off',
        } : undefined,
        fish: {
          api_key: $('cfgFishKey').value.trim(),
          reference_id: $('cfgFishRef').value.trim(),
          model: $('cfgFishModel').value.trim() || 's3-pro-free',
        },
        asr: {
          api_key: $('cfgAsrKey').value.trim(),
        },
        ui: {
          search_mode: $('cfgSearchMode').value,
          vision_provider: $('cfgVision').value,
          subtitle_lang: $('cfgSubLang').value,
          subtitle_sync: $('cfgSubSync').value,
        },
      };
      const models = appState.settings.fish.model_options;
      if (models.length && !models.includes(patch.fish.model)) {
        $('cfgFishModel').closest('details').open = true;
        $('settingsFeedback').textContent = 'Fish Audio 型号未识别，未保存。请选择列表中的型号，免费版为 s3-pro-free。';
        $('cfgFishModel').focus();
        return;
      }
      let updated;
      try {
        updated = await window.amadeus2.saveSettings(patch);
      } catch (err) {
        $('settingsFeedback').textContent = err.message.includes('跨站') ? '服务地址已跨站，请重新填写对应密钥。' : '保存失败，请检查服务地址、模型和配置文件。';
        return;
      }
      $('cfgSearchKey').value = '';
      $('cfgDsKey').value = '';
      if ($('cfgAuxKey')) $('cfgAuxKey').value = '';
      $('cfgFishKey').value = '';
      $('cfgAsrKey').value = '';
      renderSettings(updated);
      if (!appState.chatBusy) showReadyState(updated);
      $('prefMenu').querySelector('[data-pref="models"] small').textContent = '主对话、辅助模型、联网和语音服务';
      $('settingsFeedback').textContent = '设置已保存';
      setTimeout(() => {
        if ($('settingsFeedback').textContent === '设置已保存') $('settingsFeedback').textContent = '';
      }, 2500);
    });
  }

  // ── 启动初始化 ───────────────────────────────────────────────
  async function boot() {
    bindUi();
    bindIpcEvents();
    startAmbientFx();
    const sessions = await sessionStore.load();
    appState.sessions = sessions.length ? sessions : [makeSession()];
    appState.currentSessionId = appState.sessions[0].id;

    try {
      const [paths, character, settings, mems] = await Promise.all([
        window.amadeus2.getPaths(),
        window.amadeus2.getCharacter(),
        window.amadeus2.getSettings(),
        window.amadeus2.memoryList().catch(() => null),
      ]);

      appState.paths = paths;
      appState.character = character;
      document.title = 'Amadeus Community · ' + character.name;
      $('chatInput').placeholder = '和' + character.name + '说点什么…';
      $('profileIdentity').textContent = character.name+' · '+character.id;
      appState.memories = Array.isArray(mems) ? mems : [];

      renderSettings(settings);
      renderMemories();
      if (settings.unreadable) $('settingsFeedback').textContent = '配置无法读取，原文件已保留，请检查 settings.json';
      if (!mems) {
        $('memList').textContent = '记忆文件无法读取，原文件已保留。';
        const restore=document.createElement('button');
        restore.className='mini-btn';restore.textContent='另存损坏原件并恢复副本';
        restore.onclick=()=>window.amadeus2.memoryRestore().catch(()=>alert('未找到有效的恢复副本，原件已保留。'));
        $('memList').append(restore);
      }

      const ui = settings.ui || {};
      appState.scene = ui.scene || 'living_room';
      appState.lighting = ui.lighting || 'afternoon';
      appState.outfit = ui.outfit || (character.live2d && character.live2d.default_outfit) || 'normal';
      appState.camera = ui.camera || 'bust';

      buildSceneButtons();
      initOutfitCatalog();
      applyEnvironment(appState.scene, appState.lighting, false, { applySceneCamera: false });
      const initRoom = paths.scenes[appState.scene] || {};
      const initOff = initRoom.cameraOffset || {};
      applyCamera(appState.camera, false, {
        zoom: Number.isFinite(initOff.zoom) ? initOff.zoom : 1.0,
        panX: Number.isFinite(initOff.panX) ? initOff.panX : 0,
        panY: Number.isFinite(initOff.panY) ? initOff.panY : 0,
        instant: true,
      });

      if (window.AmbientAudio) {
        window.AmbientAudio.init(paths.audio, {
          enabled: appState.ambientEnabled,
          volume: appState.ambientVolume,
          preset: appState.ambientPreset,
          bgmEnabled: appState.bgmEnabled,
          bgmVolume: appState.bgmVolume,
          bgmTrack: appState.bgmTrack,
          bgmMode: appState.bgmMode,
          scene: appState.scene,
          lighting: appState.lighting,
          sceneAmbient: initRoom.ambient || null,
          onBgmChange: (st) => {
            if (st && st.bgmTrackId && st.bgmTrackId !== appState.bgmTrack) {
              appState.bgmTrack = st.bgmTrackId;
              saveUiPatch({ bgm_track: appState.bgmTrack });
            }
            syncAmbientUi();
          },
        });
        syncAmbientUi();
      }

      const modelKeys = Object.keys(paths.models);
      let problem = !modelKeys.length ? '当前为无模型模式。聊天、语音和日记可独立使用。接入方法见 docs/LIVE2D.md。'
        : !paths.runtimeReady ? '缺少本地渲染库，暂用无模型模式。请查看 docs/LIVE2D.md。' : '';
      if (!modelKeys.length && paths.modelProblems) problem='模型清单或引用文件无效，请运行 npm run check:model。';
      if (!problem) {
        try {
          await window.StageL2D.init(paths, $('l2d'), $('stage'), {
            character,
            outfit: modelKeys.includes(appState.outfit) ? appState.outfit :
              (modelKeys.includes(character.live2d.default_outfit) ? character.live2d.default_outfit : modelKeys[0]),
            camera: appState.camera,
            parameterActing: $('parameterActing').checked,
            getMouthLevel: () => timeline.getLevel(),
            onArmsChange: syncArmsUi,
          });
        } catch {
          problem='模型加载失败，仍可对话。请运行 npm run check:model 检查资源。';
        }
      }
      if (problem) {
        paths.models={};
        $('modelHint').textContent=problem;
        $('modelHint').hidden=false;
        $('currentOutfitBadge').textContent='未接入';
        $('outfitCountBadge').textContent='0 套';
        for (const id of ['quickOutfitBtn','armsToggleBtn','mouseToggleBtn','linkCues','followOutfit']) $(id).disabled=true;
        for (const el of document.querySelectorAll('#outfitGroupTabs button, #outfitView button, [data-cam]')) el.disabled=true;
        $('manualPose').hidden=true;
        $('l2d').hidden=true;
      } else {
        refreshActingPanel();
        for (const [kind,values] of [['expr',character.live2d.expressions],['motion',character.live2d.motions]]) {
          for (const [tag,value] of Object.entries(values||{})) {
            if (kind==='expr' ? typeof value!=='string'||!value : !window.StageBindings.motion(value)) continue;
            const b=document.createElement('button');
            b.className='opt-btn';b.dataset[kind]=kind==='motion'?tag:value;b.textContent=tag;
            $(kind+'Btns').append(b);
          }
        }
      }

      appState.outfit = window.StageL2D.getState().outfit;
      if (!problem) updateOutfitButtons();
      renderCurrentSessionMessages(true);

      showReadyState(settings);
    } catch (err) {
      console.error(err);
      setStatus('busy', '初始化异常');
      appendMsg('error', '舞台初始化失败：' + (err.message || err));
    }
  }

  boot();
})();
