/* 折光纹核心库: 几何生成 + 图层构造 + 母版输出。
 * 由 generate_refraction.jsx (job.json 模式) 与 generate_refraction_gui.jsx (手动分配模式) 通过 $.evalFile 共用。
 * 不包含 UI 与 JSON 解析, 只暴露 ZG.generate / ZG.collectLayers 等。 */
var ZG = {};
var ZG_CORE_VERSION = '2026-12-15c';   // 便于在 zg_progress.txt 里确认实际运行的版本

(function () {
    var c = charIDToTypeID, s = stringIDToTypeID;

    /* 进度日志: generate() 会把写文件的实现注册到 plogImpl;
     * 取样等模块级函数(如 getRegionSubs)用 plog 输出诊断, 未注册时静默丢弃。 */
    var plogImpl = null;
    function plog(m) { if (plogImpl) { try { plogImpl(m); } catch (eP) {} } }

    function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
    function smooth(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
    function pad3(n) { return (n < 10 ? '00' : (n < 100 ? '0' : '')) + n; }
    function leafName(p) { var a = String(p).split('/'); return a[a.length - 1]; }
    function sanitize(v) { v = String(v).replace(/[\\\/:*?"<>|\x00-\x1f]/g, '_'); if (v.length > 80) v = v.substring(0, 80); return v || 'layer'; }
    function stamp() { var d = new Date(); function p(n) { return n < 10 ? '0' + n : String(n); } return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); }
    function num(v, d) { return (typeof v === 'number') ? v : d; }
    function toNum(v) {
        if (typeof v === 'number') return v;
        if (v && typeof v.value === 'number') return v.value;
        return parseFloat(String(v));
    }
    /* PathPointInfo 写入按 point；DOM PathPoint 读取跟随标尺单位。
     * 内部统一 pixel，取样固定 PIXELS，写入时才转换为 point。 */
    // DOM PathPoint reads follow rulerUnits; getRegionSubs explicitly uses PIXELS.
    function ptToPx(doc, v) { return v && v.as ? v.as('px') : toNum(v); }
    function pxToPt(doc, v) { return toNum(v) * 72 / doc.resolution; }
    function subsPxToPt(doc, source) {
        var out = [];
        for (var i = 0; i < source.length; i++) {
            var raw = source[i], pts = [];
            for (var j = 0; j < raw.entireSubPath.length; j++) {
                var p = raw.entireSubPath[j], q = new PathPointInfo();
                q.kind = p.kind;
                q.anchor = [pxToPt(doc, p.anchor[0]), pxToPt(doc, p.anchor[1])];
                q.leftDirection = [pxToPt(doc, p.leftDirection[0]), pxToPt(doc, p.leftDirection[1])];
                q.rightDirection = [pxToPt(doc, p.rightDirection[0]), pxToPt(doc, p.rightDirection[1])];
                pts.push(q);
            }
            var si = new SubPathInfo();
            si.closed = raw.closed; si.operation = raw.operation; si.entireSubPath = pts; out.push(si);
        }
        return out;
    }

    /* ---------------- Photoshop 路径硬限制与点数压缩 ----------------
     * 实测 Photoshop 2020 (21.2): pathItems.add() 单条路径最多 1000 个子路径、
     * 每个子路径最多 1000 个锚点, 超限直接抛「非法参数」。
     * 生成前必须把每个子路径压到上限内, 否则整次生成会在中途中断。 */
    var MAX_SUBPATHS = 900, MAX_SUB_POINTS = 1000;

    function ptDist(a, b) { var dx = a[0] - b[0], dy = a[1] - b[1]; return Math.sqrt(dx * dx + dy * dy); }
    function rdpMark(pts, i0, i1, eps, keep) {
        var stack = [[i0, i1]];
        while (stack.length) {
            var seg = stack.pop(), a = seg[0], b = seg[1];
            if (b - a <= 1) continue;
            var ax = pts[a][0], ay = pts[a][1], dx = pts[b][0] - ax, dy = pts[b][1] - ay;
            var len = Math.sqrt(dx * dx + dy * dy), maxD = -1, maxI = -1;
            for (var i = a + 1; i < b; i++) {
                var d = (len < 1e-9) ? ptDist(pts[i], pts[a]) : Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
                if (d > maxD) { maxD = d; maxI = i; }
            }
            if (maxD > eps && maxI > a) { keep[maxI] = 1; stack.push([a, maxI]); stack.push([maxI, b]); }
        }
    }
    function rdpOpen(pts, eps) {
        var n = pts.length;
        if (n <= 2) return pts.slice(0);
        var keep = new Array(n); keep[0] = 1; keep[n - 1] = 1;
        rdpMark(pts, 0, n - 1, eps, keep);
        var out = [];
        for (var i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
        return out;
    }
    function rdpClosed(poly, eps) {
        var n = poly.length, i;
        if (n <= 3) return poly.slice(0);
        var far = 0, best = -1;
        for (i = 1; i < n; i++) { var d = ptDist(poly[i], poly[0]); if (d > best) { best = d; far = i; } }
        var far2 = 0; best = -1;
        for (i = 0; i < n; i++) { var d2 = ptDist(poly[i], poly[far]); if (d2 > best) { best = d2; far2 = i; } }
        var a = Math.min(far, far2), b = Math.max(far, far2);
        var r1 = rdpOpen(poly.slice(a, b + 1), eps);
        var r2 = rdpOpen(poly.slice(b).concat(poly.slice(0, a + 1)), eps);
        var out = r1.slice(0);
        for (i = 1; i < r2.length - 1; i++) out.push(r2[i]);
        if (out.length < 3) out = poly.slice(0, 3);
        return out;
    }
    // 把折线/闭合多边形压到 maxPts 点以内, 容差自适应(先 0.05px, 不够再放宽)
    function limitPoly(poly, maxPts) {
        if (poly.length <= maxPts) return poly;
        var eps = 0.05, out = poly, guard = 0;
        while (out.length > maxPts && guard < 24) { out = rdpClosed(poly, eps); eps *= 1.5; guard++; }
        if (out.length > maxPts) {
            var stride = Math.ceil(out.length / maxPts), tmp = [];
            for (var i = 0; i < out.length; i += stride) tmp.push(out[i]);
            out = tmp;
        }
        return out;
    }
    function normalizePolys(polys) {
        var out = [];
        for (var i = 0; i < polys.length; i++) {
            var p = polys[i];
            if (!p || p.length < 3) continue;
            if (p.length > MAX_SUB_POINTS) p = limitPoly(p, MAX_SUB_POINTS);
            if (p.length >= 3) out.push(p);
        }
        return out;
    }
    function polysBBox(polys) {
        var b = [1e18, 1e18, -1e18, -1e18], n = 0;
        for (var i = 0; i < polys.length; i++) {
            var p = polys[i];
            for (var j = 0; j < p.length; j++) {
                var x = p[j][0], y = p[j][1]; n++;
                if (x < b[0]) b[0] = x; if (x > b[2]) b[2] = x;
                if (y < b[1]) b[1] = y; if (y > b[3]) b[3] = y;
            }
        }
        return n ? b : null;
    }
    /* 形状层包围盒校验: 只要求"实际结果 ≈ 生成几何", 不拿画布尺寸当上限。
     * 同心/涡旋/扇形等按 maxDistFrom 生成的圆环本来就会超出画布(由区域蒙版裁切),
     * 旧版用 wpx*2 判越界会把这类正常形状误判成 pixel/point 换算错误(602x1819 画布实测)。 */
    function boundsNear(actual, expected, tolPx) {
        if (!actual || !expected) return false;
        var tol = Math.max(2, tolPx || 0);
        return Math.abs(actual[0] - expected[0]) <= tol &&
            Math.abs(actual[1] - expected[1]) <= tol &&
            Math.abs(actual[2] - expected[2]) <= tol &&
            Math.abs(actual[3] - expected[3]) <= tol;
    }
    // 只为区域索引和轮廓纹展开曲线。用于 Photoshop 裁切的原始手柄始终保留。
    function flattenSubPoly(sub) {
        var src = sub.entireSubPath, n = src.length, poly = [];
        for (var i = 0; i < n; i++) {
            var a = src[i], p = a.anchor;
            poly.push([p[0], p[1]]);
            if (sub.closed === false && i === n - 1) break;
            var next = src[(i + 1) % n], q = next.anchor;
            var u = a.rightDirection || p, v = next.leftDirection || q;
            if (u[0] === p[0] && u[1] === p[1] && v[0] === q[0] && v[1] === q[1]) continue;
            // 三次曲线的二阶导数上界控制弦误差，长弧多采点。
            var bend = Math.max(Math.abs(p[0]-2*u[0]+v[0]), Math.abs(p[1]-2*u[1]+v[1]),
                                Math.abs(q[0]-2*v[0]+u[0]), Math.abs(q[1]-2*v[1]+u[1]));
            var steps = clamp(Math.ceil(Math.sqrt(4 * bend)), 2, 128);
            for (var k = 1; k < steps; k++) {
                var t = k / steps, m = 1 - t;
                poly.push([m*m*m*p[0]+3*m*m*t*u[0]+3*m*t*t*v[0]+t*t*t*q[0],
                           m*m*m*p[1]+3*m*m*t*u[1]+3*m*t*t*v[1]+t*t*t*q[1]]);
            }
        }
        return poly;
    }
    function regionLoops(subs) {
        if (!subs._loops) {
            var loops = [];
            for (var i = 0; i < subs.length; i++) loops.push(flattenSubPoly(subs[i]));
            subs._loops = loops;
        }
        return subs._loops;
    }
    // DOM pathItems.add 有子路径/锚点限制。大型蒙版直接转移同尺寸文档的原生工作路径，
    // 避免按面积截断散岛、细长部位或孔洞，第一次相减和最终挂蒙版走相同逻辑。
    function needsNativePath(subs) {
        if (subs.length > MAX_SUBPATHS) return true;
        for (var i = 0; i < subs.length; i++)
            if (subs[i].entireSubPath.length > MAX_SUB_POINTS) return true;
        return false;
    }
    function workPathRef() {
        var ref = new ActionReference();
        ref.putProperty(c('Path'), s('workPath'));
        return ref;
    }
    function findWorkPath(doc) {
        for (var i = 0; i < doc.pathItems.length; i++)
            if (doc.pathItems[i].kind === PathKind.WORKPATH) return doc.pathItems[i];
        throw new Error('未找到工作路径');
    }
    function readRegionDOM(wp, doc) {
        var subs = subInfosFromPath(wp, doc);
        if (needsNativePath(subs)) subs._native = executeActionGet(workPathRef()).getObjectValue(s('pathContents'));
        return subs;
    }
    function addRegionPath(doc, name, subs) {
        if (!needsNativePath(subs)) return doc.pathItems.add(name, subsPxToPt(doc, subs));
        if (!subs._native) throw new Error('大型区域缺少原生路径，未截断蒙版');
        var desc = new ActionDescriptor();
        desc.putReference(c('null'), workPathRef());
        desc.putObject(c('T   '), c('Path'), subs._native);
        executeAction(c('setd'), desc, DialogModes.NO);
        var wp = findWorkPath(doc);
        if (wp.subPathItems.length !== subs.length) {
            wp.remove();
            throw new Error('原生区域路径数量不符，未使用不完整蒙版');
        }
        wp.name = name;
        plog('原生矢量路径完整转移 ' + subs.length + ' 条');
        return wp;
    }

    /* ---------------- DOM 辅助 ---------------- */
    // With no selection, Photoshop can return the existing blank destination
    // layer from duplicate(). Verify insertion before reading any pixels.
    function copySampleLayer(src, layer, dest) {
        if (src.id===dest.id) throw Error('取样文档与源文档相同');
        app.activeDocument=src;
        var count=dest.layers.length, direct=false;
        try {
            var selection=new ActionReference();
            selection.putProperty(s('property'),s('targetLayersIDs'));
            selection.putEnumerated(s('document'),s('ordinal'),s('targetEnum'));
            direct=executeActionGet(selection).getList(s('targetLayersIDs')).count!==1;
        } catch (unsupported) {} // Older hosts may omit targetLayersIDs.
        if (!direct) {
            try { layer.duplicate(dest,ElementPlacement.PLACEATBEGINNING); }
            catch (e) {
                if (e.number===8007 || dest.layers.length!==count) throw e;
            }
        }
        if (dest.layers.length===count) {
            // Both IDs are explicit. Do not select a layer in the original PSD.
            app.activeDocument=src;
            var args=new ActionDescriptor(),from=new ActionReference(),to=new ActionReference();
            from.putIdentifier(c('Lyr '),layer.id);
            to.putIdentifier(c('Dcmn'),dest.id);
            args.putReference(c('null'),from);
            args.putReference(c('T   '),to);
            args.putInteger(c('Vrsn'),5);
            executeAction(c('Dplc'),args,DialogModes.NO);
        }
        app.activeDocument=dest;
        if (dest.layers.length!==count+1) throw Error('未能单独复制取样图层，请在图层面板中点选该层后重试');
        return dest.layers[0];
    }
    function loadTransparency(doc, layer) {
        app.activeDocument = doc;
        var desc = new ActionDescriptor(), ref = new ActionReference();
        ref.putProperty(c('Chnl'), c('fsel'));
        desc.putReference(c('null'), ref);
        var ref1 = new ActionReference();
        ref1.putEnumerated(c('Chnl'), c('Chnl'), c('Trsp'));
        ref1.putIdentifier(c('Lyr '), layer.id);
        desc.putReference(c('T   '), ref1);
        executeAction(c('setd'), desc, DialogModes.NO);
    }
    /* 图层是否"向下剪贴"到下面一层(剪贴蒙版)。
     * PS 2020 实测: 图层描述符里是布尔键 'group'(不是 'grouped'), 剪贴层为 true、基底为 false。
     * 新版 Photoshop 的 DOM 也可能直接暴露 grouped; 两处都查, 避免漏判后把剪贴层单独复制成空层。 */
    function isClippedLayer(layer) {
        try { if (layer && layer.grouped === true) return true; } catch (eDom) {}
        try {
            var ref = new ActionReference(); ref.putIdentifier(s('layer'), layer.id);
            var d = executeActionGet(ref);
            if (d.hasKey(s('group'))) return d.getBoolean(s('group'));
            if (d.hasKey(s('grouped'))) return d.getBoolean(s('grouped'));
        } catch (e) {}
        return false;
    }
    /* 找剪贴基底: DOM 里 layers[0] 是最上层, 所以"下面一层"是索引增大的方向。
     * 从该层往下找第一个非剪贴层; 同一容器找完还没有, 就向父级继续找(跨组剪贴的少数情况)。 */
    function findClipBase(doc, layer) {
        var chain = [];
        function locate(container) {
            for (var i = 0; i < container.layers.length; i++) {
                var l = container.layers[i];
                if (l.id === layer.id) { chain.push({ c: container, i: i }); return true; }
                if (l.typename === 'LayerSet' && locate(l)) { chain.push({ c: container, i: i }); return true; }
            }
            return false;
        }
        if (!locate(doc)) return null;
        for (var k = 0; k < chain.length; k++) {
            var c0 = chain[k].c, idx = chain[k].i;
            for (var j = idx + 1; j < c0.layers.length; j++) {
                var b = c0.layers[j];
                if (!isClippedLayer(b)) return b;
            }
        }
        return null;
    }
    function subInfosFromPath(path, doc) {
        var out = [];
        for (var i = 0; i < path.subPathItems.length; i++) {
            var sp = path.subPathItems[i], pts = [];
            for (var j = 0; j < sp.pathPoints.length; j++) {
                var p = sp.pathPoints[j], pi = new PathPointInfo();
                pi.kind = p.kind;
                pi.anchor = [ptToPx(doc, p.anchor[0]), ptToPx(doc, p.anchor[1])];
                pi.leftDirection = [ptToPx(doc, p.leftDirection[0]), ptToPx(doc, p.leftDirection[1])];
                pi.rightDirection = [ptToPx(doc, p.rightDirection[0]), ptToPx(doc, p.rightDirection[1])];
                pts.push(pi);
            }
            var si = new SubPathInfo();
            si.closed = sp.closed; si.operation = sp.operation; si.entireSubPath = pts;
            out.push(si);
        }
        return out;
    }
    /* ---------------- 工作路径快速读取 (ActionManager) ----------------
     * DOM 逐点访问是 O(n^2): 实测同一工作路径 1108 点, DOM 读 74 秒, AM 读 4 毫秒。
     * 因此优先用 ActionManager 一次取回整条路径; 任何一步不符合预期就返回 null,
     * 由调用方回退到 DOM 读取(结果不变, 只是慢)。 */
    var pathReadInfo = '未测';   // 记录本次运行实际使用的读取方式
    function readUnitVal(doc, p, key) {
        var k = c(key);
        var t = p.getType(k);
        if (t === DescValueType.DOUBLETYPE) return p.getDouble(k);
        if (t !== DescValueType.UNITDOUBLE) return null;
        var v = p.getUnitDoubleValue(k), u = '';
        try { u = typeIDToStringID(p.getUnitDoubleType(k)); } catch (e) { u = ''; }
        if (u === 'pixelsUnit' || u === '') return v;
        var res = doc.resolution;
        if (u === 'pointsUnit') return v * res / 72;
        if (u === 'picasUnit') return v * res / 6;
        if (u === 'inchesUnit') return v * res;
        if (u === 'cmUnit') return v * res / 2.54;
        if (u === 'mmUnit') return v * res / 25.4;
        return null;
    }
    function readPointFast(doc, p) {
        var x = readUnitVal(doc, p, 'Hrzn'), y = readUnitVal(doc, p, 'Vrtc');
        if (x === null || y === null || !isFinite(x) || !isFinite(y)) return null;
        return [x, y];
    }
    function pointKindFrom(a, f, b) {
        var v1x = a[0] - f[0], v1y = a[1] - f[1], v2x = a[0] - b[0], v2y = a[1] - b[1];
        var l1 = Math.sqrt(v1x * v1x + v1y * v1y), l2 = Math.sqrt(v2x * v2x + v2y * v2y);
        if (l1 < 1e-6 || l2 < 1e-6) return PointKind.CORNERPOINT;
        return ((v1x * v2x + v1y * v2y) / (l1 * l2) < -0.999) ? PointKind.SMOOTHPOINT : PointKind.CORNERPOINT;
    }
    function shapeOpFrom(str) {
        var v = String(str).toLowerCase();
        if (v.indexOf('subtract') >= 0) return ShapeOperation.SHAPESUBTRACT;
        if (v.indexOf('intersect') >= 0) return ShapeOperation.SHAPEINTERSECT;
        if (v.indexOf('xor') >= 0 || v.indexOf('exclude') >= 0 || v.indexOf('difference') >= 0) return ShapeOperation.SHAPEXOR;
        return ShapeOperation.SHAPEADD;
    }
    function readWorkPathFast(doc) {
        try {
            var ref = new ActionReference();
            ref.putProperty(c('Path'), s('workPath'));
            var desc = executeActionGet(ref);
            if (!desc.hasKey(s('pathContents'))) return null;
            var pc = desc.getObjectValue(s('pathContents'));
            if (!pc.hasKey(s('pathComponents'))) return null;
            var comps = pc.getList(s('pathComponents')), out = [];
            for (var i = 0; i < comps.count; i++) {
                var comp = comps.getObjectValue(i);
                if (!comp.hasKey(s('subpathListKey'))) continue;
                var op = ShapeOperation.SHAPEADD;
                try { op = shapeOpFrom(typeIDToStringID(comp.getEnumerationValue(s('shapeOperation')))); } catch (e0) {}
                var spl = comp.getList(s('subpathListKey'));
                for (var j = 0; j < spl.count; j++) {
                    var sp = spl.getObjectValue(j), closed = true;
                    try { if (sp.hasKey(s('closedSubpath'))) closed = sp.getBoolean(s('closedSubpath')); } catch (e1) {}
                    var pl = sp.getList(s('points')), pts = [];
                    for (var k = 0; k < pl.count; k++) {
                        var po = pl.getObjectValue(k);
                        var a = readPointFast(doc, po.getObjectValue(s('anchor')));
                        var f = po.hasKey(s('forward')) ? readPointFast(doc, po.getObjectValue(s('forward'))) : a;
                        var b = po.hasKey(s('backward')) ? readPointFast(doc, po.getObjectValue(s('backward'))) : a;
                        if (!a || !f || !b) return null;
                        var pi = new PathPointInfo();
                        pi.kind = pointKindFrom(a, f, b);
                        pi.anchor = a;
                        pi.leftDirection = f;    // AM 的 forward 对应 DOM 的 leftDirection
                        pi.rightDirection = b;   // AM 的 backward 对应 DOM 的 rightDirection
                        pts.push(pi);
                    }
                    var si = new SubPathInfo();
                    si.closed = closed; si.operation = op; si.entireSubPath = pts;
                    out.push(si);
                }
            }
            if (needsNativePath(out)) out._native = pc;
            return out.length ? out : null;
        } catch (e) { plog('工作路径快速读取失败 ' + e.line + ' ' + e.message); return null; }
    }
    function subsBBox(subs) {
        var b = [1e18, 1e18, -1e18, -1e18], n = 0;
        var loops = regionLoops(subs);
        for (var i = 0; i < loops.length; i++) {
            var pts = loops[i];
            for (var j = 0; j < pts.length; j++) {
                var a = pts[j]; n++;
                if (a[0] < b[0]) b[0] = a[0]; if (a[0] > b[2]) b[2] = a[0];
                if (a[1] < b[1]) b[1] = a[1]; if (a[1] > b[3]) b[3] = a[1];
            }
        }
        return n ? b : null;
    }
    // 结构校验: 路径包围盒应落在选区边界附近(不要求逐边相等, 否则会误判回退 DOM)。
    // 单位换算错误(例如差 12.5 倍)会被这里挡住。
    function bboxSane(bb, bd) {
        if (!bb || !bd) return false;
        var x0 = toNum(bd[0]), y0 = toNum(bd[1]), x1 = toNum(bd[2]), y1 = toNum(bd[3]);
        if (!(x1 > x0) || !(y1 > y0)) return false;
        var maxd = Math.max(x1 - x0, y1 - y0);
        var m = 4 + 0.01 * maxd;
        return bb[0] >= x0 - m && bb[1] >= y0 - m && bb[2] <= x1 + m && bb[3] <= y1 + m;
    }
    function subsMatch(a, b, tol) {
        if (!a || !b || a.length !== b.length) return false;
        var count = 0;
        for (var i = 0; i < a.length; i++) {
            var pa = a[i].entireSubPath, pb = b[i].entireSubPath;
            if (pa.length !== pb.length) return false;
            if (a[i].closed !== b[i].closed) return false;
            if (String(a[i].operation) !== String(b[i].operation)) return false;
            for (var j = 0; j < pa.length; j++) {
                if (Math.abs(pa[j].anchor[0] - pb[j].anchor[0]) > tol) return false;
                if (Math.abs(pa[j].anchor[1] - pb[j].anchor[1]) > tol) return false;
                if (Math.abs(pa[j].leftDirection[0] - pb[j].leftDirection[0]) > tol) return false;
                if (Math.abs(pa[j].leftDirection[1] - pb[j].leftDirection[1]) > tol) return false;
                if (Math.abs(pa[j].rightDirection[0] - pb[j].rightDirection[0]) > tol) return false;
                if (Math.abs(pa[j].rightDirection[1] - pb[j].rightDirection[1]) > tol) return false;
                count++;
            }
        }
        return count > 0;
    }
    function rectSub(l, t, r, b) {
        var pts = [], cs = [[l, t], [r, t], [r, b], [l, b]];
        for (var i = 0; i < 4; i++) {
            var pi = new PathPointInfo();
            pi.kind = PointKind.CORNERPOINT; pi.anchor = cs[i];
            pi.leftDirection = cs[i]; pi.rightDirection = cs[i]; pts.push(pi);
        }
        var si = new SubPathInfo(); si.closed = true; si.operation = ShapeOperation.SHAPEADD; si.entireSubPath = pts;
        return si;
    }
    function applyVectorMaskOnce(doc, target, path, mode) {
        doc.activeLayer = target;
        path.select();
        var mask = new ActionDescriptor(), newPath = new ActionReference();
        newPath.putClass(c('Path')); mask.putReference(c('null'), newPath);
        var at = new ActionReference();
        at.putEnumerated(c('Path'), c('Path'), mode === 2 ? s('mask') : s('vectorMask'));
        mask.putReference(c('At  '), at);
        var using = new ActionReference();
        if (mode === 1 && path.name) using.putName(c('Path'), path.name);      // 按路径名引用
        else using.putEnumerated(c('Path'), c('Ordn'), c('Trgt'));              // 按当前目标路径引用
        mask.putReference(c('Usng'), using);
        executeAction(c('Mk  '), mask, DialogModes.NO);
    }
    /* 把路径挂成图层/组的矢量蒙版。
     * 不同 Photoshop 版本对「建立: 路径 → 矢量蒙版」的写法差异很大, 依次尝试几种写法,
     * 每种都回读 hasVectorMask 确认真的建出来了才采纳 —— 有的写法(如 At=mask)在 2020 上
     * 不报错但也什么都不建, 只看"没抛异常"会误判成功。全部失败才抛出;
     * 记住首次成功的写法, 后续层不再重复试错。
     * 实测(PS 2020 / 21.2, 目标为组): 写法0(At=vectorMask + Usng=Trgt) 可用且只建矢量蒙版;
     * 写法1(按路径名引用) 报「命令"建立:"当前不可用」; 写法2(At=mask) 无效果。 */
    var vectorMaskMode = -1;
    function applyVectorMask(doc, target, path) {
        var order = vectorMaskMode >= 0 ? [vectorMaskMode, 0, 1, 2] : [0, 1, 2];
        var lastErr = null;
        for (var i = 0; i < order.length; i++) {
            if (i > 0 && order[i] === order[0]) continue;
            try {
                applyVectorMaskOnce(doc, target, path, order[i]);
                if (hasVectorMask(target)) { vectorMaskMode = order[i]; return; }
                lastErr = new Error('写法 ' + order[i] + ' 没有建立矢量蒙版');
            } catch (e) { lastErr = e; }
        }
        throw new Error(lastErr && lastErr.message ? lastErr.message : String(lastErr));
    }
    function hasVectorMask(layer) {
        try {
            var ref = new ActionReference(); ref.putIdentifier(s('layer'), layer.id);
            var desc = executeActionGet(ref);
            return desc.hasKey(s('hasVectorMask')) && desc.getBoolean(s('hasVectorMask'));
        } catch (e) { return false; }
    }
    /* 形状分批: 每批 ≤900 条子路径且 ≤10000 节点。
     * 单条路径的点数越多, Photoshop 建立形状层的耗时会超线性增长
     * (实测 9600 点 ≈0.32ms/点, 30392 点 ≈0.7ms/点), 所以宁多分几批也不要堆成一条大路径,
     * 避免某一批把 Photoshop 卡住几十秒到几分钟。 */
    function planShapeBatches(polys) {
        var batches = [], start = 0, points = 0, total = 0;
        var maxPaths = MAX_SUBPATHS, maxPoints = 10000;
        for (var i = 0; i < polys.length; i++) {
            var n = polys[i].length;
            if (n > MAX_SUB_POINTS) throw new Error('单条路径节点数 ' + n + ' 超过 Photoshop 单子路径上限 ' + MAX_SUB_POINTS + '；未截断纹样');
            if (i > start && (i - start >= maxPaths || points + n > maxPoints)) {
                batches.push({ start: start, end: i, points: points });
                start = i; points = 0;
            }
            points += n; total += n;
            if (total > 250000 || i >= 60000)
                throw new Error('单区域纹样超过安全预算（60000 条 / 250000 节点），实际 ' + (i + 1) + ' 条 / ' + total + ' 节点；请放大「容差px」、加大线宽净隙或拆成多个区域分次生成；未截断纹样');
        }
        if (start < polys.length) batches.push({ start: start, end: polys.length, points: points });
        return { batches: batches, points: total };
    }

    function createSolidShape(doc, polys, name) {
        app.activeDocument = doc;
        var subs = [];
        for (var k = 0; k < polys.length; k++) {
            var pts = [];
            for (var j = 0; j < polys[k].length; j++) {
                var pi = new PathPointInfo();
                pi.kind = PointKind.CORNERPOINT;
                pi.anchor = [polys[k][j][0], polys[k][j][1]];
                pi.leftDirection = pi.anchor; pi.rightDirection = pi.anchor; pts.push(pi);
            }
            var si = new SubPathInfo(); si.closed = true; si.operation = ShapeOperation.SHAPEADD; si.entireSubPath = pts;
            subs.push(si);
        }
        var layer = null, path = null;
        try {
            path = doc.pathItems.add('ZG_temp_shape_' + String(new Date().getTime()), subsPxToPt(doc, subs));
            path.select();
            var d = new ActionDescriptor(), ref = new ActionReference();
            ref.putClass(s('contentLayer')); d.putReference(c('null'), ref);
            var use = new ActionDescriptor(), fill = new ActionDescriptor(), rgb = new ActionDescriptor();
            rgb.putDouble(c('Rd  '), 0); rgb.putDouble(c('Grn '), 0); rgb.putDouble(c('Bl  '), 0);
            fill.putObject(c('Clr '), c('RGBC'), rgb); use.putObject(c('Type'), s('solidColorLayer'), fill);
            d.putObject(c('Usng'), s('contentLayer'), use);
            executeAction(c('Mk  '), d, DialogModes.NO);
            layer = doc.activeLayer;
            layer.name = name;
            path.remove();
            path = null;
            if (layer.kind !== LayerKind.SOLIDFILL || !hasVectorMask(layer)) throw new Error('未建立黑色填充矢量蒙版');
            return { layer: layer, via: 'shape' };
        } catch (e) {
            try { if (path) path.remove(); } catch (e2) {}
            try { if (layer) layer.remove(); } catch (e3) {}
            throw new Error(name + ': 形状层建立失败，已停止生成: ' + (e && e.message ? e.message : String(e)));
        }
        return { layer: layer, via: 'shape' };
    }
    /* 校验母版: 输出组现在可以按源层级嵌套, 因此递归检查;
     * 「本层纹样」子组与叶子组必须带区域矢量蒙版, 纯容器组(只有子组)允许无蒙版。 */
    /* 把组 sub 放进容器组 target(用于「本层纹样」子组与父子级嵌套)。
     * Photoshop 各版本对「把组移进组」的支持不一致(2020 实测 ElementPlacement.INSIDE 会报非法参数),
     * 因此依次尝试三种写法, 每种都校验「target 的子组数确实 +1」, 成功返回所用方式编号, 失败返回 0。 */
    var nestMethodUsed = 0;
    function nestGroup(doc, sub, target) {
        var beforeChildren = target.layerSets.length, beforeTop = doc.layerSets.length;
        function ok() { return target.layerSets.length === beforeChildren + 1 && doc.layerSets.length === beforeTop - 1; }
        nestMethodUsed = 0;
        // 方式1: 直接移进目标组
        try {
            sub.move(target, ElementPlacement.INSIDE);
            if (ok()) { nestMethodUsed = 1; return 1; }
        } catch (e1) {}
        // 方式2: 借目标组内一个临时普通图层定位, 把组插到它前面
        var dummy = null;
        try {
            dummy = doc.artLayers.add();
            dummy.name = 'ZG_temp_nest';
            dummy.move(target, ElementPlacement.INSIDE);
            sub.move(dummy, ElementPlacement.PLACEBEFORE);
            try { dummy.remove(); } catch (e2) {}
            if (ok()) { nestMethodUsed = 2; return 2; }
        } catch (e3) { try { if (dummy) dummy.remove(); } catch (e4) {} }
        // 方式3: ActionManager 的 move 命令
        try {
            var d = new ActionDescriptor(), r1 = new ActionReference();
            r1.putIdentifier(s('layer'), sub.id); d.putReference(c('null'), r1);
            var r2 = new ActionReference(); r2.putIdentifier(s('layer'), target.id);
            d.putReference(s('to'), r2);
            d.putEnumerated(s('insertion'), s('insertion'), s('inside'));
            executeAction(s('move'), d, DialogModes.NO);
            if (ok()) { nestMethodUsed = 3; return 3; }
        } catch (e5) {}
        return 0;
    }
    function validateMasterDoc(doc, expectedGroups, requireRegionMask, wpx, hpx) {
        var shapeCount = 0, patternHosts = 0;
        /* 同心/涡旋等圆形纹样会超出画布, 由区域蒙版裁切; 这里只防真正的单位换算错误,
         * 允许画布四周各超出 2 倍对角线(4.17 倍的 px/pt 误差仍会被挡住)。 */
        var margin = 2 * Math.sqrt(wpx * wpx + hpx * hpx);
        function walk(container, topLevel) {
            for (var gi = 0; gi < container.layerSets.length; gi++) {
                var group = container.layerSets[gi];
                if (String(group.name).indexOf('ZG_OUT__') !== 0) throw new Error(group.name + ': 出现非 ZG_OUT 输出组');
                if (group.artLayers.length) {
                    patternHosts++;
                    if (requireRegionMask && !hasVectorMask(group)) throw new Error(group.name + ': 缺少区域矢量蒙版');
                    for (var gi2 = 0; gi2 < group.artLayers.length; gi2++) {
                        var layer = group.artLayers[gi2];
                        if (layer.kind !== LayerKind.SOLIDFILL || !hasVectorMask(layer))
                            throw new Error(group.name + '/' + layer.name + ': 检测到像素层或无矢量蒙版图层');
                        var bd = layer.bounds;
                        var l = ptToPx(doc, bd[0]), t = ptToPx(doc, bd[1]), r = ptToPx(doc, bd[2]), b = ptToPx(doc, bd[3]);
                        if (!isFinite(l) || !isFinite(t) || !isFinite(r) || !isFinite(b) ||
                            l < -margin || t < -margin || r > wpx + margin || b > hpx + margin)
                            throw new Error(group.name + '/' + layer.name + ': 形状边界异常 ' + l + ',' + t + '..' + r + ',' + b);
                        shapeCount++;
                    }
                } else if (!group.layerSets.length) {
                    throw new Error(group.name + ': 空输出组');
                }
                walk(group, false);
            }
        }
        walk(doc, true);
        if (patternHosts !== expectedGroups)
            throw new Error('母版纹样组数不符: 期望 ' + expectedGroups + '，实际 ' + patternHosts);
        if (!shapeCount) throw new Error('母版没有可用形状层');
        return shapeCount;
    }
    function resolveLayer(container, parts, idx) {
        if (idx >= parts.length) return null;
        var name = parts[idx], found = null, j;
        for (j = 0; j < container.layers.length; j++) if (container.layers[j].name === name) { found = container.layers[j]; break; }
        if (!found) for (j = 0; j < container.layerSets.length; j++) if (container.layerSets[j].name === name) { found = container.layerSets[j]; break; }
        if (!found) return null;
        if (idx === parts.length - 1) return found;
        if (found.typename !== 'LayerSet') return null;
        return resolveLayer(found, parts, idx + 1);
    }
    function collectLayers(container, prefix, out, parentHidden, parentInk) {
        var i;
        function bnd(l) { try { return l.bounds; } catch (e) { return null; } }
        for (i = 0; i < container.layers.length; i++) {
            var l = container.layers[i];
            var visible = !parentHidden && l.visible && l.opacity !== 0;
            if (l.typename === 'LayerSet') {
                /* 后序(子层优先): 先列出组内子层, 再列出组本身。
                 * 这样「避免重叠」按列表顺序累加时, 细节纹样(子层)优先, 组容器只补空隙。 */
                var p = prefix + l.name;
                collectLayers(l, p + '/', out, !visible, parentInk || inkName(l.name));
                out.push({ layer: l, id: l.id, path: p, name: l.name, type: 'LayerSet', kind: 'LayerSet', visible: visible, inkParent: !!parentInk, bounds: bnd(l) });
                continue;
            }
            var kind = '';
            try { kind = String(l.kind); } catch (e2) {}
            out.push({ layer: l, id: l.id, path: prefix + l.name, name: l.name, type: l.typename, kind: kind, visible: visible, inkParent: !!parentInk, bounds: bnd(l) });
        }
    }
    /* 按图层 ID 在整棵图层树里找层: 名字含 '/' 的层(如中文版自动命名的"色相/饱和度/明度 3")
     * 与同名层都能正确定位 —— 路径字符串只用于显示和人工核对。 */
    function findLayerById(container, id) {
        for (var i = 0; i < container.layers.length; i++) {
            var l = container.layers[i];
            if (l.id === id) return l;
            if (l.typename === 'LayerSet') { var r = findLayerById(l, id); if (r) return r; }
        }
        return null;
    }

    /* ---------------- "不折光"标记 (模糊识别) ----------------
     * 图层或编组命名里带这些字样即表示该层(及其全部子项)不做折光:
     * 照常生成, 但生成的输出组会被隐藏, 便于与源文件的层级/可见性对应。
     * 允许简写与不同称呼, 中英文均可。
     * 注意: 这里不能用长中文交替正则! ExtendScript(PS 2020 实测)对长中文交替的
     * 正则 (旧版 20 项 | 交替共 117 字符) 会漏匹配: 'hot stamp/Silver（不做折光）'
     * 判 false, 而同一串用短正则 /不做折光/ 判 true。漏判的后果是「不做折光」组被
     * 当成普通层: 输出组没隐藏, 还占用了区域占用通道, 后面 BG 这类背景层的蒙版
     * 被整片挖掉(2026-09-16 008 次日志里 Silver/Queen 就是这么被算进去的)。
     * 中文标记改用 indexOf 逐项查找, 英文标记保留短正则。 */
    var NO_REFRACTION_MARKS = ['不加折光', '不需要折光', '不需要加折光纹', '不折光', '不做折光', '不要折光', '不用折光', '无需折光', '无须折光', '不需折光', '免折光', '不压纹', '不加纹', '无纹', '不做', '不用', '不要', '跳过'];
    var NO_REFRACTION_ASCII_RE = /\bskip\b|no[\s_-]?refraction|\[skip\]/i;
    function isNoRefraction(name) {
        var v = String(name == null ? '' : name);
        for (var i = 0; i < NO_REFRACTION_MARKS.length; i++) if (v.indexOf(NO_REFRACTION_MARKS[i]) >= 0) return true;
        return NO_REFRACTION_ASCII_RE.test(v);
    }

    /* ---------------- 启发式建议 (本地规则 + 候选集 + 相邻差分) ----------------
     * 每条名字规则给一个"候选集"(按适合度排序), 最终选哪一个由上下文决定:
     *   ctx.used      = { pattern: 已用次数 }   → 同类候选里优先少用过的(全库轮换)
     *   ctx.avoid     = { pattern: true }       → 相邻区域已用的, 优先排除
     *   ctx.avoidFam  = { family: true }        → 相邻区域已用的家族, 次优先排除
     * 这样既保留"名字→语义"的准确度, 又能让每种纹样都有机会被用上, 并且
     * 相邻区块不撞同一种纹样或同一家族。 */
    var PATTERN_FAMILY = {
        parallel: 'linear', facet: 'prism', dash_field: 'linear', carbon_fiber: 'linear',
        zigzag: 'angular', chevron: 'angular', herringbone: 'angular', meander: 'angular', checker: 'angular',
        diamond_lattice: 'lattice', diamond_tri: 'lattice', triangle_lattice: 'lattice', hex_lattice: 'lattice', scale: 'lattice',
        flow: 'flow', bilateral_flow: 'flow', short_curve: 'flow',
        wave: 'wave', ripple: 'wave',
        fan: 'radial', concentric: 'radial', moire_radial: 'radial', petal_rosette: 'radial', vortex: 'radial',
        contour: 'terrain', topographic: 'terrain',
        dot_field: 'dots'
    };
    /* 名字规则表 (先命中先算). 每项: [正则, {skip/hide} 或 {cands:[...], why}] */
    var SUGGEST_RULES = [
        [/脸|face|皮肤|skin|五官|眼睛|眼|口|鼻|唇/i, { skip: true, why: '面部/五官 → 留白' }],
        [/文字|标题|title|logo|签名|水印|text|字/i, { skip: true, why: '文字/签名 → 通常不加纹' }],
        [/宝石|钻石|钻|水晶|晶石|玉|翡翠|玛瑙|珍珠|猫眼|gem|jewel|ruby|sapphire|emerald|opal|pearl|crystal/i, { cands: ['facet', 'fan', 'moire_radial', 'triangle_lattice', 'concentric'], why: '宝石/水晶' }],
        [/头发|发丝|发束|毛发|hair/i, { cands: ['flow', 'chevron', 'bilateral_flow', 'short_curve'], why: '头发' }],
        [/云|cloud|烟|smoke|雾|气/i, { cands: ['contour', 'topographic', 'wave', 'vortex', 'short_curve'], why: '云/烟/雾' }],
        [/水|波|浪|海|河|湖|water|wave/i, { cands: ['wave', 'ripple', 'flow', 'topographic', 'dash_field'], why: '水/波' }],
        [/印花|图案|花样|提花|print|pattern/i, { cands: ['diamond_lattice', 'checker', 'petal_rosette', 'meander', 'scale'], why: '印花/图案' }],
        [/飘带|丝带|衣|布|裙|袖|袍|cloth|fabric|ribbon|带/i, { cands: ['flow', 'bilateral_flow', 'wave', 'herringbone'], why: '织物/飘带' }],
        [/羽|翅|翼|feather|wing/i, { cands: ['feather', 'chevron', 'bilateral_flow', 'scale'], why: '羽翼' }],
        [/花|花瓣|flower|petal|玫瑰|rose/i, { cands: ['petal_rosette', 'contour', 'flow', 'short_curve'], why: '花卉' }],
        [/光环|光晕|光芒|光线|放射|太阳|日轮|ray|sun|halo|星芒|radial/i, { cands: ['fan', 'moire_radial', 'concentric', 'petal_rosette'], why: '光环/太阳' }],
        [/圆|币|coin|表盘|镜|盘|环|ring/i, { cands: ['concentric', 'petal_rosette', 'ripple', 'moire_radial'], why: '圆/盘/环' }],
        [/边框|框|border|边饰|花边|frame|饰带|菱格|三角/i, { cands: ['diamond_tri', 'meander', 'diamond_lattice', 'dash_field', 'herringbone'], why: '边框/边饰' }],
        [/回纹|迷宫|meander|希腊/i, { cands: ['meander', 'herringbone', 'diamond_tri'], why: '回纹' }],
        [/鳞|鱼鳞|龙鳞|scale|甲/i, { cands: ['scale', 'hex_lattice', 'dot_field'], why: '鳞片' }],
        [/涡|旋|漩涡|spiral|vortex|星云|galaxy/i, { cands: ['vortex', 'moire_radial', 'ripple', 'petal_rosette'], why: '漩涡/星云' }],
        [/科技|机械|电路|机甲|装甲|蜂巢|honey|tech/i, { cands: ['hex_lattice', 'carbon_fiber', 'checker', 'triangle_lattice', 'dash_field'], why: '科技/机械' }],
        [/金属|金饰|银|铜|铁|钢|珠宝|首饰|戒指|项链|盔甲|metal|gold|silver|iron/i, { cands: ['facet', 'parallel', 'dash_field', 'concentric', 'fan'], why: '金属' }],
        [/石|建筑|墙|砖|building|城堡|岩石/i, { cands: ['facet', 'checker', 'parallel', 'triangle_lattice', 'topographic'], why: '建筑/岩石' }],
        [/火|焰|燃烧|flame|fire/i, { cands: ['flow', 'chevron', 'zigzag', 'vortex', 'wave'], why: '火焰' }],
        [/闪电|雷|山形|zigzag/i, { cands: ['zigzag', 'chevron', 'facet'], why: '闪电/山形' }],
        [/冰|雪|霜|ice|snow|frost/i, { cands: ['facet', 'triangle_lattice', 'diamond_lattice', 'hex_lattice'], why: '冰/雪' }],
        [/木|竹|年轮|木纹|wood|bamboo/i, { cands: ['flow', 'topographic', 'wave', 'parallel'], why: '木/竹' }],
        [/皮革|毛皮|绒|leather|fur/i, { cands: ['scale', 'short_curve', 'dot_field', 'carbon_fiber'], why: '皮革/毛皮' }],
        [/纸|羊皮|书页|paper|parchment/i, { cands: ['topographic', 'short_curve', 'carbon_fiber', 'dash_field'], why: '纸/羊皮纸' }],
        [/陶瓷|瓷|漆|釉|ceramic|porcelain|lacquer/i, { cands: ['concentric', 'petal_rosette', 'meander', 'diamond_tri'], why: '陶瓷/漆器' }],
        [/蕾丝|纱|刺绣|lace|embroidery|tulle/i, { cands: ['meander', 'petal_rosette', 'diamond_lattice', 'short_curve'], why: '蕾丝/刺绣' }],
        [/绳|结|辫|braid|rope|knot/i, { cands: ['flow', 'bilateral_flow', 'wave', 'concentric'], why: '绳结/编织' }],
        [/魔法|法阵|符文|能量|magic|rune|energy/i, { cands: ['concentric', 'petal_rosette', 'ripple', 'vortex'], why: '魔法/能量' }],
        [/地图|地形|山脉|山谷|沙漠|沙丘|map|terrain|dune|mountain/i, { cands: ['topographic', 'contour', 'facet', 'zigzag', 'dot_field'], why: '地图/地形' }],
        [/沙|尘|颗粒|sand|dust/i, { cands: ['dot_field', 'carbon_fiber', 'dash_field', 'wave'], why: '沙/颗粒' }],
        [/玻璃|镜面|反光|glass|mirror/i, { cands: ['facet', 'diamond_lattice', 'fan', 'triangle_lattice'], why: '玻璃/反光' }],
        [/装饰|花纹|元素|ornament|deco/i, { cands: ['short_curve', 'dot_field', 'petal_rosette', 'diamond_tri', 'dash_field'], why: '装饰元素' }],
        [/阴影|暗部|shadow/i, { cands: ['short_curve', 'dash_field', 'parallel'], why: '阴影/暗部' }],
        [/夜空|星空|星尘|starfield|starry|星/i, { cands: ['dot_field', 'moire_radial', 'vortex', 'dash_field'], why: '星空' }],
        [/极光|aurora|光效|glow/i, { cands: ['moire_radial', 'vortex', 'wave', 'fan'], why: '极光/光效' }],
        [/天空|sky/i, { cands: ['wave', 'facet', 'topographic', 'dash_field'], why: '天空' }],
        [/纺织|编织|格|棋盘|checker|weave|格子/i, { cands: ['herringbone', 'checker', 'diamond_lattice', 'carbon_fiber', 'meander'], why: '纺织/格子' }],
        [/背景|底|background|bg|大面积/i, { cands: ['facet', 'parallel', 'wave', 'topographic', 'moire_radial', 'dash_field'], why: '背景/大面积' }]
    ];
    function pickCandidate(cands, ctx) {
        var avoid = ctx && ctx.avoid, avoidFam = ctx && ctx.avoidFam, used = ctx && ctx.used;
        var pool = [], i;
        for (i = 0; i < cands.length; i++) if (!(avoid && avoid[cands[i]])) pool.push(cands[i]);
        if (!pool.length) for (i = 0; i < cands.length; i++) pool.push(cands[i]);
        var pool2 = [];
        for (i = 0; i < pool.length; i++) if (!(avoidFam && avoidFam[PATTERN_FAMILY[pool[i]]])) pool2.push(pool[i]);
        if (pool2.length) pool = pool2;
        var best = pool[0], bestUse = used ? (used[best] || 0) : 0;
        for (i = 1; i < pool.length; i++) {
            var u = used ? (used[pool[i]] || 0) : 0;
            if (u < bestUse) { best = pool[i]; bestUse = u; }
        }
        return best;
    }
    function suggest(info, canvasW, canvasH, ctx) {
        var name = String(info.name || '');
        var bd = info.bounds;
        var r = { pattern: 'facet', direction_deg: 0, skip: false, hide: false, reason: '', candidates: null };
        if (info.type === 'LayerSet' && /[（(]内容拆分[）)]$/.test(name)) { r.skip = true; r.reason = '内容拆分容器 → 仅对子层生成纹样'; return r; }
        if (isNoRefraction(name)) { r.hide = true; r.reason = '名称含不折光标记 → 照常生成但输出组隐藏'; return r; }
        /* 调整层(色阶/曲线/颜色查找/色相饱和度等)没有自己的像素, 取样必为空, 默认跳过。 */
        var adjKinds = ['LEVELS', 'CURVES', 'COLORLOOKUP', 'HUESATURATION', 'BRIGHTNESSCONTRAST', 'VIBRANCE', 'EXPOSURE', 'COLORBALANCE', 'BLACKANDWHITE', 'PHOTOFILTER', 'CHANNELMIXER', 'INVERSION', 'POSTERIZE', 'THRESHOLD', 'SELECTIVECOLOR', 'GRADIENTMAP'];
        var kindStr = String(info.kind || '').toUpperCase();
        for (var ak = 0; ak < adjKinds.length; ak++) {
            if (kindStr.indexOf(adjKinds[ak]) >= 0) { r.skip = true; r.reason = '调整层 → 无需生成纹样'; return r; }
        }
        var cands = null, why = '', matched = false;
        for (var i = 0; i < SUGGEST_RULES.length; i++) {
            if (SUGGEST_RULES[i][0].test(name)) {
                var rule = SUGGEST_RULES[i][1];
                if (rule.skip) { r.skip = true; r.reason = rule.why; return r; }
                cands = rule.cands; why = rule.why; matched = true; break;
            }
        }
        var w = 0, h = 0;
        if (bd && bd.length === 4) { w = toNum(bd[2]) - toNum(bd[0]); h = toNum(bd[3]) - toNum(bd[1]); }
        var aspect = (w > 0 && h > 0) ? Math.max(w, h) / Math.min(w, h) : 1;
        var areaFrac = (w > 0 && h > 0) ? (w * h) / (canvasW * canvasH) : 0;
        if (!matched && /NORMAL/i.test(String(info.kind || '')) && areaFrac > 0.95) {
            r.skip = true; r.reason = '疑似整图合成/底图层 → 默认跳过'; return r;
        }
        if (!cands) {
            if (aspect > 3) { cands = ['flow', 'chevron', 'bilateral_flow', 'wave', 'parallel']; why = '细长(长宽比 ' + aspect.toFixed(1) + ')'; }
            else if (areaFrac < 0.03) { cands = ['short_curve', 'dash_field', 'dot_field', 'scale', 'concentric', 'petal_rosette', 'ripple', 'diamond_tri']; why = '小区域'; }
            else if (areaFrac > 0.6) { cands = ['facet', 'wave', 'topographic', 'moire_radial', 'parallel', 'dash_field', 'contour', 'checker']; why = '大面积(占画布 ' + Math.round(areaFrac * 100) + '%)'; }
            else { cands = ['facet', 'parallel', 'diamond_lattice', 'herringbone', 'checker', 'wave', 'zigzag', 'dash_field', 'carbon_fiber', 'meander']; why = '规则区域'; }
        }
        /* 画面证据(可选): 名字没命中时用内容特征选候选; 命中时只补充方向与理由。 */
        var an = info.analysis;
        if (an && an.ok) {
            var ev = '画面走向 ' + Math.round(an.dirDeg) + '°(一致度 ' + an.coherence.toFixed(2) + ', 弯折 ' + an.curvature.toFixed(2) + ', 径向 ' + an.radial.toFixed(2) + ', 细节 ' + an.busy.toFixed(2) + ')';
            if (!matched) {
                if (an.radial > 0.35) { cands = ['fan', 'moire_radial', 'petal_rosette', 'concentric', 'ripple']; why = ev + ' 放射状'; }
                else if (an.radial < -0.35) { cands = ['concentric', 'ripple', 'scale', 'petal_rosette', 'wave']; why = ev + ' 同心状'; }
                else if (an.coherence > 0.5 && an.curvature < 0.22) { cands = ['facet', 'parallel', 'dash_field', 'carbon_fiber', 'checker', 'meander']; why = ev + ' 直纹走势'; }
                else if (an.coherence > 0.35) { cands = ['flow', 'chevron', 'bilateral_flow', 'wave', 'zigzag']; why = ev + ' 随形走势'; }
                else if (an.busy > 0.18) { cands = ['dot_field', 'short_curve', 'dash_field', 'scale', 'carbon_fiber']; why = ev + ' 细碎纹理'; }
                else { cands = ['facet', 'wave', 'contour', 'short_curve', 'dot_field']; why = ev + ' 平缓面'; }
            } else {
                why = why + '（' + ev + '）';
            }
        }
        r.candidates = cands;
        r.why = why;
        r.pattern = pickCandidate(cands, ctx);
        r.reason = why + ' → 候选 ' + cands.length + ' 种';
        if (w > 0 && h > 0) r.direction_deg = (an && an.ok) ? Math.round(an.dirDeg) : ((w >= h) ? 0 : 90);
        return r;
    }
    /* 相邻判定: 包围盒重叠或间隙小于 margin(px)。用于"四色式"相邻差分。 */
    function bboxAdjacent(a, b, margin) {
        if (!a || !b || a.length !== 4 || b.length !== 4) return false;
        var ax0 = toNum(a[0]), ay0 = toNum(a[1]), ax1 = toNum(a[2]), ay1 = toNum(a[3]);
        var bx0 = toNum(b[0]), by0 = toNum(b[1]), bx1 = toNum(b[2]), by1 = toNum(b[3]);
        return (ax0 - margin <= bx1) && (bx0 - margin <= ax1) && (ay0 - margin <= by1) && (by0 - margin <= ay1);
    }
    /* 整份图层表一次性建议: 按面积从大到小贪心, 相邻区块尽量不同纹样/不同家族。
     * 返回与 infos 等长的数组; 每项同 suggest 的返回结构。 */
    function suggestAll(infos, canvasW, canvasH) {
        var n = infos.length, i, j;
        var base = [];
        for (i = 0; i < n; i++) base.push(suggest(infos[i], canvasW, canvasH, null));
        var margin = Math.max(8, Math.min(canvasW, canvasH) * 0.02);
        var adj = [];
        for (i = 0; i < n; i++) adj.push([]);
        for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) {
            if (bboxAdjacent(infos[i].bounds, infos[j].bounds, margin)) { adj[i].push(j); adj[j].push(i); }
        }
        var order = [];
        for (i = 0; i < n; i++) {
            var bd = infos[i].bounds, a = 0;
            if (bd && bd.length === 4) a = Math.max(0, toNum(bd[2]) - toNum(bd[0])) * Math.max(0, toNum(bd[3]) - toNum(bd[1]));
            order.push({ i: i, a: a });
        }
        /* 小区域先选(与生成的"子层优先"一致): 细节元素先占住自己的纹样,
         * 容器/背景这类大块最后补空 —— 避免大容器先把候选锁死, 子层被迫重复。 */
        order.sort(function (x, y) { return x.a - y.a; });
        var used = {}, assigned = [];
        for (i = 0; i < n; i++) assigned.push(null);
        for (var oi = 0; oi < order.length; oi++) {
            var idx = order[oi].i, r = base[idx];
            if (r.skip || r.hide) { assigned[idx] = r; continue; }
            var avoid = {}, avoidFam = {};
            for (j = 0; j < adj[idx].length; j++) {
                var nr = assigned[adj[idx][j]];
                /* 跳过层与"不折光"层不参与视觉避让: 前者无内容, 后者输出隐藏 */
                if (nr && !nr.skip && !nr.hide && nr.pattern) {
                    avoid[nr.pattern] = true;
                    if (PATTERN_FAMILY[nr.pattern]) avoidFam[PATTERN_FAMILY[nr.pattern]] = true;
                }
            }
            var cands = r.candidates || [r.pattern];
            var pick = pickCandidate(cands, { used: used, avoid: avoid, avoidFam: avoidFam });
            r.pattern = pick;
            if (avoid[pick]) r.direction_deg = (r.direction_deg + 45) % 180;   // 实在避不开时换个方向, 至少不同向
            r.reason = (r.why || '') + '；选中 ' + pick + (avoid[pick] ? '（相邻已用同纹样，已换向 45°）' : '');
            used[pick] = (used[pick] || 0) + 1;
            assigned[idx] = r;
        }
        return assigned;
    }
    /* 单层建议(带当前分配上下文): 给 GUI "建议当前层" 用。
     * patterns = 当前每层已选纹样键(与 infos 等长, 可为 null)。 */
    function suggestFor(infos, canvasW, canvasH, k, patterns) {
        var margin = Math.max(8, Math.min(canvasW, canvasH) * 0.02);
        var used = {}, avoid = {}, avoidFam = {};
        for (var i = 0; i < infos.length; i++) {
            if (i === k) continue;
            var p = patterns && patterns[i];
            if (!p) continue;
            used[p] = (used[p] || 0) + 1;
            if (bboxAdjacent(infos[i].bounds, infos[k].bounds, margin)) {
                avoid[p] = true;
                if (PATTERN_FAMILY[p]) avoidFam[PATTERN_FAMILY[p]] = true;
            }
        }
        var r = suggest(infos[k], canvasW, canvasH, { used: used, avoid: avoid, avoidFam: avoidFam });
        if (!r.skip && !r.hide) {
            if (avoid[r.pattern]) r.direction_deg = (r.direction_deg + 45) % 180;
            r.reason = (r.why || '') + '；选中 ' + r.pattern + (avoid[r.pattern] ? '（相邻已用同纹样，已换向 45°）' : '');
        }
        return r;
    }
    var lastReadMode = '', lastSampleMs = null;

    /* ---------------- 画面内容分析 (给建议器提供"画面证据") ----------------
     * 流程: 图层复制进一个专用分析文档 → 白底压平 → 缩到 ~96px 长边 → 存 24 位 BMP →
     * 在 ExtendScript 里直接解析 BMP 字节(未压缩, 格式简单) → 算结构张量等特征。
     * 全程不碰源文档; 分析文档建一次复用, 每层用完缩回原尺寸。
     * 特征: 主走向(线方向)/方向一致度/弯折度/径向性/细节密度/内容占比 + 8x8 粗角度场。 */
    function readBMP(f) {
        try { f.encoding = 'BINARY'; } catch (eEnc) {}   // 二进制必须显式 BINARY, 默认编码会读出空串
        if (!f.open('r')) return null;
        var s = f.read();
        f.close();
        if (!s || s.length < 54) return null;
        function u8(i) { return s.charCodeAt(i) & 0xff; }
        function u16(i) { return u8(i) | (u8(i + 1) << 8); }
        function u32(i) { return (u8(i) | (u8(i + 1) << 8) | (u8(i + 2) << 16)) + u8(i + 3) * 16777216; }
        if (u8(0) !== 66 || u8(1) !== 77) return null;
        var off = u32(10), w = u32(18), h = u32(22), bpp = u16(28);
        var topDown = (h < 0);
        if (topDown) h = -h;
        if (bpp !== 24 && bpp !== 32) return null;
        if (w <= 0 || h <= 0 || off + w * h * (bpp / 8) > s.length + 4) return null;
        var bpr = (((w * bpp / 8) + 3) >> 2) << 2;
        var lum = new Array(w * h), alpha = (bpp === 32) ? new Array(w * h) : null;
        var rgb = new Array(w * h);   // 打包 r<<16|g<<8|b, 内容拆分用
        for (var y = 0; y < h; y++) {
            var row = off + (topDown ? y : (h - 1 - y)) * bpr;
            for (var x = 0; x < w; x++) {
                var p = row + x * (bpp / 8), i = y * w + x;
                var rr = u8(p + 2), gg = u8(p + 1), bb = u8(p);
                lum[i] = (rr * 299 + gg * 587 + bb * 114) / 1000;
                rgb[i] = (rr << 16) | (gg << 8) | bb;
                if (alpha) alpha[i] = u8(p + 3);
            }
        }
        return { w: w, h: h, lum: lum, alpha: alpha, rgb: rgb };
    }
    function computeFeatures(img) {
        var w = img.w, h = img.h, lum = img.lum, alpha = img.alpha, n = w * h;
        var i, x, y;
        /* 信号 = 内容按透明度合成到中灰(浅色/深色内容都能出现梯度), 再按内容范围拉伸对比度
         * (稀疏细纹理降采样后只剩几个灰阶, 不拉伸就全是"空")。 */
        var sig = new Array(n), lo = 255, hi = 0, cov = 0;
        for (i = 0; i < n; i++) {
            var av = alpha ? alpha[i] : 255;
            var s = (lum[i] * av + 128 * (255 - av)) / 255;
            sig[i] = s;
            if (!alpha || av > 12) { if (s < lo) lo = s; if (s > hi) hi = s; if (av > 12) cov++; }
        }
        var rng = hi - lo;
        if (rng < 6) { lo = 0; rng = 255; }   // 近似平色: 不做拉伸(避免放大噪点)
        for (i = 0; i < n; i++) {
            var v = (sig[i] - lo) * 255 / rng;
            sig[i] = v < 0 ? 0 : (v > 255 ? 255 : v);
        }
        /* 梯度 + 每像元"双角向量"(cos2θ, sin2θ), 纯算术无三角函数:
         * θ 为线方向; 由梯度 (dx,dy) 得 cos2θ = (dy²−dx²)/m², sin2θ = −2dxdy/m²。
         * 全局走向、分块弯折、8x8 角度场都由这些向量加权求和得到。 */
        var NC = 8;
        var gm = new Array(n), c2 = new Array(n), s2 = new Array(n);
        var cellC = new Array(NC * NC), cellS = new Array(NC * NC), cellW = new Array(NC * NC);
        for (i = 0; i < n; i++) { gm[i] = 0; c2[i] = 0; s2[i] = 0; }
        for (i = 0; i < NC * NC; i++) { cellC[i] = 0; cellS[i] = 0; cellW[i] = 0; }
        var E = 0, edgeN = 0, C2 = 0, S2 = 0;
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
            i = y * w + x;
            var tl = sig[i - w - 1], t = sig[i - w], tr = sig[i - w + 1];
            var l = sig[i - 1], r = sig[i + 1];
            var bl = sig[i + w - 1], b = sig[i + w], br = sig[i + w + 1];
            var dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
            var dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
            var m2 = dx * dx + dy * dy, mag = Math.sqrt(m2);
            gm[i] = mag;
            if (mag > 60) edgeN++;
            E += mag;
            if (m2 > 1e-6) {
                var c2a = (dy * dy - dx * dx) / m2, s2a = -2 * dx * dy / m2;
                c2[i] = c2a; s2[i] = s2a;
                C2 += mag * c2a; S2 += mag * s2a;
                var ci = Math.min(NC - 1, Math.floor(y * NC / h)) * NC + Math.min(NC - 1, Math.floor(x * NC / w));
                cellC[ci] += mag * c2a; cellS[ci] += mag * s2a; cellW[ci] += mag;
            }
        }
        var coherence = (E > 1e-9) ? (Math.sqrt(C2 * C2 + S2 * S2) / E) : 0;
        var dirDeg = ((0.5 * Math.atan2(S2, C2) * 180 / Math.PI) % 180 + 180) % 180;
        /* 径向性: 线方向与"从质心向外"的双角余弦加权平均; >0 放射, <0 同心。
         * cos2(θ−φ) = c2θ·cos2φ + s2θ·sin2φ, 其中 cos2φ/sin2φ 由相对质心的向量直接算出。 */
        var cxw = 0, cyw = 0, W2 = 0;
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
            i = y * w + x;
            if (gm[i] > 30) { cxw += x * gm[i]; cyw += y * gm[i]; W2 += gm[i]; }
        }
        var cxm = cxw / (W2 || 1), cym = cyw / (W2 || 1);
        var radSum = 0, radW = 0;
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
            i = y * w + x;
            if (gm[i] <= 30) continue;
            var px = x - cxm, py = y - cym, r2 = px * px + py * py;
            if (r2 < 1) continue;
            radSum += gm[i] * (c2[i] * ((px * px - py * py) / r2) + s2[i] * (2 * px * py / r2));
            radW += gm[i];
        }
        var radial = radSum / (radW || 1);
        /* 弯折度: 8x8 分块主方向在相邻块间的平均转角(弧度) */
        var curvSum = 0, curvN = 0;
        for (var cy2 = 0; cy2 < NC; cy2++) for (var cx2 = 0; cx2 < NC; cx2++) {
            var ciA = cy2 * NC + cx2;
            if (cellW[ciA] < 1) continue;
            var nbs = [[cx2 + 1, cy2], [cx2, cy2 + 1]];
            for (var nb = 0; nb < 2; nb++) {
                if (nbs[nb][0] >= NC || nbs[nb][1] >= NC) continue;
                var ciB = nbs[nb][1] * NC + nbs[nb][0];
                if (cellW[ciB] < 1) continue;
                var tA = 0.5 * Math.atan2(cellS[ciA], cellC[ciA]), tB = 0.5 * Math.atan2(cellS[ciB], cellC[ciB]);
                var dth = Math.abs(tA - tB);
                while (dth > Math.PI / 2) dth = Math.abs(dth - Math.PI);
                curvSum += dth; curvN++;
            }
        }
        /* 8x8 粗角度场(供随形流线用): 只覆盖有内容(梯度)的范围 */
        var bx0 = w, by0 = h, bx1 = 0, by1 = 0;
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
            if (gm[y * w + x] > 30) {
                if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
                if (y < by0) by0 = y; if (y > by1) by1 = y;
            }
        }
        var field = null;
        if (bx1 > bx0 && by1 > by0) {
            var NF = 8;
            field = { nx: NF, ny: NF, x0: bx0, y0: by0, x1: bx1 + 1, y1: by1 + 1, cos2: [], sin2: [], w: [] };
            for (var fi = 0; fi < NF * NF; fi++) { field.cos2.push(0); field.sin2.push(0); field.w.push(0); }
            var fw = bx1 - bx0 + 1, fh = by1 - by0 + 1;
            for (y = by0; y <= by1; y++) for (x = bx0; x <= bx1; x++) {
                i = y * w + x;
                if (gm[i] <= 30) continue;
                var fidx = Math.min(NF - 1, Math.floor((y - by0) * NF / fh)) * NF + Math.min(NF - 1, Math.floor((x - bx0) * NF / fw));
                field.cos2[fidx] += gm[i] * c2[i];
                field.sin2[fidx] += gm[i] * s2[i];
                field.w[fidx] += gm[i];
            }
        }
        return {
            ok: true,
            dirDeg: dirDeg,
            coherence: coherence,
            curvature: curvN ? (curvSum / curvN) : 0,
            radial: radial,
            busy: n ? (edgeN / n) : 0,
            fill: n ? (cov / n) : 0,
            w: w, h: h,
            field: field
        };
    }
    function analyzeLayer(srcDoc, layer, reuse) {
        var prevDoc = app.activeDocument, oldUnits = app.preferences.rulerUnits;
        var out = { ok: false };
        var tAll = new Date().getTime(), tLast = tAll, msAcc = {};
        function tick(k) { var now = new Date().getTime(); msAcc[k] = now - tLast; tLast = now; }
        try {
            app.preferences.rulerUnits = Units.PIXELS;
            var W = srcDoc.width.as('px'), H = srcDoc.height.as('px');
            var doc = (reuse && reuse.doc) ? reuse.doc : null;
            if (!doc) {
                doc = app.documents.add(srcDoc.width, srcDoc.height, srcDoc.resolution, 'ZG_analyze_sample', NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
                if (reuse) reuse.doc = doc;
            } else {
                app.activeDocument = doc;
                if (Math.round(doc.width.as('px')) !== Math.round(W) || Math.round(doc.height.as('px')) !== Math.round(H))
                    doc.resizeImage(W, H, doc.resolution, ResampleMethod.BILINEAR);
            }
            tick('prep');
            app.activeDocument = doc;
            var base = resetTempDoc(doc);
            if (!base) throw new Error('分析文档复位失败');
            /* 中灰底: 深色/浅色/半透明内容合成后都会偏离中灰, 配合对比度拉伸都能出梯度;
             * 白底会把浅色内容(高光层)和稀疏细纹洗掉, 黑底则丢掉深色内容。 */
            var gray = new SolidColor(); gray.rgb.hexValue = '808080';
            doc.selection.selectAll(); doc.selection.fill(gray); doc.selection.deselect();
            tick('resetFill');
            app.activeDocument = srcDoc;
            var dup = copySampleLayer(srcDoc, layer, doc);
            tick('dup');
            app.activeDocument = doc;
            dup.visible = true;
            try { doc.mergeVisibleLayers(); } catch (eM) {}
            tick('merge');
            var longSide = Math.max(W, H), sc = 128 / longSide;
            var aw = Math.max(8, Math.round(W * sc)), ah = Math.max(8, Math.round(H * sc));
            doc.resizeImage(aw, ah, doc.resolution, ResampleMethod.BILINEAR);
            tick('resizeDown');
            var bmp = new File(Folder.temp.fsName + '/ZG_analyze_' + String(new Date().getTime()) + '.bmp');
            var opts = new BMPSaveOptions();
            opts.alphaChannels = false;   // PS 的 32 位 BMP alpha 字节恒为 0, 透明度改用中灰底表达
            try { opts.depth = BMPDepthType.TWENTYFOUR; } catch (eD) {}
            opts.rleCompression = false;
            opts.flipRowOrder = false;
            doc.saveAs(bmp, opts, true);
            tick('save');
            var img = readBMP(bmp);
            tick('read');
            try { bmp.remove(); } catch (eR) {}
            doc.resizeImage(W, H, doc.resolution, ResampleMethod.BILINEAR);
            tick('resizeUp');
            if (img) {
                var f = computeFeatures(img);
                tick('compute');
                f.scale = W / aw;                      // 分析图 → 画布像素
                if (f.field) {
                    f.field.x0 *= f.scale; f.field.y0 *= f.scale;
                    f.field.x1 *= f.scale; f.field.y1 *= f.scale;
                }
                out = f;
            }
            tick('total');
            out.ms = msAcc;
        } catch (e) {
            out.ok = false; out.err = (e && e.message) ? e.message : String(e);
        } finally {
            try { app.activeDocument = prevDoc; } catch (eF) {}
            app.preferences.rulerUnits = oldUnits;
        }
        return out;
    }

    // Auto-flow analyzes visible artwork only. Never run the layer-splitting
    // command here: that command changes the structure of the source PSD.
    function inkName(name) {
        var s = String(name || '');
        // ExtendScript can misclassify short Chinese names in alternations.
        function contains(words) {
            for (var i=0;i<words.length;i++) if (s.indexOf(words[i])>=0) return true;
            return false;
        }
        if (contains(['无线稿','無線稿','非线稿','非線稿','没线稿','含线稿','含線稿']) ||
            /no[\s_-]*line/i.test(s)) return false;
        if (contains(['线稿','線稿'])) return !contains(['上色','合并','合併','色块','色塊','填色']);
        return contains(['线画','線画','勾线','勾線','描线','描線','轮廓线','墨线','线条','線條']) ||
            /(^|[\s_.\/()-])(line[\s_-]*art|lines?|ink(?:ing|s)?|outlines?)(?=$|[\d\s_.\/()-])/i.test(s) ||
            /^(线|線|描边|勾边|墨稿)([ _-]*\d+)?$/.test(s);
    }
    function sampleIsInk(img) {
        // Conservative fallback for unnamed black/grey strokes. Thick fills,
        // small dots, white shapes and coloured shading must remain artwork.
        var n = img.w*img.h, opaque = 0, grey = 0, dark = 0, thin = 0, i, x, y;
        var marks = [], x0 = img.w, y0 = img.h, x1 = 0, y1 = 0;
        for (i=0;i<n;i++) {
            if (img.alpha && img.alpha[i]<24) continue;
            opaque++;
            var c=img.rgb[i], r=c>>16, g=(c>>8)&255, b=c&255;
            if (Math.max(r,g,b)-Math.min(r,g,b)>22) continue;
            grey++;
            if (r+g+b>510) continue;
            marks[i]=1; dark++;
            x=i%img.w; y=Math.floor(i/img.w);
            x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
        }
        if (dark<8 || grey<opaque*.97 || dark>n*.34 || Math.max(x1-x0,y1-y0)<12) return false;
        for (i=0;i<n;i++) if (marks[i]) {
            x=i%img.w;
            if (x<1 || x>=img.w-1 || !marks[i-1] || !marks[i+1] || !marks[i-img.w] || !marks[i+img.w]) thin++;
        }
        return thin>dark*.72;
    }
    function singleArtwork(infos, read) {
        var index=-1, sample=null, lines=[], i;
        for (i=0;i<infos.length;i++) {
            var a=infos[i], b=a.bounds, kind=String(a.kind||'').toUpperCase();
            if (!a.visible || a.type==='LayerSet' || isNoRefraction(a.path) ||
                (b && (toNum(b[2])<=toNum(b[0]) || toNum(b[3])<=toNum(b[1])))) continue;
            if (a.inkParent || inkName(a.name)) { lines.push(i); continue; }
            if (kind && !/(^|\.)(NORMAL|SMARTOBJECT|SOLIDFILL|GRADIENTFILL|PATTERNFILL|VIDEO|LAYER3D)$/.test(kind)) continue;
            if (/文字|标题|签名|水印/i.test(a.name) || /(^|[\s_-])(logo|title|text)(?=$|[\s_\d-])/i.test(a.name)) continue;
            var img=read(i);
            if (!img || !img.ok) return {index:-1, error:img && img.err, lines:lines};
            if (sampleIsInk(img)) { lines.push(i); continue; }
            if (index>=0) return {index:-1, lines:lines};
            index=i; sample=img;
        }
        return {index:index, sample:sample, lines:lines};
    }
    function detectSingleArtwork(src, infos) {
        var reuse={}, old=app.displayDialogs, previous=app.activeDocument;
        try {
            app.displayDialogs=DialogModes.NO;
            var samples={};
            var found=singleArtwork(infos,function (i) {
                var img=sampleFlowRGB(src,infos[i].layer,reuse);
                if (img.ok) samples[infos[i].id]=img;
                return img;
            });
            found.samples=samples;
            return found;
        } catch (e) {
            return {index:-1, error:String(e), lines:[]};
        } finally {
            if (reuse.doc) try { reuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (ignore) {}
            try { app.activeDocument=previous; } catch (ignoreDoc) {}
            app.displayDialogs=old;
        }
    }


    /* ================= 手动拆层 (0.3) =================
     * 把大图层按画面内容拆成若干命名子层: 白底渲染到小图 → 颜色聚类 → 同色连通域 →
     * 区域特征(颜色/位置/细线/纹理) → 规则归类 → 掩码放大回全分辨率 → 在原图层下建子层。
     * 纯启发式(不是 AI 语义分割), 结果需要人工复核; 调用方应先另存源文件副本。 */
    function sampleFlowRGB(src,layer,reuse) {
        // Write an explicit transparency channel. Without it Photoshop writes
        // zero in the fourth byte. Older hosts can use the two-pass sampler.
        var result=renderLayerSmallRGB(src,layer,reuse,144,true);
        if (result.ok) return result;
        if (reuse && reuse.doc) {
            try { reuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (ignore) {}
            reuse.doc=null;
        }
        return renderLayerSmallRGB(src,layer,reuse,144);
    }
    function renderLayerSmallRGB(srcDoc, layer, reuse, longSide, packedAlpha) {
        var prevDoc = app.activeDocument, oldUnits = app.preferences.rulerUnits;
        var out = { ok: false }, bmp = null, ownDoc = !reuse, doc = null;
        try {
            app.preferences.rulerUnits = Units.PIXELS;
            var W = srcDoc.width.as('px'), H = srcDoc.height.as('px');
            doc = (reuse && reuse.doc) ? reuse.doc : null;
            var freshDoc = !doc;
            if (!doc) {
                doc = app.documents.add(srcDoc.width, srcDoc.height, srcDoc.resolution, 'ZG_split_sample', NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
                if (reuse) reuse.doc = doc;
            } else {
                app.activeDocument = doc;
                if (Math.round(doc.width.as('px')) !== Math.round(W) || Math.round(doc.height.as('px')) !== Math.round(H))
                    doc.resizeImage(W, H, doc.resolution, ResampleMethod.BILINEAR);
            }
            app.activeDocument = doc;
            var base = packedAlpha && freshDoc ? doc.layers[0] : resetTempDoc(doc);
            if (!base) throw new Error('拆分分析文档复位失败');
            /* 不加白底: 透明底渲染能保留 Screen/Lighten 等混合模式的真实观感
             * (白底会把这类内容洗成白色); 存 24 位 BMP 时透明区自然压成白。 */
            app.activeDocument = srcDoc;
            var dup = copySampleLayer(srcDoc, layer, doc);
            app.activeDocument = doc;
            dup.visible = true;
            if (packedAlpha) try { dup.grouped = false; } catch (ignoreGroup) {}
            /* "合并可见图层"在可见层不足 2 个/活动层异常时不可用(会弹错误框), 先数可见层再合并 */
            var visN = 0;
            for (var vi = 0; vi < doc.layers.length; vi++) if (doc.layers[vi].visible) visN++;
            if (visN >= 2) { try { doc.mergeVisibleLayers(); } catch (eM) {} }
            var longSide0 = Math.max(W, H);
            // Stay below ExtendScript's large-array performance cliff. Do not stretch tiny images.
            var sc = Math.min(1, Math.max(32, Math.min(288, longSide || 256)) / longSide0);
            var aw = Math.max(1, Math.round(W * sc)), ah = Math.max(1, Math.round(H * sc));
            doc.resizeImage(aw, ah, doc.resolution, ResampleMethod.BILINEAR);
            bmp = new File(Folder.temp.fsName + '/ZG_split_' + String(new Date().getTime()) + '.bmp');
            var opts = new BMPSaveOptions();
            opts.alphaChannels = false;
            try { opts.depth = BMPDepthType.TWENTYFOUR; } catch (eD) {}
            opts.rleCompression = false; opts.flipRowOrder = false;
            var img;
            if (packedAlpha) {
                loadTransparency(doc, doc.activeLayer);
                var ch = doc.channels.add();
                doc.selection.store(ch);
                doc.selection.deselect();
                opts.alphaChannels = true;
                opts.depth = BMPDepthType.THIRTYTWO;
                doc.saveAs(bmp, opts, true);
                img = readBMP(bmp);
                ch.remove();
                if (!img || !img.alpha) throw new Error('未读到透明度通道');
                var hasAlpha=false;
                for (var ai0=0;ai0<img.alpha.length;ai0++) if (img.alpha[ai0]>0) { hasAlpha=true; break; }
                if (!hasAlpha) throw new Error('透明度通道为空');
            } else {
                doc.saveAs(bmp, opts, true);
                img = readBMP(bmp);
                if (!img) throw new Error('无法读取拆分分析图');
                loadTransparency(doc, doc.activeLayer);
                try { var alphaBounds = doc.selection.bounds; } catch (eNoPixels) { throw new Error('图层没有可见内容'); }
                var coverage = doc.artLayers.add();
                var white = new SolidColor(); white.rgb.hexValue = 'FFFFFF';
                doc.selection.fill(white);
                doc.selection.deselect();
                for (var av = 0; av < doc.layers.length; av++) doc.layers[av].visible = (doc.layers[av].id === coverage.id);
                var blackLayer = doc.artLayers.add();
                blackLayer.move(coverage, ElementPlacement.PLACEAFTER);
                var black = new SolidColor(); black.rgb.hexValue = '000000';
                doc.selection.selectAll(); doc.selection.fill(black); doc.selection.deselect();
                doc.activeLayer = coverage;
                doc.mergeVisibleLayers();
                doc.saveAs(bmp, opts, true);
                var alphaImg = readBMP(bmp);
                if (!alphaImg || alphaImg.w !== img.w || alphaImg.h !== img.h) throw new Error('透明度取样失败');
                img.alpha = alphaImg.lum;
            }
            // BMP colour was composited against white; undo the matte for edge classification.
            for (var ai = 0; ai < img.rgb.length; ai++) {
                var a = img.alpha[ai] / 255, col = img.rgb[ai];
                if (a > 0 && a < 1) {
                    var rr = Math.max(0, Math.min(255, Math.round((((col >> 16) & 255) - 255 * (1 - a)) / a)));
                    var gg = Math.max(0, Math.min(255, Math.round((((col >> 8) & 255) - 255 * (1 - a)) / a)));
                    var bb = Math.max(0, Math.min(255, Math.round(((col & 255) - 255 * (1 - a)) / a)));
                    img.rgb[ai] = (rr << 16) | (gg << 8) | bb;
                }
            }
            try { bmp.remove(); } catch (eR) {}
            if (!packedAlpha) doc.resizeImage(W, H, doc.resolution, ResampleMethod.BILINEAR);
            if (img) {
                img.scale = W / aw;
                img.srcW = W; img.srcH = H;
                out = img; out.ok = true;
            }
        } catch (e) {
            out.ok = false; out.err = (e && e.message) ? e.message : String(e);
        } finally {
            if (bmp) { try { bmp.remove(); } catch (eTmp) {} }
            if (ownDoc && doc) { try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eClose) {} }
            try { app.activeDocument = prevDoc; } catch (eF) {}
            app.preferences.rulerUnits = oldUnits;
        }
        return out;
    }
    // Form a colour structure tensor on a small canvas-aligned grid. Keep
    // RGB gradients separate: an isoluminant hue boundary has a tangent too.
    function colorFlowField(img, threshold, alphaPct) {
        var w=img.w, h=img.h, W=img.srcW || w, H=img.srcH || h;
        var step=Math.max(1,Math.max(w,h)/40);
        var nx=Math.max(1,Math.round(w/step)), ny=Math.max(1,Math.round(h/step)), n=nx*ny;
        var R=[], G=[], B=[], A=[], x,y,i,j,k;
        var alphaMin=Math.round(2.55*num(alphaPct,25));
        for (j=0;j<n;j++) R[j]=G[j]=B[j]=A[j]=0;
        for (y=0;y<h;y++) for (x=0;x<w;x++) {
            i=y*w+x;
            var a=img.alpha?img.alpha[i]:255;
            if (a<alphaMin) continue;
            j=Math.floor((y+.5)*ny/h)*nx+Math.floor((x+.5)*nx/w);
            var rgb=img.rgb[i];
            R[j]+=(rgb>>16)*a; G[j]+=((rgb>>8)&255)*a; B[j]+=(rgb&255)*a; A[j]+=a;
        }
        var count=0, mr=0, mg=0, mb=0;
        for (j=0;j<n;j++) if (A[j]) {
            R[j]/=A[j]; G[j]/=A[j]; B[j]/=A[j];
            mr+=R[j]; mg+=G[j]; mb+=B[j]; count++;
        }
        if (!count) return null;
        mr/=count; mg/=count; mb/=count;
        var F={nx:nx,ny:ny,x0:0,y0:0,x1:W,y1:H,cos2:[],sin2:[],tone:[],edges:0,threshold:threshold};
        function diff(i,j) {
            var r=R[i]-R[j],g=G[i]-G[j],b=B[i]-B[j];
            return Math.sqrt((r*r+g*g+b*b)/3);
        }
        // A local baseline captures hard edges. A wider baseline lets a
        // gradual ramp guide the curves without amplifying isolated noise.
        for (y=0;y<ny;y++) for (x=0;x<nx;x++) {
            i=y*nx+x;
            var u=0,v=0,total=0,tone=0;
            if (A[i]) {
                var dr=R[i]-mr, dg=G[i]-mg, db=B[i]-mb;
                var delta=Math.sqrt((dr*dr+dg*dg+db*db)/3);
                tone=clamp((.75*dr+.35*dg-.6*db)/92,-1,1)*smooth(delta/threshold);
                for (k=1;k<=3;k+=2) {
                    var l=i-Math.min(x,k), r=i+Math.min(nx-1-x,k);
                    var t=i-Math.min(y,k)*nx, b=i+Math.min(ny-1-y,k)*nx;
                    if (!A[l]) l=i; if (!A[r]) r=i;
                    if (!A[t]) t=i; if (!A[b]) b=i;
                    var dx=R[r]-R[l], ex=G[r]-G[l], fx=B[r]-B[l];
                    var dy=R[b]-R[t], ey=G[b]-G[t], fy=B[b]-B[t];
                    var xx=dx*dx+ex*ex+fx*fx, yy=dy*dy+ey*ey+fy*fy, xy=dx*dy+ex*ey+fx*fy;
                    var mag=Math.sqrt((xx+yy)/3);
                    if (mag<=threshold) continue;
                    var gain=(k===1?1:.55)*smooth((mag-threshold)/Math.max(12,threshold));
                    u+=gain*(yy-xx)/(xx+yy); v-=gain*2*xy/(xx+yy); total+=gain;
                }
                if (total>.02) F.edges++;
            }
            F.cos2[i]=u/Math.max(1,total); F.sin2[i]=v/Math.max(1,total); F.tone[i]=tone;
        }
        if (!F.edges) return null;
        // Propagate tangents into flat interiors preferentially through
        // similar colours. A transparent hole never contributes a gradient.
        for (var pass=0;pass<3;pass++) {
            var C=[], S=[], T=[];
            for (y=0;y<ny;y++) for (x=0;x<nx;x++) {
                i=y*nx+x;
                var weight=2;
                u=2*F.cos2[i]; v=2*F.sin2[i]; tone=2*F.tone[i];
                if (A[i]) for (k=0;k<4;k++) {
                    if ((k===0 && !x)||(k===1 && x===nx-1)||(k===2 && !y)||(k===3 && y===ny-1)) continue;
                    // Explicit branches keep both axes in ExtendScript, which
                    // associates nested conditional expressions differently.
                    if (k===0) j=i-1;
                    else if (k===1) j=i+1;
                    else if (k===2) j=i-nx;
                    else j=i+nx;
                    if (!A[j]) continue;
                    var ratio=diff(i,j)/threshold, q=.12+.88/(1+ratio*ratio);
                    u+=q*F.cos2[j]; v+=q*F.sin2[j]; tone+=q*F.tone[j]; weight+=q;
                }
                C[i]=u/weight; S[i]=v/weight; T[i]=tone/weight;
            }
            F.cos2=C; F.sin2=S; F.tone=T;
        }
        return F;
    }


    /* 小图上跑 k-means(样本子集), 返回扁平中心 {cr,cg,cb,k}(避免 centers[c][0] 的慢访问) */
    function kmeansSmall(rgb, n, k, iters, seed, alpha) {
        var visible = 0, i;
        for (i = 0; i < n; i++) if (!alpha || alpha[i] > 0) visible++;
        if (!visible) return null;
        var step = Math.max(1, Math.ceil(visible / 3000)), ordinal = 0;
        var sr = [], sg = [], sb = [];
        for (i = 0; i < n; i++) {
            if (alpha && alpha[i] <= 0) continue;
            if ((ordinal++ % step) !== 0) continue;
            sr.push((rgb[i] >> 16) & 255); sg.push((rgb[i] >> 8) & 255); sb.push(rgb[i] & 255);
        }
        var ns = sr.length, cr = [sr[0]], cg = [sg[0]], cb = [sb[0]], nearest = [];
        for (i = 0; i < ns; i++) nearest[i] = 1e18;
        var limit = Math.max(1, Math.min(24, Math.round(k || 10))), c2, dr, dg, db, d2;
        while (cr.length < limit) {
            var last = cr.length - 1, far = 0, farD = -1;
            for (i = 0; i < ns; i++) {
                dr = sr[i] - cr[last]; dg = sg[i] - cg[last]; db = sb[i] - cb[last];
                d2 = dr * dr + dg * dg + db * db;
                if (d2 < nearest[i]) nearest[i] = d2;
                if (nearest[i] > farD) { farD = nearest[i]; far = i; }
            }
            if (farD < 9) break;
            cr.push(sr[far]); cg.push(sg[far]); cb.push(sb[far]);
        }
        k = cr.length;
        for (var it = 0; it < (iters || 8); it++) {
            var ar = [], ag = [], ab = [], ac = [], movement = 0;
            for (i = 0; i < k; i++) { ar.push(0); ag.push(0); ab.push(0); ac.push(0); }
            for (i = 0; i < ns; i++) {
                var best = 0, bd = 1e18;
                for (c2 = 0; c2 < k; c2++) {
                    dr = sr[i] - cr[c2]; dg = sg[i] - cg[c2]; db = sb[i] - cb[c2];
                    d2 = dr * dr + dg * dg + db * db;
                    if (d2 < bd) { bd = d2; best = c2; }
                }
                ar[best] += sr[i]; ag[best] += sg[i]; ab[best] += sb[i]; ac[best]++;
            }
            for (c2 = 0; c2 < k; c2++) if (ac[c2]) {
                var nr = ar[c2] / ac[c2], ng = ag[c2] / ac[c2], nb = ab[c2] / ac[c2];
                movement += Math.abs(nr-cr[c2]) + Math.abs(ng-cg[c2]) + Math.abs(nb-cb[c2]);
                cr[c2] = nr; cg[c2] = ng; cb[c2] = nb;
            }
            if (movement < 0.5) break;
        }
        for (i = 0; i < k; i++) { cr[i] = Math.round(cr[i]); cg[i] = Math.round(cg[i]); cb[i] = Math.round(cb[i]); }
        return { cr: cr, cg: cg, cb: cb, k: k };
    }
    /* 逐像素归类 + 同色连通域; 按透明度识别内容像素，白色本身也是内容。量化色缓存避免重复算距离。 */
    function buildParts(img, centers, minArea) {
        var w = img.w, h = img.h, rgb = img.rgb, n = w * h;
        var cr = centers.cr, cg = centers.cg, cb = centers.cb, k = centers.k;
        var labels = new Array(n);
        /* 量化色(5bit/通道, 32768 项)缓存: 值存 label+1 以便用 undefined 判定未命中。
         * 关键: ExtendScript 中数组元素超过 ~10 万后读写会灾难性变慢(实测 262k 读一次要 1ms),
         * 所以这里绝不能用 6bit(262144 项), 5bit 的 32768 项是安全上限。 */
        var cache = new Array(32768);
        for (var i = 0; i < n; i++) {
            var p = rgb[i], r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
            if (img.alpha && img.alpha[i] <= 0) { labels[i] = -1; continue; }
            var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
            var lab = cache[key];
            if (lab === undefined) {
                var best = 0, bd = 1e18;
                for (var c2 = 0; c2 < k; c2++) {
                    var dr = r - cr[c2], dg = g - cg[c2], db = b - cb[c2];
                    var d2 = dr * dr + dg * dg + db * db;
                    if (d2 < bd) { bd = d2; best = c2; }
                }
                lab = cache[key] = best + 1;
            }
            labels[i] = lab - 1;
        }
        /* 同色连通域: 并查集(只查左/上邻居, 4 邻接)。避免显式栈 push/pop 在 ExtendScript 的性能坑 */
        var parent = new Array(n);
        for (i = 0; i < n; i++) parent[i] = i;
        for (i = 0; i < n; i++) {
            var li = labels[i];
            if (li < 0) continue;
            var xi = i % w;
            if (xi > 0 && labels[i - 1] === li) {
                var a1 = i; while (parent[a1] !== a1) { parent[a1] = parent[parent[a1]]; a1 = parent[a1]; }
                var b1 = i - 1; while (parent[b1] !== b1) { parent[b1] = parent[parent[b1]]; b1 = parent[b1]; }
                if (a1 !== b1) parent[a1] = b1;
            }
            if (i >= w && labels[i - w] === li) {
                var a2 = i; while (parent[a2] !== a2) { parent[a2] = parent[parent[a2]]; a2 = parent[a2]; }
                var b2 = i - w; while (parent[b2] !== b2) { parent[b2] = parent[parent[b2]]; b2 = parent[b2]; }
                if (a2 !== b2) parent[a2] = b2;
            }
        }
        /* 以根为索引统计面积/质心/bbox(平行数组, 根的最大值 < n)。
         * 颜色直接用所属聚类的中心色(同区域同标签), 省掉每像素 3 次颜色求和 */
        var rArea = new Array(n), rSx = new Array(n), rSy = new Array(n);
        var rX0 = new Array(n), rY0 = new Array(n), rX1 = new Array(n), rY1 = new Array(n);
        for (i = 0; i < n; i++) { rArea[i] = 0; rSx[i] = 0; rSy[i] = 0; }
        var comp = new Array(n);
        for (i = 0; i < n; i++) {
            var li2 = labels[i];
            if (li2 < 0) { comp[i] = -1; continue; }
            var rt = i; while (parent[rt] !== rt) { parent[rt] = parent[parent[rt]]; rt = parent[rt]; }
            comp[i] = rt;
            var xi2 = i % w, yi2 = (i - xi2) / w;
            if (!rArea[rt]) { rX0[rt] = xi2; rX1[rt] = xi2; rY0[rt] = yi2; rY1[rt] = yi2; }
            else {
                if (xi2 < rX0[rt]) rX0[rt] = xi2; if (xi2 > rX1[rt]) rX1[rt] = xi2;
                if (yi2 < rY0[rt]) rY0[rt] = yi2; if (yi2 > rY1[rt]) rY1[rt] = yi2;
            }
            rArea[rt]++; rSx[rt] += xi2; rSy[rt] += yi2;
        }
        var regions = [], minA = (minArea || 8);
        for (i = 0; i < n; i++) {
            if (!rArea[i] || rArea[i] < minA) continue;
            var lb = labels[i];
            regions.push({ id: i, label: lb, area: rArea[i], x0: rX0[i], y0: rY0[i], x1: rX1[i], y1: rY1[i], r: cr[lb], g: cg[lb], b: cb[lb] });
        }
        return { labels: labels, comp: comp, regions: regions, maxId: n - 1 };
    }
    function rgb2hsv(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        var mx = Math.max(r, Math.max(g, b)), mn = Math.min(r, Math.min(g, b));
        var d = mx - mn, hh = 0;
        if (d > 1e-6) {
            if (mx === r) hh = ((g - b) / d) % 6;
            else if (mx === g) hh = (b - r) / d + 2;
            else hh = (r - g) / d + 4;
            hh *= 60; if (hh < 0) hh += 360;
        }
        return { h: hh, s: mx > 1e-6 ? d / mx : 0, v: mx };
    }
    /* 区域特征 → 规则归类。mode: 'auto'|'character'|'scenery'|'interior'
     * 纯启发式: 颜色(HSV)+位置+面积+长宽比+细线(腐蚀消失率)+纹理(平均梯度)。 */
    function classifyParts(img, parts, mode) {
        var w = img.w, h = img.h, n = w * h, rgb = img.rgb, comp = parts.comp;
        var i, contentN = 0;
        var isContent = new Array(n), lum = new Array(n);
        for (i = 0; i < n; i++) {
            var p = rgb[i], r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
            var on = (!img.alpha || img.alpha[i] > 0) ? 1 : 0;
            isContent[i] = on; if (on) contentN++;
            lum[i] = (r * 299 + g * 587 + b * 114) / 1000;
        }
        /* 每区域统计(平行数组, 避免逐像素的对象属性访问): 面积/质心/梯度/腐蚀存活。
         * 梯度在此就地计算(不再单独扫一遍) */
        var maxId = parts.maxId || 0;
        var rArea = new Array(maxId + 1), rSx = new Array(maxId + 1), rSy = new Array(maxId + 1), rG = new Array(maxId + 1), rSv = new Array(maxId + 1);
        for (i = 0; i <= maxId; i++) { rArea[i] = 0; rSx[i] = 0; rSy[i] = 0; rG[i] = 0; rSv[i] = 0; }
        for (i = 0; i < n; i++) {
            var c = comp[i];
            if (c < 0) continue;
            var x2 = i % w, y2 = (i - x2) / w;
            var gx = 0, gy = 0;
            if (x2 > 0 && x2 < w - 1) gx = lum[i + 1] - lum[i - 1];
            if (y2 > 0 && y2 < h - 1) gy = lum[i + w] - lum[i - w];
            rArea[c]++; rSx[c] += x2; rSy[c] += y2; rG[c] += (Math.abs(gx) + Math.abs(gy)) / 2;
            /* 4 邻域腐蚀存活(细线判定足够, 比 3x3 快一倍) */
            if (x2 > 0 && y2 > 0 && x2 < w - 1 && y2 < h - 1 &&
                comp[i - 1] === c && comp[i + 1] === c && comp[i - w] === c && comp[i + w] === c) rSv[c]++;
        }
        var st = new Array(maxId + 1);
        for (var ri0 = 0; ri0 < parts.regions.length; ri0++) {
            var id0 = parts.regions[ri0].id;
            st[id0] = { area: rArea[id0], sx: rSx[id0], sy: rSy[id0], gsum: rG[id0], survive: rSv[id0] };
        }
        /* 脸锚点: 上半部、尺寸合理的皮肤色区域中取"最大"者。
         * 位置/大小限制可排除线稿层里偶然出现的肉色小块(它们会让整层误判为人物) */
        var faceReg = null, faceBest = 0, faceConfidence = 0;
        for (var ri = 0; ri < parts.regions.length; ri++) {
            var rg = parts.regions[ri], s = st[rg.id];
            var hv = rgb2hsv(rg.r, rg.g, rg.b);
            var fr0 = s.area / contentN;
            var isSkin = rg.r > rg.g && rg.g > rg.b && (rg.r - rg.b) > 28 && (rg.r - rg.b) < 95 &&
                hv.v > 0.72 && hv.v < 0.92 && hv.s > 0.15 && hv.s < 0.4 && hv.h > 3 && hv.h < 52;
            if (!isSkin || fr0 < 0.002 || fr0 > 0.12) continue;
            if ((s.sy / s.area) / h > 0.5) continue;             // 脸一般在上半部
            var aspF = (rg.x1 - rg.x0 + 1) / (rg.y1 - rg.y0 + 1);
            if (aspF < 0.45 || aspF > 1.8) continue;             // 脸大致是方的(排除细长的"岩石/木纹")
            var fw0 = rg.x1-rg.x0+1, fh0 = rg.y1-rg.y0+1;
            var fill = s.area / (fw0 * fh0), features = 0, featureN = 0, surround = 0, surroundN = 0;
            for (var fy = Math.max(0, Math.floor(rg.y0-fh0*.4)); fy <= Math.min(h-1, rg.y1); fy++) {
                for (var fx = Math.max(0, Math.floor(rg.x0-fw0*.3)); fx <= Math.min(w-1, Math.ceil(rg.x1+fw0*.3)); fx++) {
                    var fp = fy*w+fx;
                    if (!isContent[fp]) continue;
                    if (fx >= rg.x0 && fx <= rg.x1 && fy >= rg.y0 && fy <= rg.y0+fh0*.75) {
                        featureN++; if (lum[fp] < 110) features++;
                    } else { surroundN++; if (lum[fp] < 130) surround++; }
                }
            }
            var featureRatio = features / Math.max(1, featureN);
            var surroundRatio = surround / Math.max(1, surroundN);
            var evidence = featureRatio >= .015 && featureRatio < .35 &&
                (surroundRatio >= .08 || featureRatio >= .045) && fill < .995 && fill > .2;
            if (mode !== 'character' && !evidence) continue;
            var score = s.area * (evidence ? 2 : 1);
            if (score > faceBest) { faceBest = score; faceReg = rg; faceConfidence = evidence ? 0.8 : 0.35; }
        }
        var useChar = (mode === 'character') || ((mode === 'auto' || !mode) && !!faceReg);
        var head = null, faceCx = 0, faceW = 1, headFW = 1, headFH = 1;
        if (useChar && faceReg) {
            var fw = faceReg.x1 - faceReg.x0, fh = faceReg.y1 - faceReg.y0;
            head = {
                x0: faceReg.x0 - 0.6 * fw, x1: faceReg.x1 + 0.6 * fw,
                y0: faceReg.y0 - 1.6 * fh, y1: faceReg.y1 + 0.25 * fh,
                fy1: faceReg.y1
            };
            headFW = Math.max(3, fw); headFH = Math.max(3, fh);
            faceCx = (faceReg.x0 + faceReg.x1) / 2; faceW = Math.max(6, fw);
        }
        function classify(rg, s) {
            var frac = s.area / contentN;
            var cxPx = s.sx / s.area, cyPx = s.sy / s.area;
            var cx = cxPx / w, cy = cyPx / h;
            var aspect = (rg.x1 - rg.x0 + 1) / (rg.y1 - rg.y0 + 1);
            var hv = rgb2hsv(rg.r, rg.g, rg.b);
            var thin = 1 - s.survive / s.area, tex = s.gsum / s.area;
            var isDark = hv.v < 0.35, isLight = hv.v > 0.75;
            var isGray = hv.s < 0.12;
            var isBlue = hv.h > 185 && hv.h < 270 && hv.s > 0.12;
            var isGreen = hv.h > 70 && hv.h < 175 && hv.s > 0.15;
            var isGold = hv.h > 30 && hv.h < 62 && hv.s > 0.5 && hv.v > 0.72;
            var isBrown = hv.h > 8 && hv.h < 48 && hv.s > 0.16 && hv.v > 0.12 && hv.v < 0.9;
            /* 皮肤: 偏亮、低-中饱和的暖色(太暗/太饱和的棕黄布料不算, 近白的高光也不当皮肤) */
            var isSkin = rg.r > rg.g && rg.g > rg.b && (rg.r - rg.b) > 28 && (rg.r - rg.b) < 95 &&
                hv.v > 0.72 && hv.v < 0.92 && hv.s > 0.15 && hv.s < 0.4 && hv.h > 3 && hv.h < 52;
            /* 金色/米黄的木料-墙板(室内常见): 别当成垫子 */
            var isTanPanel = hv.h > 20 && hv.h < 55 && hv.s > 0.25 && hv.v > 0.5;
            var inHead = head && cxPx >= head.x0 && cxPx <= head.x1 && cyPx >= head.y0 && cyPx <= head.y1;
            /* 身体走廊: 离脸太远的"肤色/布料"区域多半是背景装饰, 不算人物 */
            var inBody = true;
            if (head) {
                var ex0 = head.x0 - 1.9 * headFW, ex1 = head.x1 + 1.9 * headFW;
                var ey1 = faceReg.y1 + 3.5 * headFH;
                inBody = (rg.x1 >= ex0 && rg.x0 <= ex1 && rg.y0 <= ey1);
            }
            /* 线稿适用于所有模式；脸部、皮肤与头发仅在人物规则启用时分类 */
            if (thin > 0.85 && frac < 0.1) return '轮廓线稿';               // 极细的线(不论明暗, 浅色线稿也算)
            if (thin > 0.72 && isDark && frac < 0.1) return '轮廓线稿';     // 较粗但很深的线
            if (useChar && isSkin && inHead && frac > 0.0015) return '脸部';
            if (useChar && isSkin && !inHead && inBody && frac > 0.15) return '衣物';           // 头部以下的整块肤色多半是肤色布料
            if (useChar && isSkin && !inHead && inBody && frac > 0.0015) return '皮肤';
            if (useChar && inHead && !isSkin && (isDark || isBrown) && frac > 0.006) return '头发';
            if (useChar) {
                if ((isGold || (hv.s > 0.6 && hv.v > 0.6)) && !isBlue && frac < 0.05) return '珠宝装饰';
                if (frac > 0.02 && inBody && (!head || cyPx > head.y0)) return '衣物';   // 头部以下、身体范围内的块算衣物
                /* 人物层里没归类的区域继续走景色/室内规则(画面里可能同时有背景) */
            }
            /* 云: 上半部的浅色低饱和低纹理大块(紧邻天空; 天空本身更蓝更饱和)。
             * 必须放在"墙面"之前, 否则白云带会被墙面规则先吃掉 */
            if (mode !== 'interior' && cy < 0.5 && hv.v > 0.72 && hv.s < 0.16 && tex < 10 && frac > 0.02 && aspect > 1.1) return '云';
            /* 墙面板(室内外通用: 大块低纹理的灰/米黄) */
            if (cy < 0.8 && (isGray || isTanPanel) && tex < 20 && frac > 0.04) return '墙面';
            if (mode === 'interior') {
                if (isBrown && hv.v > 0.3 && hv.v < 0.78 && cy > 0.1 && cy < 0.9 && frac > 0.02 && frac < 0.2 && aspect < 1.6 && tex < 25) return '书架';
                if (cy > 0.7 && tex > 18 && frac > 0.012) return '地毯';
                if (cy > 0.55 && frac > 0.05) return '地面';
                if (aspect < 0.35 && hv.v > 0.45 && frac > 0.005) return '廊柱';
                if (hv.s > 0.25 && hv.v > 0.45 && frac > 0.004 && frac < 0.06 && aspect > 0.4 && aspect < 2.4 &&
                    tex < 22 && !isBlue && !isTanPanel) return '垫子';
                if (frac > 0.12) return '建筑';
                return '其他';
            }
            /* 景色(含 auto 无脸时)。书架/垫子/地毯是室内物件, 只在室内模式判定, 避免户外误分 */
            if (isBlue && frac > 0.015) return cy < 0.45 ? '天空' : '水面';
            /* 云: 上半部的浅色低饱和低纹理大块(常紧邻天空; 天空本身更蓝更饱和) */
            if (cy < 0.5 && hv.v > 0.72 && hv.s < 0.16 && tex < 10 && frac > 0.02 && aspect > 1.1) return '云';
            if (cy < 0.28 && hv.v > 0.85 && hv.s < 0.12 && tex < 20 && frac > 0.015) return '天空';
            if (isGreen && frac > 0.03) return '森林';
            if (hv.s < 0.22 && hv.v > 0.3 && hv.v < 0.85 && cy > 0.08 && cy < 0.8 && frac > 0.025 && tex < 18) return '山脉';
            if (cy > 0.55 && frac > 0.05 && (isDark || isBrown || isGray)) return '地面';
            if (aspect < 0.35 && hv.v > 0.45 && frac > 0.005) return '廊柱';
            if (frac > 0.12) return '建筑';
            return '其他';
        }
        /* 归类 + 合并同类掩码 */
        var out = [], idx = {}, nameById = {}, ri;
        for (ri = 0; ri < parts.regions.length; ri++) {
            var rg2 = parts.regions[ri], s2 = st[rg2.id];
            var name = classify(rg2, s2);
            nameById[rg2.id] = name;
            var rec = idx[name];
            if (!rec) { rec = idx[name] = { name: name, area: 0, mask: new Array(n) }; out.push(rec); }
            rec.area += s2.area;
        }
        for (var pi = 0; pi < n; pi++) {
            var cid = comp[pi];
            if (cid < 0) continue;
            var nm = nameById[cid];
            if (!nm) {
                nm = '其他';
                if (!idx[nm]) { idx[nm] = { name: nm, area: 0, mask: new Array(n) }; out.push(idx[nm]); }
                idx[nm].area++;
            }
            idx[nm].mask[pi] = 1;
        }
        var res = [];
        for (ri = 0; ri < out.length; ri++) {
            res.push({ name: out[ri].name, area: out[ri].area, frac: out[ri].area / contentN, mask: out[ri].mask });
        }
        res.sort(function (a, b) { return b.area - a.area; });
        /* 调参用: 前 25 个区域的明细(面积占比/质心/颜色/HSV/纹理/细线率/长宽比) */
        var dbg = [];
        for (ri = 0; ri < parts.regions.length; ri++) {
            var r5 = parts.regions[ri], s5 = st[r5.id];
            dbg.push({ name: nameById[r5.id], frac: s5.area / contentN,
                cx: (s5.sx / s5.area) / w, cy: (s5.sy / s5.area) / h,
                r: Math.round(r5.r), g: Math.round(r5.g), b: Math.round(r5.b),
                h: Math.round(rgb2hsv(r5.r, r5.g, r5.b).h), s: +rgb2hsv(r5.r, r5.g, r5.b).s.toFixed(2), v: +rgb2hsv(r5.r, r5.g, r5.b).v.toFixed(2),
                tex: +((s5.gsum / s5.area)).toFixed(1), thin: +(1 - s5.survive / s5.area).toFixed(2),
                asp: +((r5.x1 - r5.x0 + 1) / (r5.y1 - r5.y0 + 1)).toFixed(2) });
        }
        dbg.sort(function (a, b) { return b.frac - a.frac; });
        return { parts: res, contentN: contentN, useChar: useChar, faceConfidence: faceConfidence, face: faceReg ? { x0: faceReg.x0, y0: faceReg.y0, x1: faceReg.x1, y1: faceReg.y1 } : null, w: w, h: h, debug: dbg.slice(0, 25) };
    }
    function prepareSplitClasses(cls, minFrac) {
        var n = cls.w * cls.h, kept = [], other = { name: '其他', area: 0, frac: 0, mask: new Array(n) };
        var occupied = new Array(n), i, j;
        for (i = 0; i < cls.parts.length; i++) {
            var part = cls.parts[i];
            if (part.name === '其他' || part.frac < minFrac) { other.area += part.area; continue; }
            kept.push(part);
            for (j = 0; j < n; j++) if (part.mask[j]) occupied[j] = 1;
        }
        var residual = false;
        for (j = 0; j < n; j++) if (!occupied[j]) { other.mask[j] = 1; residual = true; }
        other.frac = cls.contentN ? other.area / cls.contentN : 0;
        if (residual) kept.push(other);
        return kept;
    }

    /* 24 位 BMP 写入: 白形状 + 黑底(PS 打开后 载入通道=白形状选区)。
     * 注意: ExtendScript 里字符串 += 与 fromCharCode.apply 都很慢, 这里按"行程"拼行 + join 汇总 */
    function writeMaskBMP(f, w, h, mask) {
        var bpr = (((w * 3) + 3) >> 2) << 2, size = 54 + bpr * h;
        function b4s(v) { return String.fromCharCode(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255); }
        function b2s(v) { return String.fromCharCode(v & 255, (v >> 8) & 255); }
        function rep(ch, n) { if (n <= 0) return ''; var s = ch; while (s.length < n) s += s; return s.substr(0, n); }
        var head = 'BM' + b4s(size) + b2s(0) + b2s(0) + b4s(54) +
            b4s(40) + b4s(w) + b4s(h) + b2s(1) + b2s(24) + b4s(0) + b4s(bpr * h) + b4s(2835) + b4s(2835) + b4s(0) + b4s(0);
        var z3 = '\x00\x00\x00', w3 = '\xFF\xFF\xFF', pad = rep('\x00', bpr - w * 3);
        var rows = [head];
        for (var y = h - 1; y >= 0; y--) {
            var base2 = y * w, x = 0, rowS = '';
            while (x < w) {
                var v = mask[base2 + x] ? 1 : 0, x2 = x + 1;
                while (x2 < w && (mask[base2 + x2] ? 1 : 0) === v) x2++;
                rowS += rep(v ? w3 : z3, (x2 - x) * 3);
                x = x2;
            }
            rows.push(rowS + pad);
        }
        var s = rows.join('');
        try { f.encoding = 'BINARY'; } catch (eE) {}
        if (!f.open('w')) return false;
        f.write(s);
        f.close();
        return true;
    }
    /* 把图层/组移进目标组(PS 2020 的 INSIDE 不可用, 走"临时图层 PLACEBEFORE"绕行) */
    function moveIntoGroup(doc, item, grp) {
        var before = grp.artLayers.length + grp.layerSets.length;
        try {
            var dummy = doc.artLayers.add();
            dummy.name = 'ZG_temp_split';
            try { dummy.move(grp, ElementPlacement.INSIDE); } catch (e1) {}
            item.move(dummy, ElementPlacement.PLACEBEFORE);
            try { dummy.remove(); } catch (e2) {}
        } catch (e3) { return false; }
        return (grp.artLayers.length + grp.layerSets.length) >= before + 1;
    }
    /* 完整拆分(实验性): 分析 → 写掩码 → 在源文档里建子层, 原层变组+隐藏备份。
     * 外层负责关闭交互对话框: 渲染/合并等命令在个别状态下会弹错误框卡住流程。 */
    function splitLayer(srcDoc, layer, reuse, opts) {
        var oldDialogs = app.displayDialogs, history = srcDoc.activeHistoryState;
        var activeDoc = app.activeDocument, channels = srcDoc.activeChannels;
        var previousRunner = ZG.__runSplit, result = null, splitError = null;
        try { app.displayDialogs = DialogModes.NO; } catch (eD0) {}
        try {
            ZG.__runSplit = function () {
                try { result = splitLayerInner(srcDoc, layer, reuse, opts); } catch (e) { splitError = e; }
            };
            app.activeDocument = srcDoc;
            // One history step keeps the rollback state from being evicted by many masks.
            srcDoc.suspendHistory('内容拆分', 'ZG.__runSplit()');
            if (splitError) throw splitError;
            if (!result) throw new Error('拆分未返回结果');
            if (!result.ok) srcDoc.activeHistoryState = history;
            return result;
        } catch (eSplit) {
            try { srcDoc.activeHistoryState = history; } catch (eRollback) {}
            return { ok: false, err: eSplit.message || String(eSplit) };
        } finally {
            if (previousRunner) ZG.__runSplit = previousRunner; else delete ZG.__runSplit;
            try { app.activeDocument = srcDoc; srcDoc.activeChannels = channels; } catch (eChannels) {}
            try { app.activeDocument = activeDoc; } catch (eActive) {}
            try { app.displayDialogs = oldDialogs; } catch (eD1) {}
        }
    }
    function splitLayerInner(srcDoc, layer, reuse, opts) {
        opts = opts || {};
        var t0 = new Date().getTime(), tA = t0;
        var ms = {};
        function tick(k) { var now = new Date().getTime(); ms[k] = now - tA; tA = now; }
        var img = renderLayerSmallRGB(srcDoc, layer, reuse, opts.longSide || 256);
        if (!img.ok) return { ok: false, err: img.err || '渲染失败' };
        tick('render');
        var centers = kmeansSmall(img.rgb, img.w * img.h, opts.k || 10, 8, 0, img.alpha);
        if (!centers) return { ok: false, err: '图层没有可见内容' };
        tick('cluster');
        var parts = buildParts(img, centers, 8);
        tick('regions');
        var cls = classifyParts(img, parts, opts.mode || 'auto');
        tick('classify');
        var clsList = [];
        for (var cli = 0; cli < cls.parts.length; cli++) clsList.push({ name: cls.parts[cli].name, frac: cls.parts[cli].frac });
        var W = img.srcW, H = img.srcH;
        var minFrac = (typeof opts.minClassFrac === 'number') ? opts.minClassFrac : 0.004;
        var classes = prepareSplitClasses(cls, minFrac);
        var subs = [], made = [], errors = [];
        var maskMs = {};
        function mTick(k, t) { maskMs[k] = (maskMs[k] || 0) + (new Date().getTime() - t); }
        for (var ci = 0; ci < classes.length; ci++) {
            var cl = classes[ci];
            var mf = new File(Folder.temp.fsName + '/ZG_splitmask_' + ci + '_' + String(new Date().getTime()) + '.bmp');
            var tS = new Date().getTime();
            if (!writeMaskBMP(mf, img.w, img.h, cl.mask)) { errors.push(cl.name + ': 掩码写出失败'); continue; }
            mTick('写BMP', tS);
            var md = null, ch = null, channelAnchor = null;
            try {
                var stage2 = '打开掩码';
                tS = new Date().getTime();
                md = app.open(mf);
                mTick('开图', tS); tS = new Date().getTime();
                stage2 = '放大掩码'; md.resizeImage(W, H, md.resolution, ResampleMethod.NEARESTNEIGHBOR);
                mTick('放大', tS); tS = new Date().getTime();
                stage2 = '复制掩码'; md.selection.selectAll(); md.selection.copy();
                mTick('复制', tS); tS = new Date().getTime();
                md.close(SaveOptions.DONOTSAVECHANGES); md = null;
                mTick('关图', tS); tS = new Date().getTime();
                stage2 = '切回源文档'; app.activeDocument = srcDoc;
                // Photoshop 2020 cannot paste into an alpha channel while a group is active.
                if (srcDoc.activeLayer.typename === 'LayerSet') channelAnchor = srcDoc.artLayers.add();
                stage2 = '建通道'; ch = srcDoc.channels.add();
                mTick('建通道', tS); tS = new Date().getTime();
                stage2 = '粘贴到通道'; srcDoc.activeChannels = [ch]; srcDoc.paste();
                mTick('粘贴', tS); tS = new Date().getTime();
                stage2 = '回到RGB'; srcDoc.activeChannels = srcDoc.componentChannels;
                mTick('回RGB', tS); tS = new Date().getTime();
                stage2 = '载入选区'; srcDoc.selection.load(ch, SelectionType.REPLACE);
                mTick('载入选区', tS); tS = new Date().getTime();
                stage2 = '删通道'; try { ch.remove(); } catch (eC) {}
                mTick('删通道', tS); tS = new Date().getTime();
                if (channelAnchor) { channelAnchor.remove(); channelAnchor = null; }
                stage2 = '复制层'; var sub = layer.duplicate();
                subs.push(sub);
                srcDoc.activeLayer = sub;
                if (sub.typename === 'LayerSet') { sub = sub.merge(); subs[subs.length-1] = sub; }
                else if (sub.kind !== LayerKind.NORMAL) sub.rasterize(RasterizeType.ENTIRELAYER);
                sub.name = cl.name;
                mTick('复制层', tS); tS = new Date().getTime();
                stage2 = '反选'; srcDoc.activeLayer = sub; srcDoc.selection.invert();
                mTick('反选', tS); tS = new Date().getTime();
                /* 清除选区像素: ArtLayer.clear() 会整层清空(不理会选区), 必须用 编辑→剪切 */
                stage2 = '剪切';
                var hasOutside = false;
                try { var outsideBounds = srcDoc.selection.bounds; hasOutside = true; } catch (eNoOutside) {}
                if (hasOutside) executeAction(c('cut '), undefined, DialogModes.NO);
                mTick('剪切', tS); tS = new Date().getTime();
                try { srcDoc.selection.deselect(); } catch (eD) {}
                made.push({ name: cl.name, frac: cl.frac });
            } catch (eP) {
                try { srcDoc.selection.deselect(); } catch (eD2) {}
                errors.push(cl.name + ' @' + stage2 + ': ' + (eP && eP.message ? eP.message : String(eP)));
            }
            if (md) { try { md.close(SaveOptions.DONOTSAVECHANGES); } catch (eMD) {} }
            if (ch) { try { app.activeDocument = srcDoc; ch.remove(); } catch (eCH) {} }
            if (channelAnchor) { try { channelAnchor.remove(); } catch (eAnchor) {} }
            try { mf.remove(); } catch (eR) {}
        }
        if (errors.length || !subs.length) return { ok: false, err: '没有可拆分的类别', errors: errors, classes: clsList, contentN: cls.contentN, ms: ms, maskMs: maskMs };
        tick('masks');
        ms.maskDetail = maskMs;
        /* 原层 → 组: 组名沿用原层名, 子层入组, 原层隐藏作备份放组内最底 */
        var grpName = layer.name + '（内容拆分）';
        var grp = null;
        try {
            grp = srcDoc.layerSets.add();
            grp.name = grpName;
            /* 组必须回到原图层的位置(否则会跑到图层栈最前, 后续折光层序全错) */
            try { grp.move(layer, ElementPlacement.PLACEBEFORE); }
            catch (eMv) { throw new Error('拆分组无法归回原图层位置'); }
            for (var si = 0; si < subs.length; si++) if (!moveIntoGroup(srcDoc, subs[si], grp)) throw new Error('子层归组失败');
            if (!moveIntoGroup(srcDoc, layer, grp)) throw new Error('原始备份归组失败');
            layer.visible = false;
        } catch (eG) {
            return { ok: false, err: '建组失败: ' + (eG && eG.message ? eG.message : String(eG)), made: made };
        }
        return { ok: true, group: grpName, parts: made, ms: new Date().getTime() - t0, msParts: ms, useChar: cls.useChar };
    }
    /* 取样用的临时文档只建一次并复用。
     * 原因: 逐层新建/关闭文档会在几十层后触发 Photoshop「不能创建新文档…没有足够的空间来停放它们」，
     * 一旦触发后续所有层都会失败(实测 17:28 那次 91 层全废)。复用同一个文档同时也更快。 */
    function resetTempDoc(t) {
        // 新建一个空图层当底, 再删掉其余图层/组 —— 新图层必然透明, 不依赖"清空内容"的 API。
        var fresh = null;
        try { fresh = t.artLayers.add(); } catch (e0) {}
        try { while (t.layerSets.length) t.layerSets[0].remove(); } catch (e1) {}
        try {
            var guard = 0;
            while (t.artLayers.length > 1 && guard++ < 500) {
                var l = t.artLayers[0];
                if (fresh && l.id === fresh.id && t.artLayers.length > 1) l = t.artLayers[1];
                if (!l) break;
                l.remove();
            }
        } catch (e2) {}
        if (!t.artLayers.length) { try { t.artLayers.add(); } catch (e3) {} }
        var keep = t.artLayers.length ? t.artLayers[0] : null;
        if (keep) { try { t.activeLayer = keep; } catch (e4) {} }
        return keep;
    }
    function tempDocIsEmpty(t) {
        if (!t.artLayers.length) return true;
        try {
            loadTransparency(t, t.artLayers[0]);
            t.selection.bounds;
            try { t.selection.deselect(); } catch (e1) {}
            return false;
        } catch (e2) { return true; }
    }
    function tryResetVerified(t) {
        try {
            resetTempDoc(t);
            if (tempDocIsEmpty(t)) return true;
            try { if (t.artLayers.length) t.artLayers[0].delete(); } catch (e1) {}   // 备用清空方式
            if (!t.artLayers.length) { try { t.artLayers.add(); } catch (e2) {} }
            if (tempDocIsEmpty(t)) return true;
        } catch (e3) {}
        return false;
    }
    function ensureTempDoc(doc, reuse) {
        if (reuse.doc) {
            // 每 15 层把取样文档回退到初始状态, 清掉累积的历史与内存占用
            reuse.count = (reuse.count || 0) + 1;
            if (reuse.count % 15 === 0) {
                try { reuse.doc.activeHistoryState = reuse.doc.historyStates[0]; } catch (eH) {}
            }
            if (tryResetVerified(reuse.doc)) return reuse.doc;
            try { reuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eC) {}   // 复位失败: 关掉重建
            reuse.doc = null;
        }
        var t = null, createError = '', duplicateError = '';
        try {
            t = app.documents.add(doc.width, doc.height, doc.resolution,
                'ZG_region_sample', NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
        } catch (eNew) {
            createError = eNew.message || String(eNew);
            if (eNew.number === 8007) throw eNew; // Preserve Photoshop cancellation.
            try {   // 退路: 用源文档的合并副本当临时文档
                app.activeDocument = doc;
                t = doc.duplicate('ZG_region_sample', true);
                t.activeLayer.name = 'ZG_base';
            } catch (eDup) { t = null; duplicateError = eDup.message || String(eDup); }
        }
        if (!t) throw new Error('无法建立取样临时文档；新建失败: ' + createError + '；合并副本失败: ' + duplicateError);
        reuse.doc = t;
        tryResetVerified(t);
        return t;
    }
    function layerInfoText(layer) {
        var out = '';
        try { out = String(layer.name) + ' | ' + layer.typename; } catch (e0) { out = '?'; }
        try { if (layer.typename === 'ArtLayer') out += '/' + layer.kind; } catch (e1) {}
        try { out += ' visible=' + layer.visible; } catch (e2) {}
        try {
            var b = layer.bounds;
            out += ' bounds=' + toNum(b[0]) + ',' + toNum(b[1]) + '..' + toNum(b[2]) + ',' + toNum(b[3]);
        } catch (e3) { out += ' bounds=?'; }
        return out;
    }
    // 在透明通道副本上调阈值，避免 PS 默认 50% 等值线吞掉整片半透明区域。
    function loadRegionAlpha(doc, raster, pct) {
        loadTransparency(doc, raster);
        if (!(pct > 0) || pct === 50) return;
        var alpha = null, rgb = [doc.channels[0],doc.channels[1],doc.channels[2]];
        try {
            alpha = doc.channels.add();
            alpha.name = 'ZG_sample_alpha';
            doc.selection.store(alpha);
            doc.selection.deselect();
            doc.activeChannels = [alpha];
            var desc = new ActionDescriptor();
            desc.putInteger(c('Lvl '), clamp(Math.round(pct * 2.55), 1, 255));
            executeAction(c('Thrs'), desc, DialogModes.NO);
            doc.activeChannels = rgb;
            doc.selection.load(alpha);
        } catch (e) {
            doc.activeChannels = rgb;
            plog('透明阈值处理不可用，改用原透明度: ' + (e.message || String(e)));
            loadTransparency(doc, raster);
        } finally {
            if (alpha) try { alpha.remove(); } catch (eRemove) {}
        }
    }
    function getRegionSubs(doc, layer, tol, fast, reuse, alphaPct) {
        var previousDoc = app.activeDocument, oldUnits = app.preferences.rulerUnits;
        var temp = null, stage = '建立临时取样文档';
        var tStart = new Date().getTime(), tMark = tStart, tDup = tStart, tMerge = tStart, tLoad = tStart, tMwp = tStart;
        lastReadMode = ''; lastSampleMs = null;
        try {
            app.preferences.rulerUnits = Units.PIXELS;
            if (fast) {
                var fb = layer.bounds;
                if (toNum(fb[2]) <= toNum(fb[0]) || toNum(fb[3]) <= toNum(fb[1])) return [];
                return [rectSub(toNum(fb[0]), toNum(fb[1]), toNum(fb[2]), toNum(fb[3]))];
            }
            if (reuse) {
                temp = ensureTempDoc(doc, reuse);
            } else {
                temp = app.documents.add(doc.width, doc.height, doc.resolution,
                    'ZG_region_sample', NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
                resetTempDoc(temp);
            }
            tMark = new Date().getTime();
            /* 剪贴蒙版(向下剪贴)的图层: 单独复制到临时文档会因失去基底而渲染为空(001 实测:
             * 二分1/高光1/高光2/图层 4 等 5 个剪贴层全部被判 EMPTY)。
             * 正确区域 = 该层自身透明通道(不受剪贴影响) ∩ 剪贴基底渲染出的可见 alpha。
             * 剪贴关系用 ActionManager 的布尔键 'group' 判断(PS 2020 实测, 不是 'grouped')。
             * 注意: ActionManager 的图层引用只在当前文档里解析, 上面刚建/复位过临时文档,
             * 必须先切回源文档再判断, 否则 id 对不上会被误判成非剪贴层。 */
            app.activeDocument = doc;
            var clipped = isClippedLayer(layer), clipBase = null;
            if (clipped) {
                clipBase = findClipBase(doc, layer);
                if (!clipBase) { plog('剪贴层找不到剪贴基底, 按不可见处理: ' + layer.name); return []; }
                if (!clipBase.visible) { plog('剪贴基底不可见, 按不可见处理: ' + layer.name + ' ← ' + clipBase.name); return []; }
                plog('剪贴层识别: ' + layer.name + ' ← 基底 ' + clipBase.name);
            }
            stage = '复制待取样图层';
            /* 大面积高分辨率软渐变层(如布料阴影)的 alpha 阈值轮廓极其琐碎, makeWorkPath 可能
             * 几十分钟不返回(010 实测 1200ppi 的 blouse-shade and light 卡住 15 分钟以上)。
             * 对"大层 + 高分辨率"在转路径前先做 1–2px 高斯模糊磨平轮廓: 路径点少几个数量级,
             * 区域蒙版只差零点几毫米(1200ppi 下 2px ≈ 0.04mm), 肉眼与工艺都可忽略。 */
            var blurR = 0;
            try {
                var lb = layer.bounds;
                var lw = toNum(lb[2]) - toNum(lb[0]), lh = toNum(lb[3]) - toNum(lb[1]);
                if (lw > 800 && lh > 800 && doc.resolution >= 600) {
                    blurR = doc.resolution >= 900 ? 2 : 1;
                    if (tol < blurR) tol = blurR;   // 大层高分辨率时路径容差同步放宽, 进一步减少锚点
                    plog('取样: 大层@' + doc.resolution + 'ppi, 转路径前高斯模糊 ' + blurR + 'px 平滑轮廓');
                }
            } catch (eLB) {}
            var copied = copySampleLayer(doc, layer, temp);
            app.activeDocument = temp;
            copied.visible = true;
            tDup = new Date().getTime();
            var raster = null;
            if (clipped) {
                stage = '读取剪贴层自身透明度';
                // 在副本中解除剪贴并渲染自身蒙版，再与单独渲染的基底求交。
                try { copied.grouped = false; } catch (eUngroup) {}
                try { temp.mergeVisibleLayers(); copied = temp.activeLayer; } catch (eClipMerge) {}
                if (blurR) { try { copied.applyGaussianBlur(blurR); } catch (eB1) {} }
                loadRegionAlpha(temp, copied, alphaPct);
                try { temp.selection.bounds; } catch (eEmptyClip) {
                    plog('EMPTY 剪贴层自身透明区为空: ' + layerInfoText(layer));
                    return [];
                }
                var regionCh = temp.channels.add();
                regionCh.name = 'ZG_clip_region';
                temp.selection.store(regionCh);
                stage = '渲染剪贴基底';
                try { resetTempDoc(temp); } catch (eRT) {}
                app.activeDocument = doc;
                var baseCopy = copySampleLayer(doc, clipBase, temp);
                app.activeDocument = temp;
                baseCopy.visible = true;
                try { temp.mergeVisibleLayers(); raster = temp.activeLayer; }
                catch (eMerge2) {
                    raster = baseCopy;
                    plog('警告: 剪贴基底 mergeVisibleLayers 失败, 改用复制图层本身: ' + (eMerge2 && eMerge2.message ? eMerge2.message : String(eMerge2)));
                }
                tMerge = new Date().getTime();
                var rb2 = raster.bounds;
                if (toNum(rb2[2]) <= toNum(rb2[0]) || toNum(rb2[3]) <= toNum(rb2[1])) {
                    plog('EMPTY 剪贴基底没有可见像素: 基底 ' + layerInfoText(raster) + ' ← ' + layerInfoText(layer));
                    try { regionCh.remove(); } catch (eC0) {}
                    return [];
                }
                stage = '载入剪贴基底透明度';
                if (blurR) { try { raster.applyGaussianBlur(blurR); } catch (eB2) {} }
                loadRegionAlpha(temp, raster, alphaPct);
                temp.selection.load(regionCh, SelectionType.INTERSECT);
                try { regionCh.remove(); } catch (eC1) {}
            } else {
                stage = '渲染图层及蒙版';
                // 透明底 + 复制来的图层, 用 mergeVisibleLayers 渲染文字/智能对象/组/图层样式, 不碰源文档。
                try {
                    temp.mergeVisibleLayers();
                    raster = temp.activeLayer;
                } catch (eMerge) {   // 个别版本/图层类型合并失败时退化处理
                    raster = copied;
                    plog('警告: mergeVisibleLayers 失败, 改用复制图层本身: ' + (eMerge && eMerge.message ? eMerge.message : String(eMerge)));
                }
                tMerge = new Date().getTime();
                var rb = raster.bounds;
                if (toNum(rb[2]) <= toNum(rb[0]) || toNum(rb[3]) <= toNum(rb[1])) {
                    plog('EMPTY 复制层没有可见像素: ' + layerInfoText(layer) + ' | 复制后 ' + layerInfoText(copied));
                    return [];
                }
                stage = '载入渲染透明度';
                if (blurR) { try { raster.applyGaussianBlur(blurR); } catch (eB3) {} }
                loadRegionAlpha(temp, raster, alphaPct);
            }
            var bd;
            try { bd = temp.selection.bounds; } catch (emptySelection) {
                plog('EMPTY 图层透明选区为空: ' + layerInfoText(layer) + ' | 复制后 ' + layerInfoText(copied));
                return [];
            }
            if (toNum(bd[2]) <= toNum(bd[0]) || toNum(bd[3]) <= toNum(bd[1])) {
                plog('EMPTY 图层透明选区退化: ' + layerInfoText(layer) + ' | 复制后 ' + layerInfoText(copied));
                return [];
            }
            tLoad = new Date().getTime();
            stage = '把选区转换为工作路径';
            plog('取样: 选区→工作路径(tol=' + tol + ') 开始...');
            temp.selection.makeWorkPath(tol);
            tMwp = new Date().getTime();
            // Photoshop 2020 returns void; obtain the work path from PathItems.
            var wp = null;
            for (var i = 0; i < temp.pathItems.length; i++)
                if (temp.pathItems[i].kind === PathKind.WORKPATH) { wp = temp.pathItems[i]; break; }
            if (!wp) throw new Error('选区转换后没有工作路径');
            stage = '读取工作路径锚点';
            /* 优先用 ActionManager 读路径(DOM 读取是 O(n^2), 大路径要几分钟)。
             * 首次遇到小路径(≤150 点)时与 DOM 逐点比对做严格标定;
             * 大路径只做结构校验(路径包围盒需落在选区边界附近), 避免标定本身变成瓶颈。
             * 任何一步不符合预期就回退 DOM, 结果不变, 只是慢。 */
            var fastSubs = readWorkPathFast(temp);
            var amTotal = 0;
            if (fastSubs) for (var ci = 0; ci < fastSubs.length; ci++) amTotal += fastSubs[ci].entireSubPath.length;
            var strictPending = (pathReadInfo === '未测' || pathReadInfo === 'ActionManager(快, 结构校验)');
            if (strictPending && fastSubs && amTotal <= 150) {
                var domSubs = readRegionDOM(wp, temp);
                pathReadInfo = subsMatch(fastSubs, domSubs, 0.01) ? 'ActionManager(快, 已与DOM比对)' : 'DOM(慢, O(n^2))';
                lastReadMode = 'DOM(标定)';
                return domSubs;
            }
            if (fastSubs && pathReadInfo !== 'DOM(慢, O(n^2))') {
                var fb2 = subsBBox(fastSubs);
                if (fb2 && bboxSane(fb2, bd)) {
                    if (pathReadInfo === '未测') pathReadInfo = 'ActionManager(快, 结构校验)';
                    lastReadMode = 'ActionManager';
                    return fastSubs;
                }
                lastReadMode = 'ActionManager(校验不符,回退DOM)';
            } else {
                lastReadMode = 'DOM(回退)';
            }
            if (pathReadInfo === '未测') pathReadInfo = 'DOM(慢, O(n^2))';
            return readRegionDOM(wp, temp);
        } catch (e) {
            throw new Error('无法从图层取得有效轮廓 [' + stage + ']: ' + (e.message || String(e)));
        } finally {
            var tEnd = new Date().getTime();
            lastSampleMs = {
                doc: tMark - tStart, dup: tDup - tMark, merge: tMerge - tDup,
                load: tLoad - tMerge, mwp: tMwp - tLoad, read: tEnd - tMwp, total: tEnd - tStart
            };
            if (temp && !reuse) temp.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = previousDoc;
            app.preferences.rulerUnits = oldUnits;
        }
    }

    /* ---------------- 纹样生成 (单位 px) ---------------- */
    function gapFor(b, cfg, x, y) {
        var u;
        if (cfg.gradientAxis === 'vertical') { u = (y - b.y0) / (b.y1 - b.y0); if (cfg.denseEnd === 'top') u = 1 - u; }
        else if (cfg.gradientAxis === 'horizontal') { u = (x - b.x0) / (b.x1 - b.x0); if (cfg.denseEnd === 'left') u = 1 - u; }
        else return cfg.gapMidPx;
        u = clamp(u, 0, 1);
        return cfg.gapSparsePx + (cfg.gapDensePx - cfg.gapSparsePx) * smooth(u);
    }
    // 光带的尺度按成品毫米换算。只改变排线位置和方向，保留用户指定的线宽。
    function lightPeriod(cfg) {
        return Math.max(12 * (cfg.linePx + cfg.gapMidPx), Math.abs(cfg.wavePx || 0));
    }
    function lightGap(cfg, gap, signal) {
        if (!cfg.light) return gap;
        var u = cfg.light * clamp(signal * 1.4, -1, 1);
        return gap + Math.abs(u) * ((u < 0 ? cfg.gapDensePx : cfg.gapSparsePx) - gap);
    }
    // 错开各行光带的相位，单元保持在原网格内。
    function cellLight(cfg, x, y) {
        var a = cfg.dirRad + 0.55, co = Math.cos(a), si = Math.sin(a), k = 2*Math.PI/lightPeriod(cfg);
        return Math.cos(k*(x*co+y*si) + 1.25*Math.sin(k*(y*co-x*si)));
    }
    function ribbon2(sx, sy, ex, ey, half) {
        var dx = ex - sx, dy = ey - sy, len = Math.sqrt(dx * dx + dy * dy);
        if (len < 1e-6) return null;
        var nx = -dy / len * half, ny = dx / len * half;
        return [[sx + nx, sy + ny], [ex + nx, ey + ny], [ex - nx, ey - ny], [sx - nx, sy - ny]];
    }
    function offsetPolyline(points, half) {
        var n = points.length, top = [], bot = [];
        var bx0 = 1e18, by0 = 1e18, bx1 = -1e18, by1 = -1e18;
        for (var i = 0; i < n; i++) {
            var prev = points[i === 0 ? 0 : i - 1], next = points[i === n - 1 ? n - 1 : i + 1];
            var dx = next[0] - prev[0], dy = next[1] - prev[1], len = Math.sqrt(dx * dx + dy * dy);
            var nx, ny;
            if (len < 1e-6) { nx = 0; ny = 1; } else { nx = -dy / len; ny = dx / len; }
            var ax = points[i][0] + nx * half, ay = points[i][1] + ny * half;
            var cx2 = points[i][0] - nx * half, cy2 = points[i][1] - ny * half;
            top.push([ax, ay]);
            bot.push([cx2, cy2]);
            if (ax < bx0) bx0 = ax; if (ax > bx1) bx1 = ax;
            if (ay < by0) by0 = ay; if (ay > by1) by1 = ay;
            if (cx2 < bx0) bx0 = cx2; if (cx2 > bx1) bx1 = cx2;
            if (cy2 < by0) by0 = cy2; if (cy2 > by1) by1 = cy2;
        }
        var poly = top.slice(0);
        for (var j = bot.length - 1; j >= 0; j--) poly.push(bot[j]);
        poly._bb = [bx0, by0, bx1, by1];   // 顺手记录包围盒, 区域裁剪时免去逐点扫描
        return poly;
    }
    function projections(b, cfg) {
        var dx = Math.cos(cfg.dirRad), dy = Math.sin(cfg.dirRad), nx = -dy, ny = dx;
        var cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
        var corners = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]];
        var tmin = 1e18, tmax = -1e18, smin = 1e18, smax = -1e18;
        for (var k = 0; k < 4; k++) {
            var ox = corners[k][0] - cx, oy = corners[k][1] - cy;
            var t = ox * dx + oy * dy, sn = ox * nx + oy * ny;
            if (t < tmin) tmin = t; if (t > tmax) tmax = t;
            if (sn < smin) smin = sn; if (sn > smax) smax = sn;
        }
        var margin = (typeof cfg.marginPx === 'number') ? cfg.marginPx : (cfg.linePx + cfg.gapSparsePx + (cfg.ampPx || 0));
        return { dx: dx, dy: dy, nx: nx, ny: ny, cx: cx, cy: cy, tmin: tmin - margin, tmax: tmax + margin, smin: smin - margin, smax: smax + margin };
    }
    function genParallel(b, cfg) {
        var p = projections(b, cfg), polys = [], ss = p.smin, guard = 0;
        while (ss <= p.smax && guard < 300000) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            if (cfg.light) {
                var phase = 2*Math.PI*ss/lightPeriod(cfg) + (cfg.bandPhase || 0);
                gap = lightGap(cfg, gap, Math.sin(phase*2 + 0.65*Math.sin(phase)));
            }
            var poly = ribbon2(px + p.tmin * p.dx, py + p.tmin * p.dy, px + p.tmax * p.dx, py + p.tmax * p.dy, cfg.linePx / 2);
            if (poly) polys.push(poly);
            ss += (cfg.linePx + gap)*(cfg.weavePitch || 1);
            guard++;
        }
        return polys;
    }
    // 凸多边形与半平面 n·x >= d 相交。用于把每条等宽色带准确裁进切面。
    function clipPlane(poly, nx, ny, d) {
        var out = [], n = poly.length;
        if (!n) return out;
        var a = poly[n-1], da = a[0]*nx + a[1]*ny - d;
        for (var i = 0; i < n; i++) {
            var b = poly[i], db = b[0]*nx + b[1]*ny - d;
            if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
                var t = da / (da - db);
                out.push([a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])]);
            }
            if (db >= 0) out.push(b);
            a = b; da = db;
        }
        return out;
    }
    function genFacet(b, cfg) {
        var p = projections(b, cfg), polys = [], points = 0;
        var pitch = cfg.linePx + cfg.gapMidPx, half = cfg.linePx / 2;
        // 波长控制切面尺度。窄小物件仍有转折，大画幅限制切面的总数量。
        var w = b.x1-b.x0, h = b.y1-b.y0;
        var size = Math.max(pitch*12, Math.sqrt(w*h/210), Math.min(cfg.wavePx || pitch*40, Math.max(w,h)*0.82));
        var height = size * 0.84, inset = cfg.gapDensePx / 2;
        function xy(t, u) { return [p.cx+t*p.dx+u*p.nx, p.cy+t*p.dy+u*p.ny]; }
        function face(a, b2, c2, angle, shade) {
            var tri = [a,b2,c2], facePoly = tri, k;
            // 缝两侧各让半个密隙，避免相邻方向叠成黑边。
            for (k=0; k<3; k++) {
                var v=tri[k], z=tri[(k+1)%3], l=ptDist(v,z);
                var ex=(v[1]-z[1])/l, ey=(z[0]-v[0])/l;
                facePoly=clipPlane(facePoly,ex,ey,v[0]*ex+v[1]*ey+inset);
            }
            var bb = polysBBox([facePoly]);
            if (!bb || bb[2]<b.x0 || bb[0]>b.x1 || bb[3]<b.y0 || bb[1]>b.y1 ||
                gridRectOutside(cfg.regionGrid,bb[0],bb[1],bb[2],bb[3])) return;
            var rad=cfg.dirRad+angle*Math.PI/180, nx=-Math.sin(rad), ny=Math.cos(rad);
            var lo=1e18, hi=-1e18;
            for (k=0;k<facePoly.length;k++) {
                var dot=facePoly[k][0]*nx+facePoly[k][1]*ny;
                lo=Math.min(lo,dot); hi=Math.max(hi,dot);
            }
            var mid=gapFor(b,cfg,(bb[0]+bb[2])/2,(bb[1]+bb[3])/2);
            var gap=mid+(cfg.light || 1)*Math.abs(shade)*((shade<0?cfg.gapDensePx:cfg.gapSparsePx)-mid);
            var step=cfg.linePx+gap, n=Math.max(1,Math.ceil((hi-lo)/step));
            for (k=0;k<n;k++) {
                var d=(hi+lo)/2+(k-(n-1)/2)*step;
                var strip=clipPlane(clipPlane(facePoly,nx,ny,d-half),-nx,-ny,-d-half);
                if (strip.length<3 || Math.abs(signedArea(strip))<cfg.linePx*half) continue;
                points+=strip.length;
                if (points>250000 || polys.length>=60000) throw new Error('折面纹超过安全预算，请加大波长或拆分区域');
                polys.push(strip);
            }
        }
        var angles = [16, 74, -27, -68], shades = [-1, 0.95, -0.35, 0.35];
        for (var j=Math.floor(p.smin/height+0.5); j<=Math.floor(p.smax/height+0.5); j++) {
            var u=(j-0.5)*height;
            for (var i=Math.floor(p.tmin/size+0.5); i<=Math.floor(p.tmax/size+0.5); i++) {
                var t=(i-0.5)*size;
                var vs=[xy(t,u),xy(t+size,u),xy(t+size,u+height),xy(t,u+height)];
                var odd=(i+j)&1;
                var center=xy(t+size*(odd?0.62:0.38),u+height*((i&1)?0.6:0.4));
                for (var f=0; f<4; f++) face(vs[f],vs[(f+1)%4],center,angles[f]+(odd?23:0),shades[f]);
            }
        }
        return polys;
    }
    // 单向波纹按整行同步起伏。流线用慢速相位漂移，双向流线沿脊线镜像展开。
    // 每条带的相邻行共享采样位置；用斜率和行间位移上界预留法向间距。
    function genLightCurves(b, cfg, mode) {
        var p = projections(b,cfg), polys = [], strength = cfg.light;
        var wave = Math.max(8*(cfg.linePx+cfg.gapMidPx),Math.abs(cfg.wavePx || 0));
        var k = 2*Math.PI/wave, amp = Math.min(Math.abs(cfg.ampPx || 0), wave*0.14);
        var pitch = cfg.linePx+cfg.gapMidPx, minPitch=cfg.linePx+cfg.gapDensePx;
        var mirrored=mode==='bilateral', zig=mode==='zigzag', flow=mode==='flow';
        var centerSpan = mirrored ? 1 : 0, slopes=zig?4*amp/wave:amp*k;
        var stepX = zig ? wave/2 : wave/14;
        var start = Math.floor(p.tmin/stepX), end = Math.ceil(p.tmax/stepX);
        var phaseRate = flow ? strength*0.32*k : 0;
        var margin = minPitch*Math.sqrt(1+slopes*slopes)/(1-amp*phaseRate);
        var samples=end-start+1, budget=Math.max(1,Math.ceil((p.smax-p.smin)/pitch));
        if (!zig && samples*budget*2>210000) {
            samples=Math.min(samples,Math.max(12,Math.floor(105000/budget)));
            stepX=(p.tmax-p.tmin)/(samples-1);
        }
        if (samples>490) throw new Error('波形采样超过单条路径预算，请加大波长或拆分区域');
        for (var side=0;side<=centerSpan;side++) {
            var sign=side===0?1:-1;
            var ss=mirrored ? pitch/2 : p.smin;
            for (; ss<=p.smax; ) {
                var sn=sign*ss, px=p.cx+sn*p.nx, py=p.cy+sn*p.ny;
                var signal=Math.cos(1.6*k*ss+(zig?Math.PI/2:0));
                var gap=lightGap(cfg,gapFor(b,cfg,px,py),signal);
                var pts=[], phase=flow?phaseRate*ss:0;
                for(var i=0;i<samples;i++) {
                    var t=zig?(start+i)*stepX:p.tmin+(p.tmax-p.tmin)*i/(samples-1);
                    var f=zig?amp*tri(t/wave):amp*Math.sin(k*t+phase);
                    if (mirrored) {
                        // 两侧共用同一条中心线，外侧逐渐反相。
                        var fade=1-Math.exp(-ss/(wave*0.36));
                        f*=1-strength*fade*(side?2:0.35);
                    }
                    pts.push([px+t*p.dx+f*p.nx, py+t*p.dy+f*p.ny]);
                }
                polys.push(offsetPolyline(pts, cfg.linePx/2*(zig?Math.sqrt(1+slopes*slopes):1)));
                var shrink=mirrored ? strength*(side?2:0.35)*amp/(wave*0.36)*Math.exp(-ss/(wave*0.36)):0;
                ss+=Math.max(margin,(cfg.linePx+gap)*Math.sqrt(1+slopes*slopes))/Math.max(0.2,1-shrink);
            }
        }
        return polys;
    }
    function genFlow(b, cfg) {
        if (cfg.light) return genLightCurves(b,cfg,'flow');
        var p = projections(b, cfg), polys = [], ss = p.smin;
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1, samples = 24;
        while (ss <= p.smax) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / samples;
            for (var i = 0; i <= samples; i++) {
                var t = p.tmin + i * step, f = amp * Math.sin(2 * Math.PI * t / wave);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
        }
        return polys;
    }
    // Keep the original flow's wave in quiet areas. Blend in the tangent
    // modulo pi so a vertical edge cannot reverse a stroke mid-trace.
    function colorDirection(F,cfg,b) {
        var co=Math.cos(cfg.dirRad), si=Math.sin(cfg.dirRad), rate=2*Math.PI/lightPeriod(cfg);
        var slope=Math.min(.65,Math.abs(cfg.ampPx || 0)*rate), power=cfg.light || 0;
        var nx=F.nx, ny=F.ny, sx=nx/F.x1, sy=ny/F.y1;
        return function (x,y) {
            var u=clamp(x*sx-.5,0,nx-1), v=clamp(y*sy-.5,0,ny-1);
            var ix=Math.floor(u), iy=Math.floor(v), a=iy*nx+ix, d=ix+1<nx?1:0;
            var c=iy+1<ny?a+nx:a, f=u-ix, g=v-iy;
            var p=(1-f)*(1-g), q=f*(1-g), r=(1-f)*g, s=f*g;
            var C=F.cos2, S=F.sin2, T=F.tone;
            var tx=p*C[a]+q*C[a+d]+r*C[c]+s*C[c+d];
            var ty=p*S[a]+q*S[a+d]+r*S[c]+s*S[c+d];
            var tone=p*T[a]+q*T[a+d]+r*T[c]+s*T[c+d];
            var along=(x-b.x0)*co+(y-b.y0)*si, across=(y-b.y0)*co-(x-b.x0)*si;
            var base=cfg.dirRad+(.18+.43*power)*tone+
                Math.atan(slope*Math.cos(rate*(along+.24*power*across)+1.2*tone));
            var m=Math.sqrt(tx*tx+ty*ty);
            if (m<.001) return base;
            var angle=.5*Math.atan2(ty,tx);
            var blend=(.78+.19*power)*smooth(m/.50);
            // A near-orthogonal boundary should stay continuous on both sides
            // even when the preferred wave crosses zero.
            var delta=angle-cfg.dirRad;
            delta-=Math.PI*Math.floor(delta/Math.PI+.5);
            if (delta< -1.38) delta+=Math.PI;
            return base+blend*(cfg.dirRad+delta-base);
        };
    }
    function genColorFlow(b,cfg) {
        var F=cfg.colorField, dir=colorDirection(F,cfg,b);
        var pitch=cfg.linePx+cfg.gapMidPx, step=pitch*.58;
        var x0=b.x0-pitch, x1=b.x1+pitch, y0=b.y0-pitch, y1=b.y1+pitch;
        var cols=Math.ceil((x1-x0)/pitch)+3, rows=Math.ceil((y1-y0)/pitch)+3;
        if (cols*rows>1200000) throw Error('顺势流线采样范围过大，请增大中隙或分区生成');
        var bins=[], polys=[], points=0;
        var minDist=Math.max(.91*pitch,cfg.linePx+cfg.gapDensePx), avoid2=minDist*minDist;
        // Keep each row small. ExtendScript becomes very slow on flat
        // arrays with hundreds of thousands of occupied indices.
        function blocked(x,y) {
            var cx=1+Math.floor((x-x0)/pitch), cy=1+Math.floor((y-y0)/pitch);
            for (var row=cy-1;row<=cy+1;row++) for (var j=cx-1;j<=cx+1;j++) {
                var z=bins[row] && bins[row][j]; if (!z) continue;
                for (var i=0;i<z.length;i+=2) {
                    var dx=x-z[i], dy=y-z[i+1];
                    if (dx*dx+dy*dy<avoid2) return true;
                }
            }
            return false;
        }
        function trace(x,y,sign) {
            var out=[], angle=dir(x,y), turn=0;
            for (var j=0;j<900;j++) {
                var diff=dir(x+.5*sign*step*Math.cos(angle),y+.5*sign*step*Math.sin(angle))-angle;
                diff-=Math.PI*Math.floor(diff/Math.PI+.5);
                if (Math.abs(diff)>.85) break;
                diff=clamp(diff,-.25,.25);
                angle+=diff; turn+=Math.abs(diff);
                if (turn>Math.PI*.93) break; // opposite ends must not lap each other
                x=Math.round((x+sign*step*Math.cos(angle))*100000)/100000;
                y=Math.round((y+sign*step*Math.sin(angle))*100000)/100000;
                if (x<x0 || x>x1 || y<y0 || y>y1 || blocked(x,y)) break;
                out.push([x,y]);
            }
            return out;
        }
        // Grow adjacent strokes along local normals, then scan uncovered
        // pockets. Store only accepted samples to avoid stubs blocking a gap.
        function seed(x,y) {
            // Keep integration deterministic across the Photoshop and preview
            // math libraries. Tiny differences otherwise cascade at collisions.
            x=Math.round(x*100000)/100000; y=Math.round(y*100000)/100000;
            if (x<b.x0 || x>b.x1 || y<b.y0 || y>b.y1 || blocked(x,y)) return;
            if (gridRectOutside(cfg.regionGrid,x-pitch,y-pitch,x+pitch,y+pitch)) return;
            var back=trace(x,y,-1), front=trace(x,y,1);
            if (back.length+front.length<4) return;
            var line=back.reverse().concat([[x,y]],front);
            for (var k=0;k<line.length;k++) {
                var pt=line[k], cx=1+Math.floor((pt[0]-x0)/pitch), cy=1+Math.floor((pt[1]-y0)/pitch);
                if (!bins[cy]) bins[cy]=[];
                if (!bins[cy][cx]) bins[cy][cx]=[];
                bins[cy][cx].push(pt[0],pt[1]);
            }
            var simple=rdpOpen(line,Math.min(.06*cfg.linePx,.08*cfg.gapMidPx));
            var poly=offsetPolyline(simple,cfg.linePx/2);
            polys.push(poly); points+=poly.length;
            if (points>250000 || polys.length>60000) throw Error('顺势流线超出路径预算，请提高色差阈值或加大中隙');
            return line;
        }
        function grow(x,y) {
            var first=seed(x,y);
            if (!first) return;
            var queue=[first];
            for (var n=0;n<queue.length;n++) {
                var line=queue[n]; queue[n]=null;
                for (var k=2;k<line.length-1;k+=7) {
                    var p=line[k], angle=dir(p[0],p[1]);
                    var gap=lightGap(cfg,gapFor(b,cfg,p[0],p[1]),cellLight(cfg,p[0],p[1]));
                    var dist=Math.max(minDist+.04*pitch,cfg.linePx+gap);
                    var dx=-dist*Math.sin(angle),dy=dist*Math.cos(angle);
                    for (var s=-1;s<=1;s+=2) {
                        var next=seed(p[0]+s*dx,p[1]+s*dy);
                        if (next) queue.push(next);
                    }
                }
            }
        }
        grow((b.x0+b.x1)/2,(b.y0+b.y1)/2);
        for (var y=b.y0+pitch*.25;y<b.y1;y+=pitch*.78)
            for (var x=b.x0+pitch*.25;x<b.x1;x+=pitch*.78) grow(x,y);
        return polys.length?polys:genFlow(b,cfg);
    }


    function tri(u) { var f = u - Math.floor(u); return f < 0.5 ? 4 * f - 1 : 3 - 4 * f; }
    function parallelFamily(b, cfg, dispFn, samples) {
        var p = projections(b, cfg);
        var polys = [], ss = p.smin, guard = 0;
        while (ss <= p.smax && guard < 300000) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / samples;
            for (var i = 0; i <= samples; i++) {
                var t = p.tmin + i * step, f = dispFn(t);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
            guard++;
        }
        return polys;
    }
    function genWave(b, cfg) {
        if (cfg.light) return genLightCurves(b,cfg,'wave');
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        return parallelFamily(b, cfg, function (t) { return amp * Math.sin(2 * Math.PI * t / wave); }, 24);
    }
    function genZigzag(b, cfg) {
        if (cfg.light) return genLightCurves(b,cfg,'zigzag');
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        return parallelFamily(b, cfg, function (t) { return amp * tri(t / wave); }, 40);
    }
    function branchStep(t,side,cfg,sinBa,pitch) {
        if (!cfg.light) return pitch;
        var u=2*Math.PI*t/lightPeriod(cfg);
        return (cfg.linePx+lightGap(cfg,cfg.gapMidPx,Math.sin(2*u+0.7*Math.sin(u)+side*Math.PI)))/sinBa;
    }
    function genChevron(b, cfg) {
        var p = projections(b, cfg), ba = clamp(cfg.branchAngleRad || (Math.PI / 4), Math.PI/12, Math.PI/2), polys = [];
        polys.push(offsetPolyline([[p.cx + p.tmin * p.dx, p.cy + p.tmin * p.dy], [p.cx + p.tmax * p.dx, p.cy + p.tmax * p.dy]], cfg.linePx / 2));
        var sinBa = Math.sin(ba);
        var pitch = (cfg.linePx + cfg.gapMidPx) / sinBa;
        var L = Math.max(-p.smin, p.smax) / sinBa + cfg.linePx;
        for (var s = 0; s < 2; s++) {
            var ang = cfg.dirRad + (s === 0 ? ba : -ba);
            var vx = Math.cos(ang), vy = Math.sin(ang);
            var startT = p.tmin - L + (s === 0 ? 0 : pitch / 2);
            for (var t = startT; t <= p.tmax + L + pitch; t += branchStep(t, s, cfg, sinBa, pitch)) {
                var S = [p.cx + t * p.dx, p.cy + t * p.dy];
                var rb = ribbon2(S[0], S[1], S[0] + L * vx, S[1] + L * vy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
        }
        return polys;
    }
    function genFeather(b, cfg) {
        var p = projections(b, cfg), ba = clamp(cfg.branchAngleRad || (Math.PI / 4), Math.PI/12, Math.PI/2), polys = [];
        polys.push(offsetPolyline([[p.cx + p.tmin * p.dx, p.cy + p.tmin * p.dy], [p.cx + p.tmax * p.dx, p.cy + p.tmax * p.dy]], cfg.linePx / 2));
        var sinBa = Math.sin(ba);
        var pitch = (cfg.linePx + cfg.gapMidPx) / sinBa;
        var L = Math.max(-p.smin, p.smax) / sinBa + cfg.linePx;
        for (var s = 0; s < 2; s++) {
            var endAngle = Math.min(ba*(1.65-(cfg.light||0)*0.32), Math.PI/2);
            var a0 = cfg.dirRad + (s === 0 ? ba : -ba), a1 = cfg.dirRad + (s === 0 ? endAngle : -endAngle);
            var startT = p.tmin - L + (s === 0 ? 0 : pitch / 2);
            for (var t = startT; t <= p.tmax + L + pitch; t += branchStep(t, s, cfg, sinBa, pitch)) {
                var S = [p.cx + t * p.dx, p.cy + t * p.dy], pts = [];
                for (var i = 0; i <= 8; i++) {
                    var u = i / 8, ang = a0 + (a1 - a0) * u, len = L * u;
                    if (cfg.light) ang+=(s===0?1:-1)*0.11*cfg.light*Math.sin(2*Math.PI*u);
                    pts.push([S[0] + len * Math.cos(ang), S[1] + len * Math.sin(ang)]);
                }
                polys.push(offsetPolyline(pts, cfg.linePx / 2));
            }
        }
        return polys;
    }
    function genBilateral(b, cfg) {
        if (cfg.light) return genLightCurves(b,cfg,'bilateral');
        var p = projections(b, cfg), polys = [], ss = p.smin, amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        var gapBand = cfg.linePx + cfg.gapMidPx;
        while (ss <= p.smax) {
            if (Math.abs(ss) < gapBand / 2) { ss += cfg.linePx + cfg.gapMidPx; continue; }
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / 24;
            for (var i = 0; i <= 24; i++) {
                var t = p.tmin + i * step, f = amp * Math.sin(2 * Math.PI * t / wave);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
        }
        return polys;
    }
    /* 单元类纹样(回纹/人字/蜂巢/碳纤维/鳞片/点阵)的格子尺寸统一由「线宽+中隙」推导。
     * 旧版直接用 wavelength_mm(默认 12mm) 当格子, 600ppi 下格距约 283px,
     * 与其它纹样的基准间距(线宽+净隙≈7px)差 40 倍, 结果就是「只有两三条线」的过疏效果。
     * 现在: 把 wavelength_mm 当作单元尺寸(mm)输入, 换算成基准间距的倍数后夹在 [minMult, maxMult] 内,
     * 既保留参数手感, 又保证与平行纹同一量级的密度。 */
    function unitCellPx(cfg, minMult, maxMult) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var mult = minMult;
        if (cfg.wavePx > 0) mult = cfg.wavePx / pitch;
        if (!(mult > 0)) mult = minMult;
        if (mult < minMult) mult = minMult;
        if (mult > maxMult) mult = maxMult;
        return pitch * mult;
    }
    function genHerringbone(b, cfg) {
        // 单元 = 基准间距的 2~5 倍; 行距 = 单元/2, 斜线间法向净距 ≈ 0.7×行距 ≥ 基准间距
        var p = projections(b, cfg), cell = unitCellPx(cfg, 2, 5), half = cfg.linePx / 2, polys = [];
        var row = p.smin - cell/2;
        while (row <= p.smax + cell) {
            var pts = [], t = p.tmin, up = true;
            while (t < p.tmax + cell / 2) {
                var o = row + (up ? cell / 2 : -cell / 2);
                pts.push([p.cx + t * p.dx + o * p.nx, p.cy + t * p.dy + o * p.ny]);
                t += cell / 2;
                up = !up;
            }
            // 人字纹相邻线段斜率 ±2，转角处按法向线宽补偿。
            if (pts.length >= 2) polys.push(offsetPolyline(pts, half*(cfg.light?Math.sqrt(5):1)));
            var hStep = cell/2;
            if (cfg.light) hStep *= (cfg.linePx+lightGap(cfg,cfg.gapMidPx,Math.cos(4*Math.PI*row/lightPeriod(cfg))))/(cfg.linePx+cfg.gapMidPx);
            row += hStep;
        }
        return polys;
    }
    function genMeander(b, cfg) {
        /* 回纹: 单元 = 基准间距, 行距 = 2×单元 + 基准间距(保证相邻行之间留出净距),
         * 隔行错开一个单元形成咬合。旧版行距=单元, 相邻行的波峰波谷正好重合, 既过疏又会叠线。 */
        var p = projections(b, cfg), half = cfg.linePx / 2, polys = [];
        var pitch = cfg.linePx + cfg.gapMidPx;
        var cell = unitCellPx(cfg, 1, 2.5);
        var rowStep = cell + pitch;              // 行带高 = cell, 行间再留一个基准净距
        var rows = Math.max(1, Math.round((p.smax - p.smin) / rowStep));
        for (var r = 0; r < rows; r++) {
            var o = p.smin + rowStep * (r + 0.5), pts = [], t = p.tmin - cell*2;
            var ph = (r % 2) ? cell : 0;
            if (cfg.light) ph+=cfg.light*cell*0.48*Math.sin(2*Math.PI*o/lightPeriod(cfg));   // 隔行错相
            pts.push([p.cx + (t + ph) * p.dx + o * p.nx, p.cy + (t + ph) * p.dy + o * p.ny]);
            while (t < p.tmax + cell * 2) {
                var s1 = o + cell / 2;
                pts.push([p.cx + (t + ph + cell) * p.dx + s1 * p.nx, p.cy + (t + ph + cell) * p.dy + s1 * p.ny]);
                pts.push([p.cx + (t + ph + cell) * p.dx + (s1 - cell) * p.nx, p.cy + (t + ph + cell) * p.dy + (s1 - cell) * p.ny]);
                pts.push([p.cx + (t + ph + cell * 2) * p.dx + (o - cell / 2) * p.nx, p.cy + (t + ph + cell * 2) * p.dy + (o - cell / 2) * p.ny]);
                pts.push([p.cx + (t + ph + cell * 2) * p.dx + o * p.nx, p.cy + (t + ph + cell * 2) * p.dy + o * p.ny]);
                t += cell * 2;
            }
            polys.push(offsetPolyline(pts, half));
        }
        return polys;
    }
    function genShortCurve(b, cfg) {
        var L = cfg.segLenPx, w = cfg.linePx;
        if (!(L > 0 && w > 0)) throw new Error('short_curve: 线长和线宽必须大于零');
        var p = projections(b, cfg), polys = [];
        var gap = cfg.gapDensePx;
        // Keep one continuous wave phase, but stagger the short segments by half
        // a cell on alternate rows so the column seams never align into empty bands.
        var cut = w + gap, cell = L + cut;
        var bend = Math.min(Math.abs(cfg.ampPx), L * 0.30);
        var slope = Math.PI * bend / cell;
        if (cfg.light) slope*=1+1.36*cfg.light*cell/lightPeriod(cfg);
        var pitch = (w + cfg.gapMidPx) * Math.sqrt(1 + slope * slope);
        // This Lipschitz bound guarantees normal clearance between translated
        // curves, even at the steepest part of a wave. Length no longer sets pitch.
        for (var ss = p.smin - bend, row = 0; ss <= p.smax + bend; ss += pitch, row++) {
            var phase = (row % 2) * cell / 2;
            if (cfg.light) phase+=cfg.light*cell*0.42*Math.sin(4*Math.PI*ss/lightPeriod(cfg));
            var first = Math.floor((p.tmin - phase) / cell) - 1;
            var last = Math.ceil((p.tmax - phase) / cell) + 1;
            for (var j = first; j < last; j++) {
                var pts = [];
                var samples = cfg.light ? 10 : 24;
                for (var k = 0; k <= samples; k++) {
                    var t = j * cell + phase + cut / 2 + L * k / samples;
                    var sn = ss + bend * Math.sin(Math.PI * t / cell + (cfg.light||0)*0.68*Math.sin(2*Math.PI*t/lightPeriod(cfg)));
                    pts.push([p.cx + t * p.dx + sn * p.nx, p.cy + t * p.dy + sn * p.ny]);
                }
                polys.push(offsetPolyline(pts, w / 2));
            }
        }
        return polys;
    }
    function resolveCoord(v, totalPx, scale) { return (typeof v !== 'number') ? totalPx / 2 : (v <= 1 ? v * totalPx : v * scale); }

    /* ---------------- 中心 / 弧形 / 旋转纹 ---------------- */
    function maxDistFrom(b, cx, cy) {
        var corners = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]], R = 0;
        for (var k = 0; k < 4; k++) { var dx = corners[k][0] - cx, dy = corners[k][1] - cy; var d = Math.sqrt(dx * dx + dy * dy); if (d > R) R = d; }
        return R;
    }
    function withDir(cfg, ang) { var o = {}; for (var k in cfg) o[k] = cfg[k]; o.dirRad = ang; return o; }
    // 圆弧分段数按弦高(0.25px)计算, 不再固定 400 段, 大半径时点数可减到 1/3
    function arcSegments(r) {
        var target = 0.25, rr = Math.max(r, target);
        var c = 1 - target / rr; if (c > 1) c = 1; if (c < -1) c = -1;
        var seg = Math.ceil(Math.PI / Math.acos(c));
        if (!isFinite(seg) || seg < 24) seg = 24;
        if (seg > 240) seg = 240;
        return seg;
    }
    function circleRibbon(cx, cy, r, half) {
        var seg = arcSegments(r);
        var pts = [];
        for (var i = 0; i <= seg; i++) { var th = i / seg * 2 * Math.PI; pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)]); }
        var poly = offsetPolyline(pts, half);
        poly._bb = [cx - r - half, cy - r - half, cx + r + half, cy + r + half];
        return poly;
    }
    function ellipseRibbon(cx, cy, rx, ry, rot, half) {
        var seg = arcSegments(Math.max(rx, ry));
        var pts = [], cr = Math.cos(rot), sr = Math.sin(rot);
        for (var i = 0; i <= seg; i++) {
            var th = i / seg * 2 * Math.PI, x = rx * Math.cos(th), y = ry * Math.sin(th);
            pts.push([cx + x * cr - y * sr, cy + x * sr + y * cr]);
        }
        return offsetPolyline(pts, half);
    }
    function wedge(cx, cy, r0, R, th, linePx) {
        var d0 = linePx / (2 * r0), d1 = linePx / (2 * R);
        return [[cx + r0 * Math.cos(th - d0), cy + r0 * Math.sin(th - d0)], [cx + R * Math.cos(th - d1), cy + R * Math.sin(th - d1)], [cx + R * Math.cos(th + d1), cy + R * Math.sin(th + d1)], [cx + r0 * Math.cos(th + d0), cy + r0 * Math.sin(th + d0)]];
    }
    function genFan(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, R = maxDistFrom(b, cx, cy) + cfg.linePx + cfg.gapSparsePx;
        var r0 = cfg.innerRadiusPx > 0 ? Math.max(cfg.innerRadiusPx, cfg.linePx) : cfg.linePx;
        if (r0 >= R) return [];
        var arc = clamp(cfg.fanArcRad || 2*Math.PI, 0.001, 2*Math.PI), base = cfg.dirRad - arc / 2;
        var full = arc >= 2*Math.PI - 1e-8;
        var target = cfg.linePx + cfg.gapDensePx;
        var n = Math.max(1, Math.floor(arc * r0 / target)), step = arc / n, polys = [];
        function fill(a0, a1, depth) {
            if (depth >= 16) return;
            var mid = (a0 + a1) / 2;
            // A new branch starts where its nearest neighbour has enough room.
            var start = Math.max(r0, 2 * target / (a1 - a0));
            if (cfg.light) {
                var ray = 6*(mid-cfg.dirRad);
                var separation=lightGap(cfg,cfg.gapMidPx,Math.cos(ray));
                mid+=0.095*cfg.light*(a1-a0)*Math.sin(ray);
                start=Math.max(r0,(cfg.linePx+separation)/Math.min(mid-a0,a1-mid));
            }
            if (start >= R) return;
            polys.push(wedge(cx, cy, start, R, mid, cfg.linePx));
            fill(a0, mid, depth + 1);
            fill(mid, a1, depth + 1);
        }
        for (var i = 0; i < (full ? n : n+1); i++)
            polys.push(wedge(cx, cy, r0, R, base + step * i, cfg.linePx));
        for (var j = 0; j < n; j++) fill(base + step * j, base + step * (j + 1), 0);
        return polys;
    }
    function genConcentric(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, R = maxDistFrom(b, cx, cy) + cfg.linePx, polys = [];
        var r = cfg.innerRadiusPx + cfg.linePx / 2, guard = 0; if (r < cfg.linePx) r = cfg.linePx;
        var freq=4*Math.PI/lightPeriod(cfg), focus=cfg.focus || 0;
        while (r < R && guard < 100000) {
            var pulse=Math.sin(freq*r + focus*2.1);
            // 涟漪保留三个波源，侧波在主波间分组出现，避免整片三重交叠。
            var keep=!cfg.light || !focus || (guard+(focus>0?1:0))%3===0 || pulse>1.6-1.25*cfg.light;
            if (keep) polys.push(circleRibbon(cx, cy, r, cfg.linePx / 2));
            r+=cfg.linePx+lightGap(cfg,cfg.gapMidPx,pulse);
            guard++;
        }
        return polys;
    }
    function genRipple(b, cfg) {
        var d = cfg.wavePx || 40, polys = [];
        for (var k = -1; k <= 1; k++) {
            var cc = {}; for (var key in cfg) cc[key] = cfg[key];
            if (cfg.light) {
                cc.focus=k;
                d=Math.min(cfg.wavePx || 40,Math.max(b.x1-b.x0,b.y1-b.y0)*0.37);
            }
            cc.cxPx = cfg.cxPx + k * d * Math.cos(cfg.dirRad);
            cc.cyPx = cfg.cyPx + k * d * Math.sin(cfg.dirRad);
            polys = polys.concat(genConcentric(b, cc));
        }
        return polys;
    }
    function genVortex(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, pitch = cfg.linePx + cfg.gapMidPx;
        var R = maxDistFrom(b,cx,cy) + 2*pitch, start = cfg.innerRadiusPx + cfg.linePx;
        // 双臂各自每圈前进两个节距，按半径控制弦误差。分段共用接缝法线。
        var grow = pitch/Math.PI, polys = [], total = 0;
        for (var arm=0; arm<2; arm++) {
            var top=[], bottom=[], r=start, th=cfg.dirRad+arm*Math.PI;
            while (r <= R) {
                if (cfg.light) {
                    // 两臂使用同一径向速度场，相差半圈，疏密光带随半径推进。
                    var band = Math.sin(4*Math.PI*(r-start)/lightPeriod(cfg));
                    grow=(cfg.linePx+lightGap(cfg,cfg.gapMidPx,band))/Math.PI;
                }
                var co=Math.cos(th), si=Math.sin(th);
                var h=cfg.linePx/(2*Math.sqrt(r*r+grow*grow));
                var nx=h*(r*co+grow*si), ny=h*(r*si-grow*co);
                var x=cx+r*co, y=cy+r*si;
                top.push([x+nx,y+ny]); bottom.push([x-nx,y-ny]);
                if (top.length===480 || r===R) {
                    if (top.length>=2) {
                        var strip=top.concat(bottom.slice(0).reverse()), bb=polysBBox([strip]);
                        if (!gridRectOutside(cfg.regionGrid,bb[0],bb[1],bb[2],bb[3])) {
                            total+=strip.length;
                            if (total>250000) throw new Error('涡旋纹超过安全预算，请增大线距或拆分区域');
                            polys.push(strip);
                        }
                    }
                    if (r===R) break;
                    top=[top[top.length-1]]; bottom=[bottom[bottom.length-1]];
                }
                var dt=Math.min(0.26,Math.sqrt(0.64*cfg.linePx/r),(R-r)/grow);
                if (!(dt>0)) break;
                th+=dt; r=Math.min(R,r+grow*dt);
            }
        }
        return polys;
    }
    function genPetal(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, R = maxDistFrom(b, cx, cy) * 0.8;
        var n = cfg.petalCount || 14, w = cfg.ampPx || (cfg.linePx * 3); if (w < cfg.linePx) w = cfg.linePx;
        var polys = [];
        var inner = Math.min(R * 0.24, Math.max(cfg.linePx * 2, (cfg.linePx + cfg.gapMidPx) * 2));
        var mid = (R + inner) / 2, petalRadius = (R - inner) / 2;
        for (var k = 0; k < n; k++) {
            var ang = k * 2 * Math.PI / n;
            if (cfg.light) {
                ang+=cfg.dirRad;
                var lobe=0.5+0.5*Math.cos(3*ang+0.7);
                var reach=petalRadius*(1+cfg.light*(0.24*lobe-0.09));
                var breadth=w*(1+cfg.light*(0.24-0.47*lobe));
                var center=inner+reach;
                polys.push(ellipseRibbon(cx+center*Math.cos(ang),cy+center*Math.sin(ang),reach,breadth,ang,cfg.linePx/2));
                // 只在空间足够的花瓣中保留一根短花脉。
                var clearance=cfg.linePx+cfg.gapDensePx;
                if (breadth>1.6*clearance && lobe<0.55*cfg.light && reach>3*clearance) {
                    var low=center-reach*0.4, high=center+reach*0.6;
                    polys.push(ribbon2(cx+low*Math.cos(ang),cy+low*Math.sin(ang),cx+high*Math.cos(ang),cy+high*Math.sin(ang),cfg.linePx/2));
                }
            } else polys.push(ellipseRibbon(cx + mid * Math.cos(ang), cy + mid * Math.sin(ang), petalRadius, w, ang, cfg.linePx / 2));
        }
        polys.push(circleRibbon(cx, cy, inner * 0.7, cfg.linePx / 2));
        return polys;
    }

    /* ---------------- 网格 / 几何 / 材料感纹 ---------------- */
    function genLattice(b,cfg,angles) {
        var out=[];
        for (var k=0;k<angles.length;k++) {
            var cc=withDir(cfg,cfg.dirRad+angles[k]);
            cc.bandPhase=k*Math.PI/angles.length;
            if (cfg.light) {
                // 多向交织仅调各自线族的节奏。三向网格的光带错开，避免同时进入密区。
                cc.wavePx=lightPeriod(cfg)*(1+0.12*k*cfg.light);
                // 两、三族排线叠加需增大网格单元，保留菱形、三角形的透空面积。
                cc.weavePitch=1+cfg.light*(angles.length===3?1.05:0.55);
            }
            out=out.concat(genParallel(b,cc));
        }
        return out;
    }
    function genDiamond(b, cfg) { return genLattice(b,cfg,[Math.PI/4,-Math.PI/4]); }
    function genTriLattice(b, cfg) { return genLattice(b,cfg,[0,Math.PI/3,-Math.PI/3]); }
    function hexRibbon(cx, cy, r, half, joined) {
        var pts = [];
        for (var i = 0; i < 6; i++) { var th = Math.PI / 6 + i * Math.PI / 3; pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)]); }
        if (joined) return joinedLoop(pts,half);
        pts.push([pts[0][0], pts[0][1]]);
        return offsetPolyline(pts, half);
    }
    function genHex(b, cfg) {
        /* 蜂巢: 格子半径 = 基准间距的 1~4 倍; 六边形按比例内缩, 使相邻六边形之间留出净隙
         * (旧版半径 = wavelength/2 = 6mm, 且相邻六边形共用边会叠线)。 */
        var pitch = cfg.linePx + cfg.gapMidPx;
        var r = unitCellPx(cfg, 1, 3);
        var e = r - (pitch + cfg.linePx / 2) / Math.sqrt(3);   // 内缩量, 格间净距 ≈ 基准净隙(含线宽余量)
        if (e < r * 0.45) e = r * 0.45;
        var half = cfg.linePx / 2, polys = [], dx = Math.sqrt(3) * r, dy = 1.5 * r, row = 0;
        for (var y = b.y0 - dy; y < b.y1 + dy; y += dy) {
            var off = (row % 2) * dx / 2;
            for (var x = b.x0 - dx + off; x < b.x1 + dx; x += dx) {
                if (!cfg.light) { polys.push(hexRibbon(x,y,e,half)); continue; }
                if (gridRectOutside(cfg.regionGrid,x-r,y-r,x+r,y+r)) continue;
                var glow=cellLight(cfg,x-b.x0,y-b.y0);
                var radius=e*(1-cfg.light*0.12*(1-glow));
                polys.push(hexRibbon(x,y,radius,half,true));
                // 蜂房内的短棱沿三条对角线切换，保留外围六条边。
                var len=radius*0.866-(cfg.linePx+cfg.gapDensePx);
                if (len>=half && glow>1-1.65*cfg.light) {
                    var a=Math.round((1+glow)*1.15)*Math.PI/3;
                    var vx=len*Math.cos(a), vy=len*Math.sin(a);
                    polys.push(ribbon2(x-vx,y-vy,x+vx,y+vy,half));
                }
            }
            row++;
        }
        return polys;
    }
    /* 三角菱格纹: 正倒三角咬合成菱形, 菱形内再套内缩菱形(更细的线条), 菱形连续铺满区域。
     * 用于卡牌边框/边饰带: 单元 = 基准间距的 3~6 倍; 轮廓按半净隙内缩, 内圈每 2 倍基准间距一圈,
     * 水平对角线在每个内圈顶点处自动断开, 保证处处留出基准净距。 */
    function genDiamondTri(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var d = unitCellPx(cfg, 3, 6);                                   // 菱形半对角线
        var half = cfg.linePx / 2;
        var innerW = Math.max(cfg.minLinePx || cfg.linePx, cfg.linePx * 0.7);   // 格内细线宽(不低于最小线宽)
        var polys = [], rows = 0, y = b.y0 - d;
        while (y < b.y1 + d) {
            var off = (rows % 2) ? d : 0;
            for (var x = b.x0 - d + off; x < b.x1 + d; x += d * 2) {
                var e = d - pitch / 2;                                   // 轮廓按半净隙内缩, 相邻菱形之间留净距
                if (e < d * 0.3) e = d * 0.3;
                var cross=cfg.light && cellLight(cfg,x-b.x0,y-b.y0)>1-cfg.light;
                if (cfg.light) e-=cfg.light*pitch*0.24;
                var c = [[x, y - e], [x + e, y], [x, y + e], [x - e, y]];
                polys.push(cfg.light ? joinedLoop(c,half) : offsetPolyline(c.concat([c[0]]), half));
                var cuts = [];                                           // 内圈顶点处需要让开的区间
                for (var k = 1; k <= 2; k++) {
                    var ek = e - k * 2 * pitch;
                    if (ek < e * 0.25) break;
                    cuts.push([x - ek - pitch, x - ek + pitch]);
                    cuts.push([x + ek - pitch, x + ek + pitch]);
                    var ck = [[x, y - ek], [x + ek, y], [x, y + ek], [x - ek, y]];
                    polys.push(cfg.light ? joinedLoop(ck,innerW/2) : offsetPolyline(ck.concat([ck[0]]), innerW / 2));
                }
                var segs = [[x - e, x + e]];                             // 正倒三角: 水平对角线(避开内圈)
                for (var ci = 0; ci < cuts.length; ci++) {
                    var keep = [], a0 = cuts[ci][0], a1 = cuts[ci][1];
                    for (var si = 0; si < segs.length; si++) {
                        var s0 = segs[si][0], s1 = segs[si][1];
                        if (a1 <= s0 || a0 >= s1) { keep.push([s0, s1]); continue; }
                        if (a0 > s0) keep.push([s0, a0]);
                        if (a1 < s1) keep.push([a1, s1]);
                    }
                    segs = keep;
                }
                for (var sj = 0; sj < segs.length; sj++) {
                    if (segs[sj][1] - segs[sj][0] < pitch) continue;      // 过短的段不要
                    var axis=cross?[[x,y+segs[sj][0]-x],[x,y+segs[sj][1]-x]]:[[segs[sj][0],y],[segs[sj][1],y]];
                    polys.push(offsetPolyline(axis,half));
                }
            }
            y += d; rows++;
        }
        return polys;
    }
    /* 辐射摩尔纹: 2~3 组圆心微错位、相位微错开的放射线族叠加, 线间交叉形成放射状摩尔条纹,
     * 压纹反光时呈现极光式流动感。适合大面积背景/夜空。
     * 未指定内径时: 外层起始半径按区域大小取 1/4(保证外缘线距不过疏), 内圈用「逐层分叉」收束 ——
     * 每向内一层线条数减半、角间距不变, 一层层接到圆心, 中心只留极小的一点空白。
     * 这样既不会留大片圆形空白(1200ppi 的 BG 层实测半径 583px ≈ 12mm, 直径接近卡宽一半),
     * 也不会像"线条直通圆心"那样把中心糊成一大块实黑。
     * 显式指定 inner_radius_mm 时按指定值留空, 不做分叉。 */
    function genMoireRadial(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var R0 = maxDistFrom(b, cfg.cxPx, cfg.cyPx) + cfg.linePx + cfg.gapSparsePx;
        var autoInner = !(cfg.innerRadiusPx > 0);
        var r0 = autoInner ? Math.max(R0 * 0.25, pitch * 6) : Math.max(cfg.innerRadiusPx, cfg.linePx);
        if (r0 > R0 * 0.7) r0 = R0 * 0.7;
        var dtheta = (cfg.linePx + cfg.gapDensePx) / r0;                 // 内半径处角间距 ≈ 密区中心距
        var n = Math.floor(2 * Math.PI / dtheta);
        if (n < 24) n = 24;
        if (n > 720) n = 720;
        var amp = (cfg.ampPx && cfg.ampPx > 0) ? Math.max(cfg.ampPx, cfg.linePx * 2) : Math.max(cfg.linePx * 3, pitch * 2);   // 圆心错位量 → 决定摩尔条纹疏密
        var groups = [[0, 0], [1, 0], [0.34, 0.94]];
        var step = 2 * Math.PI / n;
        var polys = [];
        for (var g = 0; g < groups.length; g++) {
            var cx = cfg.cxPx + groups[g][0] * amp, cy = cfg.cyPx + groups[g][1] * amp;
            if (cfg.light) {
                var tilt=cfg.dirRad+0.35*cfg.light*g;
                cx=cfg.cxPx+amp*(groups[g][0]*Math.cos(tilt)-groups[g][1]*Math.sin(tilt));
                cy=cfg.cyPx+amp*(groups[g][1]*Math.cos(tilt)+groups[g][0]*Math.sin(tilt));
            }
            var Rg = maxDistFrom(b, cx, cy) + cfg.linePx + cfg.gapSparsePx;
            var ph = g / (groups.length * n);                            // 每组相位微错开, 避免完全重合
            /* 一层射线: 条数 m, 半径区间 [rIn, rOut], 角度取上一层的相邻两条中间(2^k 间隔) */
            function pushFan(k, m, rIn, rOut) {
                if (m < 1 || rOut <= rIn) return;
                var span = Math.pow(2, k), off = (span - 1) / 2;
                for (var j = 0; j < m; j++) {
                    var th = (j * span + off + ph) * step;
                    if (cfg.light) {
                        var beat=5*(th-cfg.dirRad)+2.0943951*g;
                        th+=0.033*cfg.light*Math.sin(beat);
                        if (g>0 && Math.cos(beat)<-1+0.7*cfg.light && j%2) continue;
                    }
                    var d0 = cfg.linePx / (2 * rIn), d1 = cfg.linePx / (2 * rOut);
                    polys.push([
                        [cx + rIn * Math.cos(th - d0), cy + rIn * Math.sin(th - d0)],
                        [cx + rOut * Math.cos(th - d1), cy + rOut * Math.sin(th - d1)],
                        [cx + rOut * Math.cos(th + d1), cy + rOut * Math.sin(th + d1)],
                        [cx + rIn * Math.cos(th + d0), cy + rIn * Math.sin(th + d0)]
                    ]);
                }
            }
            pushFan(0, n, r0, Rg);                                       // 外层: n 条, r0 → 区域外缘
            if (autoInner) {
                var rHi = r0, m = Math.floor(n / 2), k = 1;
                while (m >= 3 && k < 12) {
                    var rLo = Math.max(rHi / 2, cfg.linePx * 1.5);
                    pushFan(k, m, rLo, rHi);
                    if (rLo <= cfg.linePx * 1.5) break;
                    rHi = rLo; m = Math.floor(m / 2); k++;
                }
            }
        }
        return polys;
    }
    // 格内排线必须止于各自边界，尤其在主方向不为 0° 时不能跨格叠黑。
    function hatchBox(out,box,cfg,angle,gap) {
        var inset=cfg.gapDensePx/2, half=cfg.linePx/2;
        var l=box.x0+inset, r=box.x1-inset, top=box.y0+inset, bottom=box.y1-inset;
        if (l>=r || top>=bottom || gridRectOutside(cfg.regionGrid,l,top,r,bottom)) return;
        var poly=[[l,top],[r,top],[r,bottom],[l,bottom]], nx=-Math.sin(angle), ny=Math.cos(angle);
        var center=((l+r)*nx+(top+bottom)*ny)/2;
        var extent=(r-l)*Math.abs(nx)+(bottom-top)*Math.abs(ny);
        var pitch=cfg.linePx+gap, n=Math.max(1,Math.floor((extent+gap)/pitch));
        for (var k=0;k<n;k++) {
            var d=center+(k-(n-1)/2)*pitch;
            var strip=clipPlane(clipPlane(poly,nx,ny,d-half),-nx,-ny,-d-half);
            if (strip.length>=3 && Math.abs(signedArea(strip))>cfg.linePx*half) out.push(strip);
            if (out.length>60000) throw new Error('格内排线超过安全预算，请拆分区域');
        }
    }
    function genChecker(b, cfg) {
        var cell = cfg.wavePx || 24, polys = [], r = 0;
        if (!(cell>0)) throw new Error('棋盘纹波长必须大于零');
        if (cfg.light) cell=Math.max(6*(cfg.linePx+cfg.gapMidPx),Math.min(cell,Math.max(b.x1-b.x0,b.y1-b.y0)*0.4));
        for (var y = b.y0; y < b.y1; y += cell) {
            var c2 = 0;
            for (var x = b.x0; x < b.x1; x += cell) {
                var cb = { x0: x, y0: y, x1: Math.min(x + cell, b.x1), y1: Math.min(y + cell, b.y1) };
                var cc = withDir(cfg, cfg.dirRad + (((r + c2) % 2 === 0) ? 0 : Math.PI / 2));
                if (cfg.light) {
                    var tilt=Math.sin(1.1*(r+c2)+0.6);
                    hatchBox(polys,cb,cfg,cc.dirRad+cfg.light*0.43*tilt,lightGap(cfg,cfg.gapMidPx,(r+c2)%2?1:-1));
                    c2++;
                    continue;
                }
                cc.gradientAxis = 'none'; cc.marginPx = 0;
                polys = polys.concat(genParallel(cb, cc));
                c2++;
            }
            r++;
        }
        return polys;
    }
    function genCarbon(b, cfg) {
        // Short diagonal fibres: the old square grid used dash length as row spacing,
        // leaving large empty bands. Pack rows by physical line width + net gap.
        var pitch = cfg.linePx + cfg.gapMidPx;
        var L = Math.min(cfg.segLenPx || pitch * 4, pitch * 4);
        var cell = L + cfg.gapMidPx;
        if (cfg.light) {
            // 碳纤维按 2/2 斜纹组织排列短束，斜向高光沿着织纹移动。
            var out=[], block=Math.max(3*pitch,cell), rowIndex=0;
            for (var by=b.y0;by<b.y1;by+=block,rowIndex++) {
                var colIndex=0;
                for (var bx=b.x0;bx<b.x1;bx+=block,colIndex++) {
                    var over=(colIndex+rowIndex)%4<2;
                    var signal=cellLight(cfg,bx-b.x0,by-b.y0);
                    var slant=cfg.dirRad+Math.PI/4+(over?0:Math.PI/2)+0.17*cfg.light*signal;
                    hatchBox(out,{x0:bx,x1:bx+block,y0:by,y1:by+block},cfg,slant,
                        lightGap(cfg,cfg.gapMidPx,(over?1:-1)*0.7+0.45*signal));
                }
            }
            return out;
        }
        var p = projections(b, withDir(cfg, cfg.dirRad + Math.PI / 4));
        var polys = [], row = 0;
        for (var ss = p.smin; ss <= p.smax; ss += pitch) {
            var phase = (row % 2) * cell / 2;
            for (var t = p.tmin - cell + phase; t < p.tmax; t += cell) {
                var x = p.cx + t * p.dx + ss * p.nx, y = p.cy + t * p.dy + ss * p.ny;
                var rb = ribbon2(x, y, x + L * p.dx, y + L * p.dy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
            row++;
        }
        return polys;
    }
    function genScale(b, cfg) {
        // Smaller overlapping scales keep the rows visually continuous.
        var cell = unitCellPx(cfg, 2, 3), half = cfg.linePx / 2, polys = [], row = 0;
        var rr = cell * 0.36, rOut = rr + half;
        /* 单位弧只算一次(每片鳞的弧角度相同) */
        var uc = new Array(17), us = new Array(17);
        for (var u = 0; u <= 16; u++) { var th0 = Math.PI + Math.PI * u / 16; uc[u] = Math.cos(th0); us[u] = Math.sin(th0); }
        var G = cfg.regionGrid;
        for (var y = b.y0; y < b.y1+(cfg.light?cell:0); y += cell * 0.65) {
            var off = (row % 2) * cell / 2;
            for (var x = b.x0 + off-(cfg.light?cell:0); x < b.x1+(cfg.light?cell:0); x += cell) {
                /* 区域外元素直接不生成(与裁剪阶段丢弃等价, 不改变输出); 大稀疏区域能省近一半 */
                if (G && gridRectOutside(G, x-rOut-half, y-rOut-half-(cfg.light?rr*0.27:0), x+rOut+half, y+half)) continue;
                var pts = [];
                var glow=cfg.light ? cfg.light*cellLight(cfg,x-b.x0,y-b.y0) : 0;
                // 保持弧端不动，在鳞片内部移动弧顶。亮带两侧的切向相反。
                for (var i=0;i<=16;i++) {
                    var tilt=glow*0.33*us[i]*us[i];
                    pts.push([x+rr*(uc[i]+tilt),y+rr*us[i]*(1+0.27*glow)]);
                }
                polys.push(offsetPolyline(pts, half));
            }
            row++;
        }
        return polys;
    }
    function genDash(b, cfg) {
        var p = projections(b, cfg), dash = cfg.segLenPx || 12, gap = cfg.gapMidPx;
        var cell = dash + gap, polys = [], ss = p.smin, row = 0;
        if (!(dash>0)) throw new Error('短线长度必须大于零');
        while (ss <= p.smax) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny, g = gapFor(b, cfg, px, py);
            var phase = (row % 2) * cell / 2;
            if (cfg.light) {
                var band=2*Math.PI*ss/lightPeriod(cfg);
                phase+=cell*0.46*cfg.light*Math.sin(band);
                g=lightGap(cfg,g,Math.cos(2*band));
            }
            for (var t = p.tmin - cell + phase; t < p.tmax; t += cell) {
                var shorten=cfg.light ? dash*0.34*cfg.light*(0.5+0.5*Math.sin(band+2*Math.PI*t/lightPeriod(cfg))) : 0;
                var e = Math.min(t + dash-shorten, p.tmax);
                var rb = ribbon2(px + t * p.dx, py + t * p.dy, px + e * p.dx, py + e * p.dy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
            ss += cfg.linePx + g;
            row++;
        }
        return polys;
    }
    function genDots(b, cfg) {
        /* 点阵: 网格步距 = 基准间距的 2~4 倍(旧版 = wavelength = 12mm);
         * 点半径按网格与净隙自动收敛, 保证相邻点之间留出净距。 */
        var pitch = cfg.linePx + cfg.gapMidPx;
        var cell = unitCellPx(cfg, 2, 3);
        var r = cfg.ampPx || cfg.linePx * 3;
        var rMax = (cell - cfg.gapMidPx) / 2 - cfg.linePx / 2;   // 相邻点外轮廓保留中隙
        if (rMax < cfg.linePx / 2) rMax = cfg.linePx / 2;
        if (r > rMax) r = rMax;
        if (r < cfg.linePx / 2) r = cfg.linePx / 2;
        var half = cfg.linePx / 2, polys = [], row = 0;
        var G = cfg.regionGrid;
        if (!(cell > 0) || !isFinite(cell) || !isFinite(r) || !isFinite(half)) throw new Error('点阵参数无效');
        var template = circleRibbon(0, 0, r, half), nodeCount = template.length;
        var rings=[template];
        if (cfg.light) {
            // 用九档不同半径的空心圆形成光带，线宽不随半径缩放。
            var minR=Math.min(r,Math.max((cfg.gapDensePx+cfg.linePx)/2,r*0.54));
            for (var level=1;level<=8;level++) rings.push(circleRibbon(0,0,r-(r-minR)*cfg.light*level/8,half));
        }
        var candidateCount = 0, candidateRow = 0;
        plog('点阵预检: 步距=' + cell.toFixed(3) + 'px 单点节点=' + nodeCount + ' 预算=250000节点');
        for (var yy = b.y0; yy < b.y1+(cfg.light?r+half:0); yy += cell) {
            var phase = (candidateRow % 2) * cell / 2;
            for (var xx = b.x0 + phase; xx < b.x1+(cfg.light?r+half:0); xx += cell) {
                if (G && gridRectOutside(G, xx-r-half, yy-r-half, xx+r+half, yy+r+half)) continue;
                candidateCount++;
                if (candidateCount * nodeCount > 250000 || candidateCount > 60000)
                    throw new Error('点阵预检超过安全预算: 至少 ' + candidateCount + ' 个候选点 / ' + (candidateCount*nodeCount) + ' 节点。请缩小本层区域、分区域生成或手动加大间距；未自动改变疏密、未截断纹样。边界候选按保守预算计入。');
            }
            candidateRow++;
            if (candidateRow % 32 === 0) plog('点阵预检进度: 行=' + candidateRow + ' 候选=' + candidateCount);
        }
        plog('点阵预检通过: 候选=' + candidateCount + ' 节点上限=' + (candidateCount*nodeCount));
        for (var y = b.y0; y < b.y1+(cfg.light?r+half:0); y += cell) {
            var off = (row % 2) * cell / 2;
            for (var x = b.x0 + off; x < b.x1+(cfg.light?r+half:0); x += cell) {
                if (G && gridRectOutside(G, x - r - half, y - r - half, x + r + half, y + r + half)) continue;
                var dot = [];
                if (cfg.light) template=rings[Math.round(4+4*cellLight(cfg,x-b.x0,y-b.y0))];
                for (var di = 0; di < template.length; di++) dot.push([x + template[di][0], y + template[di][1]]);
                dot._bb = [x-r-half, y-r-half, x+r+half, y+r+half];
                polys.push(dot);
            }
            row++;
        }
        return polys;
    }

    /* ---------------- 同心等距轮廓 (contour) ---------------- */
    function signedArea(poly) {
        var a = 0, n = poly.length;
        for (var i = 0; i < n; i++) { var j = (i + 1) % n; a += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1]; }
        return a / 2;
    }
    function pointInPoly(pt, poly) {
        var inside = false, n = poly.length, j = n - 1;
        for (var i = 0; i < n; i++) {
            if (((poly[i][1] > pt[1]) !== (poly[j][1] > pt[1])) &&
                (pt[0] < (poly[j][0] - poly[i][0]) * (pt[1] - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]))
                inside = !inside;
            j = i;
        }
        return inside;
    }
    /* 区域裁剪：按网格登记轮廓边，用逐行奇偶判断整格内外。带边的格子保守保留，
     * 由 Photoshop 组矢量蒙版精确裁切，避免用离散采样点猜测线段是否穿过细小区域。 */
    function buildParityGrid(subs, cellPx) {
        var bb = subsBBox(subs);
        if (!bb) return null;
        var cell = Math.max(4, cellPx || 12);
        var cols = Math.max(1, Math.ceil((bb[2] - bb[0]) / cell) + 1);
        var rows = Math.max(1, Math.ceil((bb[3] - bb[1]) / cell) + 1);
        // ExtendScript slows dramatically for large flat arrays; coarsening the index
        // does not simplify the actual boundary segments used by parity queries.
        while ((cols + 1) * (rows + 1) > 65536) {
            cell *= 1.25;
            cols = Math.max(1, Math.ceil((bb[2] - bb[0]) / cell) + 1);
            rows = Math.max(1, Math.ceil((bb[3] - bb[1]) / cell) + 1);
        }
        var cellEdges = new Array(cols * rows);
        var rowSegs = new Array(rows), i;
        for (i = 0; i < rows; i++) rowSegs[i] = null;
        function addEdge(ax, ay, bx, by) {
            if (ay !== by) {   // 水平段不参与水平射线
                var r0 = Math.max(0, Math.floor((Math.min(ay, by) - bb[1]) / cell));
                var r1 = Math.min(rows - 1, Math.floor((Math.max(ay, by) - bb[1]) / cell));
                for (var r = r0; r <= r1; r++) {
                    if (!rowSegs[r]) rowSegs[r] = [];
                    rowSegs[r].push(ax, ay, bx, by);
                }
            }
            var x0 = (ax - bb[0]) / cell, y0 = (ay - bb[1]) / cell;
            var x1 = (bx - bb[0]) / cell, y1 = (by - bb[1]) / cell;
            var cx = Math.floor(x0), cy = Math.floor(y0);
            var ex = Math.floor(x1), ey = Math.floor(y1);
            var dx = x1 - x0, dy = y1 - y0;
            var stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1;
            var tMaxX = 1e18, tMaxY = 1e18, tDeltaX = 1e18, tDeltaY = 1e18;
            if (dx !== 0) { tDeltaX = Math.abs(1 / dx); tMaxX = (dx > 0 ? (cx + 1 - x0) : (x0 - cx)) * tDeltaX; }
            if (dy !== 0) { tDeltaY = Math.abs(1 / dy); tMaxY = (dy > 0 ? (cy + 1 - y0) : (y0 - cy)) * tDeltaY; }
            var guard = 0;
            var maxSteps = Math.abs(ex - cx) + Math.abs(ey - cy) + 1;
            while (guard++ < maxSteps) {
                if (cx >= 0 && cy >= 0 && cx < cols && cy < rows) {
                    var gi = cy * cols + cx;
                    if (!cellEdges[gi]) cellEdges[gi] = [];
                    cellEdges[gi].push(ax, ay, bx, by);
                }
                if (cx === ex && cy === ey) break;
                if (cy === ey || (cx !== ex && tMaxX < tMaxY)) { cx += stepX; tMaxX += tDeltaX; }
                else { cy += stepY; tMaxY += tDeltaY; }
            }
        }
        for (var p = 0; p < subs.length; p++) {
            var pts = regionLoops(subs)[p], n = pts.length;
            if (n < 3) continue;
            for (var j = 0; j < n; j++) {
                var a = pts[j], b = pts[(j + 1) % n];
                addEdge(a[0], a[1], b[0], b[1]);
            }
        }
        var par = new Array(cols * rows);
        for (i = 0; i < par.length; i++) par[i] = 0;
        for (var r2 = 0; r2 < rows; r2++) {
            var segs = rowSegs[r2];
            if (!segs || !segs.length) continue;
            var yMid = bb[1] + (r2 + 0.5) * cell, xs = [];
            for (var s = 0; s < segs.length; s += 4) {
                var ay = segs[s + 1], by = segs[s + 3];
                if ((ay <= yMid && by > yMid) || (by <= yMid && ay > yMid))
                    xs.push(segs[s] + (yMid - ay) * (segs[s + 2] - segs[s]) / (by - ay));
            }
            if (!xs.length) continue;
            xs.sort(function (m, n2) { return m - n2; });
            var xi = 0, parity = 0;
            for (var c = 0; c < cols; c++) {
                var cxx = bb[0] + (c + 0.5) * cell;
                while (xi < xs.length && xs[xi] < cxx) { parity ^= 1; xi++; }
                par[r2 * cols + c] = parity;
            }
        }
        var w = cols + 1, sat = new Array(w * (rows + 1));
        for (i = 0; i < sat.length; i++) sat[i] = 0;
        for (var r3 = 0; r3 < rows; r3++) {
            var rowSum = 0;
            for (var c3 = 0; c3 < cols; c3++) {
                rowSum += cellEdges[r3 * cols + c3] ? 1 : 0;
                sat[(r3 + 1) * w + (c3 + 1)] = sat[r3 * w + (c3 + 1)] + rowSum;
            }
        }
        return { bb: bb, cell: cell, cols: cols, rows: rows, cellEdges: cellEdges, rowSegs: rowSegs, par: par, sat: sat, w: w };
    }
    function gridPointInside(G, x, y) {
        var c = Math.floor((x - G.bb[0]) / G.cell), r = Math.floor((y - G.bb[1]) / G.cell);
        if (c < 0 || r < 0 || c >= G.cols || r >= G.rows) return false;
        var gi = r * G.cols + c;
        var par = G.par[gi], edges = G.cellEdges[gi];
        if (!edges) return par === 1;
        // Half-open ray rule also handles a grid center exactly on an edge/vertex.
        // Center-to-point strict intersections can miss such crossings.
        var segs = G.rowSegs[r] || [], parity = 0;
        for (var i = 0; i < segs.length; i += 4) {
            var ay = segs[i+1], by = segs[i+3];
            if ((ay <= y && by > y) || (by <= y && ay > y)) {
                var hitX = segs[i] + (y-ay)*(segs[i+2]-segs[i])/(by-ay);
                if (hitX < x) parity ^= 1;
            }
        }
        return parity === 1;
    }
    /* 矩形是否完全在区域外: 只在"范围内没有任何线段格、且格心奇偶=外"时返回 true。
     * 生成器用它跳过区域外的元素 —— 这些元素本来也会被裁剪丢弃, 输出完全一致。 */
    function gridRectOutside(G, x0, y0, x1, y1) {
        if (!G) return false;
        if (x1 < G.bb[0] || y1 < G.bb[1] || x0 > G.bb[2] || y0 > G.bb[3]) return true;
        var c0 = Math.floor((x0 - G.bb[0]) / G.cell), c1 = Math.floor((x1 - G.bb[0]) / G.cell);
        var r0 = Math.floor((y0 - G.bb[1]) / G.cell), r1 = Math.floor((y1 - G.bb[1]) / G.cell);
        if (c0 < 0) c0 = 0; if (c1 >= G.cols) c1 = G.cols - 1;
        if (r0 < 0) r0 = 0; if (r1 >= G.rows) r1 = G.rows - 1;
        if (c0 > c1 || r0 > r1) return true;
        var s = G.sat, w = G.w;
        var ec = s[(r1 + 1) * w + (c1 + 1)] - s[r0 * w + (c1 + 1)] - s[(r1 + 1) * w + c0] + s[r0 * w + c0];
        if (ec > 0) return false;
        return G.par[r0 * G.cols + c0] === 0;
    }
    function filterPolysToRegion(polys, subs, stepPx, gridOrCell) {
        var bb0 = subsBBox(subs);
        if (!bb0) return { polys: polys, dropped: 0 };
        var G = (gridOrCell && gridOrCell.cellEdges) ? gridOrCell : null;
        if (!G) {
            var cellFine = (typeof gridOrCell === 'number' && gridOrCell > 0) ? gridOrCell
                : Math.max(16, Math.ceil(Math.max(bb0[2] - bb0[0], bb0[3] - bb0[1]) / 256));
            G = buildParityGrid(subs, cellFine);
        }
        if (!G) return { polys: polys, dropped: 0 };
        var pad = Math.max((stepPx || 0)/2, 0.5), out = [], dropped = 0;
        var cell = G.cell;
        for (var i = 0; i < polys.length; i++) {
            var p = polys[i];
            if (!p || p.length < 3) { dropped++; continue; }
            var px0, py0, px1, py1;
            var pbb = p._bb;   // 生成器已知包围盒时直接用, 省掉逐点扫描(大层能省几百万次读取)
            if (pbb) { px0 = pbb[0]; py0 = pbb[1]; px1 = pbb[2]; py1 = pbb[3]; }
            else {
                px0 = 1e18; py0 = 1e18; px1 = -1e18; py1 = -1e18;
                for (var q = 0; q < p.length; q++) {
                    var pt = p[q];
                    if (pt[0] < px0) px0 = pt[0]; if (pt[0] > px1) px1 = pt[0];
                    if (pt[1] < py0) py0 = pt[1]; if (pt[1] > py1) py1 = pt[1];
                }
            }
            // 只剔除确定不相交的元素。逐点命中测试会漏掉窄岛，也会在碎片多时反复扫描整行边。
            if (gridRectOutside(G,px0-pad,py0-pad,px1+pad,py1+pad)) { dropped++; continue; }
            var keep = Math.max(px1-px0,py1-py0) <= cell*2;
            for (var j = 0; j < p.length && !keep; j++) {
                var a = p[j], b2 = p[(j+1) % p.length];
                var dx = b2[0]-a[0], dy = b2[1]-a[1];
                var nSeg = Math.max(1,Math.ceil(Math.max(Math.abs(dx),Math.abs(dy))/cell));
                var x = a[0], y = a[1];
                for (var k=1; k<=nSeg; k++) {
                    var u = a[0]+dx*k/nSeg, v = a[1]+dy*k/nSeg;
                    if (!gridRectOutside(G, Math.min(x,u)-pad,Math.min(y,v)-pad,
                        Math.max(x,u)+pad,Math.max(y,v)+pad)) { keep=true; break; }
                    x=u; y=v;
                }
            }
            if (keep) out.push(p); else dropped++;
        }
        return { polys: out, dropped: dropped };
    }
    function resamplePoly(poly, spacing, maxPts) {
        var cap = maxPts || 2000;
        var n = poly.length, i, total = 0, seg = [];
        for (i = 0; i < n; i++) {
            var a = poly[i], b = poly[(i + 1) % n];
            var dx = b[0] - a[0], dy = b[1] - a[1];
            var L = Math.sqrt(dx * dx + dy * dy); seg.push(L); total += L;
        }
        var out = [];
        for (i = 0; i < n; i++) {
            var a = poly[i], b = poly[(i + 1) % n];
            out.push([a[0], a[1]]);
            var L = seg[i], nsub = Math.floor(L / spacing);
            for (var m = 1; m <= nsub; m++) {
                var t = m / (nsub + 1);
                out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
        }
        if (out.length > cap) {
            var count = cap, stepLen = total / count, acc = 0, ei = 0, pts = poly.concat([poly[0]]);
            out = [[poly[0][0], poly[0][1]]];
            for (var m2 = 1; m2 < count; m2++) {
                var target = m2 * stepLen;
                while (ei < n && acc + seg[ei] < target - 1e-9) { acc += seg[ei]; ei++; }
                if (ei >= n) ei = n - 1;
                var t2 = (target - acc) / (seg[ei] || 1); if (t2 < 0) t2 = 0; if (t2 > 1) t2 = 1;
                var aa = pts[ei], bb = pts[ei + 1];
                out.push([aa[0] + (bb[0] - aa[0]) * t2, aa[1] + (bb[1] - aa[1]) * t2]);
            }
        }
        return out;
    }
    function computeOffsets(base) {
        var n = base.length, en = [], i;
        for (i = 0; i < n; i++) {
            var a = base[i], b = base[(i + 1) % n];
            var dx = b[0] - a[0], dy = b[1] - a[1], l = Math.sqrt(dx * dx + dy * dy);
            en.push(l < 1e-9 ? [0, 0] : [-dy / l, dx / l]);
        }
        // A vertex-normal probe can land ON the adjacent edge and choose outward.
        // Winding determines inward normals consistently for both contour directions.
        var sign = signedArea(base) >= 0 ? 1 : -1;
        var offsets = [];
        for (var k = 0; k < n; k++) {
            var np = en[(k - 1 + n) % n], nn = en[k];
            var n1x = np[0] * sign, n1y = np[1] * sign, n2x = nn[0] * sign, n2y = nn[1] * sign;
            var denom = 1 + (n1x * n2x + n1y * n2y);
            if (denom < 0.5) denom = 0.5;   // 尖锐凸角截断为斜接, 避免尖刺
            offsets.push([(n1x + n2x) / denom, (n1y + n2y) / denom]);
        }
        return offsets;
    }
    // 先偏移轮廓的真实转角，再沿内圈插值。不在长直边上预插锚点，
    // 避免拐角先收缩、直边采样点却越过拐角而形成大片交叉线。
    function joinedLoop(ring,half) {
        var normals=computeOffsets(ring), inside=[], outside=[];
        for (var j=0;j<=ring.length;j++) {
            var k=j%ring.length, a=ring[k], dx=normals[k][0]*half, dy=normals[k][1]*half;
            inside.push([a[0]+dx,a[1]+dy]);
            outside.push([a[0]-dx,a[1]-dy]);
        }
        return inside.concat(outside.reverse());
    }
    function terrainLoop(ring,d,cfg) {
        var wave=lightPeriod(cfg), freq=2*Math.PI/wave;
        var co=Math.cos(cfg.dirRad), si=Math.sin(cfg.dirRad);
        var amp=cfg.light*Math.min(Math.abs(cfg.ampPx),0.036*wave,d*0.16);
        var pts=resamplePoly(ring,wave/17,400), out=[];
        for (var j=0;j<pts.length;j++) {
            var x=pts[j][0], y=pts[j][1];
            var u=freq*(x*co+y*si), v=freq*(y*co-x*si);
            var du=amp*Math.cos(v+0.5*Math.sin(u)), dv=amp*Math.sin(u+0.4*Math.sin(v));
            out.push([x+du*co-dv*si,y+dv*co+du*si]);
        }
        return out;
    }
    function genContour(subs, cfg, terrain) {
        var polys = [], polyList = regionLoops(subs), bestA = 0, refSign = 0, i, j;
        for (i = 0; i < polyList.length; i++) { var a = signedArea(polyList[i]); if (Math.abs(a) > bestA) { bestA = Math.abs(a); refSign = (a >= 0) ? 1 : -1; } }
        if (bestA < 1) return [];
        var half = cfg.linePx / 2, step = cfg.linePx + cfg.gapMidPx, maxRings = 400;
        var contourPoints = 0;
        var maxBase = 400;   // 环基线点数上限(offsetPolyline 后翻倍, 需低于 Photoshop 单子路径 1000 点上限)
        for (i = 0; i < polyList.length; i++) {
            var a = signedArea(polyList[i]); if (a === 0) continue;
            if (((a >= 0) ? 1 : -1) !== refSign) continue;   // 跳过孔洞(反向环)
            if (polyList[i].length < 3) continue;
            var perim = 0;
            for (j = 0; j < polyList[i].length; j++) {
                var pa = polyList[i][j], pb = polyList[i][(j + 1) % polyList[i].length];
                perim += Math.sqrt((pb[0] - pa[0]) * (pb[0] - pa[0]) + (pb[1] - pa[1]) * (pb[1] - pa[1]));
            }
            var spacing = Math.max(0.5, cfg.linePx / 4, perim / maxBase);
            var base=cfg.light ? limitPoly(rdpClosed(polyList[i],cfg.linePx*0.13),maxBase)
                : resamplePoly(polyList[i],spacing,maxBase);
            if (base.length<3) continue;
            var baseArea = signedArea(base), offsets = computeOffsets(base);
            var d = half, ringCount = 0, prevArea = Math.abs(baseArea);
            while (ringCount < maxRings) {
                var ring = [];
                for (j = 0; j < base.length; j++) {
                    ring.push([base[j][0]+offsets[j][0]*d,base[j][1]+offsets[j][1]*d]);
                }
                var ra = signedArea(ring);
                if (ra * baseArea <= 0) break;                       // 反转塌陷
                if (Math.abs(ra) >= prevArea - 1e-6) break;          // 不再收缩
                if (Math.abs(ra) < step * step) break;               // 中心过小
                if (cfg.light && terrain) ring=terrainLoop(ring,d,cfg);
                contourPoints += (ring.length+(cfg.light?1:0))*2;
                if (contourPoints > 250000 || polys.length >= 60000)
                    throw new Error('轮廓纹生成超过安全预算（250000节点），请拆分区域或手动加大间距；未截断纹样');
                polys.push(cfg.light ? joinedLoop(ring,half) : offsetPolyline(ring, half));
                prevArea = Math.abs(ra);
                var rhythm=terrain ? 3.2 : 5;
                d+=cfg.light ? cfg.linePx+lightGap(cfg,cfg.gapMidPx,Math.cos(rhythm*Math.PI*d/lightPeriod(cfg))) : step;
                ringCount++;
            }
        }
        return polys;
    }

    // 对可能局部停止的流场、内缩轮廓和花瓣纹做空白检查。逐条扫描补纹带，
    // 排除已有线边缘及安全间隙；保留短空隙，只在大块空白补平行纹。
    function fillVoids(polys, b, cfg) {
        var pitch=cfg.linePx+cfg.gapMidPx, half=cfg.linePx/2;
        var pad=half+Math.max(cfg.gapDensePx,cfg.gapMidPx), minLen=2*pitch;
        var vertical=(b.y1-b.y0)>(b.x1-b.x0), ix=vertical?1:0, iy=1-ix;
        var x0=(vertical?b.y0:b.x0)-pitch, x1=(vertical?b.y1:b.x1)+pitch;
        var y0=vertical?b.x0:b.y0, y1=vertical?b.x1:b.y1;
        var count=Math.max(1,Math.ceil((y1-y0)/pitch)), start=(y0+y1-(count-1)*pitch)/2;
        var rows=[], points=0, spans=0, i, j, k;
        if (count>60000) return [];
        for (i=0;i<count;i++) rows.push([]);
        for (i=0;i<polys.length;i++) {
            var p=polys[i]; points+=p.length;
            for (j=0;j<p.length;j++) {
                var a=p[j], z=p[(j+1)%p.length];
                var lo=Math.max(0,Math.ceil((Math.min(a[iy],z[iy])-pad-start)/pitch));
                var hi=Math.min(count-1,Math.floor((Math.max(a[iy],z[iy])+pad-start)/pitch));
                if (hi<lo) continue;
                var left=Math.min(a[ix],z[ix])-pad, right=Math.max(a[ix],z[ix])+pad;
                if (right<x0 || left>x1) continue;
                spans+=hi-lo+1;
                if (spans>600000) { plog('补纹检查超过区间预算，保留原纹样'); return []; }
                for (k=lo;k<=hi;k++) rows[k].push([left,right]);
            }
        }
        var out=[];
        function byLeft(a,b2) { return a[0]-b2[0]; }
        for (i=0;i<count;i++) {
            var row=rows[i], x=x0, y=start+i*pitch;
            row.sort(byLeft);
            for (j=0;j<=row.length && x<x1;j++) {
                var end=j===row.length?x1:Math.min(x1,row[j][0]);
                if (end-x>=minLen) {
                    if (points+4>250000 || polys.length+out.length>=60000) {
                        plog('补纹超过剩余节点预算，保留原纹样'); return [];
                    }
                    out.push(vertical?ribbon2(y,x,y,end,half):ribbon2(x,y,end,y,half));
                    points+=4;
                }
                if (j<row.length) x=Math.max(x,row[j][1]);
            }
        }
        return out;
    }

    // GUI、批处理与预览使用同一个纹样入口。
    function currentPattern(name) { return name==='content_flow' ? 'flow' : name; }
    function patternSettings(L,dflt,scale,wpx,hpx,srcPath) {
        var lineMm = num(L.line_mm, num(dflt.line_mm, 0.15));
        var minLineMm = num(L.min_line_mm, num(dflt.min_line_mm, 0.10));
        var gapDenseMm = num(L.gap_dense_mm, num(dflt.gap_dense_mm, 0.12));
        var gapMidMm = num(L.gap_mid_mm, num(dflt.gap_mid_mm, 0.15));
        var gapSparseMm = num(L.gap_sparse_mm, num(dflt.gap_sparse_mm, 0.20));
        if (lineMm < minLineMm) throw new Error(srcPath + ': line_mm ' + lineMm + ' 小于 min_line_mm ' + minLineMm);
        if (!(lineMm > 0)) throw new Error(srcPath + ': 线宽必须大于 0（为 0 会导致纹样步距为 0 而陷入死循环）');
        if (!(gapDenseMm >= 0)) throw new Error(srcPath + ': 密隙不能小于 0');
        if (!(gapMidMm > 0)) throw new Error(srcPath + ': 中隙必须大于 0（为 0 会导致纹样步距为 0 而陷入死循环）');
        if (!(gapDenseMm <= gapMidMm && gapMidMm <= gapSparseMm)) throw new Error(srcPath + ': 净隙需 dense<=mid<=sparse (dense=' + gapDenseMm + ', mid=' + gapMidMm + ', sparse=' + gapSparseMm + ')');

        return {
            light: clamp(num(L.light_strength, num(dflt.light_strength, 100)), 0, 100) / 100,
            linePx: lineMm * scale, minLinePx: minLineMm * scale,
            gapDensePx: gapDenseMm * scale, gapMidPx: gapMidMm * scale, gapSparsePx: gapSparseMm * scale,
            dirRad: num(L.direction_deg, num(dflt.direction_deg, 0)) * Math.PI / 180,
            ampPx: num(L.amplitude_mm, num(dflt.amplitude_mm, 0.9)) * scale,
            wavePx: num(L.wavelength_mm, num(dflt.wavelength_mm, 12)) * scale,
            segLenPx: num(L.segment_length_mm, num(dflt.segment_length_mm, 2)) * scale,
            gradientAxis: L.gradient_axis || dflt.gradient_axis || 'none',
            denseEnd: L.dense_end || dflt.dense_end || 'bottom',
            branchAngleRad: num(L.branch_angle_deg, num(dflt.branch_angle_deg, 45)) * Math.PI / 180,
            fanArcRad: num(L.fan_arc_deg, num(dflt.fan_arc_deg, 360)) * Math.PI / 180,
            petalCount: Math.max(2, Math.round(num(L.petal_count, num(dflt.petal_count, 14)))),
            cxPx: resolveCoord(L.center_x, wpx, scale),
            cyPx: resolveCoord(L.center_y, hpx, scale),
            innerRadiusPx: num(L.inner_radius_mm, num(dflt.inner_radius_mm, 0)) * scale
        };

    }
    function patternGeometry(pattern, b, cfg, maskSubs, srcPath) {
        pattern=currentPattern(pattern);
        var polys;
        if (pattern === 'parallel') polys = genParallel(b, cfg);
        else if (pattern === 'facet') polys = genFacet(b, cfg);
        else if (pattern === 'flow') polys = cfg.colorField ? genColorFlow(b, cfg) : genFlow(b, cfg);
        else if (pattern === 'wave') polys = genWave(b, cfg);
        else if (pattern === 'zigzag') polys = genZigzag(b, cfg);
        else if (pattern === 'chevron') polys = genChevron(b, cfg);
        else if (pattern === 'feather') polys = genFeather(b, cfg);
        else if (pattern === 'herringbone') polys = genHerringbone(b, cfg);
        else if (pattern === 'bilateral_flow') polys = genBilateral(b, cfg);
        else if (pattern === 'meander') polys = genMeander(b, cfg);
        else if (pattern === 'contour' || pattern === 'topographic') polys = genContour(maskSubs, cfg, pattern === 'topographic');
        else if (pattern === 'fan') polys = genFan(b, cfg);
        else if (pattern === 'concentric') polys = genConcentric(b, cfg);
        else if (pattern === 'ripple') polys = genRipple(b, cfg);
        else if (pattern === 'vortex') polys = genVortex(b, cfg);
        else if (pattern === 'petal_rosette') polys = genPetal(b, cfg);
        else if (pattern === 'diamond_lattice') polys = genDiamond(b, cfg);
        else if (pattern === 'diamond_tri') polys = genDiamondTri(b, cfg);
        else if (pattern === 'moire_radial') polys = genMoireRadial(b, cfg);
        else if (pattern === 'triangle_lattice') polys = genTriLattice(b, cfg);
        else if (pattern === 'hex_lattice') polys = genHex(b, cfg);
        else if (pattern === 'checker') polys = genChecker(b, cfg);
        else if (pattern === 'carbon_fiber') polys = genCarbon(b, cfg);
        else if (pattern === 'scale') polys = genScale(b, cfg);
        else if (pattern === 'dash_field') polys = genDash(b, cfg);
        else if (pattern === 'dot_field') polys = genDots(b, cfg);
        else if (pattern === 'short_curve') polys = genShortCurve(b, cfg);
        else if (pattern === 'interlace' || pattern === 'braid' || pattern === 'cube_iso' || pattern === 'guilloche' || pattern === 'organic_field' || pattern === 'moire_pair' || pattern === 'angle_switch' || pattern === 'density_switch' || pattern === 'latent_image' || pattern === 'image_switch')
            throw new Error(srcPath + ': 纹样 ' + pattern + ' 为设计意图, 宏内尚未实现, 请按《工作流》手工制作。');
        else throw new Error(srcPath + ': 未知纹样 ' + pattern);

        return polys;
    }

    /* ---------------- 编排 ---------------- */
    function generate(config) {
        var src = config.sourceDoc;
        var oldUnits = app.preferences.rulerUnits, oldDialogs = app.displayDialogs;
        var master = null, saved = false;
        var report = [];
        var dflt = config.defaults || {};
        var layers = config.layers || [];
        var scale = config.ppi / 25.4;
        var wpx = config.widthPx, hpx = config.heightPx, ppi = config.ppi;
        var ts = stamp();

        function log(m) { report.push(m); if (String(m).indexOf('NOLINES') === 0) plog(m); }

        var outFolderEarly = new Folder(config.outputDir);
        if (!outFolderEarly.exists) { try { outFolderEarly.create(); } catch (e) {} }
        var progressFile = new File(config.outputDir + '/zg_progress.txt');
        try {
            progressFile.encoding = 'UTF8';
            if (progressFile.open('w')) { progressFile.write('RUN ' + ts + '\n'); progressFile.close(); }
        } catch (e0) {}
        function plog(m) {
            try {
                progressFile.encoding = 'UTF8';
                if (!progressFile.open('a')) { progressFile.open('w'); }
                progressFile.write(String(new Date().getTime()) + '  ' + m + '\n');
                progressFile.close();
            } catch (e) {}
        }
        plogImpl = plog;

        var stage = '准备';
        try {
            app.preferences.rulerUnits = Units.PIXELS;
            app.displayDialogs = DialogModes.NO;
            plog('环境: Photoshop ' + app.version + ' / ' + app.name + ' / 核心版本 ' + ZG_CORE_VERSION);
            if (src.mode !== DocumentMode.RGB || src.bitsPerChannel !== BitsPerChannelType.EIGHT) log('警告: 源文档非 RGB/8, 母版恒为 RGB/8。');

            /* 取样用的临时文档在开工前建好并全程复用。
             * 逐层新建/关闭文档会在若干层后触发 Photoshop「不能创建新文档…没有足够空间停放」，
             * 之后所有层都会失败；复用同一个文档即可避免，同时更快。 */
            var sampleReuse = { doc: null };
        var analysisReuse = { doc: null };
            if (!config.fast) {
                stage = '建立取样临时文档';
                ensureTempDoc(src, sampleReuse);
                plog('取样临时文档已建立(全程复用)');
            }

            stage = '建立母版文档';
            master = app.documents.add(UnitValue(wpx, 'px'), UnitValue(hpx, 'px'), ppi, 'ZG_refraction_master', NewDocumentMode.RGB, DocumentFill.TRANSPARENT, 1, BitsPerChannelType.EIGHT);
            plog('开始: 图层 ' + layers.length + ' 画布 ' + wpx + 'x' + hpx + '@' + ppi + ' fast=' + (config.fast ? 1 : 0));
            var blank = master.activeLayer;

            var idx = 0, made = 0, failed = [], covered = 0, hiddenCount = 0, readModeLogged = false, nestMethodSeen = 0;
            /* 避免重复生成: 用母版里的一个 Alpha 通道累计"已生成区域"。
             * 每层只生成"本层区域 − 已生成区域"; 列表按子层优先(后序)排列,
             * 因此细节纹样先占位, 组容器/背景层最后只补空隙。保存前删除该通道。 */
            var noOverlap = (config.noOverlap !== false) && !config.fast;
            var usedCh = null, usedBox = null;
            /* 输出组的父子关系: 生成完成后按源图层层级把 ZG_OUT 组嵌进各自的父组。
             * 只做父子级关联, 不建立剪辑蒙版(区域裁切仍由各组自己的矢量蒙版负责)。 */
            var groupByPath = {}, madePaths = [], containerPaths = {};
            /* "不折光"输出组要在存盘前最后再压一次隐藏(见下方说明), 这里记住它们的引用。 */
            var hiddenGroups = [];
            // 预判哪些源路径下面还有"会被生成"的子层: 这些层需要容器组 + 本层纹样子组
            var genPathSet = {};
            for (var gp = 0; gp < layers.length; gp++) {
                if (layers[gp].enabled === false) continue;
                genPathSet[String(layers[gp].source_path || '')] = true;
            }
            function hasGeneratedChild(p) {
                var pre = String(p) + '/';
                for (var k in genPathSet) if (k.indexOf(pre) === 0) return true;
                return false;
            }
            function nearestAncestorGroup(p) {
                var parts = String(p).split('/');
                for (var j = parts.length - 2; j >= 0; j--) {   // 由最近的父级向外找
                    var seg = parts.slice(0, j + 1).join('/');
                    // 只挂进"无蒙版的容器组", 否则父组的区域蒙版会把子组整片裁掉
                    if (containerPaths[seg] && groupByPath[seg]) return groupByPath[seg];
                }
                return null;
            }
            /* 本层没有纹样可放(被先做的层完全覆盖 / 剩余区域只剩碎屑)但下面还有已生成的子层时,
             * 仍建一个空容器组(纯容器允许无蒙版), 让子层按源层级嵌进去; 否则子层会散落在母版顶层。 */
            function keepContainerForChildren(p, hideOutFlag, L2) {
                if (!hasGeneratedChild(p)) return null;
                try {
                    idx++;
                    var cG = master.layerSets.add();
                    cG.blendMode = BlendMode.NORMAL;
                    cG.name = 'ZG_OUT__' + pad3(idx) + '__' + sanitize(L2.output_name || leafName(p));
                    cG.visible = !hideOutFlag;
                    if (hideOutFlag) hiddenGroups.push(cG);
                    groupByPath[p] = cG;
                    madePaths.push(p);
                    containerPaths[p] = true;
                    plog('为子层保留空容器组: ' + cG.name);
                    return cG;
                } catch (eCg) {
                    plog('警告: 空容器组建立失败: ' + (eCg && eCg.message ? eCg.message : String(eCg)));
                    return null;
                }
            }
            function boxHit(a, c) {
                return !!a && !!c && a.x0 < c.x1 && a.x1 > c.x0 && a.y0 < c.y1 && a.y1 > c.y0;
            }
            function ensureUsedChannel() {
                if (usedCh) return usedCh;
                try {
                    var first = null;
                    for (var gi = 0; gi < master.layerSets.length && !first; gi++)
                        if (master.layerSets[gi].artLayers.length) first = master.layerSets[gi].artLayers[0];
                    if (!first && master.artLayers.length) first = master.artLayers[0];
                    if (first) master.activeLayer = first;   // 某些版本下当前图层为组时 channels.add 会失败
                    var ch = master.channels.add();
                    ch.name = 'ZG_used_region';
                    master.activeChannels = [master.channels[0], master.channels[1], master.channels[2]];
                    usedCh = ch;
                    plog('已建立区域占用通道 ZG_used_region');
                } catch (e) {
                    usedCh = null; noOverlap = false;
                    plog('警告: 无法建立区域占用通道(' + (e && e.message ? e.message : String(e)) + '), 已关闭「避免重复生成」');
                    log('警告: 无法建立区域占用通道, 已关闭「避免重复生成」');
                }
                return usedCh;
            }
            for (var li = 0; li < layers.length; li++) {
                var L = layers[li];
                var srcPath = L.source_path || '';
                var enabled = L.enabled !== false;
                // 命名含"不折光"(含祖先编组): 照常生成, 生成后把输出组设为隐藏
                var hideOut = isNoRefraction(srcPath);
                if (!enabled) { log('SKIP ' + srcPath); continue; }

                var layer = (L.source_id ? findLayerById(src, L.source_id) : null) || resolveLayer(src, String(srcPath).split('/'), 0);
                if (!layer) { log('MISSING 未找到图层: ' + srcPath); continue; }

                /* ---- 单层处理开始: 任何一层出错只跳过该层, 不中断整次生成 ---- */
                var group = null;
                try {
                stage = '检查图层: ' + srcPath;
                var originalPattern = L.pattern || dflt.pattern || 'facet';
                var pattern = currentPattern(originalPattern);
                var cfg = patternSettings(L,dflt,scale,wpx,hpx,srcPath);
                var tolPx = num(L.path_tolerance_px, num(dflt.path_tolerance_px, 1.0));
                stage = '取样区域: ' + srcPath;
                var alphaPct = num(L.alpha_threshold_pct, num(dflt.alpha_threshold_pct, 25));
                if (!(alphaPct >= 1 && alphaPct <= 100)) throw new Error('透明阈值需在 1～100%');
                var subs = getRegionSubs(src, layer, tolPx, config.fast, sampleReuse, alphaPct);
                if (!readModeLogged) { readModeLogged = true; plog('路径读取方式(标定结果): ' + pathReadInfo); }
                plog('[' + (li + 1) + '/' + layers.length + '] ' + srcPath + ' 纹样=' + pattern + ' 区域子路径=' + subs.length);
                if (lastSampleMs) plog('取样明细 ms: 建文档=' + lastSampleMs.doc + ' 复制=' + lastSampleMs.dup + ' 合并=' + lastSampleMs.merge + ' 载入透明度=' + lastSampleMs.load + ' 转路径=' + lastSampleMs.mwp + ' 读路径=' + lastSampleMs.read + ' 合计=' + lastSampleMs.total + ' 读取=' + lastReadMode);
                app.activeDocument = master;
                if (!subs.length) { log('EMPTY 区域为空(图层没有可见像素), 跳过: ' + srcPath); continue; }

                var bb = subsBBox(subs);
                if (!bb || !isFinite(bb[0]) || !isFinite(bb[1]) || !isFinite(bb[2]) || !isFinite(bb[3]) || bb[2] <= bb[0] || bb[3] <= bb[1])
                    throw new Error(srcPath + ': 区域轮廓没有有效锚点');
                if (bb[0] < -wpx || bb[1] < -hpx || bb[2] > wpx * 2 || bb[3] > hpx * 2)
                    throw new Error(srcPath + ': 区域边界异常，疑似坐标单位错误: ' + bb[0] + ',' + bb[1] + '..' + bb[2] + ',' + bb[3]);
                var b = { x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] };

                /* ---- 扣除已生成区域(子层优先): 只保留本层尚未被占用的部分 ----
                 * "不折光"层同样按原优先度参与扣除与区域占用(它占下的区域后面的层不会再去铺纹样),
                 * 只是它的输出组生成后会被隐藏 —— 标记只影响可见性, 不影响生成逻辑。 */
                var maskSubs = subs;
                if (noOverlap && usedBox && boxHit(b, usedBox) && ensureUsedChannel()) {
                    stage = '扣除已生成区域: ' + srcPath;
                    var tBool = new Date().getTime(), regPathB = null;
                    try {
                        plog('扣除步骤: 建相减路径(' + subs.length + ' 条子路径)...');
                        regPathB = addRegionPath(master, 'ZG_temp_bool_' + String(new Date().getTime()), subs);
                        plog('扣除步骤: 建路径完成; 转选区并扣除已生成区域...');
                        regPathB.makeSelection();
                        master.selection.load(usedCh, SelectionType.DIMINISH);
                        var kept = true;
                        try { master.selection.bounds; } catch (eEmptySel) { kept = false; }
                        if (!kept) {
                            try { master.selection.deselect(); } catch (eD0) {}
                            try { regPathB.remove(); } catch (eR0) {}
                            covered++;
                            plog('COVERED 已被先做的层完全覆盖, 跳过: ' + srcPath + ' ms=' + (new Date().getTime() - tBool));
                            log('COVERED 已被先做的层完全覆盖, 跳过: ' + srcPath);
                            keepContainerForChildren(srcPath, hideOut, L);
                            continue;
                        }
                        plog('扣除步骤: 选区相减完成; 转工作路径...');
                        master.selection.makeWorkPath(tolPx);
                        plog('扣除步骤: 工作路径完成; 读回锚点...');
                        var clippedSubs = readWorkPathFast(master) || readRegionDOM(findWorkPath(master), master);
                        if (!clippedSubs.length) throw new Error('扣除后未读到有效轮廓');
                        maskSubs = clippedSubs;
                        try { master.selection.deselect(); } catch (eD1) {}
                        try {   // 清掉布尔运算留下的工作路径
                            for (var wi = 0; wi < master.pathItems.length; wi++)
                                if (master.pathItems[wi].kind === PathKind.WORKPATH) { master.pathItems[wi].remove(); break; }
                        } catch (eWp) {}
                        try { regPathB.remove(); } catch (eR1) {}
                        regPathB = null;
                        var mb0 = subsBBox(maskSubs);
                        if (mb0 && mb0[2] > mb0[0] && mb0[3] > mb0[1]) b = { x0: mb0[0], y0: mb0[1], x1: mb0[2], y1: mb0[3] };
                        plog('扣除完成: 子路径 ' + subs.length + ' -> ' + maskSubs.length + ' ms=' + (new Date().getTime() - tBool));
                    } catch (eBool) {
                        try { if (regPathB) regPathB.remove(); } catch (eR2) {}
                        try { master.selection.deselect(); } catch (eD2) {}
                        throw new Error('扣除已生成区域失败，为防止重叠已停止本层: ' + (eBool && eBool.message ? eBool.message : String(eBool)));
                    }
                }
                plog('bbox ' + b.x0 + ',' + b.y0 + '..' + b.x1 + ',' + b.y1 + ' linePx=' + cfg.linePx + ' gapMid=' + cfg.gapMidPx + ' gapSparse=' + cfg.gapSparsePx + ' dirRad=' + cfg.dirRad);

                /* 剩余区域比两条线还窄(被先做的层扣到只剩几像素的缝)时, 生成出来全是退化几何,
                 * 还会让 PS 在挂组蒙版/并入通道时卡死或报错(001 子树实测: 图层 4 卡 15 分钟后失败) —— 直接按覆盖跳过。 */
                if (Math.max(b.x1 - b.x0, b.y1 - b.y0) < cfg.linePx * 2) {
                    covered++;
                    plog('COVERED 剩余区域过小(' + Math.round(b.x1 - b.x0) + 'x' + Math.round(b.y1 - b.y0) + 'px < 2 线宽), 跳过本层纹样: ' + srcPath);
                    log('COVERED 剩余区域过小, 跳过: ' + srcPath);
                    keepContainerForChildren(srcPath, hideOut, L);
                    continue;
                }

                // 留空的坐标按最终可用区域定位。显式数值仍使用原来的画布坐标。
                if (typeof L.center_x !== 'number') cfg.cxPx = (b.x0+b.x1)/2;
                if (typeof L.center_y !== 'number') cfg.cyPx = (b.y0+b.y1)/2;
                var polys;
                stage = '生成纹样: ' + srcPath;
                var tGen0 = new Date().getTime();
                /* 区域奇偶网格只建一次: 生成阶段用它跳过区域外元素, 裁剪阶段直接复用。 */
                var regionGrid = null;
                if (pattern !== 'contour' && pattern !== 'topographic') {
                    var mbG = subsBBox(maskSubs);
                    if (mbG) {
                        var cellG = Math.max(16, Math.ceil(Math.max(mbG[2] - mbG[0], mbG[3] - mbG[1]) / 256));
                        plog('开始区域索引: 子路径=' + maskSubs.length + ' cell=' + cellG);
                        regionGrid = buildParityGrid(maskSubs, cellG);
                        plog('区域索引完成: ' + regionGrid.cols + 'x' + regionGrid.rows);
                    }
                    cfg.regionGrid = regionGrid;
                }
                var colorThreshold = num(L.color_threshold, num(dflt.color_threshold, originalPattern !== pattern ? 18 : 0));
                if (pattern === 'flow' && colorThreshold !== 0) {
                    if (!(colorThreshold>=1 && colorThreshold<=255 && colorThreshold===Math.floor(colorThreshold)))
                        throw Error('色差阈值需为 0～255 的整数');
                    var colorImg = L.colorSample || sampleFlowRGB(src, layer, analysisReuse);
                    if (colorImg && colorImg.ok) {
                        var cache = L.colorAnalysis;
                        cfg.colorField = cache && cache.threshold===colorThreshold && cache.alphaPct===alphaPct ?
                            cache.field : colorFlowField(colorImg, colorThreshold, alphaPct);
                    }
                    var flowNote = '顺势流线 ' + srcPath + ' 色差阈值=' + colorThreshold + ' ' +
                        (cfg.colorField ? '颜色引导格=' + cfg.colorField.edges :
                        '回退常规流线，' + (colorImg && colorImg.ok ? '未找到明显色差' : '取样失败'));
                    log(flowNote); plog(flowNote);
                }
                plog('开始纹样几何: ' + pattern);
                polys = patternGeometry(pattern, b, cfg, maskSubs, srcPath);
                plog('纹样几何返回: 候选多边形=' + polys.length);
                polys = normalizePolys(polys);   // 压到 Photoshop 单子路径 1000 点上限内
                var extraCount = 0;
                if (num(L.fill_voids, num(dflt.fill_voids, 1)) && !cfg.innerRadiusPx &&
                    (cfg.colorField || /^(contour|topographic|petal_rosette)$/.test(pattern))) {
                    var extraLines = fillVoids(polys, b, cfg);
                    if (extraLines.length) {
                        extraLines = filterPolysToRegion(extraLines, maskSubs, cfg.linePx, regionGrid).polys;
                        extraCount = extraLines.length;
                        polys = polys.concat(extraLines);
                        plog('大块空白补纹 ' + extraCount + ' 条');
                    }
                }
                var tGen1 = new Date().getTime();
                if (!polys.length) { log('NOLINES 区域过小未产生线, 跳过: ' + srcPath); continue; }

                /* 只保留真正落在区域里的纹样(大 bbox + 稀疏内容时能省掉十几倍无用几何)。
                 * contour/topographic 本来就贴着区域轮廓生成, 跳过筛选避免误删。 */
                if (pattern !== 'contour' && pattern !== 'topographic') {
                    var filt = filterPolysToRegion(polys, maskSubs, cfg.linePx, regionGrid);
                    if (filt.dropped) plog('区域裁剪: 纹样 ' + polys.length + ' -> ' + filt.polys.length + ' (丢掉区域外的 ' + filt.dropped + ' 条)');
                    polys = filt.polys;
                    if (!polys.length) { log('NOLINES 区域过小未产生线, 跳过: ' + srcPath); continue; }
                }
                var tFilt1 = new Date().getTime();

                var plan = planShapeBatches(polys);
                plog('纹样完成: 多边形 ' + polys.length + ' 节点 ' + plan.points + ' ms(生成=' + (tGen1 - tGen0) + ' 裁剪=' + (tFilt1 - tGen1) + ')');

                idx++;
                var outName = sanitize(L.output_name || leafName(srcPath));
                var groupName = 'ZG_OUT__' + pad3(idx) + '__' + outName;
                group = master.layerSets.add();
                group.name = groupName; group.blendMode = BlendMode.NORMAL;
                /* 若本层下面还有要生成的子层, 本层纹样放进子组, 容器组不放蒙版 ——
                 * 否则容器的区域蒙版会把嵌进来的子层一起裁掉。
                 * 任何一步失败都退回单层结构(不中断该层), 只是该子树不参与父子级嵌套。 */
                var shapeHost = group, containerOK = false;
                if (hasGeneratedChild(srcPath)) {
                    var subG = null;
                    try {
                        subG = master.layerSets.add();
                        subG.blendMode = BlendMode.NORMAL;
                        subG.name = groupName + ' 本层纹样';
                        containerOK = nestGroup(master, subG, group) > 0;
                    } catch (eCg) { containerOK = false; }
                    if (containerOK) { shapeHost = subG; containerPaths[srcPath] = true; nestMethodSeen = nestMethodUsed; }
                    else {
                        try { if (subG) subG.remove(); } catch (eRm) {}
                        plog('警告: 无法建立容器组, 本层按单层结构输出(该层子级不嵌套): ' + srcPath);
                    }
                }
                groupByPath[srcPath] = group;
                madePaths.push(srcPath);
                group.visible = false; // Avoid repeatedly compositing the growing group.

                var cnt = 0;
                plog('开始建形状层, 共 ' + plan.batches.length + ' 批; activeDoc=' + app.activeDocument.name);
                for (var bi = 0; bi < plan.batches.length; bi++) {
                    var batch = plan.batches[bi], batchStarted = new Date().getTime();
                    stage = '建立形状层: ' + srcPath + ' 批 ' + (bi + 1) + '/' + plan.batches.length;
                    plog(stage + ' 节点=' + batch.points + ' 开始');
                    var chunk = polys.slice(batch.start, batch.end);
                    var sh = createSolidShape(master, chunk, outName + '_shape' + (cnt + 1));
                    var sb = sh.layer.bounds;
                    var sl = ptToPx(master, sb[0]), stp = ptToPx(master, sb[1]), sr = ptToPx(master, sb[2]), sbb = ptToPx(master, sb[3]);
                    var gb = polysBBox(chunk);
                    var tol = gb ? Math.max(2, Math.max(gb[2] - gb[0], gb[3] - gb[1]) * 0.02) : 2;
                    if (!boundsNear([sl, stp, sr, sbb], gb, tol)) {
                        try { sh.layer.remove(); } catch (e3) {}
                        throw new Error(srcPath + ': 形状包围盒异常，疑似 pixel/point 换算错误: 形状 ' + sl + ',' + stp + '..' + sr + ',' + sbb + ' / 几何 ' + (gb ? gb.join(',') : '空'));
                    }
                    sh.layer.move(shapeHost, ElementPlacement.INSIDE);
                    cnt++;
                    plog('批 ' + cnt + ' 完成, ms=' + (new Date().getTime() - batchStarted));
                    chunk = null;
                    $.sleep(10); // Yield between synchronous Photoshop calls.
                }
                plog('形状层完成: ' + cnt + ' 层 (via=shape, vectorMask=1)');

                if (!config.fast) {
                    var regPath = null;
                    try {
                        stage = '建立组矢量蒙版: ' + srcPath;
                        regPath = addRegionPath(master, 'ZG_temp_region_' + String(new Date().getTime()), maskSubs);
                        plog('已加区域路径, 挂组蒙版...');
                        applyVectorMask(master, shapeHost, regPath);
                        plog('组蒙版: 矢量蒙版已建立; 并入已生成区域...');
                        if (noOverlap && ensureUsedChannel()) {
                            /* 把本层实际占用的区域并入"已生成区域"("不折光"层同样占用, 见上方说明)。
                             * 这一步只影响后续层的扣除, 失败不该毁掉本层已挂好的蒙版: 记警告继续。 */
                            try {
                                regPath.makeSelection();
                                var selOK = true;
                                try { master.selection.bounds; } catch (eSelEmpty) { selOK = false; }
                                if (selOK) {
                                    try { master.selection.store(usedCh, SelectionType.EXTEND); }
                                    catch (eSt) {   // 少数版本不支持带类型的 store, 退回 载入+存储
                                        master.selection.load(usedCh, SelectionType.EXTEND);
                                        master.selection.store(usedCh);
                                    }
                                    var mb1 = subsBBox(maskSubs);
                                    if (mb1) usedBox = usedBox
                                        ? { x0: Math.min(usedBox.x0, mb1[0]), y0: Math.min(usedBox.y0, mb1[1]), x1: Math.max(usedBox.x1, mb1[2]), y1: Math.max(usedBox.y1, mb1[3]) }
                                        : { x0: mb1[0], y0: mb1[1], x1: mb1[2], y1: mb1[3] };
                                } else {
                                    plog('警告: 区域选区为空, 未并入占用通道(不影响本层输出): ' + srcPath);
                                }
                                try { master.selection.deselect(); } catch (eD3) {}
                            } catch (eUsed) {
                                try { master.selection.deselect(); } catch (eD5) {}
                                plog('警告: 并入占用通道失败(不影响本层输出): ' + (eUsed && eUsed.message ? eUsed.message : String(eUsed)));
                            }
                        }
                        regPath.remove();
                        regPath = null;
                        if (!hasVectorMask(shapeHost)) throw new Error('组矢量蒙版验证失败');
                        plog('组蒙版完成 (vectorMask=1)');
                    } catch (e) {
                        try { if (regPath) regPath.remove(); } catch (e2) {}
                        try { master.selection.deselect(); } catch (eD4) {}
                        throw new Error('区域裁切失败: ' + (e && e.message ? e.message : String(e)));
                    }
                } else {
                    plog('警告: fast=1，仅按矩形边界生成，不用于生产交付');
                }

                group.visible = !hideOut;
                if (hideOut) { hiddenCount++; hiddenGroups.push(group); }
                made++;
                log((hideOut ? 'OK(hidden) ' : 'OK ') + srcPath + ' -> ' + groupName + ' | ' + pattern + ' 线数=' + polys.length + ' 形状层=' + cnt + ' 矢量=是 区域蒙版=' + (!config.fast ? '是' : '否(诊断模式)') + ' 子路径=' + subs.length + ' 蒙版=' + maskSubs.length + ' 折光强度=' + Math.round(cfg.light*100) + '% 补纹=' + extraCount + ' 透明阈值=' + alphaPct + '%');
                } catch (layerErr) {
                    var lmsg = (layerErr && layerErr.message) ? layerErr.message : String(layerErr);
                    plog('失败(已跳过该层): ' + srcPath + ' | ' + lmsg);
                    log('FAIL ' + srcPath + ' | ' + lmsg);
                    failed.push(srcPath + ' | ' + lmsg);
                    /* 组已删除: 清掉登记, 否则后面的嵌套/空组清理会引用失效对象, 把整次生成带崩(001 子树实测) */
                    delete groupByPath[srcPath];
                    try { if (group) group.remove(); } catch (e4) {}
                    try { app.activeDocument = master; } catch (e5) {}
                    continue;
                }
                /* ---- 单层处理结束 ---- */
            }

            /* 所有层都失败/跳过时母版里只剩空白层; Photoshop 不允许删除最后一层
             * (会报「命令"删除"当前不可用」把整次生成变成异常终止), 这里先给出明确原因。 */
            stage = '清理母版';
            var outGroupCount = 0;
            for (var ogi = 0; ogi < master.layerSets.length; ogi++)
                if (String(master.layerSets[ogi].name).indexOf('ZG_OUT__') === 0) outGroupCount++;
            if (!outGroupCount) {
                var skipNotes = [];
                for (var ri = 0; ri < report.length; ri++) {
                    var rm = String(report[ri]);
                    if (/^(EMPTY|COVERED|NOLINES|SKIP|MISSING)/.test(rm)) skipNotes.push(rm);
                }
                var firstFail = failed.length ? ('；首个失败: ' + failed[0]) : '';
                var firstSkip = skipNotes.length ? ('；' + skipNotes.slice(0, 3).join('；')) : '';
                throw new Error('没有生成任何纹样（' + failed.length + ' 层失败，' + (layers.length - failed.length) + ' 层跳过）' + firstFail + firstSkip);
            }
            try { blank.remove(); } catch (eBlank) {
                plog('警告: 母版空白层删除失败(不影响输出): ' + (eBlank && eBlank.message ? eBlank.message : String(eBlank)));
            }

            /* ---- 按源图层层级嵌套输出组(只做父子级, 不加剪辑蒙版) ---- */
            var nested = 0, nestFail = 0;
            for (var np = 0; np < madePaths.length; np++) {
                var npPath = madePaths[np], npGroup = groupByPath[npPath];
                if (!npGroup) continue;
                var parentG = nearestAncestorGroup(npPath);
                if (parentG && parentG !== npGroup) {
                    try {
                        if (nestGroup(master, npGroup, parentG) > 0) { nested++; if (!nestMethodSeen) nestMethodSeen = nestMethodUsed; }
                        else { nestFail++; plog('警告: 组嵌套失败 ' + npPath); }
                    } catch (eNest) {
                        nestFail++;
                        plog('警告: 组嵌套异常 ' + npPath + ' | ' + (eNest && eNest.message ? eNest.message : String(eNest)));
                    }
                }
            }
            // 嵌套后仍为空的容器组: 子层嵌套失败时会留下空组, 结构校验会判「空输出组」, 这里先清掉
            var emptyC = 0;
            for (var eci = 0; eci < madePaths.length; eci++) {
                var eg = groupByPath[madePaths[eci]];
                if (eg && !eg.artLayers.length && !eg.layerSets.length) { try { eg.remove(); emptyC++; } catch (eEc) {} }
            }
            if (emptyC) plog('已清理空容器组: ' + emptyC + ' 个');
            // 清理母版顶层可能残留的散层(嵌套用的临时图层等)
            var strays = 0;
            try {
                while (master.artLayers.length) { master.artLayers[0].remove(); strays++; }
            } catch (eStray) {}
            if (strays) plog('已清理母版顶层散层: ' + strays + ' 个');
            plog('输出组父子级: 已嵌套 ' + nested + ' 组, 失败 ' + nestFail + ' 组, 容器组 ' + (function () { var c = 0; for (var k in containerPaths) c++; return c; })() + ', 嵌套方式=' + nestMethodSeen);

            stage = '母版结构验证';
            var qaShapeCount = validateMasterDoc(master, made, !config.fast, wpx, hpx);
            log('MASTER_QA PASS | 组=' + made + ' 形状层=' + qaShapeCount + ' 全部为黑色填充+矢量蒙版' + (!config.fast ? ' 区域蒙版=完整' : ' 区域蒙版=诊断模式未建立'));

            var outFolder = new Folder(config.outputDir);
            if (!outFolder.exists) outFolder.create();
            var psdFile = new File(outFolder.fsName + '/ZG_master_' + ts + '.psd');
            var opts = new PhotoshopSaveOptions(); opts.layers = true; opts.embedColorProfile = true;
            stage = '保存母版';
            // 先释放取样文档, 降低保存时的内存/暂存压力(大图层保存慢多与此有关)
            if (sampleReuse && sampleReuse.doc) {
                try { sampleReuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eSC0) {}
                sampleReuse.doc = null;
                plog('已关闭取样临时文档');
            }
            if (usedCh) {   // 交付物里不留中间通道
                try { usedCh.remove(); } catch (eCh) {}
                usedCh = null;
                try { master.activeChannels = [master.channels[0], master.channels[1], master.channels[2]]; } catch (eCh2) {}
                plog('已删除区域占用通道 ZG_used_region');
            }
            plog('保存母版...');
            /* 存盘前最后再压一次"不折光"输出组的隐藏状态。
             * PS 2020 实测: 给组(尤其带矢量蒙版的组)设 visible=false 之后, 只要再删过/移过别的图层
             * (母版空白层清理 blank.remove()、嵌套用的临时图层增删、清理散层), 组的 visible 会被
             * 悄悄还原成 true —— 生成时日志写着 OK(hidden), 存出来的母版里这些组却是亮的。
             * 这里在最后统一重设一遍并回读确认, 让"不折光"真正落到交付的 PSD 里。 */
            if (hiddenGroups.length) {
                var hidFail = 0, hidGone = 0;
                for (var hgi = 0; hgi < hiddenGroups.length; hgi++) {
                    var hg = hiddenGroups[hgi], hgAlive = true;
                    try { hg.visible = false; } catch (eHg) { hgAlive = false; }
                    if (!hgAlive) {
                        /* 组可能已被"空容器清理"删掉: 还能读到 id 才算真失败 */
                        try { var hgId = hg.id; hidFail++; } catch (eGone) { hidGone++; }
                        continue;
                    }
                    try { if (hg.visible) hidFail++; } catch (eHg2) { hidFail++; }
                }
                var hidOk = hiddenGroups.length - hidFail - hidGone;
                plog('不折光输出组隐藏确认: ' + hidOk + '/' + (hiddenGroups.length - hidGone) + (hidFail ? (' (仍可见 ' + hidFail + ' 组)') : '') + (hidGone ? (' (组已删除 ' + hidGone + ')') : ''));
            }
            master.saveAs(psdFile, opts, false, Extension.LOWERCASE);
            saved = true;
            plog('完成: ' + psdFile.fsName);
            plog('路径读取方式: ' + pathReadInfo + '; 失败层=' + failed.length + '; 被覆盖跳过=' + covered);

            report.unshift('折光纹母版生成报告', '时间: ' + new Date().toString(), '源: ' + src.name,
                '画布: ' + wpx + 'x' + hpx + ' px @ ' + ppi + ' ppi', '输出: ' + psdFile.fsName,
                '生成组数: ' + made, '未生成/跳过: ' + (layers.length - made), '失败层: ' + failed.length,
                '避免重复生成: ' + (config.noOverlap !== false && !config.fast ? '开(子层优先, 被覆盖跳过 ' + covered + ' 层)' : '关'),
                '不折光命名(已生成但隐藏): ' + hiddenCount + ' 组',
                '输出组父子级: 已嵌套 ' + nested + ' 组, 失败 ' + nestFail + ' 组',
                '路径读取方式: ' + pathReadInfo, '');
            var repFile = new File(outFolder.fsName + '/master_report_' + ts + '.txt');
            repFile.encoding = 'UTF8';
            if (repFile.open('w')) { repFile.write('\uFEFF' + report.join('\r\n')); repFile.close(); }

            return { count: made, failed: failed, report: report, psd: psdFile.fsName };
        } catch (e) {
            plog('终止: ' + stage + ' | ' + (e && e.message ? e.message : String(e)));
            throw new Error(stage + ' 失败: ' + (e && e.message ? e.message : String(e)));
        } finally {
            if (sampleReuse && sampleReuse.doc) {
                try { sampleReuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eSC) {}
                sampleReuse.doc = null;
            }
            if (analysisReuse && analysisReuse.doc) {
                try { analysisReuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eAC) {}
                analysisReuse.doc = null;
            }
            if (master && !saved) master.close(SaveOptions.DONOTSAVECHANGES);
            app.preferences.rulerUnits = oldUnits;
            app.displayDialogs = oldDialogs;
        }
    }

    ZG.generate = generate;
    ZG.collectLayers = collectLayers;
    ZG.detectSingleArtwork = detectSingleArtwork;
    ZG.colorFlowField = colorFlowField;
    ZG.sampleFlowRGB = sampleFlowRGB;
    ZG.previewClipBase = function (src,layer) {
        if (!isClippedLayer(layer)) return null;
        return findClipBase(src,layer) || {visible:false};
    };
    ZG.suggest = suggest;
    ZG.suggestAll = suggestAll;
    ZG.suggestFor = suggestFor;
    ZG.PATTERN_FAMILY = PATTERN_FAMILY;
    ZG.analyzeLayer = analyzeLayer;
    ZG.splitLayer = splitLayer;
    ZG.sanitize = sanitize;
    ZG.num = num;
    ZG.pathReadInfo = function () { return pathReadInfo; };
    /* 仅供 scripts/ 下的自检脚本调用, 不参与生成流程。
     * 用途: 在 Photoshop 里直接跑纯函数自检(不建文档、不生成母版), 见 references/validation.md。 */
    ZG.__selftest = {
        copySampleLayer: copySampleLayer,
        isNoRefraction: isNoRefraction,
        isClippedLayer: isClippedLayer,
        needsNativePath: needsNativePath,
        regionLoops: regionLoops,
        patternGeometry: patternGeometry,
        currentPattern: currentPattern,
        patternSettings: patternSettings,
        rdpClosed: rdpClosed,
        normalizePolys: normalizePolys,
        planShapeBatches: planShapeBatches,
        genFacet: genFacet,
        genParallel: genParallel,
        genFan: genFan,
        genVortex: genVortex,
        fillVoids: fillVoids,
        genPetal: genPetal,
        genChevron: genChevron,
        genFeather: genFeather,
        genMoireRadial: genMoireRadial,
        colorFlowField: colorFlowField,
        colorDirection: colorDirection,
        singleArtwork: singleArtwork,
        sampleIsInk: sampleIsInk,
        inkName: inkName,
        computeFeatures: computeFeatures,
        filterPolysToRegion: filterPolysToRegion,
        buildParityGrid: buildParityGrid,
        gridPointInside: gridPointInside,
        genScale: genScale,
        genDots: genDots,
        genContour: genContour,
        ensureTempDoc: ensureTempDoc,
        gridRectOutside: gridRectOutside,
        circleRibbon: circleRibbon,
        offsetPolyline: offsetPolyline,
        renderLayerSmallRGB: renderLayerSmallRGB,
        kmeansSmall: kmeansSmall,
        buildParts: buildParts,
        classifyParts: classifyParts,
        prepareSplitClasses: prepareSplitClasses,
        writeMaskBMP: writeMaskBMP,
        splitLayer: splitLayer,
        getRegionSubs: getRegionSubs,
        subsBBox: subsBBox,
        subsPxToPt: subsPxToPt,
        polysBBox: polysBBox,
        boundsNear: boundsNear,
        MAX_SUBPATHS: MAX_SUBPATHS
    };
}());
