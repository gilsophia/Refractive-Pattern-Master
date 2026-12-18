const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { charIDToTypeID: x => x, stringIDToTypeID: x => x };
vm.runInNewContext(fs.readFileSync(__dirname+'/refraction_core.jsx','utf8'),ctx);
const {ZG}=ctx, t=ZG.__selftest;
const cfg={linePx:2,gapDensePx:1.6,gapMidPx:2,gapSparsePx:2.7,wavePx:160,ampPx:12,dirRad:0,cxPx:120,cyPx:90,innerRadiusPx:0};
const box={x0:0,y0:0,x1:240,y1:180};
const rect=(x,y,w,h)=>({closed:true,entireSubPath:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(anchor=>({anchor}))});
let count=0;
function test(name,fn){fn();console.log('PASS',name);count++;}
// Independent scanline raster check, including every corner.
function density(polys) {
    const cells=new Array(12*9).fill(0);
    for(const p of polys) {
        assert(p.length>=3 && p.length<=1000 && p.flat().every(Number.isFinite));
        const [,u,,d]=t.polysBBox([p]);
        for(let y=Math.max(0,Math.floor(u));y<Math.min(180,d);y++){
            const xs=[];
            for(let i=0,j=p.length-1;i<p.length;j=i++){
                const a=p[i], b=p[j];
                if ((a[1]>y+.5)!=(b[1]>y+.5)) xs.push(a[0]+(b[0]-a[0])*(y+.5-a[1])/(b[1]-a[1]));
            }
            xs.sort((a,b)=>a-b);
            for(let i=0;i<xs.length;i+=2)
                for(let x=Math.max(0,Math.ceil(xs[i]-.5));x<Math.min(240,xs[i+1]-.5);x++)
                    cells[Math.floor(y/20)*12+Math.floor(x/20)]++;
        }
    }
    return cells.map(v=>v/400);
}
test('facet has distinct directions and unequal densities without changing parallel',()=>{
    const polys=t.genFacet(box,cfg), dirs=new Set();
    for (const p of polys) {
        let len=0,angle=0;
        p.forEach(([x,y],i)=>{const [u,v]=p[(i+1)%p.length];if(Math.hypot(u-x,v-y)>len){len=Math.hypot(u-x,v-y);angle=Math.atan2(v-y,u-x);}});
        if(len>18)dirs.add(Math.round((angle*180/Math.PI+180)%180));
    }
    assert(dirs.size>=6);
    const d=density(polys);
    assert(Math.max(...d)-Math.min(...d)>.1);
    assert(t.genParallel(box,cfg).every(p=>p[0][1]===p[1][1]));
    assert.equal(ZG.suggest({name:'背景',bounds:[0,0,240,180]},240,180).pattern,'facet');
});
for(const key of ['genFacet','genChevron','genFeather','genFan','genVortex']){
    test(key+' fills 108 tiles at three angles',()=>{
        for(const dirRad of [0,.58,Math.PI/2]){
            const d=density(t[key](box,{...cfg,dirRad}));
            assert(Math.min(...d)>.08, key+' minimum '+Math.min(...d));
            assert(Math.max(...d)<.93, key+' maximum '+Math.max(...d));
        }
    });
}
test('fan honors explicit arc and inner opening',()=>{
    const p=t.genFan(box,{...cfg,innerRadiusPx:24,fanArcRad:Math.PI/2});
    assert(p.length>0);
    for(const [x,y] of p.flat())assert(x>120&&Math.hypot(x-120,y-90)>23.99);
});
test('curved two-anchor island extends beyond its chord and retains actual lines',()=>{
    const s=[{closed:true,entireSubPath:[
        {anchor:[0,60],leftDirection:[0,140],rightDirection:[0,-20]},
        {anchor:[140,60],leftDirection:[140,-20],rightDirection:[140,140]}]}];
    const g=t.buildParityGrid(s,4);
    assert(t.gridPointInside(g,70,6)&&t.gridPointInside(g,70,112));
    assert(!t.gridPointInside(g,5,5));
    assert.equal(t.filterPolysToRegion([[[60,8],[90,8],[90,10],[60,10]]],s,2,g).polys.length,1);
});
test('a long line crossing a tiny island between samples survives',()=>{
    const s=[rect(111,110,1,1)],line=[[0,107],[240,107],[240,114],[0,114]];
    assert.equal(t.filterPolysToRegion([line],s,7,4).polys.length,1);
});
test('mask with over 900 islands and a hole retains topology',()=>{
    const s=Array.from({length:1080},(_,i)=>rect(i%36*20,Math.floor(i/36)*20,12,12));
    s.push(rect(702,582,6,6));
    assert(t.needsNativePath(s)); assert(!t.needsNativePath(s.slice(0,900)));
    assert(t.needsNativePath([{entireSubPath:new Array(1001)}]));
    const g=t.buildParityGrid(s,16);
    for(let i=0;i<1080;i++)assert(t.gridPointInside(g,i%36*20+1,Math.floor(i/36)*20+1));
    assert(!t.gridPointInside(g,705,585));
});
test('void fill covers the missing portion without overlapping the existing stripes',()=>{
    const lines=t.genParallel(box,cfg).filter(p=>p[0][1]<72);
    const added=t.fillVoids(lines,box,cfg);
    assert(added.length>0);
    assert(t.polysBBox(added)[1]-t.polysBBox(lines)[3]>=cfg.gapDensePx);
    assert(Math.min(...density(lines.concat(added)))>.2);
    assert.equal(t.fillVoids(t.genParallel(box,cfg),box,cfg).length,0);
});
test('petals gain peripheral coverage',()=>{
    const p=t.genPetal(box,cfg);
    const extra=t.fillVoids(p,box,cfg);
    assert(Math.min(...density(p.concat(extra)))>.05);
});
console.log(count+' tests passed');
