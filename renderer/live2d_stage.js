'use strict';
// Amadeus Community Live2D 剧场控制器：
window.StageL2D = (() => {
  const DEFAULT_EMO_EXPR = {};
  const DEFAULT_EMO_MOTION = {};

  // 情绪 → 垂手(false) / 抱胸(true) 自然倾向（带冷却，不覆盖用户手动切换）
  const EMO_ARMS_PREF = {
    thinking: true,
    serious: true,
    serious_speaking: true,
    angry: true,
    unhappy: true,
    smug: true,
    shy: true,
    tsundere: true,
    blush: true,
    flustered: true,
    soft_blush: false,
    smile: false,
    happy: false,
    joy: false,
    surprise: false,
    puzzled: false,
    sad: false,
    nod: false,
    wink: false,
    closed: false,
  };

  // 非标准近义词归一化（防止 AI 临时造词如 embarrassed/nervous/tender/annoyed 跌成面瘫）
  const EMO_ALIAS = {
    embarrassed: 'blush',
    embarrass: 'blush',
    bashful: 'blush',
    nervous: 'flustered',
    panic: 'flustered',
    panicked: 'flustered',
    fluster: 'flustered',
    love: 'soft_blush',
    loving: 'soft_blush',
    affection: 'soft_blush',
    affectionate: 'soft_blush',
    tender: 'soft_blush',
    gentle: 'soft_blush',
    warm: 'soft_blush',
    fond: 'soft_blush',
    soft: 'soft_blush',
    relieved: 'smile',
    relief: 'smile',
    laugh: 'happy',
    excited: 'happy',
    cheerful: 'happy',
    tease: 'smug',
    teasing: 'smug',
    playful: 'wink',
    annoyed: 'unhappy',
    irritated: 'angry',
    mad: 'angry',
    glare: 'unhappy',
    pout: 'shy',
    pouting: 'shy',
    stern: 'serious',
    focused: 'thinking',
    confused: 'puzzled',
    curious: 'puzzled',
    question: 'puzzled',
    shock: 'surprise',
    shocked: 'surprise',
    startled: 'surprise',
    sigh: 'sad',
    tired: 'sad',
    worried: 'sad',
    apologetic: 'sad',
  };

  function normalizeEmotionTag(raw) {
    const k = String(raw || 'neutral').trim().toLowerCase().replace(/[\s-]+/g, '_');
    return Object.hasOwn(EMO_ALIAS, k) ? EMO_ALIAS[k] : k;
  }

  const MOTION_DURATIONS = [];
  const EXPR_META = Object.create(null);
  const POSE_KEYS = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamEyeBallX', 'ParamEyeBallY'];
  const EXPR_POSE_DELTA = Object.create(null);

  function zeroPoseMap() {
    const o = {};
    for (const k of POSE_KEYS) o[k] = 0;
    return o;
  }

  const state = {
    app: null,
    model: null,
    paths: null,
    canvas: null,
    holder: null,
    emoExprMap: { ...DEFAULT_EMO_EXPR },
    emoMotionMap: { ...DEFAULT_EMO_MOTION },
    onArmsChange: null,
    outfit: 'normal',
    camera: 'bust',
    zoomFactor: 1.0,
    panX: 0,
    panY: 0,
    camTween: null, // 平滑运镜补间：{ token, startAt, durationMs, from: { scale, x, y }, camera, zoomFactor, panX, panY }
    camTweenToken: 0,
    hasAppliedCamera: false,
    armsCrossed: false,
    renderedArmPose: 0.0,
    armTrans: null,
    manualArmLockUntil: 0,
    lastAutoArmAt: 0,
    mouseEnabled: true,
    activeExpr: null,
    activeEmoTag: 'neutral',
    exprOffset: zeroPoseMap(), // 表情切换头身微倾平滑过渡抵消量
    activeOneShotUntil: 0,
    lastMotionIdx: null,
    lastMotionAt: -Infinity,
    bindings: {},
    lips: {},
    newTurnPending: false,
    turnStartExpr: undefined,
    pendingBlinkAt: 0,
    mouseBlend: 1.0,
    loadToken: 0,

    // 低延迟眼动主导鼠标跟随
    ptrTargetX: 0,
    ptrTargetY: 0,
    ptrSmoothX: 0,
    ptrSmoothY: 0,

    // 待机自然微扫视（Micro-saccade）
    saccadeTargetX: 0,
    saccadeTargetY: 0,
    saccadeSmoothX: 0,
    saccadeSmoothY: 0,
    saccadeNextAt: performance.now() + 2200,

    // Amadeus 拟口型 × 停顿闸门 + 说话伴随微律动
    speaking: false,
    betweenClips: false,
    mouth: 0,
    gate: 1,
    talkGain: 0,
    mouthLevelFn: null,
    recover: null,
    linkCues: false,
    cue: null,
    manualFace: false,
    pointerAt: 0,
    headX: 0,
    headY: 0,

    // E-mote 自然眨眼（55ms 闭 / 25ms 停 / 65ms 开）
    blinkNextAt: performance.now() + 2600,
    blinkStartAt: 0,
    blinkActive: false,
    lastTickMs: performance.now(),
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('无法加载 Live2D 本地依赖: ' + src));
      document.head.appendChild(s);
    });
  }

  async function init(paths, canvasEl, holderEl, opts = {}) {
    state.paths = paths;
    state.canvas = canvasEl;
    state.holder = holderEl;
    state.mouthLevelFn = opts.getMouthLevel || null;
    state.onArmsChange = typeof opts.onArmsChange === 'function' ? opts.onArmsChange : null;

    // 优先采用当前角色的 Live2D 配置中定义的表情与动作映射
    const charL2d = opts.character?.live2d || {};
    state.bindings=charL2d;
    if (opts.parameterActing) setParameterActing(true);
    state.lips={rate:1,gain:1,threshold:0.018,...charL2d.lip_sync};
    if (charL2d && charL2d.expressions && typeof charL2d.expressions === 'object') {
      state.emoExprMap = { ...DEFAULT_EMO_EXPR, ...charL2d.expressions };
    }
    if (charL2d && charL2d.motions && typeof charL2d.motions === 'object') {
      state.emoMotionMap = { ...DEFAULT_EMO_MOTION, ...charL2d.motions };
    }
    for (const key of ['closed','wink']) {
      const name=state.emoExprMap[key];
      if (name) EXPR_META[name]={skipBlink:true};
    }
    for(const name of charL2d.skip_blink||[])EXPR_META[name]={skipBlink:true};
    for (const [name,values] of Object.entries(charL2d?.expression_offsets||{})) {
      EXPR_POSE_DELTA[name]=Object.fromEntries(POSE_KEYS.filter(k=>Number.isFinite(values?.[k])).map(k=>[k,values[k]]));
    }
    for (const [index,ms] of Object.entries(charL2d?.motion_durations||{})) {
      if (/^\d{1,4}$/.test(index) && Number.isFinite(ms)) MOTION_DURATIONS[index]=clamp(ms,100,30000);
    }
    if (opts.camera) state.camera = opts.camera;

    await loadScript(paths.vendorUrl + '/live2dcubismcore.min.js');
    await loadScript(paths.vendorUrl + '/pixi.min.js');
    await loadScript(paths.vendorUrl + '/cubism4.min.js');
    if (!window.PIXI || !window.PIXI.live2d) throw new Error('Live2D Cubism4 引擎未正确加载');

    window.PIXI = PIXI;
    PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);

    state.app = new PIXI.Application({
      view: canvasEl,
      resizeTo: holderEl,
      transparent: true,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    new ResizeObserver(() => {
      if (!state.app) return;
      state.app.resize();
      if (!state.camTween) applyCameraImmediate();
    }).observe(holderEl);

    bindPointerEvents(canvasEl);

    state.app.ticker.add(() => tick());
    const initOutfit = opts.outfit || (charL2d && charL2d.default_outfit) || 'normal';
    await loadOutfit(initOutfit);
  }

  function computeCameraPose(mode, zoomFactor, panX, panY) {
    if (!state.app || !state.model) return null;
    const sw = state.holder.clientWidth || 960;
    const sh = state.holder.clientHeight || 720;
    const mw = state.model.internalModel.width || 1500;
    const mh = state.model.internalModel.height || 4926;

    let baseScale, baseY;
    if (mode === 'closeup') {
      baseScale = Math.min((sw * 1.45) / mw, (sh * 2.75) / mh);
      baseY = sh * 0.42 + mh * baseScale * 0.305;
    } else if (mode === 'full') {
      baseScale = Math.min((sw * 0.88) / mw, (sh * 0.94) / mh);
      baseY = sh * 0.51;
    } else {
      // bust 半身剧场黄金取景：眉眼清晰且不遮挡房间桌面细节
      baseScale = Math.min((sw * 1.15) / mw, (sh * 2.08) / mh);
      baseY = sh * 0.46 + mh * baseScale * 0.252;
    }

    // Keep the face in the close-up while zooming. The model origin is at half height.
    const focus = mode === 'closeup' ? .32 : mode === 'full' ? .5 : .34;
    baseY += (baseY - sh * focus) * (zoomFactor - 1);
    return {
      scale: baseScale * zoomFactor,
      x: sw * 0.5 + panX,
      y: baseY + panY,
      baseScale,
      baseX: sw * 0.5,
      baseY,
    };
  }

  function applyCameraImmediate() {
    const pose = computeCameraPose(state.camera, state.zoomFactor, state.panX, state.panY);
    if (!pose || !state.model) return;
    state.model.anchor.set(0.5, 0.5);
    state.model.scale.set(pose.scale);
    state.model.x = pose.x;
    state.model.y = pose.y;
    state.hasAppliedCamera = true;
  }

  function cancelCameraTween(syncFromCurrent = false) {
    state.camTweenToken++;
    if (!state.camTween) return;
    state.camTween = null;
    if (syncFromCurrent && state.model) {
      const base = computeCameraPose(state.camera, 1.0, 0, 0);
      if (base && base.baseScale > 0) {
        state.zoomFactor = clamp(state.model.scale.x / base.baseScale, 0.45, 3.0);
        state.panX = state.model.x - base.baseX;
        state.panY = state.model.y - computeCameraPose(state.camera,state.zoomFactor,0,0).baseY;
      }
    }
  }

  function setCamera(mode, opts = {}) {
    const nextMode = ['bust', 'closeup', 'full'].includes(mode) ? mode : state.camera;
    const nextZoom = Number.isFinite(opts.zoom) ? clamp(opts.zoom, 0.45, 3.0) : 1.0;
    const nextPanX = Number.isFinite(opts.panX) ? opts.panX : 0;
    const nextPanY = Number.isFinite(opts.panY) ? opts.panY : 0;
    const durationMs = Number.isFinite(opts.durationMs) ? Math.max(0, opts.durationMs) : 540;
    const instant = Boolean(opts.instant) || durationMs <= 16;

    const token = ++state.camTweenToken;
    const from = (state.model && state.hasAppliedCamera)
      ? { scale: state.model.scale.x, x: state.model.x, y: state.model.y }
      : null;

    state.camera = nextMode;
    state.zoomFactor = nextZoom;
    state.panX = nextPanX;
    state.panY = nextPanY;

    if (instant || !state.model || !from) {
      state.camTween = null;
      applyCameraImmediate();
      return;
    }

    const dest = computeCameraPose(nextMode, nextZoom, nextPanX, nextPanY);
    if (!dest) {
      state.camTween = null;
      return;
    }
    const unchanged = Math.abs(from.scale - dest.scale) < 1e-4 &&
      Math.abs(from.x - dest.x) < 0.5 &&
      Math.abs(from.y - dest.y) < 0.5;
    if (unchanged) {
      state.camTween = null;
      applyCameraImmediate();
      return;
    }

    state.camTween = {
      token,
      startAt: performance.now(),
      durationMs,
      from,
      camera: nextMode,
      zoomFactor: nextZoom,
      panX: nextPanX,
      panY: nextPanY,
    };
  }

  function triggerBlink(nowMs = performance.now()) {
    const meta = state.activeExpr ? EXPR_META[state.activeExpr] : null;
    if (meta && meta.skipBlink) return;
    if (!state.blinkActive) {
      state.blinkActive = true;
      state.blinkStartAt = nowMs;
    }
  }

  function setArms(crossed, opts = {}) {
    if(!state.bindings.parameters?.ParamArmPose)return;
    const next = !!crossed;
    const nowMs = performance.now();
    if (opts.manual !== false) {
      // 用户手动点按钮或台本显式指定姿态时，12s 内自动联动不反向覆盖
      state.manualArmLockUntil = nowMs + 12000;
    }
    const changed = next !== state.armsCrossed;
    state.armsCrossed = next;

    if (opts.instant || !state.model) {
      state.renderedArmPose = next ? 1.0 : 0.0;
      state.armTrans = null;
    } else if (changed || Math.abs(state.renderedArmPose - (next ? 1.0 : 0.0)) > 0.01) {

      state.armTrans = {
        startAt: nowMs,
        durationMs: 260,
        swapAt: 105,
        target: next ? 1.0 : 0.0,
        swapped: false,
      };
      state.pendingBlinkAt = nowMs + 28;
    }

    if (changed && state.onArmsChange) {
      try { state.onArmsChange(state.armsCrossed); } catch (_) {}
    }
  }

  function setMouseEnabled(on) {
    state.mouseEnabled = !!on;
    if (!on) {
      state.ptrTargetX = 0;
      state.ptrTargetY = 0;
    }
  }

  // Cubism's resetExpression clears playback but leaves currentExpression cached.
  // Preload without starting playback, then commit only the last request for this model.
  let expressionRequest = null;
  function setExpressionRaw(exprName) {
    const prevName = state.activeExpr;
    const nextName = exprName || null;
    if (prevName !== nextName) {
      const oldD = (prevName && EXPR_POSE_DELTA[prevName]) || {};
      const newD = (nextName && EXPR_POSE_DELTA[nextName]) || {};
      for (const k of POSE_KEYS) {
        state.exprOffset[k] += (oldD[k] || 0) - (newD[k] || 0);
      }
    }
    state.activeExpr = nextName;
    const model = state.model;
    if (!model) return;
    const em = model.internalModel.motionManager.expressionManager;
    if (!em) return;
    if (expressionRequest?.model === model && expressionRequest.name === nextName) return;
    const request = expressionRequest = { model, name: nextName };
    if (!nextName) {
      em.resetExpression();
      em.currentExpression = em.defaultExpression;
      return;
    }
    const index = em.getExpressionIndex(nextName);
    const current = () => expressionRequest === request && model === state.model && !em.destroyed;
    const failed = () => {
      if (!current()) return;
      expressionRequest = null;
      if (index >= 0 && em.expressions[index] === null) em.expressions[index] = undefined;
      setExpressionRaw(null);
    };
    if (index < 0) return failed();
    const commit = loaded => {
      if (!current()) return;
      if (!loaded) return failed();
      if (em.currentExpression === loaded) return;
      // Use the bundled manager's synchronous restore. setExpression would await a second load.
      em.resetExpression();
      em.currentExpression = loaded;
      em.restoreExpression();
    };
    if (em.expressions[index]) commit(em.expressions[index]);
    else em.loadExpression(index).then(commit).catch(failed);
  }

  function playMotion(value, opts = {}) {
    const spec=window.StageBindings.motion(value);
    const definitions=state.model?.internalModel.motionManager?.definitions;
    if(!spec || !definitions || !Object.hasOwn(definitions,spec.group) ||
        !definitions[spec.group]?.[spec.index])return;
    const nowMs=performance.now();
    const idle=Boolean(opts.idle);
    if(!idle && !opts.force && nowMs-state.lastMotionAt<1400)return;
    if(!idle){
      const ms=spec.duration_ms ?? (spec.group==='Default'?MOTION_DURATIONS[spec.index]:null) ?? 2000;
      state.activeOneShotUntil=nowMs+ms;
      state.lastMotionIdx=value;
      state.lastMotionAt=nowMs;
      if(value===state.emoMotionMap.nod)state.pendingBlinkAt=nowMs+220;
    }
    state.model.motion(spec.group,spec.index,idle?1:3).catch(()=>{});
  }

  // Numeric controls own only the bound axes. Never stack a baked face or a talk
  // motion on them. A model without the extension continues using the old path.
  function createActor() {
    return window.FaceActing.create({...state.bindings?.performance, slots:state.slots});
  }

  function setParameterActing(enabled) {
    if (Boolean(state.actor) === Boolean(enabled)) return;
    state.manualFace = false;
    state.pinned = false;
    state.cue = state.recover = state.track = state.shape = null;
    state.newTurnPending = false;
    state.gate = state.mouth = 0;
    setExpressionRaw(null);
    state.exprOffset = zeroPoseMap();
    state.actor = enabled ? createActor() : null;
    if (state.speaking) applyEmotionTag(state.activeEmoTag);
    else if (!enabled) playMotion(state.bindings?.idle_motion, {idle:true});
  }

  function previewParameter(id, code) {
    if (!state.actor || state.speaking) return false;
    state.cue = state.recover = null;
    const now = performance.now();
    state.pinned = Number.isInteger(id);
    if (state.pinned) state.actor.still(id, now);
    else {
      const [face, tone] = String(code || 'neutral').split('__');
      state.actor.start(face, tone, now);
      // Let a manual reaction decay like a short text-only turn.
      state.actor.end(now + 1200);
    }
    return true;
  }

  function prepareSpeech(item, buffer) {
    if (!state.actor || !state.model) return null;
    return window.SpeechShape.prepare(item, buffer, {
      ...state.lips, readings:state.bindings.performance?.readings
    });
  }

  function applyEmotionTag(tag, opts = {}) {
    if (state.pinned || (state.linkCues && state.manualFace)) return;
    // 上一句的余韵只属于原表情，新台词预览时立即取消。
    state.recover = null;
    const nowMs = performance.now();
    const key = normalizeEmotionTag(tag);
    const isPreview = Boolean(opts.preview);
    const prevExpr = state.activeExpr;
    const isFreshTurn = state.newTurnPending;
    const baseTurnExpr = isFreshTurn
      ? (state.turnStartExpr !== undefined ? state.turnStartExpr : prevExpr)
      : prevExpr;
    if (!isPreview) {
      state.newTurnPending = false;
      state.turnStartExpr = undefined;
      state.activeEmoTag = key;
    }

    if (state.actor) {
      state.actor.start(key, opts.tone || '', nowMs, opts);
      return;
    }

    let expr = Object.prototype.hasOwnProperty.call(state.emoExprMap, key)
      ? state.emoExprMap[key]
      : null;
    let motion = Object.prototype.hasOwnProperty.call(state.emoMotionMap, key)
      ? state.emoMotionMap[key]
      : null;

    setExpressionRaw(expr);
    // 同表情新回合重触发时补一次自然轻眨眼增强活人感反馈
    if (!isPreview && expr && expr === baseTurnExpr && isFreshTurn) {
      state.pendingBlinkAt = nowMs + 40;
    }

    // 显式指定 arms 优先；否则按情绪倾向在冷却外自然联动垂手/抱胸
    if (typeof opts.arms === 'boolean') {
      setArms(opts.arms, { manual: true, instant: !!opts.instantArms });
    } else if (opts.autoArms !== false && Object.prototype.hasOwnProperty.call(EMO_ARMS_PREF, key)) {
      const pref = EMO_ARMS_PREF[key];
      if (pref !== state.armsCrossed && nowMs >= state.manualArmLockUntil && nowMs - state.lastAutoArmAt >= 4500) {
        state.lastAutoArmAt = nowMs;
        setArms(pref, { manual: false });
      }
    }

    if (motion != null && !opts.skipMotion) {
      // neutral 仅在说话中或明确要求时偶尔触发日常轻晃，避免纯归位时乱动
      if (key !== 'neutral' || opts.allowNeutralMotion) {
        // Repeating the same reaction does not require restarting the same large gesture.
        if (!(state.linkCues && isFreshTurn && expr === baseTurnExpr && state.lastMotionIdx === motion &&
            nowMs < state.activeOneShotUntil)) playMotion(motion, { force: !!opts.forceMotion || isFreshTurn });
      }
    }
  }

  function cueAside(note) {
    if (!state.linkCues || state.manualFace) return;
    const kind = window.StageCues.identify(note);
    const now = performance.now();
    if (!kind || (kind === 'nod' && ((state.lastMotionIdx !== state.emoMotionMap.neutral && now < state.activeOneShotUntil) || state.armTrans))) return;
    if (kind !== 'nod' && EXPR_META[state.activeExpr]?.skipBlink) return;
    state.cue = { kind, at:now };
  }

  function finishText(note) {
    if (state.actor) {
      if (!state.pinned) {
        cueAside(note);
        state.actor.end(performance.now());
      }
      return;
    }
    if (!state.linkCues || state.manualFace) return;
    cueAside(note);
    state.recover = { startAt:performance.now() + 2800 };
  }

  function cancelCues(resetFace = false) {
    state.cue = null;
    if (state.actor && resetFace && !state.pinned) {
      state.activeEmoTag = 'neutral';
      state.actor.start('neutral', '', performance.now());
    }
    if (!state.linkCues) return;
    state.pendingBlinkAt = 0;
    if (resetFace && !state.manualFace) {
      state.recover = null;
      state.newTurnPending = false;
      state.activeEmoTag = 'neutral';
      setExpressionRaw(null);
    }
  }

  function setSpeaking(on, emotionTag, opts = {}) {
    const wasSpeaking = state.speaking;
    const continuing = wasSpeaking || Boolean(opts.continuation);
    state.speaking = !!on;
    if (state.actor) {
      state.track = on ? opts.track : null;
      state.shape = state.track?.() || null;
      state.voiceTone = state.shape?.tone || opts.tone || '';
      state.betweenClips = !on && !!opts.more;
      if (on) {
        applyEmotionTag(emotionTag || 'neutral', {tone:state.voiceTone, continuation:continuing});
      } else if (!opts.more && !state.pinned) {
        state.actor.end(performance.now());
        state.gate = state.mouth = 0;
      }
      return;
    }
    if (on) {
      state.recover = null;
      state.betweenClips = false;
      const normTag = emotionTag ? normalizeEmotionTag(emotionTag) : '';
      if (normTag) {
        // 长句连播中途遇到 neutral 分句时保留当前已激活表情，绝不把神态清空成面瘫
        const keepActiveExpr = continuing && normTag === 'neutral' && Boolean(state.activeExpr);
        if (keepActiveExpr) {
          if (performance.now() >= state.activeOneShotUntil) {
            playMotion(state.emoMotionMap.neutral);
          }
        } else {
          const emoChanged = normTag !== state.activeEmoTag;
          if (continuing && !emoChanged && !state.newTurnPending && !opts.forceMotion) return;
          applyEmotionTag(normTag, {
            skipMotion: !!opts.skipMotion,
            allowNeutralMotion: true,
            forceMotion: Boolean(opts.forceMotion) || (continuing && emoChanged),
          });
        }
      } else if (!wasSpeaking && performance.now() >= state.activeOneShotUntil) {
        playMotion(state.emoMotionMap.neutral);
      }
    } else if (wasSpeaking || state.betweenClips) {
      state.betweenClips = Boolean(opts.more);
      state.recover = opts.more || (state.linkCues && state.manualFace) ? null : { startAt: performance.now() + 2800 };
    }
  }

  function computeBlinkMul(nowMs) {
    const meta = state.activeExpr ? EXPR_META[state.activeExpr] : null;
    if (meta && meta.skipBlink) {
      state.blinkActive = false;
      return 1.0;
    }

    if (state.pendingBlinkAt > 0 && nowMs >= state.pendingBlinkAt) {
      state.pendingBlinkAt = 0;
      triggerBlink(nowMs);
    }

    if (!state.blinkActive) {
      // 仅在非剧烈惊讶期自动随机眨眼
      if (nowMs >= state.blinkNextAt && (nowMs >= state.activeOneShotUntil || state.lastMotionIdx !== state.emoMotionMap.surprise)) {
        state.blinkActive = true;
        state.blinkStartAt = nowMs;
      } else {
        return 1.0;
      }
    }
    const elapsed = (nowMs - state.blinkStartAt) / 1000;
    if (elapsed < 0.055) return 1.0 - elapsed / 0.055;
    if (elapsed < 0.080) return 0.0;
    if (elapsed < 0.145) return (elapsed - 0.080) / 0.065;
    state.blinkActive = false;
    state.blinkNextAt = nowMs + 2600 + Math.random() * 2900;
    return 1.0;
  }

  function tick() {
    const nowMs = performance.now();
    const dtSec = clamp((nowMs - state.lastTickMs) / 1000, 0.001, 0.05);
    state.lastTickMs = nowMs;

    // 电影感平滑运镜补间（带取消令牌防连续快切漂移，窗口缩放时自动贴合新目标坐标）
    if (state.camTween && state.model) {
      const tw = state.camTween;
      if (tw.token !== state.camTweenToken) {
        state.camTween = null;
      } else {
        const p = clamp((nowMs - tw.startAt) / tw.durationMs, 0, 1);
        const e = tw.durationMs >= 650
          ? (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2)
          : (1 - Math.pow(1 - p, 3));
        const dest = computeCameraPose(tw.camera, tw.zoomFactor, tw.panX, tw.panY);
        if (dest) {
          state.model.anchor.set(0.5, 0.5);
          state.model.scale.set(tw.from.scale + (dest.scale - tw.from.scale) * e);
          state.model.x = tw.from.x + (dest.x - tw.from.x) * e;
          state.model.y = tw.from.y + (dest.y - tw.from.y) * e;
        }
        if (p >= 1) state.camTween = null;
      }
    }

    // 鼠标平滑跟随
    const follow = state.linkCues || state.actor ? Math.exp(-Math.max(0, nowMs - state.pointerAt - 1200) / 1350) : 1;
    const tx = state.mouseEnabled ? state.ptrTargetX * follow : 0;
    const ty = state.mouseEnabled ? state.ptrTargetY * follow : 0;
    const alpha = 1.0 - Math.exp(-15.0 * dtSec);
    state.ptrSmoothX += (tx - state.ptrSmoothX) * alpha;
    state.ptrSmoothY += (ty - state.ptrSmoothY) * alpha;
    const head = state.linkCues || state.actor ? 1 - Math.exp(-7 * dtSec) : 1;
    state.headX += (state.ptrSmoothX - state.headX) * head;
    state.headY += (state.ptrSmoothY - state.headY) * head;

    // 动作期间柔化鼠标权重而非硬切断（防止动作结束瞬间弹跳）
    const inOneShot = nowMs < state.activeOneShotUntil;
    const targetMouseBlend = inOneShot ? 0.22 : 1.0;
    state.mouseBlend += (targetMouseBlend - state.mouseBlend) * (1.0 - Math.exp(-9.0 * dtSec));

    // 表情切换头身微倾平滑衰减（~0.36s 电影感柔和转头，避免快速闪切）
    const exprDecay = Math.exp(-6.5 * dtSec);
    for (const k of POSE_KEYS) {
      if (Math.abs(state.exprOffset[k]) > 0.002) {
        state.exprOffset[k] *= exprDecay;
      } else {
        state.exprOffset[k] = 0;
      }
    }

    // 待机自然微扫视（Micro-saccade）
    if (nowMs >= state.saccadeNextAt) {
      state.saccadeNextAt = nowMs + 2200 + Math.random() * 3000;
      if (Math.random() < 0.32) {
        state.saccadeTargetX = 0;
        state.saccadeTargetY = 0;
      } else {
        state.saccadeTargetX = (Math.random() * 2 - 1) * 0.17;
        state.saccadeTargetY = (Math.random() * 2 - 1) * 0.09;
      }
    }
    const sacK = 1.0 - Math.exp(-11.0 * dtSec);
    state.saccadeSmoothX += (state.saccadeTargetX - state.saccadeSmoothX) * sacK;
    state.saccadeSmoothY += (state.saccadeTargetY - state.saccadeSmoothY) * sacK;

    // Amadeus 停顿闸门拟口型（非振幅驱动——静音归零、发声平滑节奏开合）
    let targetMouth = 0;
    let targetTalkGain = 0;
    if (state.speaking) {
      const t = nowMs / 1000;
      if (state.actor && state.track) {
        state.shape = state.track();
        if (!state.pinned && state.shape?.voiced && state.voiceTone !== state.shape.tone) {
          state.voiceTone = state.shape.tone;
          state.actor.start(state.activeEmoTag, state.voiceTone, nowMs, {continuation:true});
        }
      }
      const flap = state.shape?.open ?? (0.58 - 0.48 * Math.abs(Math.sin(t * 10.5 * state.lips.rate)));
      let gate = state.gate;
      if (typeof state.mouthLevelFn === 'function') {
        const lvl = state.mouthLevelFn();
        const targetGate = state.shape && !state.shape.voiced ? 0
          : lvl === null ? 1 : (lvl > state.lips.threshold ? 1 : 0);
        const gk = 1 - Math.exp(-(targetGate > gate ? 18 : 7) * dtSec);
        state.gate += (targetGate - state.gate) * gk;
        gate = state.gate;
      }
      targetMouth = clamp(flap * gate * state.lips.gain, 0, 1);
      // 说话伴随微律动：发声时充分展现，句间短停顿保留 30% 柔和余波不僵住
      targetTalkGain = (0.30 + 0.70 * gate) * (inOneShot ? 0.35 : 1.0);
    }
    const mk = 1 - Math.exp(-22 * dtSec);
    state.mouth += (targetMouth - state.mouth) * mk;
    const tk = 1 - Math.exp(-(targetTalkGain > state.talkGain ? 6.5 : 3.2) * dtSec);
    state.talkGain += (targetTalkGain - state.talkGain) * tk;

    // 说话结束 2.8s 余韵后柔和降半格留余温（保留情绪温度同时为下一轮变化留出鲜明对比度）
    if (state.recover && !state.recover.done && nowMs >= state.recover.startAt) {
      state.recover.done = true;
      state.recover = null;
      setExpressionRaw(null);
    }

    if (!state.actor && state.model && state.model.internalModel) {
      const mm = state.model.internalModel.motionManager;
      if (mm && mm.isFinished()) {
        if (state.speaking && nowMs - state.lastMotionAt >= 2600) {
          // 长句朗读中途动作播完后持续衔接温和情绪动作 / Talk_Sway，避免后半段僵住没神态
          const emoMotion = state.emoMotionMap[state.activeEmoTag];
          const nextIdx = (emoMotion != null && state.lastMotionIdx !== emoMotion)
            ? emoMotion : state.emoMotionMap.neutral;
          if(nextIdx!=null)playMotion(nextIdx, { force: true });
          else playMotion(state.bindings.idle_motion,{idle:true});
        } else {
          playMotion(state.bindings.idle_motion,{idle:true});
        }
      }
    }
  }

  async function loadOutfit(outfitKey) {
    const token = ++state.loadToken;
    const key = Object.hasOwn(state.paths.models, outfitKey) ? outfitKey : 'normal';
    const url = state.paths.models[key];
    const newModel = await PIXI.live2d.Live2DModel.from(url, { autoInteract: false });
    if (token !== state.loadToken) {
      newModel.destroy();
      return false;
    }
    if (state.model) {
      expressionRequest = null;
      state.app.stage.removeChild(state.model);
      state.model.destroy({ children: true, texture: false, baseTexture: false });
    }

    const core = window.StageBindings.bind(newModel.internalModel.coreModel,state.bindings);
    state.axes = core.available();
    if (state.slots !== core.slots) {
      state.slots = core.slots;
      state.pinned = false;
      if (state.actor) {
        state.actor = createActor();
        if (state.speaking) state.actor.start(state.activeEmoTag, state.voiceTone, performance.now());
      }
    }
    state.activeOneShotUntil=0;
    state.lastMotionIdx=null;
    state.lastMotionAt=-Infinity;
    if (newModel.internalModel.focusController) {
      newModel.internalModel.focusController.targetX = 0;
      newModel.internalModel.focusController.targetY = 0;
      newModel.internalModel.focusController.x = 0;
      newModel.internalModel.focusController.y = 0;
    }

    state.renderedArmPose = state.armsCrossed ? 1.0 : 0.0;
    state.armTrans = null;
    state.lastAutoArmAt = 0;
    state.exprOffset = zeroPoseMap();

    newModel.internalModel.on('beforeModelUpdate', () => {
      const nowMs = performance.now();
      const t = nowMs / 1000;

      // 1. 叠加表情切换平滑抵消量（消除 0-fade 头部瞬跳）
      const eo = state.exprOffset;
      let dAx = eo.ParamAngleX;
      let dAy = eo.ParamAngleY;
      let dAz = eo.ParamAngleZ;
      let dBx = eo.ParamBodyAngleX;
      let dBy = eo.ParamBodyAngleY;
      let dBz = eo.ParamBodyAngleZ;
      let dEx = eo.ParamEyeBallX;
      let dEy = eo.ParamEyeBallY;
      let dBreath = 0;

      // 2. 鼠标跟随（平滑权重，不与动作硬冲突）+ 待机微扫视
      const mb = state.mouseBlend;
      const sx = state.headX * mb;
      const sy = state.headY * mb;
      const mouseBusy = Math.abs(state.ptrSmoothX) > 0.25 || Math.abs(state.ptrSmoothY) > 0.25;
      const sacWeight = (mouseBusy ? 0.28 : 1.0) * mb;

      dEx += state.ptrSmoothX * mb * 0.85 + state.saccadeSmoothX * sacWeight;
      dEy += state.ptrSmoothY * mb * 0.65 + state.saccadeSmoothY * sacWeight;
      dAx += sx * 12.2;
      dAy += sy * 7.8;
      dAz += -sx * 4.4;
      dBx += sx * 2.5;
      dBy += sy * 1.4;

      // 3. 说话伴随头肩微律动（让开口说话自带真人语调节拍，告别站桩）
      if (state.talkGain > 0.005) {
        const g = state.talkGain;
        dAy += (-2.2 + 4.6 * Math.sin(t * 2.85) * Math.cos(t * 1.15)) * g;
        dAx += (3.8 * Math.sin(t * 1.65 + 0.7)) * g;
        dAz += (4.4 * Math.sin(t * 1.35 + 1.9)) * g;
        dBy += (1.6 * Math.sin(t * 2.85 - 0.35)) * g;
        dBz += (1.4 * Math.sin(t * 1.35 + 0.4)) * g;
        dBx += (1.2 * Math.sin(t * 1.65 + 0.2)) * g;
      }


      if (state.armTrans) {
        const tr = state.armTrans;
        const el = nowMs - tr.startAt;
        if (!tr.swapped && el >= tr.swapAt) {
          tr.swapped = true;
          state.renderedArmPose = tr.target;
        }
        if (el >= tr.durationMs) {
          state.renderedArmPose = tr.target;
          state.armTrans = null;
        } else {
          const p = clamp(el / tr.durationMs, 0, 1);
          const swapFrac = tr.swapAt / tr.durationMs;
          let dip;
          if (p <= swapFrac) {
            // 快速下沉借力
            dip = Math.sin((p / swapFrac) * Math.PI * 0.5);
          } else {
            // 柔和回弹带极微过冲
            const q = (p - swapFrac) / (1 - swapFrac);
            dip = Math.cos(q * Math.PI * 0.5) - 0.14 * Math.sin(q * Math.PI);
          }
          const dir = tr.target > 0.5 ? 1 : -1;
          dBy -= 6.8 * dip;
          dAy -= 5.8 * dip;
          dBz += 2.6 * dir * dip;
          dAz -= 4.5 * dir * dip;
          dBreath -= 0.22 * dip;
        }
      }

      if (state.actor) {
        const {values, locked, skipBlink} = state.actor.sample(nowMs);
        // Absolute destinations prevent drift even when the SDK reuses the last frame.
        if (!locked) {
          const follow = state.mouseBlend * (state.speaking ? .2 : .45);
          values.ParamEyeBallX += state.ptrSmoothX * follow;
          values.ParamEyeBallY += state.ptrSmoothY * follow * .72;
          values.ParamAngleX += state.headX * follow * 6;
          values.ParamAngleY += state.headY * follow * 4;
          if (state.cue) {
            const pose = window.StageCues.sample(state.cue.kind, nowMs - state.cue.at);
            if (!pose) state.cue = null;
            else {
              values.ParamAngleY += pose.pitch;
              const kind = state.cue.kind;
              if (kind === 'down') values.ParamEyeBallY += (-.32 - values.ParamEyeBallY) * pose.look;
              if (kind === 'away') {
                state.cue.side ??= values.ParamEyeBallX < -.04 ? -1 : 1;
                values.ParamEyeBallX += (.4 * state.cue.side - values.ParamEyeBallX) * pose.look;
              }
              if (kind === 'back') {
                values.ParamEyeBallX *= 1 - pose.look;
                values.ParamEyeBallY *= 1 - pose.look;
              }
            }
          }
        }
        const blink = skipBlink ? 1 : computeBlinkMul(nowMs);
        values.ParamEyeLOpen *= blink;
        values.ParamEyeROpen *= blink;
        values.ParamArmPose = state.renderedArmPose;
        if (state.speaking && !locked) {
          window.FaceActing.lips(values, state.shape, state.mouth, state.gate * state.lips.gain);
        }
        for (const [name,value] of Object.entries(values)) core.setParameterValueById(name,value);
        return;
      }

      // Blend once, after the motion and pointer offsets. No extra expression or arm change.
      let eyeX = core.getParameterValueById('ParamEyeBallX') + dEx;
      let eyeY = core.getParameterValueById('ParamEyeBallY') + dEy;
      if (state.cue) {
        const {kind, at} = state.cue;
        const pose = window.StageCues.sample(kind, nowMs - at);
        if (!pose) state.cue = null;
        else {
          dAy += pose.pitch;
          if (kind === 'down') eyeY += (Math.min(eyeY, -.46) - eyeY) * pose.look;
          if (kind === 'away') {
            state.cue.side ??= eyeX < -.04 ? -1 : 1;
            eyeX += (state.cue.side * .58 - eyeX) * pose.look;
          }
          if (kind === 'back') { eyeX *= 1 - pose.look; eyeY *= 1 - pose.look; }
        }
      }
      core.setParameterValueById('ParamEyeBallX', clamp(eyeX, -1.0, 1.0));
      core.setParameterValueById('ParamEyeBallY', clamp(eyeY, -1.0, 1.0));
      core.setParameterValueById('ParamAngleX', clamp(core.getParameterValueById('ParamAngleX') + dAx, -30.0, 30.0));
      core.setParameterValueById('ParamAngleY', clamp(core.getParameterValueById('ParamAngleY') + dAy, -30.0, 30.0));
      core.setParameterValueById('ParamAngleZ', clamp(core.getParameterValueById('ParamAngleZ') + dAz, -30.0, 30.0));
      core.setParameterValueById('ParamBodyAngleX', clamp(core.getParameterValueById('ParamBodyAngleX') + dBx, -10.0, 10.0));
      core.setParameterValueById('ParamBodyAngleY', clamp(core.getParameterValueById('ParamBodyAngleY') + dBy, -10.0, 10.0));
      core.setParameterValueById('ParamBodyAngleZ', clamp(core.getParameterValueById('ParamBodyAngleZ') + dBz, -10.0, 10.0));
      if (dBreath !== 0) {
        core.setParameterValueById('ParamBreath', clamp(core.getParameterValueById('ParamBreath') + dBreath, 0.0, 1.0));
      }

      // 5. E-mote 自然眨眼
      const bmul = computeBlinkMul(nowMs);
      if (bmul < 0.999) {
        core.setParameterValueById('ParamEyeLOpen', core.getParameterValueById('ParamEyeLOpen') * bmul);
        core.setParameterValueById('ParamEyeROpen', core.getParameterValueById('ParamEyeROpen') * bmul);
      }

      // 6. 末环口型写入（严守不变量：说话时拟口型必赢，静音交还表情嘴型）
      if (state.speaking || state.mouth > 0.015) {
        core.setParameterValueById('ParamMouthOpenY', clamp(state.mouth, 0.0, 1.0));
      }

      // 7. 阶跃写入手臂姿态（零半透明叠影）
      core.setParameterValueById('ParamArmPose', state.renderedArmPose);
    });

    state.model = newModel;
    state.outfit = key;
    state.app.stage.addChild(newModel);
    state.camTween = null;
    applyCameraImmediate();
    if (!state.actor) playMotion(state.bindings.idle_motion,{idle:true});
    if (state.activeExpr) setExpressionRaw(state.activeExpr);
    return true;
  }

  function bindPointerEvents(canvasEl) {
    let dragging = false;
    let lastX = 0, lastY = 0;

    canvasEl.addEventListener('pointerdown', (e) => {
      cancelCameraTween(true);
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvasEl.setPointerCapture(e.pointerId);
    });

    canvasEl.addEventListener('pointermove', (e) => {
      if (dragging) {
        state.panX += e.clientX - lastX;
        state.panY += e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        applyCameraImmediate();
      } else if (state.mouseEnabled) {
        state.pointerAt = performance.now();
        const rect = canvasEl.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * (state.camera === 'full' ? 0.24 : 0.30);
        const rx = Math.max(120, rect.width * 0.45);
        const ry = Math.max(120, rect.height * 0.45);
        state.ptrTargetX = clamp((e.clientX - cx) / rx, -1.0, 1.0);
        state.ptrTargetY = clamp((cy - e.clientY) / ry, -1.0, 1.0);
      }
    });

    const endDrag = () => { dragging = false; };
    canvasEl.addEventListener('pointerup', endDrag);
    canvasEl.addEventListener('pointercancel', endDrag);
    canvasEl.addEventListener('pointerleave', () => {
      if (!dragging) { state.ptrTargetX = 0; state.ptrTargetY = 0; }
    });

    canvasEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      cancelCameraTween(true);
      state.zoomFactor = clamp(state.zoomFactor * (e.deltaY < 0 ? 1.08 : 0.92), 0.45, 3.0);
      applyCameraImmediate();
    }, { passive: false });
  }

  return {
    init,
    loadOutfit,
    cancelOutfitLoad: () => { state.loadToken++; },
    setCamera,
    setArms,
    setMouseEnabled,
    setParameterActing, previewParameter, prepareSpeech,
    setExpressionRaw,
    playMotion,
    applyEmotionTag,
    setSpeaking,
    setLinkCues(on) {
      state.linkCues = !!on;
      state.cue = null;
      state.manualFace = false;
    },
    cueAside, finishText, cancelCues,
    lookBack() {
      if (state.cue && !window.StageCues.sample(state.cue.kind, performance.now() - state.cue.at)) state.cue = null;
      if (state.linkCues && !state.manualFace && !state.speaking && !state.cue && !EXPR_META[state.activeExpr]?.skipBlink) {
        state.cue = {kind:'back', at:performance.now()};
      }
    },
    manualPose() {
      if (!state.linkCues) return;
      state.cue = null;
      state.manualFace = true;
      state.recover = null;
    },
    onNewUserTurn: () => {
      if (state.pinned) {
        state.pinned = false;
        state.actor.start('neutral', '', performance.now());
      }
      state.cue = null;
      state.manualFace = false;
      state.betweenClips = false;
      state.lastAutoArmAt = 0;
      state.newTurnPending = true;
      state.turnStartExpr = state.activeExpr;
      state.recover = null;
    },
    inspectRig() {
      const model = state.model?.internalModel?.coreModel;
      return model ? window.RigPlan.inspect(window.StageBindings.bind(model,state.bindings),state.bindings.performance) : null;
    },
    getState: () => ({
      outfit: state.outfit,
      camera: state.camera,
      zoomFactor: state.zoomFactor,
      panX: state.panX,
      panY: state.panY,
      cameraTweening: Boolean(state.camTween),
      modelScale: state.model ? state.model.scale.x : 0,
      modelX: state.model ? state.model.x : 0,
      modelY: state.model ? state.model.y : 0,
      armsCrossed: state.armsCrossed,
      activeExpr: state.activeExpr,
      activeEmoTag: state.activeEmoTag,
      parameterActing: Boolean(state.actor),
      axes: state.axes || [],
      slots: state.slots || 39,
      cue: state.cue?.kind || '',
      lastMotionIdx: state.lastMotionIdx,
      recoverPending: Boolean(state.recover && !state.recover.done),
    }),
  };
})();
