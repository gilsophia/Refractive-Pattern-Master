// Offline builder. Node 22.2+ and sharp. Photoshop reads the packed PNGs directly.
const fs = require('node:fs'), path = require('node:path'), z = require('node:zlib');
const sharp = require('sharp');
const {keys, sample} = require('./test_pattern_light.cjs');
const size = 188, side = 256, count = 49;
const stops = [[0,35,36,39],[1,46,25,13],[18,112,65,21],[40,185,122,43],
    [65,227,175,82],[90,253,220,148],[110,255,243,201],[127,255,255,248]];
const palette = Buffer.alloc(128*3);
for(let i=0;i<128;i++){
    const j = Math.max(1,stops.findIndex(s=>s[0]>=i)), a=stops[j-1], b=stops[j];
    for(let k=1;k<=3;k++) palette[3*i+k-1] = Math.round(a[k]+(b[k]-a[k])*(i-a[0])/(b[0]-a[0]));
}
function chunk(type,data){
    const buf=Buffer.alloc(12+data.length);
    buf.writeUInt32BE(data.length); buf.write(type,4); data.copy(buf,8);
    buf.writeUInt32BE(z.crc32(buf.subarray(4,-4)),buf.length-4);
    return buf;
}
const ihdr=Buffer.alloc(13);
ihdr.writeUInt32BE(size); ihdr.writeUInt32BE(size,4); ihdr[8]=8; ihdr[9]=3;
const prefix=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('PLTE',palette)]);
const end=chunk('IEND',Buffer.alloc(0));
function png(indices){
    return Buffer.concat([prefix,chunk('IDAT',z.deflateSync(indices,{level:2})),end]);
}
// Structure tensor: smooth squared gradients, so opposite edges of a groove
// contribute the same direction. Crossings reduce the directional response.
async function surface(key,light){
    const {polys}=sample(key,light);
    const paths=polys.map(p=>'<path d="M'+p.map(([x,y])=>x.toFixed(3)+' '+y.toFixed(3)).join('L')+'Z"/>').join('');
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 256 256"><rect width="256" height="256" fill="black"/><g fill="white" fill-rule="evenodd">'+paths+'</g></svg>';
    const h=await sharp(Buffer.from(svg)).resize(side,side).removeAlpha().greyscale().raw().toBuffer();
    const field=()=>new Float32Array(h.length);
    const dx=field(),dy=field(),u=field(),v=field(),weight=field();
    for(let i=0;i<h.length;i++){
        const x=i%side, y=i>>8;
        const a=dx[i]=(h[i+(x<255?1:0)]-h[i-(x?1:0)])/255;
        const b=dy[i]=(h[i+(y<255?256:0)]-h[i-(y?256:0)])/255;
        u[i]=a*a-b*b; v[i]=2*a*b; weight[i]=a*a+b*b;
    }
    for(const f of [u,v,weight]){
        for(const stride of [1,256,1,256]){
            const copy=f.slice();
            for(let i=0;i<h.length;i++){
                const x=stride===1?i%side:i>>8;
                let total=0;
                for(let j=Math.max(-2,-x);j<=Math.min(2,255-x);j++) total+=copy[i+j*stride];
                f[i]=total/5;
            }
        }
    }
    for(let i=0;i<h.length;i++){u[i]/=weight[i]+.02; v[i]/=weight[i]+.02;}
    return {h,dx,dy,u,v};
}
function lobe(x){return 1/(1+x*x);}
function gloss(u,v,x,y){
    // The highlight is strongest where the projected half-vector is
    // perpendicular to the engraving. Compare in double-angle space.
    const d=x*x+y*y;
    const match=.5+.5*((x*x-y*y)*u+2*x*y*v)/(d+.0005);
    const m2=match*match;
    return (m2*m2+.12*match)/(1+2*d);
}
function frame({h,dx,dy,u,v},degrees){
    const pixels=Buffer.alloc(size*(size+1));
    const t=degrees*Math.PI/180, c=Math.cos(t),s=Math.sin(t);
    for(let col=0;col<size;col++){
        // Inverse perspective projection of a square rotating about its vertical axis.
        const screen=(col+.5-size/2)/85, x=screen/(c-.116*s*screen);
        if(Math.abs(x)>1)continue;
        const depth=1+.116*s*x;
        for(let row=0;row<size;row++){
            const y=(row+.5-size/2)/85*depth;
            if(Math.abs(y)>1)continue;
            const fx=Math.min(254.999,(x+1)*127.5), fy=Math.min(254.999,(y+1)*127.5);
            const i=Math.floor(fx)+256*Math.floor(fy);
            const a=fx%1,b=fy%1;
            const interp=f=>(1-b)*((1-a)*f[i]+a*f[i+1])+b*((1-a)*f[i+256]+a*f[i+257]);
            const nx=interp(dx),ny=interp(dy), ridge=interp(h)/255, U=interp(u), V=interp(v);
            const X=t+.26*x*c+.08*y,Y=.22*y-.075*x;
            const key=gloss(U,V,X-.12,Y+.29), fill=gloss(U,V,X+.52,Y-.22);
            const stripe=X-.12+.24*Y-.19*nx+.08*ny;
            const box=33*lobe(6*stripe)+23*lobe(17*(stripe+.06))+25*lobe(10*(stripe+.76));
            const ground=17+12*lobe(3*(X+.06))+5*y;
            const light=ground+box+84*key+56*fill;
            const bevel=nx*(8-18*X)-ny*11;
            let tone=light*(.76+.35*ridge)+bevel;
            if(Math.max(Math.abs(x),Math.abs(y))>.989)tone=col<size/2?105:35;
            pixels[row*(size+1)+1+col]=Math.min(127,Math.max(1,Math.round(tone)));
        }
    }
    return png(pixels);
}
async function build(dir,selection){
    fs.mkdirSync(dir,{recursive:true});
    for(const key of selection){
        for(let level=0;level<3;level++){
            const surf=await surface(key,level*.5);
            const frames=Array.from({length:count},(_,i)=>frame(surf,(i-24)*2));
            // Four ASCII magic bytes, then 49 big-endian frame sizes, then raw PNGs.
            const header=Buffer.alloc(4+count*4); header.write('ZGT1');
            frames.forEach((data,i)=>header.writeUInt32BE(data.length,4+i*4));
            fs.writeFileSync(path.join(dir,key+'-'+level+'.zgt'),Buffer.concat([header,...frames]));
        }
        console.log(key);
    }
}
if(require.main===module){
    if(!process.argv[2])throw Error('Provide preview directory, e.g. texture-preview/tilt');
    build(process.argv[2],process.argv.length>3?process.argv.slice(3):keys).catch(e=>{console.error(e);process.exitCode=1;});
}
module.exports={surface,frame};
