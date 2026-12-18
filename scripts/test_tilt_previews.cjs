// Exercise the same JS payload embedded in ZGPreview.exe.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const {keys}=require('./test_pattern_light.cjs');
const ctx={charIDToTypeID:x=>x,stringIDToTypeID:x=>x};
const run=name=>vm.runInNewContext(fs.readFileSync(path.join(__dirname,name),'utf8'),ctx);
run('refraction_core.jsx');
const render=run('live_preview.js');
const w=144,h=112,img={w,h,srcW:432,srcH:336,rgb:[],alpha:[]};
for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const r=Math.hypot(x-72,y-56);
    img.rgb.push(r<31?0xd37532:y<55+18*Math.sin(x/20)?0x375080:0x604b7e);
    img.alpha.push(r<8||((x-72)/71)**2+((y-56)/55)**2>1?0:r>45?120:255);
}
const raw=(params,sample=img)=>render(JSON.stringify({img:sample,ppi:360,
    params:{pattern:'flow',light_strength:100,color_threshold:12,line_mm:.15,gap_mid_mm:.15,
            alpha_threshold_pct:25,path_tolerance_px:1,fill_voids:1,...params}}));
function frame(params,sample){
    const result=raw(params,sample),off=result.indexOf('\n')+1;
    assert.ok(off>0,result.slice(0,40)+' '+JSON.stringify(params));
    const [edges,scaled,lines]=result.slice(0,off).trim().split(',').map(Number);
    const pixels=Buffer.from(result.slice(off),'latin1');
    assert.equal(pixels.length,564**2+188**2*4);
    assert.ok(lines>0,JSON.stringify(params));
    const map=pixels.subarray(0,564**2),colors=pixels.subarray(564**2);
    assert.ok(map.includes(1) && map.includes(0),params.pattern);
    assert.equal(colors[(94*188+94)*4+3],0);
    assert.equal(colors[(94*188+118)*4+3],255);
    return {map,colors,edges,scaled};
}
for(const pattern of keys)for(const light_strength of [0,50,100])frame({pattern,light_strength});
const low=frame({}),high=frame({color_threshold:210}),off=frame({color_threshold:0});
assert.ok(low.edges>high.edges && off.edges===0);
assert.ok(!low.map.equals(high.map) && low.colors.equals(high.colors));
assert.ok(!low.map.equals(frame({line_mm:.21}).map));
assert.ok(!low.colors.equals(frame({alpha_threshold_pct:70}).colors));
assert.ok(!low.colors.equals(frame({}, {...img,rgb:img.rgb.map(c=>c^0xffffff)}).colors));
assert.ok(low.map.equals(frame({pattern:'content_flow'}).map));
assert.equal(frame({pattern:'parallel'},{...img,srcW:4320,srcH:3360}).scaled,1);
assert.match(raw({}, {...img,alpha:img.alpha.map(()=>0)}),/^ERR EMPTY/);
assert.match(raw({}, {...img,rgb:[]}),/^ERR SAMPLE/);
assert.match(raw({alpha_threshold_pct:101}),/^ERR PARAM/);
console.log('Live preview passed for '+keys.length+' patterns × 3 strengths, color, threshold, holes, fallback and scale.');
