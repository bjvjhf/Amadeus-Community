'use strict';
// 连续语音时间线：整批 mp3 base64 解码为 AudioBuffer 后统一排程（AudioBufferSourceNode），
// 段间 40ms 交叉淡化无缝连播。一次 play() 即一个 speaking 会话：段间不回调、不归 neutral，
// onStart(item, index, track) 在起播时触发，onDone(解码失败段数) 在自然播完时触发。clear 取消整批并 resolve(false)。
// 无第三方依赖，Electron / Android WebView 通用；自动播放被拒时 play() reject，由调用方提示。
(function (global) {
  const XFADE = 0.04; // 段间交叉淡化（30~50ms 区间取 40ms）
  const LEAD = 0.06;  // 首段起播预留

  function b64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  // 兼容回调式 decodeAudioData（老 WebView 不返回 Promise）
  function decode(ctx, buffer) {
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(buffer, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }

  // S3 returns audio without word timestamps. Find a quiet 50 ms window near
  // each estimated text boundary. This only schedules text, never mouth motion.
  function captionOffsets(pages, buffer) {
    if (!pages || pages.length < 2) return [];
    const samples = buffer.getChannelData(0);
    const hz = buffer.sampleRate, duration = buffer.duration;
    const weights = pages.map(p => p.weight ?? Math.max(1, p.text.replace(/\s/g, '').length));
    const total = weights.reduce((a,b) => a+b, 0);
    const hold = Math.min(1.1, duration / pages.length * .7);
    let sum = 0, previous = 0;
    return pages.slice(1).map((page,i) => {
      sum += weights[i];
      const min = previous + hold, max = duration - (pages.length-i-1)*hold;
      const target = Math.max(min, Math.min(max, duration * sum / total));
      const radius = Math.min(.5, duration * .12);
      let best = target, score = Infinity;
      for (let t=Math.max(min,target-radius); t<=Math.min(max,target+radius); t+=.01) {
        let energy = 0, n = 0;
        const start = Math.max(0,Math.floor((t-.025)*hz));
        const end = Math.min(samples.length,Math.ceil((t+.025)*hz));
        for (let j=start; j<end; j+=4) { energy += samples[j] ** 2; n++; }
        const cost = Math.sqrt(energy/Math.max(1,n)) + Math.abs(t-target)*.035;
        if (cost < score) { best=t; score=cost; }
      }
      previous = best;
      return {at:best, id:page.id};
    });
  }

  function create(opts) {
    const o = opts || {};
    const onStart = typeof o.onStart === 'function' ? o.onStart : function () {};
    const onDone = typeof o.onDone === 'function' ? o.onDone : function () {};
    let ctx = o.context || null; // 默认首个 play 时创建；测试可注入 mock
    let session = null;
    // 音量分析器（口型停顿闸门用，非振幅驱动）：按 ctx 复用（WeakMap 防泄漏）
    const taps = new WeakMap();
    function getTap(context) {
      let tap = taps.get(context);
      if (!tap) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        analyser.connect(context.destination);
        tap = { analyser, buf: new Uint8Array(analyser.fftSize) };
        taps.set(context, tap);
      }
      return tap;
    }

    // 当前播放音频的音量（0~1，RMS）。无活动音频会话时返回 null。
    function getLevel() {
      if (!session || session.settled || !session.tap) return null;
      session.tap.analyser.getByteTimeDomainData(session.tap.buf);
      let sum = 0;
      for (let i = 0; i < session.tap.buf.length; i++) {
        const v = (session.tap.buf[i] - 128) / 128;
        sum += v * v;
      }
      return Math.min(1, Math.sqrt(sum / session.tap.buf.length) * 3.5);
    }

    // 收尾：停全部 source/timer、断开每段的 gain（只断 source 会把 gain 留在图上，批次越多节点越漏）、
    // 释放当前批次、一次性 settle
    function finish(s, settle, value) {
      if (s.settled) return;
      s.settled = true;
      s.pendingStart?.abort();
      for (const t of s.timers) clearTimeout(t);
      for (const src of s.sources) {
        try { src.stop(); } catch (_) {}
        try { src.disconnect(); } catch (_) {}
      }
      for (const g of s.gains) {
        try { g.disconnect(); } catch (_) {}
      }
      s.timers = []; s.sources = []; s.gains = []; s.buffers = []; s.items = null;
      settle(value);
    }

    function clear() {
      if (!session) return;
      finish(session, session.resolve, false); // 取消：resolve(false)，不触发 onDone
    }

    function play(items) {
      clear(); // 上一批（若有）按取消收尾
      const list = (Array.isArray(items) ? items : []).filter((it) => it && typeof it.b64 === 'string' && it.b64);
      const s = session = { settled: false, sources: [], gains: [], timers: [], items: list, buffers: [], tap: null };
      const done = new Promise((resolve, reject) => { s.resolve = resolve; s.reject = reject; });
      (async () => {
        try {
          if (!ctx) ctx = new (global.AudioContext || global.webkitAudioContext)();
          if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (_) {} }
          if (ctx.state === 'suspended') {
            finish(s, s.reject, new Error('音频自动播放被拒绝，请先与页面交互'));
            return;
          }
          const buffers = await Promise.all(list.map(async (it) => {
            try { return await decode(ctx, b64ToArrayBuffer(it.b64)); }
            catch (_) { return null; } // 单段解码失败跳过，不废整批
          }));
          if (s.settled) return; // clear 已收尾
          const playable = [];
          for (let i = 0; i < list.length; i++) if (buffers[i]) playable.push({ item: list[i], buf: buffers[i], index: i });
          if (!playable.length) {
            if (list.length) { finish(s, s.reject, new Error('音频解码失败')); return; }
            onDone(0); finish(s, s.resolve, true); return;
          }

          // Decode in parallel with translation. Never schedule a stopped or superseded reply.
          if (o.beforeStart) {
            s.pendingStart = new AbortController();
            await o.beforeStart(playable[0].item, s.pendingStart.signal);
            if (s.settled) return;
            s.pendingStart = null;
          }

          // Prepare before starting the lead clock. Visual hints must never block voice playback.
          if (o.prepareSpeech) for (const seg of playable) {
            try { seg.sample = o.prepareSpeech(seg.item, seg.buf); }
            catch { seg.sample = null; }
          }
          // 统一排程：全部段一次排定，下一段在本段结束前 XFADE 处提前进入（淡化重叠）
          const tap = getTap(ctx);
          session.tap = tap;
          let t = ctx.currentTime + LEAD;
          for (let i = 0; i < playable.length; i++) {
            const seg = playable[i];
            const src = ctx.createBufferSource();
            src.buffer = seg.buf;
            const gain = ctx.createGain();
            src.connect(gain);
            gain.connect(tap.analyser); // 经分析器再到输出：闸门可持续读音量
            const dur = seg.buf.duration;
            const fadeIn = i === 0 ? 0.005 : XFADE; // 首段无前置重叠，仅防爆音微升
            gain.gain.setValueAtTime(0, t);
            gain.gain.linearRampToValueAtTime(1, t + fadeIn);
            gain.gain.setValueAtTime(1, Math.max(t + fadeIn, t + dur - XFADE));
            gain.gain.linearRampToValueAtTime(0, t + dur);
            src.start(t);
            src.stop(t + dur + 0.01);
            s.sources.push(src);
            s.gains.push(gain);
            s.buffers.push(seg.buf);
            const delay = Math.max(0, (t - ctx.currentTime) * 1000);
            const startAt = t;
            const track = seg.sample ? () => s.settled ? null : seg.sample(ctx.currentTime - startAt) : null;
            s.timers.push(setTimeout(() => { if (!s.settled) onStart(seg.item, seg.index, track); }, delay));
            if (o.onCaption) {
              for (const point of captionOffsets(seg.item.pages, seg.buf)) {
                const ms = Math.max(0, (t + point.at - ctx.currentTime) * 1000);
                s.timers.push(setTimeout(() => {
                  if (!s.settled) o.onCaption(point.id);
                }, ms));
              }
            }
            if (i === playable.length - 1) src.onended = () => {
              if (!s.settled) { onDone(list.length - playable.length); finish(s, s.resolve, true); }
            };
            t += dur - XFADE;
          }
        } catch (err) {
          finish(s, s.reject, err);
        }
      })();
      return done;
    }

    return { play, clear, getLevel };
  }

  global.AudioTimeline = { create };
})(typeof window !== 'undefined' ? window : globalThis);
