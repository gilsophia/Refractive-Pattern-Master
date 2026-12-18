const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict'), path=require('node:path');
const gui=fs.readFileSync(path.join(__dirname,'generate_refraction_gui.jsx'),'utf8');
const keys=gui.match(/var PATTERNS = \[(.*?)\]/)[1].replaceAll("'","").split(', ');
const labels=Object.fromEntries([...gui.match(/var PATTERN_LABELS = \{([^}]+)\}/)[1].matchAll(/(\w+): '([^']+)'/g)].map(m=>[m[1],m[2]]));
const ctx={charIDToTypeID:x=>x,stringIDToTypeID:x=>x};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'refraction_core.jsx'),'utf8'),ctx);
const t=ctx.ZG.__selftest;
function sample(pattern,light,angle=0,span=256,h=256,withFlow=true,unit=16){
    const b={x0:0,y0:0,x1:span,y1:h};
    const cfg={light,dirRad:angle,linePx:.15*unit,minLinePx:.1*unit,gapMidPx:.15*unit,gapDensePx:.12*unit,gapSparsePx:.20*unit,
        ampPx:.9*unit,wavePx:12*unit,segLenPx:2*unit,gradientAxis:'none',denseEnd:'bottom',branchAngleRad:Math.PI/4,
        fanArcRad:Math.PI*2,petalCount:14,innerRadiusPx:0,cxPx:span/2,cyPx:h/2};
    const mask=[{closed:true,entireSubPath:[[0,0],[span,0],[span,h],[0,h]].map(anchor=>({anchor}))}];
    if(!['contour','topographic'].includes(pattern))cfg.regionGrid=t.buildParityGrid(mask,16);
    const raw=t.patternGeometry(pattern,b,cfg,mask,'sample');
    let polys=t.normalizePolys(raw);
    if(['contour','topographic','petal_rosette'].includes(pattern)){
        const extra=t.fillVoids(polys,b,cfg);
        if(extra.length)polys=polys.concat(t.filterPolysToRegion(extra,mask,cfg.linePx,cfg.regionGrid).polys);
    }
    if(cfg.regionGrid)polys=t.filterPolysToRegion(polys,mask,cfg.linePx,cfg.regionGrid).polys;
    return {b,cfg,mask,raw,polys};
}
module.exports={keys,labels,sample,t};
if(require.main===module){
    assert.equal(keys.length,28);
    const changed=[];
    for(const key of keys){
        assert(labels[key]);
        const orig=sample(key,0), soft=sample(key,.5), strong=sample(key,1);
        for(const {polys} of [orig,soft,strong,sample(key,1,.61,333,174),sample(key,.5,1.44,75,310)]){
            assert(polys.length>0,key);
            assert(t.planShapeBatches(polys).points>0,key);
            for(const p of polys){
                assert(p.length>=3 && p.length<=1000,key);
                for(const [x,y] of p)assert(Number.isFinite(x)&&Number.isFinite(y),key);
            }
        }
        const before=JSON.stringify(orig.raw), mid=JSON.stringify(soft.raw), after=JSON.stringify(strong.raw);
        if(key!=='facet'){
            assert.notEqual(before===after,true,key+' unchanged');
            assert.notEqual(before===mid||mid===after,true,key+' strength levels');
            changed.push(key);
        }else assert.equal(before===after,true,'keep current facet');
        if(key==='parallel')for(const p of strong.polys)assert.equal(p[0][1],p[1][1]);
        if(key==='concentric')for(const p of strong.polys){
            const r=Math.hypot(p[1][0]-128,p[1][1]-128);
            for(let i=1;i<p.length/2-1;i++)assert(Math.abs(Math.hypot(p[i][0]-128,p[i][1]-128)-r)<1e-6);
        }
        console.log('PASS',key,strong.polys.length,'paths',t.planShapeBatches(strong.polys).points,'nodes');
    }
    assert.equal(changed.length,27);
    console.log('PASS 28 patterns / 3 modes / 2 rotated regions. 27 enhanced, original facet preserved.');
}
