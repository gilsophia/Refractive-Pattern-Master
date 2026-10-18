const fs=require('fs'),vm=require('vm'),assert=require('assert');
const file=process.argv[2]||__dirname+'/refraction_core.jsx';
const ctx={charIDToTypeID:x=>x,stringIDToTypeID:x=>x};vm.createContext(ctx);vm.runInContext(fs.readFileSync(file,'utf8'),ctx);const t=ctx.ZG.__selftest;
function fixture(w,h,col,alpha=255){return {w,h,rgb:Array(w*h).fill(col),alpha:Array(w*h).fill(alpha)};}
function rect(a,x,y,w,h,col,alpha=255){for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){a.rgb[j*a.w+i]=col;a.alpha[j*a.w+i]=alpha;}}
function classify(a,mode='auto'){const c=t.kmeansSmall(a.rgb,a.rgb.length,10,8,0,a.alpha);return t.classifyParts(a,t.buildParts(a,c,8),mode);}
let count=0;function test(n,f){try{f();console.log('PASS '+n);count++;}catch(e){console.error('FAIL '+n+': '+e.message);process.exitCode=1;}}
test('opaque white retained',()=>{let r=classify(fixture(64,64,0xffffff));assert.equal(r.contentN,4096);assert.equal(r.parts.reduce((s,p)=>s+p.area,0),4096);});
test('alpha background excluded, white island retained',()=>{let a=fixture(64,64,0x123456,0);rect(a,10,10,20,20,0xffffff);assert.equal(classify(a).contentN,400);});
test('character without face does not crash',()=>assert.equal(classify(fixture(64,64,0x336699),'character').useChar,true));
test('cream panel does not trigger person',()=>{let a=fixture(100,100,0x6688bb);rect(a,40,15,20,25,0xe0ba99);assert.equal(classify(a).useChar,false);});
test('scenery never classifies skin as clothing',()=>{let a=fixture(64,64,0xe0ba99);assert(!classify(a,'scenery').parts.some(p=>p.name==='衣物'||p.name==='皮肤'));});
test('tiny fragments retained',()=>{let a=fixture(64,64,0x123456,0);rect(a,2,2,2,2,0xff0000);rect(a,10,10,20,20,0x335588);let r=classify(a);assert.equal(r.parts.reduce((s,p)=>s+p.area,0),404);});
test('class threshold creates exact full-canvas partition',()=>{let a=fixture(64,64,0x123456,0);rect(a,10,10,20,20,0x335588);rect(a,2,2,2,2,0xff0000);let r=classify(a),p=t.prepareSplitClasses(r,.02);for(let i=0;i<4096;i++)assert.equal(p.reduce((s,c)=>s+(c.mask[i]?1:0),0),1);});
test('clustering does not waste centers on same colour',()=>{let a=fixture(64,64,0xffffff);rect(a,0,32,64,32,0x000000);assert.equal(t.kmeansSmall(a.rgb,4096,10,8,0,a.alpha).k,2);});
test('face with dark eyes and surrounding hair remains character',()=>{let a=fixture(100,100,0x6688bb);rect(a,37,7,26,34,0x222222);rect(a,40,12,20,26,0xe0ba99);rect(a,44,21,3,2,0x222222);rect(a,53,21,3,2,0x222222);assert.equal(classify(a).useChar,true);});
test('fully transparent returns no clusters',()=>assert.equal(t.kmeansSmall([0xffffff],1,10,8,0,[0]),null));

const guiPath=file.replace(/refraction_core\.jsx$/,'generate_refraction_gui.jsx');
if(fs.existsSync(guiPath)&&guiPath!==file){
 const gui=fs.readFileSync(guiPath,'utf8');
 const saveFn=gui.slice(gui.indexOf('        function savePreSplitCopy()'),gui.indexOf('        function rebuildAfterSplit()'));
 test('unsaved backup cancel returns without saving',()=>{
  const c={src:{get path(){throw Error('unsaved');}},PhotoshopSaveOptions:function(){},Folder:{selectDialog:()=>null}};vm.createContext(c);vm.runInContext(saveFn,c);assert.equal(c.savePreSplitCopy(),null);
 });
 test('backup finds non-overwriting filename',()=>{
  let saved;const c={src:{path:{fsName:'E:/test'},name:'test.psd',saveAs:f=>saved=f.fsName},PhotoshopSaveOptions:function(){},File:function(p){this.fsName=p;this.exists=!p.endsWith('-2.psd');}};vm.createContext(c);vm.runInContext(saveFn,c);c.savePreSplitCopy();assert(saved.endsWith('-2.psd'));
 });
 const rebuild=gui.slice(gui.indexOf('        function rebuildAfterSplit()'),gui.indexOf('        function doSplit()'));
 test('GUI retains untouched assignments and disables hidden backup',()=>{
  const a={pattern:'flow',enabled:true,split:false},b={pattern:'chevron',enabled:true,split:true};
  const c={infos:[{id:1},{id:2}],asg:[a,b],src:{width:{as:()=>100},height:{as:()=>100}},ZG:{collectLayers:(d,p,out)=>out.push({id:1,visible:true},{id:2,visible:false},{id:3,visible:true}),suggestAll:()=>[0,1,2].map(()=>({pattern:'facet',direction_deg:0,skip:false}))},copyDefaults:()=>({}),refreshList:()=>{},lb:{items:[]}};
  vm.createContext(c);vm.runInContext(rebuild,c);c.rebuildAfterSplit();assert.equal(c.asg[0].pattern,'flow');assert.equal(c.asg[1].enabled,false);assert.equal(c.asg[2].pattern,'facet');
 });
}

console.log(count+' tests passed');
