'use strict';
const { app, BrowserWindow, ipcMain, dialog, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');
const scenes = require('./scenes');
const sceneReply = require('./sceneReply');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let config;
try { config = require('./config'); }
catch {
  dialog.showErrorBox('Amadeus Community','无法安全打开角色卡或资料目录。请退出并运行 npm run doctor 检查配置。');
  app.exit(1);
  return;
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
app.on('second-instance', () => {
  const current=BrowserWindow.getAllWindows()[0];
  if(current?.isMinimized())current.restore();
  current?.focus();
});
const sessionBackup = require('./sessionBackup');
const memories = require('./memories');
const memoryExtraction = require('./memoryExtraction');
const memoryCommand = require('./memoryCommand');
const llm = require('./llm');
const tts = require('./tts');
const delivery = require('./delivery');
const {infer:inferFallbackEmotion}=require('./emotion');
const dialogue = require('./dialogue');
const asr = require('./asr');
const { looksChineseText, fixStraySimplified } = require('./jp');

const APP_ROOT = path.resolve(__dirname, '..');
const {EpisodeStore} = require('./episodeStore');
const {snapshot} = require('./episodeSource');
const archive = new EpisodeStore(app.getPath('userData'), llm);

let win = null;
let chatAbortCtrl = null;
const transAbortCtrls = new Map();
let memGen = 0;
let clearGeneration = 0;
let asrController = null;
const queues = new Map();
const awaitingSave=new Map();
const recapJobs = new Set();
const tidyJobs = new Set();
const contextTools = require('./contextTools');
let undoPin = null;
let undoTimer;
function publishMemories(list, receipt, previous) {
  // One reversible pin. Never roll a later write back to an older list.
  clearTimeout(undoTimer);
  undoPin = previous ? { replyId:receipt.replyId, previous, saved:list } : null;
  if (undoPin) undoTimer = setTimeout(() => { undoPin = null; }, 16000);
  send('memory:updated', { memories:list, receipt });
}

function handleMemoryCommand(command, retry, replyId, sessionId, turnId, original) {
  if (command?.action !== 'pin') return '';
  const text = memories.normalizeMemory(command.value);
  const previous = memories.load();
  const pinned = previous.some(m => m.pin && m.m === text);
  // Retrying a message after clear/remove/undo cannot re-pin it or claim it was saved.
  if (retry) return pinned ? text : '';
  const receipt = { replyId, sessionId, duplicate:pinned };
  if (pinned) publishMemories(previous, receipt);
  else publishMemories(memories.append([text], {pin:true,source:{kind:'command',sessionId,turnId,original}}), receipt, previous);
  return text;
}

function cancelRecaps(id, deleted = false) {
  if (!id) return;
  for (const job of recapJobs) {
    if (job.sourceId === id || (deleted && job.targetId === id)) job.controller.abort();
  }
}

function forgetQueue(id) {
  awaitingSave.delete(id);
  queues.get(id)?.controller?.abort();
  queues.delete(id);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const {testing} = config;
function loadCharacter() { return config.active; }

const memoryBudget = require('./memoryBudget');
const storyTime = require('./storyTime');

const STYLE_RULES = [
  '【話し方のルール】',
  '- 冒頭の人物設定と今の希望を尊重する。相手の経歴や、過去の出来事、二人の関係を想像で補わない。',
  '- 相手の言葉に自然な話し言葉で答える。詳しく尋ねられたら根拠と具体例を示す。',
  '- 声に出す台詞に、見出し、箇条書き、番号、Markdown、前置きの「まず結論から」は使わない。間を置くのは実際に言いよどむところだけ。毎文を「……」で始めない。',
  '- 言いたいことが終わったら自然に止め、会話を続けるための機械的な質問返しや「今日はここまで」「これでおしまい」のような説教じみた締め言葉は使わない。',

  '- 相手の入力の括弧（……）内は実際の動作・表情・様子、外は相手自身が口にした言葉。誘いはまだ提案なので、到着の描写があるまで先回りして移動しない。',
  '- 表情タグを自然に使って感情を表現すること（読み上げない）。形式: [EMO <種類>]',
  '  preset候補: neutral, thinking, smile, happy, shy, blush, flustered, soft_blush, angry, sad, surprise, unhappy, serious_speaking, nod, smug, wink, closed',

  ...delivery.rules,
  '  例: そうだね、[EMO thinking] 少し考えてみるよ。',
  '  【重要】返答の先頭に表情タグを置かない。最初の文では最初の「、」「。」の直後に [EMO] を置き、以降は感情が変化する箇所にのみ付ける（1回の返答につき1〜3個）。',
].join('\n');

const ASIDE_ON_RULE = [
  '【微旁白モード：ON（音声・台詞とは完全分離表示）】',
  '- 仕草を添えるかは自由。ふだんは無しか一つ。自然な気持ちの変化があるときだけ、もう一つ添えてよい。視線や指先、短い間など、その瞬間に見える小さな動きを一つだけ簡潔に。',
  '- 立ち絵や今の空間と大きく矛盾しない範囲で書く（自然な立ち座りや数歩の距離変化は可、場面が飛ぶような長距離移動は避ける）。',
  '- 括弧には目で見える短い仕草だけを書く。例：（軽くうなずく）',
  '- 仕草は必ず全角括弧「（」「）」で囲み、その仕草をしながら言う台詞のすぐ前に置く。話の途中なら、前の一言を言い終えたところに置く。仕草のために話を引き延ばさない。',
  '- 括弧の外は実際に口にする台詞と [EMO <種類>] だけ。声の説明や一人称の動作描写を読み上げない。',
].join('\n');

const ASIDE_OFF_RULE = [
  '【微旁白モード：OFF】',
  '- 括弧書きのト書き（行動描写・心理描写）は一切書かず、話し言葉と [EMO <種類>] だけで返答すること。',
].join('\n');

// Adapted 2026-12-15 from Code-Amadeus/Amadeus, llm/prompts.py (AGPLv3).
// See NOTICE.md for the language lock, expression conventions and local changes.
const LANGUAGE_LOCK = [
  '[言語ロック]',
  '- ユーザーに見せる返答は、自然な日本語だけで書く。',
  '- ユーザーの発言や会話履歴に中国語が含まれていても、返答の本文を中国語にしない。',
  '- 日本語以外の入力も内容を理解して、日本語で答える。過去の返答に見出しや箇条書きがあっても真似せず、今ここで実際に言う言葉だけを台詞にする。この規則は例文・履歴・入力言語より優先する。',
  '- 外国語の引用も、固有名詞やコードを除いて日本語の言い回しに直す。',
  '- 感情が動く返答には必ず 1〜3 個の [EMO <種類>] タグを含めること（会話が何ターン続いても絶対に省略しない）。',
].join('\n');

// 兼容标准 [EMO xxx] 与流式/代理偶发截断的 O xxx] / EMO xxx] 变体，绝不漏标签、绝不念入语音
const EMO_RE = /(?:\[\s*EMO\s*[:=]?\s*|(?:^|(?<=[\s。！？…、」』）)]))(?:EM)?O\s+)([a-zA-Z_-]+)\s*\]/gi;
const splitAsides = require('./asides');

function normalizeEmoTags(text) {
  return String(text || '').replace(EMO_RE, (_m, tag) => `[EMO ${String(tag || '').trim().toLowerCase()}]`);
}

function stripEmo(text) {
  return String(text || '')
    .replace(EMO_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// 字幕、翻译与配音按同一规则分离台词和旁白。
// 当关闭微旁白时保留正文括注/公式，开启时也豁免半角学术公式/英文括号（如 f(x)、(p < 0.05)）
function splitStageAsides(rawFull, extractAside = true) {
  const src = normalizeEmoTags(rawFull);
  const spoken = splitAsides(src, stripEmo);
  const asideJa = extractAside ? spoken.asideJa : '';
  // Keep stage directions bracketed in future context, even if the provider forgot the brackets.
  const normalizedFull = extractAside ? spoken.normalized : spoken.spokenRaw;
  return { ...spoken, normalizedFull, asideJa, cues: extractAside ? spoken.cues : [] };
}

function splitSentences(text) {
  const cleanText = String(text || '').replace(/\r?\n+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  if (!cleanText) return [];
  const parts = [];
  let buf = '';
  const chars = [...cleanText];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    buf += ch;
    // 仅在真正句末标点（。！？）处切分，绝不在省略号「……」中间硬切导致 Fish Audio 莫名喘气/停顿
    if ('。！？'.includes(ch)) {
      while (i + 1 < chars.length && '」』）)…！？!?'.includes(chars[i + 1])) {
        buf += chars[++i];
      }
      if (buf.trim().length >= 16) {
        // Preserve an explicit pause or word boundary when adjacent sentences merge again.
        parts.push(buf);
        buf = '';
      }
    }
  }
  if (buf.trim()) parts.push(buf);
  const out = [];
  for (const p of parts) {
    // 过滤纯标点/空白碎片，避免送给 Fish Audio 产生空喘气
    if (/^[\s。、！？…・—―,.!?「」『』（）()]+$/.test(p)) continue;
    if (p.length <= 95) { out.push(p); continue; }
    // Keep composed kana, variation selectors and emoji in the same synthesis request.
    const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' });
    let chunk = '';
    for (const { segment } of graphemes.segment(p)) {
      if (chunk && chunk.length + segment.length > 85) {
        if (chunk.trim()) out.push(chunk);
        chunk = '';
      }
      chunk += segment;
    }
    if (chunk.trim()) out.push(chunk);
  }
  return out;
}

function buildTtsItems(full) {
  const matches = [...String(full || '').matchAll(EMO_RE)];
  const firstTag = matches.length ? matches[0][1].toLowerCase() : null;
  const items = [];
  let emotion = 'neutral';
  let buf = '';
  let seenFirstTag = false;
  const flush = () => {
    const cleaned = stripEmo(buf);
    if (!cleaned) { buf = ''; return; }
    // 开头在首个 [EMO] 之前的引子（遵守 STYLE_RULES「首个句读前不放标签」）直接继承首个情绪，避免一开口先面瘫再突变
    const segEmotion = (!seenFirstTag && firstTag && items.length === 0 && cleaned.length <= 60) ? firstTag : emotion;
    for (const s of splitSentences(cleaned)) items.push({ text: s, emotion: segEmotion });
    buf = '';
  };
  let last = 0;
  for (const m of matches) {
    buf += full.slice(last, m.index);
    last = m.index + m[0].length;
    flush();
    seenFirstTag = true;
    emotion = m[1].toLowerCase();
  }
  buf += full.slice(last);
  flush();
  // 合并相邻且同情绪的连续句（总长不超过 110 字），让同情绪台词一口气连贯合成，减少句间冷启动断层；不同情绪之间仍切分以配合 Live2D 切表情
  const merged = [];
  for (const it of items.filter((i) => i.text.trim())) {
    const prev = merged[merged.length - 1];
    if (prev && prev.emotion === it.emotion && (prev.text.length + it.text.length) <= 110) {
      prev.text = prev.text + it.text;
    } else {
      merged.push({ ...it });
    }
  }
  return merged;
}

function timeBlock() {
  const now = new Date(Date.now());
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  return `【現在時刻】${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 星期${week} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

// 前缀缓存友好布局：固定段（persona+examples → profile → STYLE_RULES → 长期记忆 → 梗概 → 历史）在前，动态尾部在后
function buildMessages(history, { scene, lighting, outfit, recap, explicitMemory, stageAside = true, sceneRule, input, session, external, story }) {
  const card = loadCharacter();
  const examples = Array.isArray(card.examples) && card.examples.length
    ? '\n\n【話し方の例】\n\n' + card.examples.join('\n\n――例の区切り――\n\n')
    : '';
  const msgs = [{ role: 'system', content: (card.persona || '').trim() + examples }];
  const recent=memoryBudget.recent((history||[]).map(m=>({
    role:m.role, external:m.external,
    content:m.role==='assistant'?splitStageAsides(m.content,stageAside).normalizedFull:String(m.content||'')
  })));
  const gen=memGen;
  let facts=[];
  try{facts=memories.load();}catch{}
  if(story===undefined)story=storyTime.read(history.slice(0,-1),external?'':input);
  const memory=archive.prepare({input:external?'':input,session,scene,story,history:recent.slice(0,-1),
    recap,explicitMemory,facts,stale:()=>gen!==memGen});
  msgs.push(...memory.background,{role:'system',content:STYLE_RULES},...memory.stable,...memory.notes,
    ...recent.map(({role,content})=>({role,content})),...memory.dynamic);

  const roomContext = scenes.getContextJa(scene);
  const lightContext = scenes.getLightingContextJa(scene, lighting);
  const wardrobe = card.live2d?.outfits || {};
  const clothing = typeof outfit === 'string' && Object.hasOwn(wardrobe, outfit) && Object.hasOwn(card.live2d.models || {}, outfit)
    ? wardrobe[outfit]?.short : '';
  const roomHeading = sceneRule ? '【今回の動作前の場所】' : '【現在の場所】';
  const sceneText = [roomContext ? roomHeading + roomContext : '', lightContext,
    clothing ? '【現在の服装】' + clothing : ''].filter(Boolean).join('\n');
  if (sceneText) msgs.push({ role: 'system', content: sceneText });
  msgs.push({ role: 'system', content: timeBlock()+storyTime.description(story) });
  if (sceneRule) msgs.push({ role:'system', content:sceneRule });
  const asideRule = stageAside ? ASIDE_ON_RULE : ASIDE_OFF_RULE;
  msgs.push({ role:'system', content:sceneRule
    ? asideRule + '\n- 本文の後の非表示の SCENE タグ一つだけは例外。微旁白の有無にかかわらず末尾に付ける。'
    : asideRule });
  msgs.push({ role: 'system', content: LANGUAGE_LOCK });
  return {msgs,guard:memory.guard};
}

function queueFor(sessionId) {
  if (!queues.has(sessionId)) {
    queues.set(sessionId, { turns: [], running: false });
    if (queues.size > 40) forgetQueue(queues.keys().next().value);
  }
  return queues.get(sessionId);
}

// 每 3 回合整批保守提炼长期记忆（按 memGen 代次防全清后复活）
async function maybeExtractMemories(sessionId, turnId, userText, assistantText, revision) {
  const q = queueFor(sessionId);
  q.turns.push({ role: 'user', content: userText, turnId, revision }, { role: 'assistant', content: assistantText, turnId });
  q.turns = q.turns.slice(-40);
  if (q.running) return;
  q.running = true;
  try {
    // The latest exchange can still be regenerated. Never submit it for extraction.
    while (q.turns.length >= 8 && queues.get(sessionId) === q) {
      const batch = q.turns.splice(0, 6);
      q.inFlight = batch;
      q.controller = new AbortController();
      try {
        const existing = memories.load();
        if(!memoryExtraction.buildMessages(batch,existing)){
          if(archive.trace)archive.trace.message+='\n个人提炼已跳过，三轮原文超限或不完整。';
          continue;
        }
        const raw = await llm.summarizeMemory(batch, existing, q.controller.signal);
        if (queues.get(sessionId) !== q) break;
        for(const {m,turn} of memoryExtraction.parse(raw,batch,memories.load())){
          if(q.invalid?.has(turn.turnId))continue;
          publishMemories(memories.append([m],{source:{kind:'auto',sessionId,turnId:turn.turnId,
            revision:turn.revision||0,original:turn.content}}));
        }
      } catch (_) {
        if(archive.trace)archive.trace.message+='\n本批个人提炼未完成。';
      } finally { q.inFlight = null; q.controller = null; }
    }
  } finally { q.running = false; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 860,
    minWidth: 1020,
    minHeight: 660,
    title: 'Amadeus Community',
    show: !app.commandLine.hasSwitch('community-test'),
    backgroundColor: '#0b0c0e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(win, {
      type:'warning', message:'还有会话内容未保存，关闭后会丢失。', detail:'可以先返回导出全部会话。',
      buttons:['返回', '放弃未保存内容并关闭'], defaultId:0, cancelId:0
    });
    if (choice === 1) event.preventDefault();
  });
  win.removeMenu();
  win.loadFile(path.join(APP_ROOT, 'renderer', 'index.html'));
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(Boolean(win && wc === win.webContents && permission === 'media' &&
      details.mediaTypes?.includes('audio') && !details.mediaTypes.includes('video')));
  });
  await config.initialize();
  tts.bind(send);
  createWindow();

  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    if (win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(path.join(APP_ROOT, 'renderer', 'index.html')).href) {
      throw Error('不接受此页面的请求');
    }
    return fn(event, ...args);
  });

  handle('about:license', () => fs.readFileSync(path.join(APP_ROOT, 'LICENSE.md'), 'utf8'));
  handle('history:read', () => sessionBackup.read());
  handle('archive:state', (_,s)=>archive.describe(snapshot(s)));
  handle('archive:list', ()=>archive.list());
  handle('archive:trace', ()=>archive.trace);
  handle('archive:source', (_,id)=>archive.records.get(id)?.turns||[]);
  handle('archive:revise', (_,args)=>archive.revise(args));
  handle('archive:collect', (_,s,online,retry,firstLook)=>{
    cancelRecaps(s.id);
    return archive.collect(s,typeof online==='string'?online:false,retry===true,firstLook===true);
  });
  handle('archive:change', (_,args)=>{
    if(args.action==='profile')archive.saveProfile(args.value);

    else if(args.action==='addPlan')archive.addPlan(args.value);
    else if(args.action==='linked'){
      if(!args.id||!['missing','delete'].includes(args.value))throw Error('请核对会话');
      archive.unlink(args.id,args.value==='missing');
      cancelRecaps(args.id);
    }
    else if(args.action==='local')archive.setLocal(args.value);
    else if(args.action==='writer')archive.setWriter(args.value);
    else if(args.action==='restore')archive.restore(args.value);
    else {archive.change(args);cancelRecaps(args.id);}
    return archive.list();
  });
  handle('archive:sync', (_,s)=>{if(archive.records.has(s.id))archive.reconcile(snapshot(s));});
  handle('history:backup', (_ev, raw, seed) => {
    const ok=sessionBackup.checkpoint(raw,seed);
    if(seed&&archive.records.size){
      for(const s of JSON.parse(raw))if(archive.records.has(s.id))archive.reconcile(snapshot(s));
    }
    return ok;
  });
  handle('history:export', (_ev, raw, mode) => sessionBackup.saveCopy(win, raw, mode));
  handle('app:paths', () => {
    const modelInfo = require('./modelFiles').inspect(APP_ROOT,loadCharacter().live2d);
    const audioDir = testing ? path.join(app.getPath('userData'),'audio') : path.join(APP_ROOT, 'assets', 'audio');
    const audioCatalog = { ambient: {}, bgm: [] };
    const AUDIO_EXT = /\.(mp3|ogg|wav|m4a|flac)$/i;
    try {
      for (const entry of fs.readdirSync(audioDir, { withFileTypes: true })) {
        if (entry.isFile() && AUDIO_EXT.test(entry.name)) {
          const base = entry.name.replace(AUDIO_EXT, '').toLowerCase();
          if (!Object.hasOwn(audioCatalog.ambient, base)) {
            audioCatalog.ambient[base] = pathToFileURL(path.join(audioDir, entry.name)).href;
          }
        }
      }
    } catch (_) {}
    try {
      const bgmDir = path.join(audioDir, 'bgm');
      for (const entry of fs.readdirSync(bgmDir, { withFileTypes: true })) {
        if (entry.isFile() && AUDIO_EXT.test(entry.name)) {
          const base = entry.name.replace(AUDIO_EXT, '');
          audioCatalog.bgm.push({
            id: base.toLowerCase(),
            name: base,
            url: pathToFileURL(path.join(bgmDir, entry.name)).href,
          });
        }
      }
      audioCatalog.bgm.sort((a, b) => a.name.localeCompare(b.name));
    } catch (_) {}

    return {
      runtimeReady: !modelInfo.missing.length,
      modelProblems: modelInfo.problems.length,
      vendorUrl: pathToFileURL(path.join(APP_ROOT, 'vendor')).href,
      models: modelInfo.models,
      scenes: scenes.getStageCatalog(path.join(APP_ROOT, 'assets', 'scenes')),
      audio: audioCatalog,
    };
  });

  handle('character:get', () => {
    const c = loadCharacter();
    return { id: c.id, name: c.name, greeting: c.greeting, greetingZh: c.greetingZh, live2d: c.live2d };
  });

  handle('settings:get', () => config.getSafePublic());
  handle('settings:save', (_ev, patch) => config.save(patch));

  // 记忆管理 IPC
  handle('memory:list', () => memories.load());
  function invalidatePersonal(previous){
    memGen++;
    archive.trace=null;
    if(previous?.source.sessionId)cancelRecaps(previous.source.sessionId);
    for(const q of queues.values()){
      q.invalid??=new Set();
      for(const turn of [...q.inFlight||[],...q.turns]){
        if(turn.role==='user'&&(turn.turnId===previous?.source.turnId||
          previous&&memories.normalizeMemory(turn.content.slice(0,90))===previous.m))q.invalid.add(turn.turnId);
      }
    }
  }
  handle('memory:edit',(_,data)=>{
    const previous=memories.load().find(x=>x.id===data.id);
    const list=memories.edit(data);
    invalidatePersonal(previous);
    publishMemories(list);
  });
  handle('memory:pause',(_,data)=>{
    const previous=memories.load().find(x=>x.id===data.id);
    const list=memories.pause(data);
    invalidatePersonal(previous);
    publishMemories(list);
  });
  handle('memory:restore',()=>{
    const list=memories.restore();
    memGen++;
    publishMemories(list);
  });
  handle('memory:add', async (_ev, { text, tidy = true }) => {
    const generation = memGen;
    let content = String(text || '').trim();
    if (!content) return memories.load();
    const hasTidyKey = llm.canCollect();
    if (tidy && hasTidyKey) {
      const controller = new AbortController();
      tidyJobs.add(controller);
      try {
        const rewritten = (await llm.tidyMemory(content, controller.signal)).trim();
        if (rewritten) content = rewritten;
      } catch (_) {} finally { tidyJobs.delete(controller); }
    }
    if (generation !== memGen) return null;
    const norm = memories.normalizeMemory(content);
    const updated = memories.append([norm], { pin: true,source:{kind:'manual',original:text} });
    publishMemories(updated);
    return updated;
  });
  handle('memory:undo-pin', (_ev, replyId) => {
    if (!undoPin || undoPin.replyId !== replyId) return false;
    const current = memories.load();
    if (JSON.stringify(current) !== JSON.stringify(undoPin.saved)) {
      publishMemories(current);
      return false;
    }
    const restored = memories.save(undoPin.previous);
    memGen++;
    publishMemories(restored);
    return true;
  });
  handle('memory:remove', (_ev, text) => {
    const previous=memories.load().find(x=>x.m===text);
    const updated = memories.remove(text, { allowPin: true });
    invalidatePersonal(previous);
    publishMemories(updated);
    return updated;
  });
  handle('memory:clear', () => {
    const updated = memories.clear();
    archive.trace=null;
    memGen++;
    clearGeneration++;
    for (const id of queues.keys()) forgetQueue(id);
    for (const job of tidyJobs) job.abort();
    publishMemories(updated);
    return updated;
  });

  // 对话语音与 ASR
  handle('tts:stop', () => { tts.clear(); return { ok: true, epoch: tts.status().epoch }; });
  handle('tts:played', (_ev, payload) => { tts.notifyPlayed(payload); return { ok: true }; });
  function discardTurn({ sessionId, turnId, replyId },preservePreference=false) {
    cancelRecaps(sessionId);
    if(turnId){
      if(awaitingSave.get(sessionId)?.key===turnId)awaitingSave.delete(sessionId);
      archive.discardObservation(sessionId,turnId);
      const kept=preservePreference?null:memories.discard(sessionId,turnId);
      if(kept){memGen++;publishMemories(kept);}
    }
    if (replyId) transAbortCtrls.get(replyId)?.abort();
    const q = queues.get(sessionId);
    if (!q || !turnId) return;
    if (q.inFlight?.some(m => m.turnId === turnId)) {
      // Invalidate the old worker and retain only unaffected turns for the next batch.
      q.controller?.abort();
      queues.set(sessionId, { turns: [...q.inFlight, ...q.turns].filter(m => m.turnId !== turnId), running: false });
    } else {
      q.turns = q.turns.filter(m => m.turnId !== turnId);
    }
  }
  handle('chat:discard', (_ev, data) => discardTurn(data));
  function observeSaved(turn){
    if(!turn||turn.generation!==clearGeneration)return;
    archive.observe(turn);
    if(!llm.canCollect())return;
    const updated=memories.observe(turn);
    if(updated){memGen++;publishMemories(updated);}
  }
  // The renderer acknowledges only a successful history write. Do not scan
  // previously saved chats at launch or process translations a second time.
  handle('chat:remember',(_, {sessionId,replyId})=>{
    const turn=awaitingSave.get(sessionId);
    if(!turn||turn.replyId!==replyId)return;
    awaitingSave.delete(sessionId);
    observeSaved(turn);
  });
  // No queue changes while the renderer previews a replacement or waits for its final translation.
  let pendingRetry;
  function cancelRetry() {
    if (!pendingRetry) return;
    transAbortCtrls.get(pendingRetry.replyId)?.abort();
    pendingRetry = null;
  }
  handle('chat:commit-retry', (_ev, { sessionId, turnId, replyId }) => {
    const candidate = pendingRetry;
    if (!candidate || candidate.sessionId !== sessionId || candidate.turnId !== turnId ||
        candidate.replyId !== replyId) return false;
    pendingRetry = null;
    // Include a failed first attempt that finally succeeded, but never recreate cleared turns.
    const q = queues.get(sessionId);
    const eligible = turnId && q && (q.lastAttempt === turnId || q.turns.some(m => m.turnId === turnId));
    discardTurn({ sessionId, turnId, replyId: candidate.previousReplyId },candidate.extract);
    if (eligible && candidate.extract && candidate.generation === clearGeneration) {
      observeSaved(candidate.observation);
      maybeExtractMemories(sessionId, turnId, candidate.userText, candidate.clean,candidate.revision+1).catch(() => {});
    }
    return true;
  });
  handle('session:forget', (_ev, id) => {
    cancelRecaps(id, true);
    forgetQueue(id);
    const kept=memories.discard(id);
    if(kept){memGen++;publishMemories(kept);}
  });
  handle('asr:abort', () => { asrController?.abort(); });
  handle('asr:transcribe', async (_ev, wavBuf) => {
    const buf = Buffer.isBuffer(wavBuf)
      ? wavBuf
      : Buffer.from(wavBuf instanceof ArrayBuffer ? new Uint8Array(wavBuf) : wavBuf);
    asrController?.abort();
    const ac = asrController = new AbortController();
    try { return await asr.transcribe(buf, ac.signal); }
    catch (_) { throw Error(ac.signal.aborted ? '已取消转写' : '转写失败，请检查录音和服务设置'); }
    finally { if (asrController === ac) asrController = null; }
  });

  // 会话梗概 IPC
  handle('chat:recap', async (_ev, messages, link = {}) => {
    if(archive.blocksRecap(link.sourceId)||memories.blocksRecap(link.sourceId))return '';
    const job = {sourceId:link.sourceId, targetId:link.targetId, controller:new AbortController()};
    recapJobs.add(job);
    try {
      const note = await llm.recapSession(messages, job.controller.signal);
      return job.controller.signal.aborted ? '' : note;
    } catch (_) { return ''; }
    finally { recapJobs.delete(job); }
  });

  handle('chat:abort', () => {
    cancelRetry();
    if (chatAbortCtrl) { chatAbortCtrl.abort(); chatAbortCtrl = null; }
    tts.clear();
    return { ok: true };
  });

  handle('chat:send', async (_ev, { history, sessionId, turnId, input, image, forceSearch, replyId, retry, scene, sceneRequest, lighting, outfit, recap, recapSource, revision=0, voice = true, stageAside = true, story }) => {
    cancelRetry();
    const generation = clearGeneration;
    if (chatAbortCtrl) chatAbortCtrl.abort();
    const ac = new AbortController();
    chatAbortCtrl = ac;
    const voiceEpoch = tts.status().epoch;
    const emit = (ch, data) => { if (!ac.signal.aborted) send(ch, { ...data, replyId }); };

    try {
      // 显式「记住：xxx」指令立即永久入库 📌
      const lastUser = [...(history || [])].reverse().find((m) => m.role === 'user');
      const userText = String(input ?? lastUser?.content ?? '').trim();
      const command = image ? null : memoryCommand.parse(userText);
      if (!retry && !command && !image && !forceSearch && turnId) queueFor(sessionId).lastAttempt = turnId;
      const explicitMemory = handleMemoryCommand(command, retry, replyId, sessionId,turnId,userText);
      try{if(archive.blocksRecap(recapSource)||memories.blocksRecap(recapSource))recap='';}catch{recap='';}
      if (!retry && command?.action === 'review') {
        emit('chat:progress', { memorySuggestion:command.value });
      }

      // A failed turn can leave consecutive user messages joined by newlines.
      // Only the newly submitted lines may establish a new arrival.
      const sceneRule = !retry && !image && !forceSearch && !command &&
        ['current','continuation'].includes(sceneRequest) && ['auto','ask'].includes(config.load().ui.follow_scene) &&
        sceneReply.instruction(scene, sceneRequest === 'continuation' && history.at(-2)?.role === 'assistant',
          lastUser?.content === userText ? 0 : userText.split('\n').length);
      const {msgs,guard} = buildMessages(history, { scene, lighting, outfit, recap, explicitMemory, stageAside, sceneRule,
        input:userText, session:sessionId, story, external:!!(image||forceSearch||command) });
      const { info, notice, directImage } = command?.action === 'pin' ? { info: {} } : await contextTools.prepare({
        text: userText, image, forceSearch, signal: ac.signal,
        progress: message => emit('chat:progress', { message }),
      });
      ac.signal.throwIfAborted();
      if (retry && forceSearch && !info.results?.length) throw Error('本轮未得到检索资料');
      contextTools.inject(msgs, info, directImage);
      if (notice) emit('chat:progress', { message: notice, notice });
      const preview = delivery.stream(delta => emit('chat:delta', { delta }));
      let languageRetries = 0, rewriteAttempted = false;
      let draft = sceneReply.read(await llm.chatStream(msgs, preview, ac.signal, guard));

      const needsLanguageRetry = (sp) => {
        if (sp.spokenClean && looksChineseText(sp.spokenClean)) return true;
        if (stageAside && sp.asideJa && looksChineseText(sp.asideJa)) return true;
        return false;
      };
      let split = splitStageAsides(delivery.checked(fixStraySimplified(draft.text)), stageAside);
      for (let retry = 0; retry < 2 && needsLanguageRetry(split) && !ac.signal.aborted; retry++) {
        languageRetries++;
        emit('chat:progress', {message:'正在校对日语…'});
        const retryMsgs = [
          ...msgs.slice(0,-1),
          { role: 'system', content: '【緊急修正】直前の出力に中国語または簡体字が混入した。中国語の引用や括弧内の注釈も含め、必ず自然な日本語口語（ひらがな・カタカナ・日本の新字体）だけで書き直せ。' },
          msgs.at(-1),
        ];
        draft = sceneReply.read(await llm.complete(retryMsgs, { guard, temperature: 0.35, effort: 'low' }, ac.signal));
        split = splitStageAsides(delivery.checked(fixStraySimplified(draft.text)), stageAside);
      }

      if (ac.signal.aborted) return { ok: false, aborted: true };
      if (!split.spokenClean || needsLanguageRetry(split)) throw Error('本轮未得到有效日语台词，请重试');
      // One optional rewrite on the same conversation route. Keep the validated draft on failure.
      if (dialogue.needsRewrite(draft.text, split.spokenClean, userText)) {
        rewriteAttempted = true;
        emit('chat:progress', {message:'正在调整措辞…'});
        const rewrite = { role: 'system', content: '【会話に戻る】今の相談に、そばに座って話すように日本語の二、三言で返して。率直な感想と具体的な考え一つで十分。見出し・箇条書き・記号による強調は省き、仕草は台詞に混ぜない。表情と微旁白の規則はそのまま。' };
        try {
          const revised = sceneReply.read(await llm.complete([...msgs.slice(0, -1), rewrite, msgs.at(-1)],
            { guard, temperature: 0.55, timeoutMs: 12000, effort: 'low' }, ac.signal));
          const candidate = splitStageAsides(delivery.checked(fixStraySimplified(revised.text)), stageAside);
          if (candidate.spokenClean && !needsLanguageRetry(candidate) &&
              !dialogue.needsRewrite(revised.text, candidate.spokenClean, userText)) {
            split = candidate;
            draft = revised;
          }
        } catch (_) {
          // A failed optional rewrite must not discard a usable answer.
        }
        if (ac.signal.aborted) return { ok: false, aborted: true };
      }
      const normalizedFull = delivery.forDisplay(split.normalizedFull);
      const clean = split.spokenClean;
      const asideJa = stageAside ? split.asideJa : '';
      const emoTags = [...String(normalizedFull || '').matchAll(EMO_RE)].map((m) => m[1].toLowerCase());
      const fallbackEmo = emoTags.length ? null : inferFallbackEmotion(clean, userText, asideJa);
      // 严守物理隔离：只把剥离括号与标签后的 spokenRaw 送入 TTS，Fish Audio 绝不会念出任何旁白括号或残留标签！
      const items = delivery.plan(buildTtsItems(split.spokenRaw));
      if (fallbackEmo && fallbackEmo !== 'neutral') {
        for (const it of items) {
          if (!it.emotion || it.emotion === 'neutral') it.emotion = fallbackEmo;
        }
      }
      // An empty trailing tag must not replace the last voiced intention.
      const firstEmotion = items[0]?.emotion || fallbackEmo || 'neutral';
      const finalEmotion = items.at(-1)?.emotion || firstEmotion;
      const extract = Boolean(!command && !image && !forceSearch && !info.results && !notice && userText && clean);
      const prior=history.at(-3),response=history.at(-2);
      const previous=prior?.role==='user'&&response?.role==='assistant'&&!prior.external&&!response.external?
        {user:prior.content,answer:stripEmo(response.content),key:prior.turnId}:undefined;
      const observation={generation,session:sessionId,key:turnId,replyId,user:userText,answer:clean,previous,revision:revision+(retry?1:0)};
      if(!retry&&extract&&turnId&&generation===clearGeneration&&queues.has(sessionId)){
        awaitingSave.set(sessionId,observation);
      }
      const willSpeak = Boolean(voice && tts.status().epoch === voiceEpoch && items.length && config.load().ui.voice_enabled && config.load().fish.api_key && config.load().fish.reference_id.trim());
      const pages = willSpeak ? dialogue.captions(items, clean) : [];
      const steps = willSpeak ? dialogue.playbackSteps(items, pages, split.cues) : [];
      emit('chat:done', { notice, full: normalizedFull, text: clean, asideJa, emotion: finalEmotion, firstEmotion, pages, steps,
        languageRetries, rewriteAttempted, sceneTag: sceneRule ? draft.tag : undefined,
        sceneNormalized: Boolean(sceneRule && draft.normalized),
        items: items.map(({ text, emotion }) => ({ text, emotion })), willSpeak });
      // 生成阶段完成后立即解绑 chatAbortCtrl，避免续发/切会话/停音误杀已完成回复的后台翻译
      if (chatAbortCtrl === ac) chatAbortCtrl = null;

      // 翻译带两条上文，仅剥离角色旁白。
      const transContext = (history || [])
        .slice(-3)
        .map((m) => {
          const rawMsg = String(m.content || '');
          const cleaned = m.role === 'assistant'
            ? splitStageAsides(rawMsg, stageAside).spokenClean
            : stripEmo(rawMsg);
          return cleaned ? `${m.role === 'user' ? '对方' : '角色'}：${cleaned.slice(0, 110)}` : '';
        })
        .filter(Boolean)
        .join('\n');

      const transAc = new AbortController();
      transAbortCtrls.set(replyId, transAc);
      const emitTrans = (data) => { if (!transAc.signal.aborted) send('chat:translation', { ...data, replyId }); };

      let lastTransEmitAt = 0, sentParts = 0, sentNotes = 0, sentSpeech = false, sentFirst = false;
      const transText = dialogue.translationInput(clean, pages, willSpeak);
      const segmentCount = transText === clean && pages.length > 1 ? 0 : pages.length;
      const transPromise = (clean || asideJa)
        ? llm.translateReplyToZh(transText, asideJa, transAc.signal, data => {
          const now = Date.now();
          const partial = dialogue.translation(data, segmentCount, true, pages);
          const complete = partial.segments?.length || 0;
          const notes = partial.asideZh.split('／').length - 1;
          const first = partial.zh && !/^台词?$/.test(partial.zh);
          if (partial.zh && now - lastTransEmitAt < 45 && complete === sentParts &&
              notes === sentNotes && !(partial.speechComplete && !sentSpeech) && !(first && !sentFirst)) return;
          sentNotes = notes;
          sentSpeech ||= !!partial.speechComplete;
          sentFirst ||= !!first;
          lastTransEmitAt = now;
          sentParts = complete;
          emitTrans(partial);
        }, transContext)
          .then(({ zh, asideZh }) => {
            emitTrans(dialogue.translation({ zh, asideZh }, segmentCount, false, pages));
          })
          // 失败也要关闭流式状态，撤掉半截译文并回到原文。
          .catch(() => emitTrans({ zh: '', asideZh: '', streaming: false }))
        : Promise.resolve();

      if (willSpeak) {
        tts.clear();
        tts.hold({ replyId });
        for (const it of items) tts.enqueue(it.text, it.emotion, it.parts);
        tts.release();
      }

      transPromise.finally(() => {
        if (transAbortCtrls.get(replyId) === transAc) transAbortCtrls.delete(replyId);
      });

      // 非显式指令回合按节流异步提炼长期记忆
      if (retry) {
        pendingRetry = { sessionId, turnId, replyId, previousReplyId: retry.previousReplyId,
          userText, clean, extract, generation, revision, observation };
      } else if (extract && generation === clearGeneration) {
        maybeExtractMemories(sessionId, turnId, userText, clean,revision).catch(() => {});
      }

      return { ok: true, full: normalizedFull, text: clean, asideJa, emotion: firstEmotion };
    } catch (err) {
      if (chatAbortCtrl === ac) chatAbortCtrl = null;
      const raw = String(err?.message || '');
      const message = /^(请|识图失败|图片无效|记忆文件|本轮未得到|主对话引擎 API Key 未配置|DeepSeek API Key 未配置|LLM HTTP \d+$)/.test(raw)
        ? raw : '请求中断或响应异常，请检查模型、网络与服务设置';
      if (!ac.signal.aborted) emit('chat:error', { message });
      return { ok: false, error: message };
    }
  });
});

app.on('window-all-closed', () => {
  for (const job of recapJobs) job.controller.abort();
  for (const job of tidyJobs) job.abort();
  for (const id of queues.keys()) forgetQueue(id);
  asrController?.abort();
  if (chatAbortCtrl) { chatAbortCtrl.abort(); chatAbortCtrl = null; }
  for (const ac of transAbortCtrls.values()) { try { ac.abort(); } catch (_) {} }
  transAbortCtrls.clear();
  tts.clear();
  app.quit();
});
