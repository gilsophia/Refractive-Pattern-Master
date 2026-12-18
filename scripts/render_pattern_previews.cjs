// Render the actual filled vector paths. Requires sharp. Pass a staging directory.
const {keys,labels,sample}=require('./test_pattern_light.cjs');
const fs=require('node:fs'),path=require('node:path'),sharp=require('sharp');
const base=process.argv[2];
if(!base)throw Error('Provide preview directory');
const modes=['classic','soft',''];
function outline(poly){
    return '<path d="M'+poly.map(([x,y])=>x.toFixed(3)+' '+y.toFixed(3)).join('L')+'Z"/>';
}
const svg=(w,h,content)=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+content+'</svg>');
(async()=>{
 for(const [i,dir] of modes.entries()){
    const dest=path.join(base,dir);
    fs.mkdirSync(dest,{recursive:true});
    const tiles=[],cols=5;
    for(const [idx,key] of keys.entries()){
        const {polys}=sample(key,i*.5);
        const input=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 256 256"><rect width="256" height="256" fill="white"/><g fill="black" fill-rule="evenodd">'+polys.map(outline).join('')+'</g></svg>');
        const png=await sharp(input).resize(256,256).removeAlpha().png().toBuffer();
        fs.writeFileSync(path.join(dest,labels[key]+'-'+key+'.png'),png);
        const left=idx%cols*280+12,top=Math.floor(idx/cols)*304+12;
        tiles.push({input:png,top,left});
        const tag='<text x="0" y="23" font-size="17" fill="#252f40" font-family="Microsoft YaHei, sans-serif">'+labels[key]+'</text><text x="254" y="23" font-size="12" fill="#566678" text-anchor="end" font-family="Arial">'+key+'</text>';
        tiles.push({input:svg(256,32,tag),left,top:top+260});
    }
    const end=svg(256,256,'<g font-family="Microsoft YaHei, sans-serif" fill="#17483e"><text x="22" y="120" font-size="25">折光纹工具箱</text><text x="22" y="154" font-size="18">'+keys.length+' 种纹样 · '+['原版','柔和','强折光'][i]+'</text></g>');
    tiles.push({input:end,left:1132,top:1532});
    await sharp({create:{width:1400,height:1824,channels:3,background:'#f2f5f6'}}).composite(tiles).png().toFile(path.join(dest,'总览.png'));
    console.log(dir||'strong',tiles.length);
 }
})().catch(e=>{console.error(e);process.exitCode=1});

