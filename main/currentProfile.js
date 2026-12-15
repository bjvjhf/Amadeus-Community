'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash}=require('./episodeSource');
const {writeJsonAtomic}=require('./jsonFile');
const header='【ユーザーが設定した背景資料】\n';
const max=1200-header.length;
const clean=text=>typeof text==='string'&&text.trim()&&text.length<=max;
const identity=/在读|学籍|学生|大学院|研究生|专业|职业|就职|任职|毕业|就職|卒業|専攻|同住|异地|遠距離|同居|住在一起|一緒に住|刚交往|刚成为|结婚|交際|恋愛初期/;
function load(file){
  const {entries,sha}=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Array.isArray(entries)||!entries.length||entries.some(x=>!clean(x.text))||sha!==hash(entries))throw Error();
  return entries;
}
class CurrentProfile{
  constructor(dir){
    this.file=path.join(dir,'current-profile.json');
    this.entries=[];
    if(fs.existsSync(this.file)||fs.existsSync(this.file+'.backup')){
      try{this.entries=load(this.file);}
      catch{
        this.broken=true;
        try{this.entries=load(this.file+'.backup');this.warning='近况主档异常，沿用有效副本，请核对并保存。';}
        catch{this.warning='近况校验失败，暂不提供旧身份。请重新核对近况。';}
      }
    }
  }
  get core(){
    return this.entries.length?header+this.entries.at(-1).text:this.broken?'':this.base||'';
  }
  view(){
    const text=this.core.slice(header.length);
    const entries=this.entries.length?this.entries:[{text,source:'初始空白'}];
    return {text,max,entries,token:hash(entries),warning:this.warning};
  }
  save({text,token,from}){
    const old=this.view();
    if(token!==old.token)throw Error('近况已变化');
    const prior=Number.isInteger(from)?old.entries[from]:null;
    if(prior)text=prior.text;
    if(!clean(text))throw Error('近况为空或过长');
    const entries=old.entries.filter(x=>clean(x.text)).concat({
      text:text.trim(),at:Date.now(),source:prior?'恢复第 '+(from+1)+' 版':'用户确认'
    });
    const data={entries,sha:hash(entries)};
    if(this.broken&&fs.existsSync(this.file))fs.copyFileSync(this.file,this.file+'.damaged-'+Date.now(),fs.constants.COPYFILE_EXCL);
    writeJsonAtomic(this.file,data);
    this.entries=entries;this.broken=false;this.warning='';
    try{writeJsonAtomic(this.file+'.backup',data);}catch{this.warning='近况已保存，副本写入失败。';}
  }
}
module.exports={CurrentProfile,identity};
