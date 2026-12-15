'use strict';
// JSON 原子写：先写同目录临时文件，成功后 rename 替换；
// 任一步失败保留旧文件、清理临时文件（半写坏文件不会上线）
const fs = require('fs');
const path = require('path');

function writeJsonAtomic(file, data) {
  writeTextAtomic(file, JSON.stringify(data, null, 2));
}

function writeTextAtomic(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, data, 'utf-8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 临时文件可能尚未创建 */ }
    throw err;
  }
}

module.exports = { writeJsonAtomic, writeTextAtomic };
