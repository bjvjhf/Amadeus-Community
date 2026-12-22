'use strict';
// Stateless destinations, one continuous transition. Time is in milliseconds, independent of FPS.
(function expose(factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./facePresets'));
  else window.FaceActing = factory(window.FacePresets);
})(function (presets) {
  const clamp = v => Math.max(0, Math.min(1, v));
  function ease(x) { const v = clamp(x); return v * v * (3 - 2 * v); }
  function pulse(t, rise, hold, fall) {
    return ease(t / rise) * (1 - ease((t - rise - hold) / fall));
  }
  const looks = { ponder: [-.23, .1], lower: [0, -.17], hesitate: [.14, -.08] };
  function create(options = {}) {
    const { faces, resolve } = presets.profile(options.slots);
    const { pitch = -3, motion = 1, gaze = 1, cheek = 1 } = options;
    let cue = resolve('neutral'), onset = 0, finished = Infinity;
    let previous, preview = false, locked = false, consumed = '';
    function destination(now) {
      const f = cue.face, age = now - onset;
      const quiet = locked || preview;
      const weight = quiet ? 0 : 1 - ease((now - finished - 260) / 1220);
      const head = pulse(age - 74, cue.gesture === 'nod' ? 152 : 235, 68, 420) * weight;
      const body = pulse(age - 154, 228, 60, 495) * weight;
      const glance = looks[cue.glance] || [0, 0];
      const glanceWeight = pulse(age - 72, 140, 170, 370) * weight;
      // Only still inspection holds a full off-centre gaze. Spoken reactions look back.
      const travel = locked ? 1 : .32 * pulse(age, 160, 190, 430) * weight;
      const factor = locked ? 1 : motion * cue.weight * (preview ? .38 : weight);
      const pose = f.pose.map(v => v * factor);
      pose[1] += pitch + motion * cue.pitch * head;
      pose[2] += motion * cue.roll * weight * (.6 + .4 * head);
      pose[4] += motion * cue.pitch * .17 * body;
      const eye = k => preview ? 1 + (f[k] - 1) * .32 : f[k];
      return {
        ParamAngleX:pose[0], ParamAngleY:pose[1], ParamAngleZ:pose[2],
        ParamBodyAngleX:pose[3], ParamBodyAngleY:pose[4], ParamBodyAngleZ:pose[5],
        ParamEyeBallX:gaze * (f.x * travel + glance[0] * glanceWeight),
        ParamEyeBallY:gaze * (f.y * travel + glance[1] * glanceWeight),
        ParamEyeLOpen:eye('left'), ParamEyeROpen:eye('right'),
        ParamEyeLSmile:f.smile, ParamEyeRSmile:f.smile, ParamEyeHappy:f.smile,
        ...presets.selectors(faces.length, f.id),
        ParamBrowLY:f.height + f.asymmetry, ParamBrowRY:f.height - f.asymmetry,
        ParamBrowLAngle:f.angle, ParamBrowRAngle:f.angle, ParamIrisSize:f.iris,
        ParamCheek:clamp(f.blush * cue.color * cheek), ParamMouthForm:f.form,
        ParamLipWidth:f.width, ParamLipRound:f.round, ParamMouthOpenY:0
      };
    }
    function blend(now) {
      const out = destination(now);
      if (!previous) return out;
      const duration = cue.face.frames * 1000 / 60;
      const age = now - onset;
      for (const k of Object.keys(out)) {
        if (k.endsWith('Style') || /^ParamC[A-Z]/.test(k)) {
          if (age < duration * .45) out[k] = previous[k];
          continue;
        }
        const delay = k.startsWith('ParamBody') ? 95 : k.startsWith('ParamAngle') ? 48
          : k === 'ParamCheek' ? 65 : k.startsWith('ParamBrow') ? 18 : 0;
        const ramp = k === 'ParamCheek' ? Math.max(340, duration) : duration;
        out[k] = previous[k] + (out[k] - previous[k]) * ease((age - delay) / ramp);
      }
      return out;
    }
    function change(next, now, isPreview, still) {
      previous = blend(now);
      cue = next;
      preview = isPreview;
      locked = still;
      onset = now;
    }
    function start(emotion, tone, now, opts = {}) {
      const next = resolve(emotion, tone);
      advance(now);
      if (!locked && !preview && opts.continuation && consumed === next.key && finished === Infinity) return;
      if (preview && opts.preview && cue.key === next.key) return;
      consumed = next.key;
      change(next, now, !!opts.preview, false);
      // Capture the *relaxed* pose first, then start the new lifetime.
      finished = Infinity;
    }
    function still(id, now) {
      if (!Number.isInteger(id) || !faces[id]) return;
      advance(now);
      change({ ...resolve('neutral'), face: faces[id] }, now, false, true);
      finished = Infinity;
    }
    function end(now) { if (!locked) finished = now; }
    function advance(now) {
      if (!locked && !preview && cue.hold && now >= onset + cue.hold) {
        change(resolve(cue.release), onset + cue.hold, false, false);
      }
      if (!locked && now >= finished + 8400 && cue.key !== 'neutral') {
        change(resolve('neutral'), finished + 8400, false, false);
      }
    }
    function sample(now) {
      advance(now);
      return { values: blend(now), id: cue.face.id, key: cue.key, locked,
        skipBlink: locked || (!preview && (!cue.face.left || !cue.face.right)) };
    }
    return {start, still, end, sample};
  }

  // Keep the expression's corners through the vowel. Width/round are optional physical controls.
  function lips(values, shape, openness, influence) {
    const rest = values.ParamMouthForm;
    const energy = 1 + Math.max(0, rest) * .12 - values.ParamCheek * .12;
    values.ParamMouthOpenY = clamp(openness * energy);
    if (!shape || !shape.voiced || !influence) return;
    const mix = clamp(influence * 1.15);
    values.ParamLipWidth += (shape.width - values.ParamLipWidth) * mix;
    values.ParamLipRound += (shape.round - values.ParamLipRound) * mix;
    values.ParamMouthForm = rest * (1 - mix * .24) + mix * (shape.width * .23 - shape.round * .12);
  }
  return { create, lips };
});
