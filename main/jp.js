'use strict';
// 日文假名占比与简体字形检测 + 偶发单字简体→日文新字体原地修正（避免 1 个手滑简体字触发整段重写变脸）
function isKanaCode(c) {
  return (c >= 0x3041 && c <= 0x309f) || (c >= 0x30a1 && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff) || (c >= 0xff66 && c <= 0xff9d);
}

function isCjkCode(c) {
  return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff);
}

function hasKana(text) {
  for (const ch of String(text || '')) {
    const c = ch.codePointAt(0);
    if (isKanaCode(c)) return true;
  }
  return false;
}

// 仅以假名与 CJK 汉字为分母，避免 [EMO ...] 标签、代码、数学公式与 URL 拉低正常日语的假名占比
function kanaRatio(text) {
  let kana = 0, total = 0;
  for (const ch of String(text || '')) {
    const c = ch.codePointAt(0);
    if (isKanaCode(c)) {
      kana++;
      total++;
    } else if (isCjkCode(c)) {
      total++;
    }
  }
  return total ? kana / total : 0;
}

function kanaCount(text) {
  let n = 0;
  for (const ch of String(text || '')) {
    if (isKanaCode(ch.codePointAt(0))) n++;
  }
  return n;
}

function cjkCount(text) {
  let n = 0;
  for (const ch of String(text || '')) {
    if (isCjkCode(ch.codePointAt(0))) n++;
  }
  return n;
}

// 仅收录中国大陆简体专属字形（不含日本常用新字体），防止误伤正常日语汉字
const SIMPLIFIED_GLYPHS = '级奖赛荣这说们吗过发东门车见马鸟语广张优让议记师时现习书买归强态惊愿护择换儿价众传伤值输备团应变员单严举义乐乡亲亿忆仅桥欢毕气泽济满岁听头关兴办动劳势华协压联脑脸药营补观视试词译误谈败货质贵费赏轻边达运连选钟错长开间闲队阶难电风飞图爱读恶对经种还进远谢论该责话题问么给个为样觉实总帮认请别谁无线验历';

// 中文专属口语/语法虚词（若出现在日语中说明真的混进了中文表达，需触发重写）
const CHINESE_ONLY_MARKERS = '这们吗啦呢啥咋咱甭嘛呗么';

// 合法且不含假名的短日文汉字应答白名单（剔除 URL/ASCII/标点后精确匹配，避免放过「你好」「我知道了」）
const VALID_NO_KANA_JA_RE = /^(?:了解|大丈夫|本当|無理|承知|賛成|反対|残念|完璧|確定|保留|感謝|当然|絶対|結構|十分|安心|心配|納得|問題無)$/;

// 可安全原地转为日文新字体的常见简体→新字体单字表（仅用于整句已是流畅日语、偶发 1~2 个手滑简体字时）
const SIMP_TO_SHINJITAI = {
  级: '級', 奖: '奨', 赛: '賽', 荣: '栄', 说: '説', 过: '過', 发: '発', 东: '東',
  门: '門', 车: '車', 见: '見', 马: '馬', 鸟: '鳥', 语: '語', 广: '広', 张: '張',
  优: '優', 让: '譲', 议: '議', 记: '記', 师: '師', 时: '時', 现: '現', 习: '習',
  书: '書', 买: '買', 归: '帰', 强: '強', 态: '態', 惊: '驚', 愿: '願', 护: '護',
  择: '択', 换: '換', 儿: '児', 价: '価', 众: '衆', 传: '伝', 伤: '傷', 值: '値',
  输: '輸', 备: '備', 团: '団', 应: '応', 变: '変', 员: '員', 单: '単', 严: '厳',
  举: '挙', 义: '義', 乐: '楽', 乡: '郷', 亲: '親', 亿: '億', 仅: '僅', 桥: '橋', 忆: '憶',
  欢: '歓', 毕: '畢', 气: '気', 泽: '沢', 济: '済', 满: '満', 岁: '歳', 听: '聴',
  头: '頭', 关: '関', 兴: '興', 办: '弁', 动: '動', 劳: '労', 势: '勢', 华: '華',
  协: '協', 压: '圧', 联: '連', 脑: '脳', 脸: '顔', 药: '薬', 营: '営', 补: '補',
  观: '観', 视: '視', 试: '試', 词: '詞', 译: '訳', 误: '誤', 谈: '談', 败: '敗',
  货: '貨', 质: '質', 贵: '貴', 费: '費', 赏: '賞', 轻: '軽', 边: '辺', 达: '達',
  运: '運', 连: '連', 选: '選', 钟: '鐘', 错: '錯', 长: '長', 开: '開', 间: '間',
  闲: '閑', 队: '隊', 阶: '階', 难: '難', 电: '電', 风: '風', 飞: '飛', 图: '図',
  爱: '愛', 读: '読', 恶: '悪', 对: '対', 经: '経', 种: '種', 还: '還', 进: '進',
  远: '遠', 谢: '謝', 论: '論', 该: '該', 责: '責', 话: '話',
  题: '題', 问: '問', 给: '給', 个: '個', 为: '為', 样: '様', 觉: '覚', 实: '実',
  总: '総', 帮: '幇', 认: '認', 请: '請', 别: '別', 谁: '誰', 无: '無', 线: '線',
  验: '験', 历: '歴',
};

function hasSimplifiedGlyph(t) {
  for (const ch of SIMPLIFIED_GLYPHS) if (t.includes(ch)) return true;
  return false;
}

function hasChineseOnlyMarker(t) {
  for (const ch of CHINESE_ONLY_MARKERS) if (t.includes(ch)) return true;
  return false;
}

// 若整段已是流畅日语（假名占比 >= 0.20）且不含中文虚词，仅偶发 1~3 个简体字手滑，直接原地转为日文新字体
function fixStraySimplified(text) {
  const s = String(text || '');
  if (!s || !hasKana(s) || kanaRatio(s) < 0.20 || hasChineseOnlyMarker(s)) return s;
  let hits = 0;
  for (const ch of s) {
    if (Object.hasOwn(SIMP_TO_SHINJITAI, ch)) hits++;
  }
  if (hits === 0 || hits > 3) return s;
  return s.replace(/./gu, (ch) => (Object.hasOwn(SIMP_TO_SHINJITAI, ch) ? SIMP_TO_SHINJITAI[ch] : ch));
}

function looksChineseText(t) {
  const s = String(t || '').trim();
  if (!s) return false;
  if (hasChineseOnlyMarker(s)) return true;
  if (hasSimplifiedGlyph(s)) return true;
  const kCount = kanaCount(s);
  const cjk = cjkCount(s);
  if (kCount === 0) {
    // 剔除 URL、ASCII 与标点后，仅放行明确白名单内的合法纯汉字日文短答（如附链接的「了解！」）
    const cjkOnly = s.replace(/https?:\/\/\S+/gi, '').replace(/[^\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, '');
    if (cjkOnly && VALID_NO_KANA_JA_RE.test(cjkOnly)) return false;
    return true;
  }
  const total = kCount + cjk;
  if (total < 6) return false;
  return (kCount / total) < 0.12;
}

module.exports = { hasKana, kanaRatio, looksChineseText, fixStraySimplified };
