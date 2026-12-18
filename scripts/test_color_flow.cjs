// node scripts/test_color_flow.cjs
const assert = require('node:assert/strict');
const {sample,t} = require('./test_pattern_light.cjs');
function img(pixel,width=120,height=96) {
    const a={ok:true,w:width,h:height,rgb:[],alpha:[],srcW:360,srcH:288};
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const color=pixel(x,y);
        a.rgb.push(color??0);a.alpha.push(color==null?0:255);
    }
    return a;
}
const redGreen=img(x=>x<60?0xff0000:0x008200); // Both luma values round to 76
const mono=img(()=>0x404040),ink=img((x,y)=>y===10||x===54?0x101010:null);
function layer(name,image=redGreen,opts={}) {
    return {name,path:name,visible:true,type:'ArtLayer',kind:'LayerKind.NORMAL',image,...opts};
}
function scan(...layers){
    return t.singleArtwork(layers,i=>layers[i].image).index;
}
const art=layer('图层 1'), hidden=layer('old',mono,{visible:false});
assert.equal(scan(art),0);
for(const name of ['线稿','輪郭線画','描线','lines','Line Art 2','Ink','outline','线条']){
    assert.equal(scan(layer(name),art),1,name);
}
assert.equal(scan(layer('非线稿')),0);
assert.equal(scan(layer('图层 2',ink),art,hidden),1);
assert.equal(scan(layer('lineart'),layer('图层 2',ink)),-1);
assert.equal(scan(layer('图层 3',mono),art),-1);
assert.equal(scan(layer('group',null,{type:'LayerSet'}),layer('adjust',null,{kind:'LayerKind.CURVES'}),layer('不折光'),layer('字',null,{kind:'LayerKind.TEXT'}),art),4);
assert.equal(scan(layer('unknown',{ok:false}),art),-1);
assert.equal(scan(layer('图层 2',mono,{bounds:[0,0,0,0]}),art),1);
assert.equal(scan(layer('图层 2',mono,{inkParent:true}),art),1);
assert.equal(scan(hidden),-1);
assert.equal(t.sampleIsInk(img((x,y)=>x<14&&y<14?0:null)),false);
console.log('PASS layer selection, line names, unnamed ink, adjustments and hidden layers');
const field=(a,threshold=18)=>t.colorFlowField(a,threshold,25);
assert.equal(field(mono),null);
assert.equal(field(img(x=>x<60?0x555555:0x5d5d5d)),null);
assert.equal(field(img(x=>x<60?0x555555:0x5d5d5d),2).edges>0,true);
assert.equal(field(img(x=>x<60?0x226677:null)),null);
const grad=img((x,y)=>0x010101*(x+40));
assert(field(grad,10));assert.equal(field(grad,25),null);
const {b,cfg,mask}=sample('flow',1,0,360,288);
const vertical=field(redGreen), horizontal=field(img((x,y)=>y<48?0xff0000:0x008200));
assert(vertical&&horizontal);
const dir=F=>t.colorDirection(F,cfg,b)(180,144);
assert(Math.abs(Math.sin(dir(vertical)))>.95);
assert(Math.abs(Math.sin(dir(horizontal)))<.15);
console.log('PASS hue-only boundary, contrast threshold, gradual ramp and invisible edges');
function render(F){
    return t.normalizePolys(t.patternGeometry('flow',b,{...cfg,colorField:F},mask,'test'));
}
const a=render(vertical);
assert.deepEqual(a,render(vertical));
assert.notDeepEqual(a,render(null));
assert.notDeepEqual(a,render(horizontal));
assert(t.planShapeBatches(a).points>0);
for(const poly of a){
    assert(poly.length>=4 && poly.length<=1000);
    for(const [x,y] of poly)assert(Number.isFinite(x)&&Number.isFinite(y));
    const p=poly[0],q=poly.at(-1);
    assert(Math.abs(Math.hypot(p[0]-q[0],p[1]-q[1])-cfg.linePx)<1e-5);
}
console.log('PASS deterministic colour-guided geometry, line width and node budget');
