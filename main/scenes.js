'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const catalog = require('../assets/scenes/catalog.json');

function getStageCatalog(directory) {
  return Object.fromEntries(Object.entries(catalog).map(([id, scene]) => {
    const {
      label,
      stageLabel,
      group = 'home',
      outdoor = false,
      defaultLighting,
      defaultCamera = 'bust',
      cameraOffset = {},
      ambient = null,
      backgrounds,
      focusX,
      fallbacks = {},
    } = scene;
    const urls = {};
    for (const [lighting, name] of Object.entries(backgrounds)) {
      if (name !== path.basename(name) || !/\.(png|jpe?g|webp)$/i.test(name)) continue;
      const file = path.join(directory, name);
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) urls[lighting] = pathToFileURL(file).href;
    }
    const cropCenter = Number.isFinite(focusX) ? Math.max(0, Math.min(100, focusX)) : 50;
    const camMode = ['bust', 'closeup', 'full'].includes(defaultCamera) ? defaultCamera : 'bust';
    const camOff = {
      zoom: Number.isFinite(cameraOffset?.zoom) ? Math.max(0.6, Math.min(2.0, cameraOffset.zoom)) : 1.0,
      panX: Number.isFinite(cameraOffset?.panX) ? cameraOffset.panX : 0,
      panY: Number.isFinite(cameraOffset?.panY) ? cameraOffset.panY : 0,
    };
    return [id, {
      label,
      stageLabel,
      group,
      outdoor: Boolean(outdoor),
      defaultLighting,
      defaultCamera: camMode,
      cameraOffset: camOff,
      ambient: typeof ambient === 'string' ? ambient : null,
      urls,
      fallbacks,
      focusX: cropCenter,
    }];
  }));
}

const LIGHTING_CONTEXT_JA = {
  morning: '時間帯は清々しい朝、柔らかな朝の光が差し込んでいる。',
  noon: '時間帯は正午ごろ、明るい自然光が広がっている。',
  afternoon: '時間帯は穏やかな午後、柔らかな斜陽が差し込んでいる。',
  dusk: '時間帯は夕暮れ時、窓の外が茜と藍に染まりかけている。',
  night: '時間帯は落ち着いた深夜、室内の暖色ランプだけが静かに灯っている。',
  rain: '窓の外ではしとしとと雨が降っている。',
  snow: '辺りには静かに雪が舞い降り、澄んだ冬の気配が広がっている。',
};

const OUTDOOR_LIGHTING_CONTEXT_JA = {
  ...LIGHTING_CONTEXT_JA,
  afternoon: '穏やかな午後。柔らかな斜陽が辺りを照らしている。',
  dusk: '夕暮れ時。空が茜色から藍色に変わりつつある。',
  night: '日が暮れて、辺りを静かな夜の空気が包んでいる。',
  rain: '灰色の空からしとしとと雨が降り、足元の地面が濡れている。',
};

function getLightingContextJa(id, lighting) {
  const outdoor = Object.hasOwn(catalog, id) && catalog[id].outdoor;
  const descriptions = outdoor ? OUTDOOR_LIGHTING_CONTEXT_JA : LIGHTING_CONTEXT_JA;
  return Object.hasOwn(descriptions, lighting) ? descriptions[lighting] : '';
}

function getContextJa(id) {
  return Object.hasOwn(catalog, id) ? catalog[id].contextJa : '';
}

module.exports = { getStageCatalog, getContextJa, getLightingContextJa };
