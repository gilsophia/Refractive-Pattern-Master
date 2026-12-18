// Embedded alongside refraction_core.jsx. No file access or Photoshop calls.
// The host passes JSON numbers and a sampled layer, never executable source.
(function () {
    var t=ZG.__selftest, side=188, N=side*3;
    function maskOf(img, pct, tol, trace) {
        var w=img.w,h=img.h,sx=img.srcW/w,sy=img.srcH/h;
        var left=w,top=h,right=0,bottom=0,mask=[],x,y,i;
        for (y=0;y<h;y++) for (x=0;x<w;x++) {
            i=y*w+x;
            if (img.alpha[i]<Math.round(pct*2.55)) continue;
            mask[i]=true;
            left=Math.min(left,x);top=Math.min(top,y);
            right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);
        }
        if (left>=right || top>=bottom) throw Error('EMPTY');
        var b={x0:left*sx,y0:top*sy,x1:right*sx,y1:bottom*sy};
        // Anchor the integration seeds to the full-resolution layer bounds
        // when the thumbnail differs only by subpixel edge rounding.
        var bd=img.bounds;
        if (bd && bd.length===4) {
            if (Math.abs(bd[0]-b.x0)<sx) b.x0=Math.max(0,bd[0]);
            if (Math.abs(bd[1]-b.y0)<sy) b.y0=Math.max(0,bd[1]);
            if (Math.abs(bd[2]-b.x1)<sx) b.x1=Math.min(img.srcW,bd[2]);
            if (Math.abs(bd[3]-b.y1)<sy) b.y1=Math.min(img.srcH,bd[3]);
        }
        if (b.x0>=b.x1 || b.y0>=b.y1) throw Error('EMPTY');
        var subs=[];
        // Oriented pixel boundaries keep islands and holes separate.
        if (trace) {
            var stride=w+1, edges=[], starts=[];
            function edge(a,b) {
                if (!edges[a]) {edges[a]=[];starts.push(a);}
                edges[a].push(b);
            }
            for (y=top;y<bottom;y++) for(x=left;x<right;x++) {
                i=y*w+x;if (!mask[i]) continue;
                var j=y*stride+x;
                if (!mask[i-w]) edge(j,j+1);
                if (x===w-1 || !mask[i+1]) edge(j+1,j+1+stride);
                if (!mask[i+w]) edge(j+1+stride,j+stride);
                if (!x || !mask[i-1]) edge(j+stride,j);
            }
            for (i=0;i<starts.length;i++) {
                var s=starts[i];
                while (edges[s].length) {
                    var k=s,loop=[];
                    do {
                        loop.push([(k%stride)*sx,Math.floor(k/stride)*sy]);
                        k=edges[k].pop();
                    } while (k!==s && edges[k] && edges[k].length);
                    if (loop.length<3) continue;
                    var path=t.rdpClosed(loop,Math.max(.55*Math.min(sx,sy),tol));
                    if (path.length<3) path=loop;
                    var points=[];
                    for(var m=0;m<path.length;m++) points.push({anchor:path[m]});
                    subs.push({closed:true,entireSubPath:points});
                }
            }
        }
        return {mask:mask,subs:subs,b:b};
    }
    function bytes(array) {
        var chunks=[];
        for(var i=0;i<array.length;i+=4096)
            chunks.push(String.fromCharCode.apply(null,array.subarray(i,i+4096)));
        return chunks.join('');
    }
    // Supersampled scan conversion, even-odd within each ribbon, union between ribbons.
    function raster(polys,b,zoom,ox,oy) {
        var out=new Uint8Array(N*N),rows=[],y;
        for (y=0;y<N;y++) rows.push([]);
        function asc(a,b){return a-b;}
        for (var n=0;n<polys.length;n++){
            var p=polys[n],last=p[p.length-1],lo=N,hi=0;
            var ax=last[0]*zoom+ox,ay=last[1]*zoom+oy;
            for (var j=0;j<p.length;j++){
                var bx=p[j][0]*zoom+ox,by=p[j][1]*zoom+oy;
                var l=Math.max(0,Math.ceil(Math.min(ay,by)-.5)),r=Math.min(N,Math.ceil(Math.max(ay,by)-.5));
                if(l<r) {
                    if(l<lo)lo=l;if(r>hi)hi=r;
                    var step=(bx-ax)/(by-ay),xx=ax+(l+.5-ay)*step;
                    for(y=l;y<r;y++,xx+=step) rows[y].push(xx);
                }
                ax=bx;ay=by;
            }
            for(y=lo;y<hi;y++){
                var row=rows[y];
                if (row.length>2) row.sort(asc);
                for(var k=1;k<row.length;k+=2){
                    var a=row[k-1],d=row[k],start=Math.max(0,Math.ceil(Math.min(a,d)-.5));
                    var end=Math.min(N,Math.ceil(Math.max(a,d)-.5));
                    for(var x=start;x<end;x++)out[y*N+x]=1;
                }
                row.length=0;
            }
        }
        return out;
    }
    function build(input) {
        var job=JSON.parse(input),img=job.img,L=job.params,key=t.currentPattern(L.pattern);
        if (!img || !(img.w>0 && img.h>0 && img.w<=288 && img.h<=288 &&
            img.srcW>0 && img.srcH>0 && img.srcW<=400000 && img.srcH<=400000 &&
            img.w*img.h===img.rgb.length && img.rgb.length===img.alpha.length)) throw Error('SAMPLE');
        var pct=L.alpha_threshold_pct, threshold=L.color_threshold;
        if (!(pct>=1 && pct<=100 && job.ppi>0 && job.ppi<100000)) throw Error('PARAM');
        var isContour=key==='contour'||key==='topographic';
        var region=maskOf(img,pct,L.path_tolerance_px,isContour), b=region.b;
        var cfg=t.patternSettings(L,{},job.ppi/25.4,img.srcW,img.srcH,'preview');
        if (L.center_x==null) cfg.cxPx=(b.x0+b.x1)/2;
        if (L.center_y==null) cfg.cyPx=(b.y0+b.y1)/2;
        if (key==='flow' && threshold>0) {
            // The PSD generator uses the artwork's colours before intersecting
            // its geometry with the clipping base.
            if (img.sourceAlpha) img.alpha=img.sourceAlpha;
            cfg.colorField=ZG.colorFlowField(img,threshold,pct);
        }
        var span=Math.max(b.x1-b.x0,b.y1-b.y0);
        // Avoid aliasing when the true line pitch projects below a pixel.
        // Keep the width/gap ratio and the full layer's composition.
        var ratio=Math.max(1,span/(148*(cfg.linePx+cfg.gapMidPx)));
        if (ratio>1) {
            cfg.linePx*=ratio;cfg.minLinePx*=ratio;
            cfg.gapMidPx*=ratio;cfg.gapSparsePx*=ratio;cfg.gapDensePx*=ratio;
        }
        var polys=t.normalizePolys(t.patternGeometry(key,b,cfg,region.subs,'preview'));
        if (L.fill_voids && !cfg.innerRadiusPx && (cfg.colorField || isContour || key==='petal_rosette'))
            polys=polys.concat(t.fillVoids(polys,b,cfg));
        var z=N/span,ox=N*.5-(b.x0+b.x1)*.5*z,oy=N*.5-(b.y0+b.y1)*.5*z;
        var heights=raster(polys,b,z,ox,oy),colors=new Uint8Array(side*side*4);
        for (var y=0;y<side;y++) for (var x=0;x<side;x++){
            var u=Math.floor(((x+.5)*3-ox)*img.w/(z*img.srcW));
            var v=Math.floor(((y+.5)*3-oy)*img.h/(z*img.srcH));
            if(u<0 || v<0 || u>=img.w || v>=img.h) continue;
            var i=v*img.w+u, c=img.rgb[i],p=4*(y*side+x);
            colors[p]=c>>16;colors[p+1]=(c>>8)&255;colors[p+2]=c&255;
            colors[p+3]=region.mask[i]?255:0;
        }
        return [cfg.colorField?cfg.colorField.edges:0,ratio>1?1:0,polys.length].join(',')+'\n'+bytes(heights)+bytes(colors);
    }
    return function (input) {
        try { return build(input); } catch(e){ return 'ERR '+String(e.message || e); }
    };
}())

