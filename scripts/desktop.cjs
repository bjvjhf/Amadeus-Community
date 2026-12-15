'use strict';
// Two processes, one disposable profile. Never configure a live provider.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const dir = fs.mkdtempSync(path.join(root,'.test-'));
try {
  for (const phase of ['initial','restart','switch','return']) {
    const child=spawnSync(require('electron'),[path.join(__dirname,'smoke.cjs'),phase,
      '--community-test','--mute-audio','--disable-gpu','--user-data-dir='+dir],{
      cwd:root,timeout:60000,stdio:'inherit',windowsHide:true,
      env:{...process.env,APPDATA:dir,LOCALAPPDATA:dir}
    });
    assert.ifError(child.error);
    assert.equal(child.status,0,phase);
  }
} finally {
  if (path.dirname(dir)===root && /^\.test-\w{6}$/.test(path.basename(dir)))
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
