'use strict';
// Offline preflight. Do not load Electron, read a profile or make any HTTP calls.
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
function check(label,ok) {
  console.log((ok?'PASS ':'FAIL ')+label);
  if(!ok)process.exitCode=1;
}
const [major,minor]=process.versions.node.split('.').map(Number);
check('Node >=22.12',major>22||major===22&&minor>=12);
const expected=require('../package.json').devDependencies.electron;
const dist=path.join(root,'node_modules','electron','dist');
const binary=path.join(dist,'electron.exe');
check('Windows x64',process.platform==='win32'&&process.arch==='x64');
check('Electron '+expected+' 已就绪（若失败，执行 npm ci 再运行 node node_modules/electron/install.js）',
  fs.existsSync(binary)&&fs.existsSync(path.join(dist,'version'))&&
  fs.readFileSync(path.join(dist,'version'),'utf8').trim()===expected);
const scenes=require('../main/scenes').getStageCatalog(path.join(root,'assets/scenes'));
const catalog=require('../assets/scenes/catalog.json');
const pictures=Object.values(scenes).flatMap(scene=>Object.values(scene.urls));
check('客厅、纯黑舞台及清单内全部场景图（'+pictures.length+' 张）',scenes.living_room?.urls.afternoon&&scenes.studio&&
  Object.entries(catalog).every(([id,room])=>Object.keys(room.backgrounds).every(slot=>scenes[id].urls[slot])&&
    Object.values(room.fallbacks||{}).every(slot=>scenes[id].urls[slot])));
require('./check-model.cjs');
if(!process.exitCode)console.log('本机文件检查通过。下一步 npm test，再 npm start；服务凭据由使用者在应用内填写。');
