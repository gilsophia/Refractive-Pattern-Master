#target illustrator
/* 折光纹核心库 · Illustrator 版
 * 由 Photoshop 版 refraction_core.jsx 移植而来 (来源: Refractive-Pattern-Master / 折光纹工具箱 beta0.3)。
 * 移植原则: 纹样几何、建议规则、区域裁剪算法与 PS 版逐行等价; 仅替换平台相关部分:
 *   - 区域取样: PS 用图层透明度 → 工作路径; AI 直接读取矢量轮廓(联合/孔洞用复合路径+非零环绕规则)
 *   - 输出结构: PS 用黑色形状层 + 组矢量蒙版; AI 用黑色填充路径 + 剪裁蒙版(clipping mask)
 *   - 母版格式: .ai (矢量, 可编辑)
 *   - 画面分析: PS 用位图结构张量; AI 用矢量线段方向统计(近似)
 * 由 折光纹工具箱.jsx (GUI 入口) / generate_refraction_ai.jsx (job.json 入口) 通过 $.evalFile 共用。
 * 不包含 UI 与 JSON 解析, 只暴露 ZG.generate / ZG.collectLayers 等。 */
var ZG = {};
var ZG_CORE_VERSION = '2026-10-12-ai0.3c';   // 便于在 zg_progress.txt 里确认实际运行的版本

(function () {
    /* 进度日志: generate() 会把写文件的实现注册到 plogImpl;
     * 取样/分析等模块级函数用 plog 输出诊断, 未注册时静默丢弃。 */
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
    function arrSum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }

    /* ---------------- 折线压缩与上限 ----------------
     * AI 对路径节点数的硬上限比 PS 宽松, 但单条剪裁路径/剪裁蒙版同样需要控制规模。
     * 保留 PS 版的预算数字(900 条子路径 / 1000 点/条 / 250000 节点/区域), 行为与报告保持一致。 */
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
    /* 把多边形包成 PS 版相同的子路径结构(entireSubPath + anchor), 让共用几何代码无须修改。
     * 本移植内部全部使用"已展平的折线"; 只有写入文档时才变成带控制点的路径。 */
    function mkSub(poly) {
        var pts = [];
        for (var i = 0; i < poly.length; i++) {
            pts.push({ anchor: [poly[i][0], poly[i][1]], leftDirection: [poly[i][0], poly[i][1]], rightDirection: [poly[i][0], poly[i][1]], kind: 'corner' });
        }
        return { entireSubPath: pts, closed: true, operation: 'add' };
    }
    function subAnchors(sub) {
        var out = [], pts = sub.entireSubPath;
        for (var i = 0; i < pts.length; i++) out.push([pts[i].anchor[0], pts[i].anchor[1]]);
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
    function limitSub(sub) {
        var poly = subAnchors(sub);
        if (poly.length <= MAX_SUB_POINTS) return sub;
        return mkSub(limitPoly(poly, MAX_SUB_POINTS));
    }
    /* 子路径的近似面积(px², 有符号: 正负代表环绕方向, 即外框/洞)与周长。
     * 只按锚点算 —— 用于筛碎片足够, 不做几何交付。 */
    function subSignedArea(sub) {
        var pts = sub.entireSubPath, n = pts.length, s = 0;
        if (n < 3) return 0;
        for (var i = 0; i < n; i++) {
            var a = pts[i].anchor, b = pts[(i + 1) % n].anchor;
            s += a[0] * b[1] - b[0] * a[1];
        }
        return s / 2;
    }
    function subPerimeter(sub) {
        var pts = sub.entireSubPath, n = pts.length, p = 0;
        for (var i = 0; i < n; i++) {
            var a = pts[i].anchor, b = pts[(i + 1) % n].anchor;
            p += Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
        }
        return p;
    }
    /* 把子路径压进单条剪裁路径的子路径上限(与 PS 版一致的 900 条预算)。
     * 按 |面积| 从大到小保留: 外框的面积必然大于它内部的洞, 所以按面积取前 N 条
     * 不会出现「洞留下、外框被丢」把蒙版填反的错。 */
    function limitSubs(subs) {
        var out = [], i;
        for (i = 0; i < subs.length; i++) out.push(limitSub(subs[i]));
        if (out.length <= MAX_SUBPATHS) return out;
        var arr = [];
        for (i = 0; i < out.length; i++) arr.push({ s: out[i], a: Math.abs(subSignedArea(out[i])) });
        arr.sort(function (x, y) { return y.a - x.a; });
        var kept = [];
        for (i = 0; i < MAX_SUBPATHS; i++) kept.push(arr[i].s);
        return kept;
    }
    /* 蒙版裁切边界简化(只在子路径数超过上限时才动手, 不超上限就原样保留):
     * 先丢掉放不下「线宽+密隙」一个重复单元的碎屑, 若还超上限, 再按 |面积| 保留最大的 MAX_SUBPATHS 条。 */
    function simplifyMaskSubs(subs, cfg) {
        var out = [], i;
        if (subs.length <= MAX_SUBPATHS) {
            for (i = 0; i < subs.length; i++) out.push(limitSub(subs[i]));
            return { subs: out, dropped: 0, areaKept: 0, areaAll: 0 };
        }
        var unit = cfg.linePx + cfg.gapDensePx;
        var minArea = unit * unit, minWidth = unit;
        var kept = [], dropped = 0, areaKept = 0, areaAll = 0;
        for (i = 0; i < subs.length; i++) {
            var a = Math.abs(subSignedArea(subs[i])), per = subPerimeter(subs[i]);
            areaAll += a;
            if (a < minArea || (per > 1e-6 && 2 * a / per < minWidth)) { dropped++; continue; }
            kept.push({ s: subs[i], a: a });
            areaKept += a;
        }
        if (kept.length > MAX_SUBPATHS) {
            kept.sort(function (x, y) { return y.a - x.a; });
            for (i = MAX_SUBPATHS; i < kept.length; i++) { dropped++; areaKept -= kept[i].a; }
            kept = kept.slice(0, MAX_SUBPATHS);
        }
        out = [];
        for (i = 0; i < kept.length; i++) out.push(limitSub(kept[i].s));
        return { subs: out, dropped: dropped, areaKept: areaKept, areaAll: areaAll };
    }
    function subsBBox(subs) {
        var b = [1e18, 1e18, -1e18, -1e18], n = 0;
        for (var i = 0; i < subs.length; i++) {
            var pts = subs[i].entireSubPath;
            for (var j = 0; j < pts.length; j++) {
                var a = pts[j].anchor; n++;
                if (a[0] < b[0]) b[0] = a[0]; if (a[0] > b[2]) b[2] = a[0];
                if (a[1] < b[1]) b[1] = a[1]; if (a[1] > b[3]) b[3] = a[1];
            }
        }
        return n ? b : null;
    }
    function boxesIntersect(a, c) {
        return !!a && !!c && a[0] < c[2] && a[2] > c[0] && a[1] < c[3] && a[3] > c[1];
    }

    /* ---------------- "不折光"标记 (与 PS 版一致, 模糊识别) ----------------
     * 图层或编组命名里带这些字样即表示该层(及其全部子项)不做折光:
     * 照常生成, 但生成的输出组会被隐藏, 便于与源文件的层级/可见性对应。 */
    var NO_REFRACTION_MARKS = ['不加折光', '不需要折光', '不需要加折光纹', '不折光', '不做折光', '不要折光', '不用折光', '无需折光', '无须折光', '不需折光', '免折光', '不压纹', '不加纹', '无纹', '不做', '不用', '不要', '跳过'];
    var NO_REFRACTION_ASCII_RE = /\bskip\b|no[\s_-]?refraction|\[skip\]/i;
    function isNoRefraction(name) {
        var v = String(name == null ? '' : name);
        for (var i = 0; i < NO_REFRACTION_MARKS.length; i++) if (v.indexOf(NO_REFRACTION_MARKS[i]) >= 0) return true;
        return NO_REFRACTION_ASCII_RE.test(v);
    }

    /* ---------------- 启发式建议 (本地规则 + 候选集 + 相邻差分) ----------------
     * 与 PS 版完全一致: 名字规则给候选集, 上下文(全库用量轮换/相邻避让/家族避让)定稿。 */
    var PATTERN_FAMILY = {
        parallel: 'linear', facet: 'linear', dash_field: 'linear', carbon_fiber: 'linear',
        zigzag: 'angular', chevron: 'angular', herringbone: 'angular', meander: 'angular', checker: 'angular',
        diamond_lattice: 'lattice', diamond_tri: 'lattice', triangle_lattice: 'lattice', hex_lattice: 'lattice', scale: 'lattice',
        flow: 'flow', content_flow: 'flow', bilateral_flow: 'flow', short_curve: 'flow',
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
        [/头发|发丝|发束|毛发|hair/i, { cands: ['content_flow', 'flow', 'chevron', 'bilateral_flow', 'short_curve'], why: '头发' }],
        [/云|cloud|烟|smoke|雾|气/i, { cands: ['contour', 'topographic', 'wave', 'vortex', 'short_curve'], why: '云/烟/雾' }],
        [/水|波|浪|海|河|湖|water|wave/i, { cands: ['wave', 'ripple', 'content_flow', 'flow', 'topographic', 'dash_field'], why: '水/波' }],
        [/印花|图案|花样|提花|print|pattern/i, { cands: ['diamond_lattice', 'checker', 'petal_rosette', 'meander', 'scale'], why: '印花/图案' }],
        [/飘带|丝带|衣|布|裙|袖|袍|cloth|fabric|ribbon|带/i, { cands: ['content_flow', 'flow', 'bilateral_flow', 'wave', 'herringbone'], why: '织物/飘带' }],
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
        [/火|焰|燃烧|flame|fire/i, { cands: ['content_flow', 'flow', 'chevron', 'zigzag', 'vortex', 'wave'], why: '火焰' }],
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
        [/玻璃|镜面|反光|glass|mirror/i, { cands: ['diamond_lattice', 'parallel', 'fan', 'triangle_lattice'], why: '玻璃/反光' }],
        [/装饰|花纹|元素|ornament|deco/i, { cands: ['short_curve', 'dot_field', 'petal_rosette', 'diamond_tri', 'dash_field'], why: '装饰元素' }],
        [/阴影|暗部|shadow/i, { cands: ['short_curve', 'dash_field', 'parallel'], why: '阴影/暗部' }],
        [/夜空|星空|星尘|starfield|starry|星/i, { cands: ['dot_field', 'moire_radial', 'vortex', 'dash_field'], why: '星空' }],
        [/极光|aurora|光效|glow/i, { cands: ['moire_radial', 'vortex', 'wave', 'fan'], why: '极光/光效' }],
        [/天空|sky/i, { cands: ['topographic', 'wave', 'parallel', 'dash_field'], why: '天空' }],
        [/纺织|编织|格|棋盘|checker|weave|格子/i, { cands: ['herringbone', 'checker', 'diamond_lattice', 'carbon_fiber', 'meander'], why: '纺织/格子' }],
        [/背景|底|background|bg|大面积/i, { cands: ['parallel', 'facet', 'wave', 'topographic', 'moire_radial', 'dash_field'], why: '背景/大面积' }]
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
        if (info.type === 'Group' && /[（(]内容拆分[）)]$/.test(name)) { r.skip = true; r.reason = '内容拆分容器 → 仅对子层生成纹样'; return r; }
        if (isNoRefraction(name)) { r.hide = true; r.reason = '名称含不折光标记 → 照常生成但输出组隐藏'; return r; }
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
        if (!matched && info.type === 'Layer' && areaFrac > 0.95) {
            r.skip = true; r.reason = '疑似整图合成/底图层 → 默认跳过'; return r;
        }
        if (!cands) {
            if (aspect > 3) { cands = ['flow', 'content_flow', 'chevron', 'bilateral_flow', 'wave', 'parallel']; why = '细长(长宽比 ' + aspect.toFixed(1) + ')'; }
            else if (areaFrac < 0.03) { cands = ['short_curve', 'dash_field', 'dot_field', 'scale', 'concentric', 'petal_rosette', 'ripple', 'diamond_tri']; why = '小区域'; }
            else if (areaFrac > 0.6) { cands = ['parallel', 'wave', 'topographic', 'moire_radial', 'facet', 'dash_field', 'contour', 'checker']; why = '大面积(占画布 ' + Math.round(areaFrac * 100) + '%)'; }
            else { cands = ['parallel', 'facet', 'diamond_lattice', 'herringbone', 'checker', 'wave', 'zigzag', 'dash_field', 'carbon_fiber', 'meander']; why = '规则区域'; }
        }
        /* 画面证据(可选): 名字没命中时用内容特征选候选; 命中时只补充方向与理由。 */
        var an = info.analysis;
        if (an && an.ok) {
            var ev = '画面走向 ' + Math.round(an.dirDeg) + '°(一致度 ' + an.coherence.toFixed(2) + ', 弯折 ' + an.curvature.toFixed(2) + ', 径向 ' + an.radial.toFixed(2) + ', 细节 ' + an.busy.toFixed(2) + ')';
            if (!matched) {
                if (an.radial > 0.35) { cands = ['fan', 'moire_radial', 'petal_rosette', 'concentric', 'ripple']; why = ev + ' 放射状'; }
                else if (an.radial < -0.35) { cands = ['concentric', 'ripple', 'scale', 'petal_rosette', 'wave']; why = ev + ' 同心状'; }
                else if (an.coherence > 0.5 && an.curvature < 0.22) { cands = ['parallel', 'facet', 'dash_field', 'carbon_fiber', 'checker', 'meander']; why = ev + ' 直纹走势'; }
                else if (an.coherence > 0.35) { cands = ['content_flow', 'flow', 'chevron', 'bilateral_flow', 'wave', 'zigzag']; why = ev + ' 随形走势'; }
                else if (an.busy > 0.18) { cands = ['dot_field', 'short_curve', 'dash_field', 'scale', 'carbon_fiber']; why = ev + ' 细碎纹理'; }
                else { cands = ['topographic', 'contour', 'wave', 'short_curve', 'dot_field']; why = ev + ' 平缓面'; }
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
    /* 整份图层表一次性建议: 小区域先选(与生成的"子层优先"一致)。 */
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
        order.sort(function (x, y) { return x.a - y.a; });
        var used = {}, assigned = [];
        for (i = 0; i < n; i++) assigned.push(null);
        for (var oi = 0; oi < order.length; oi++) {
            var idx = order[oi].i, r = base[idx];
            if (r.skip || r.hide) { assigned[idx] = r; continue; }
            var avoid = {}, avoidFam = {};
            for (j = 0; j < adj[idx].length; j++) {
                var nr = assigned[adj[idx][j]];
                if (nr && !nr.skip && !nr.hide && nr.pattern) {
                    avoid[nr.pattern] = true;
                    if (PATTERN_FAMILY[nr.pattern]) avoidFam[PATTERN_FAMILY[nr.pattern]] = true;
                }
            }
            var cands = r.candidates || [r.pattern];
            var pick = pickCandidate(cands, { used: used, avoid: avoid, avoidFam: avoidFam });
            r.pattern = pick;
            if (avoid[pick]) r.direction_deg = (r.direction_deg + 45) % 180;
            r.reason = (r.why || '') + '；选中 ' + pick + (avoid[pick] ? '（相邻已用同纹样，已换向 45°）' : '');
            used[pick] = (used[pick] || 0) + 1;
            assigned[idx] = r;
        }
        return assigned;
    }
    /* 单层建议(带当前分配上下文): 给 GUI "建议当前层" 用。 */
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

    /* ---------------- 画面内容分析 (矢量近似) ----------------
     * PS 版: 把图层渲染成小位图, 用结构张量求 主走向/一致度/弯折度/径向性/细节密度 + 8x8 角度场。
     * AI 版: 直接统计矢量线段的走向(双角向量加权), 公式与 PS 版一致, 只是"梯度"换成了"线段方向"。
     * 输出字段与 genContentFlow 期望的 8x8 角度场结构完全相同。 */
    function analyzePolys(polys, wpx, hpx) {
        var i, j;
        var E = 0, C2 = 0, S2 = 0;
        var cxw = 0, cyw = 0;
        var NC = 8;
        var cellC = new Array(NC * NC), cellS = new Array(NC * NC), cellW = new Array(NC * NC);
        for (i = 0; i < NC * NC; i++) { cellC[i] = 0; cellS[i] = 0; cellW[i] = 0; }
        var bx0 = 1e18, by0 = 1e18, bx1 = -1e18, by1 = -1e18;
        var segs = [];
        for (i = 0; i < polys.length; i++) {
            var p = polys[i], n = p.length;
            if (n < 3) continue;
            for (j = 0; j < n; j++) {
                var a = p[j], b = p[(j + 1) % n];
                var ux = b[0] - a[0], uy = b[1] - a[1];
                var L = Math.sqrt(ux * ux + uy * uy);
                if (L < 1e-9) continue;
                var c2 = (ux * ux - uy * uy) / (L * L), s2 = 2 * ux * uy / (L * L);
                E += L;
                C2 += L * c2; S2 += L * s2;
                var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
                cxw += mx * L; cyw += my * L;
                if (a[0] < bx0) bx0 = a[0]; if (a[0] > bx1) bx1 = a[0];
                if (a[1] < by0) by0 = a[1]; if (a[1] > by1) by1 = a[1];
                segs.push([a, b, L, c2, s2]);
            }
        }
        var out = { ok: false, w: wpx, h: hpx };
        if (E < 1e-9 || bx1 <= bx0 || by1 <= by0) { return out; }
        var coherence = Math.sqrt(C2 * C2 + S2 * S2) / E;
        var dirDeg = ((0.5 * Math.atan2(S2, C2) * 180 / Math.PI) % 180 + 180) % 180;
        var cxm = cxw / E, cym = cyw / E;
        var radSum = 0;
        for (i = 0; i < segs.length; i++) {
            var sg = segs[i], smx = (sg[0][0] + sg[1][0]) / 2, smy = (sg[0][1] + sg[1][1]) / 2;
            var px = smx - cxm, py = smy - cym, r2 = px * px + py * py;
            if (r2 < 1) continue;
            radSum += sg[2] * (sg[3] * ((px * px - py * py) / r2) + sg[4] * (2 * px * py / r2));
        }
        var radial = radSum / E;
        /* 8x8 分块: 主方向在相邻块间的平均转角 + 供随形流场使用的角度场 */
        for (i = 0; i < segs.length; i++) {
            var s2g = segs[i], mx2 = (s2g[0][0] + s2g[1][0]) / 2, my2 = (s2g[0][1] + s2g[1][1]) / 2;
            var ci = Math.min(NC - 1, Math.floor((my2 - by0) * NC / (by1 - by0))) * NC + Math.min(NC - 1, Math.floor((mx2 - bx0) * NC / (bx1 - bx0)));
            cellC[ci] += s2g[2] * s2g[3]; cellS[ci] += s2g[2] * s2g[4]; cellW[ci] += s2g[2];
        }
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
        var field = { nx: NC, ny: NC, x0: bx0, y0: by0, x1: bx1, y1: by1, cos2: [], sin2: [], w: [] };
        for (i = 0; i < NC * NC; i++) { field.cos2.push(cellC[i]); field.sin2.push(cellS[i]); field.w.push(cellW[i]); }
        /* fill: 区域多边形面积和 / 内容包围盒面积(与 PS 版"内容占比"含义对齐的近似);
         * busy: 线段总长相对画布面积的密度(PS 版为边缘像素比例, 阈值同量级) */
        var areaSum = 0;
        for (i = 0; i < polys.length; i++) areaSum += Math.abs(signedArea(polys[i]));
        var bboxArea = (bx1 - bx0) * (by1 - by0);
        var fill = bboxArea > 0 ? clamp(areaSum / bboxArea, 0, 1) : 0;
        var busy = clamp(E / ((wpx || 1) * (hpx || 1)) * 8, 0, 1);
        out.ok = true;
        out.dirDeg = dirDeg;
        out.coherence = coherence;
        out.curvature = curvN ? (curvSum / curvN) : 0;
        out.radial = radial;
        out.busy = busy;
        out.fill = fill;
        out.field = field;
        return out;
    }

    /* ================= 坐标映射 =================
     * 内部统一使用"PS 风格 px": 原点=源画板左上角, y 向下, 1px = 1pt (72dpi 等价)。
     * 读取源文档时把 AI 文档坐标(y 向上) 转成 px; 写入母版(画板 [0,0,w,-h])时再转回。 */
    function abOf(doc) {
        var r = null;
        try { r = doc.artboards[0].artboardRect; } catch (e) { r = null; }
        if (!r || r.length !== 4) { return { left: 0, top: 0, w: toNum(doc.width), h: toNum(doc.height) }; }
        return { left: toNum(r[0]), top: toNum(r[1]), w: toNum(r[2]) - toNum(r[0]), h: toNum(r[1]) - toNum(r[3]) };
    }
    function readerFor(doc) {
        var ab = abOf(doc);
        return {
            left: ab.left, top: ab.top, w: ab.w, h: ab.h,
            toPS: function (x, y) { return [x - ab.left, ab.top - y]; }
        };
    }
    var masterReader = { left: 0, top: 0, toPS: function (x, y) { return [x, -y]; } };

    /* ================= 矢量取样 =================
     * 把一个"图层"或"编组"的全部可见矢量轮廓收集为:
     *   beziers[] : 每项 { pts:[{a,l,r,t}], closed } (px 坐标, y 向下)
     *   groups[]  : 环绕方向归一化分组 { s, e, kind: fill|ribbonOut|ribbonIn }
     *   notes[]   : 近似/跳过说明(置入图按矩形等) */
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
    function signedArea(poly) {
        var a = 0, n = poly.length;
        for (var i = 0; i < n; i++) { var j = (i + 1) % n; a += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1]; }
        return a / 2;
    }
    function bezToPoly(bez) {
        var pts = bez.pts, n = pts.length, poly = [];
        function eq(a, b) { return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9; }
        for (var i = 0; i < n; i++) {
            var a = pts[i];
            poly.push([a.a[0], a.a[1]]);
            if (!bez.closed && i === n - 1) break;
            var nb = pts[(i + 1) % n], c1 = a.r, c2 = nb.l, p1 = nb.a;
            if (eq(c1, a.a) && eq(c2, p1)) continue;   // 直线段不加密
            for (var k = 1; k < 6; k++) {
                var t = k / 6, mt = 1 - t;
                poly.push([
                    mt * mt * mt * a.a[0] + 3 * mt * mt * t * c1[0] + 3 * mt * t * t * c2[0] + t * t * t * p1[0],
                    mt * mt * mt * a.a[1] + 3 * mt * mt * t * c1[1] + 3 * mt * t * t * c2[1] + t * t * t * p1[1]
                ]);
            }
        }
        return poly;
    }
    function polyToBez(poly) {
        var pts = [];
        for (var i = 0; i < poly.length; i++) pts.push({ a: [poly[i][0], poly[i][1]], l: [poly[i][0], poly[i][1]], r: [poly[i][0], poly[i][1]], t: 'corner' });
        return { pts: pts, closed: true };
    }
    function closeBez(bez) { return { pts: bez.pts, closed: true }; }
    function reverseBez(bez) {
        var src = bez.pts, n = src.length, out = [];
        for (var i = n - 1; i >= 0; i--) out.push({ a: src[i].a, l: src[i].r, r: src[i].l, t: src[i].t });
        return { pts: out, closed: bez.closed };
    }
    function forceSign(bez, target) {
        var a = signedArea(bezToPoly(bez));
        if ((target < 0 && a > 0) || (target > 0 && a < 0)) return reverseBez(bez);
        return bez;
    }
    /* 路径读取缓存(按对象 uuid): 父级容器与子层重复取样同一批对象时只读一次 DOM。
     * 缓存对象只读不改(方向归一化都会产生新对象), 可安全在多次区域构建间共享。
     * 超大路径(常见于转换生成的刀线/描摹稿, 单条几万到上百万节点)按锚点抽稀读取:
     * 巨大路径本身就是密集折线, 抽稀到 ~3000 点对区域/蒙版(容差 0.6~1.5pt)无可见影响,
     * 读取速度可提升几十倍。 */
    var pathReadCache = {};
    var regStats = { n: 0, t: 0 };
    function readPathPoints(pathItem, reader) {
        /* 缓存键: 优先 uuid; 普通路径可能没有 uuid, 用"父级名+序号+点数"复合键
         * (同一次生成期间源文档不被改动, 键稳定)。 */
        var ck = '';
        try { if (pathItem.uuid) ck = 'u' + String(pathItem.uuid); } catch (eU0) {}
        if (!ck) {
            try {
                var pn = '';
                try { pn = String(pathItem.parent.name || ''); } catch (eP) {}
                ck = 'p' + pn + '#' + String(pathItem.index) + '#' + String(pathItem.pathPoints.length);
            } catch (eU2) { ck = ''; }
        }
        if (ck && pathReadCache[ck]) return pathReadCache[ck];
        var pts = [], q = null, n = 0;
        try { n = pathItem.pathPoints.length; } catch (e) { return null; }
        /* 单条路径最多读约 400 个锚点(超出即等距抽稀): DOM 读取成本按点计,
         * 而密集稿件的相邻锚点间距 <0.5pt, 抽稀 2~8 倍后的弦误差仍在蒙版容差内。 */
        var stride = 1;
        if (n > 400) {
            stride = Math.ceil(n / 400);
            if (n > 2000) plog('区域读取: 大路径 节点=' + n + ' 抽稀步长=' + stride);
        }
        for (var i = 0; i < n; i += stride) {
            q = pathItem.pathPoints[i];
            var a = reader.toPS(q.anchor[0], q.anchor[1]);
            if (stride > 1) {
                pts.push({ a: a, l: a, r: a, t: 'corner' });   // 抽稀模式只取锚点(密集折线无需手柄)
            } else {
                var l = reader.toPS(q.leftDirection[0], q.leftDirection[1]);
                var r = reader.toPS(q.rightDirection[0], q.rightDirection[1]);
                pts.push({ a: a, l: l, r: r, t: 'corner' });   // 不读 pointType: 形状由手柄决定
            }
        }
        var closed = true;
        try { closed = !!pathItem.closed; } catch (eC) {}
        var out = { pts: pts, closed: closed };
        if (ck) pathReadCache[ck] = out;
        regStats.n++;
        if (regStats.n % 50 === 0) plog('区域读取进度: 路径 ' + regStats.n + ' (缓存 ' + (ck ? '开' : '关') + ')');
        else {
            var nowT = new Date().getTime();
            if (nowT - regStats.t > 5000) { regStats.t = nowT; plog('区域读取进度: 路径 ' + regStats.n + ' ...'); }
        }
        return out;
    }
    /* 闭合折线 → 内外两条等距环(给闭合描边做轮廓化)。 */
    function offsetClosedRing(pts, half) {
        var n = pts.length, out = [], inn = [];
        for (var i = 0; i < n; i++) {
            var prev = pts[(i - 1 + n) % n], next = pts[(i + 1) % n];
            var dx = next[0] - prev[0], dy = next[1] - prev[1], len = Math.sqrt(dx * dx + dy * dy);
            var nx = 0, ny = 0;
            if (len >= 1e-9) { nx = -dy / len; ny = dx / len; }
            out.push([pts[i][0] + nx * half, pts[i][1] + ny * half]);
            inn.push([pts[i][0] - nx * half, pts[i][1] - ny * half]);
        }
        inn.reverse();
        return [out, inn];
    }
    function readPathInto(p, out, reader) {
        if (p.hidden) return;
        var hasFill = false, strokeW = 0;
        try { hasFill = p.filled && p.fillColor && String(p.fillColor.typename) !== 'NoColor'; } catch (eF) {}
        try { if (p.stroked && p.strokeColor && String(p.strokeColor.typename) !== 'NoColor') strokeW = toNum(p.strokeWidth); } catch (eS) {}
        if (!hasFill && !(strokeW > 0)) return;
        var bez = readPathPoints(p, reader);
        if (!bez || bez.pts.length < 2) return;
        if (hasFill) {
            var b2 = bez.closed ? bez : closeBez(bez);
            out.beziers.push(b2);
            out.groups.push({ s: out.beziers.length - 1, e: out.beziers.length - 1, kind: 'fill' });
        }
        if (strokeW > 0) {
            var center = bezToPoly(bez);
            var half = strokeW / 2;
            if (bez.closed && center.length >= 3) {
                var rings = offsetClosedRing(center, half);
                out.beziers.push(polyToBez(rings[0]));
                out.groups.push({ s: out.beziers.length - 1, e: out.beziers.length - 1, kind: 'ribbonOut' });
                out.beziers.push(polyToBez(rings[1]));
                out.groups.push({ s: out.beziers.length - 1, e: out.beziers.length - 1, kind: 'ribbonIn' });
            } else if (center.length >= 2) {
                var rib = offsetPolyline(center, half);
                if (rib && rib.length >= 3) {
                    out.beziers.push(polyToBez(rib));
                    out.groups.push({ s: out.beziers.length - 1, e: out.beziers.length - 1, kind: 'ribbonOut' });
                }
            }
        }
    }
    function bboxRectInto(node, out, reader) {
        try {
            var b = node.visibleBounds;
            if (!b || b[2] - b[0] <= 0 || b[3] - b[1] <= 0) return;
            var p0 = reader.toPS(b[0], b[1]), p1 = reader.toPS(b[2], b[3]);
            var x0 = Math.min(p0[0], p1[0]), x1 = Math.max(p0[0], p1[0]);
            var y0 = Math.min(p0[1], p1[1]), y1 = Math.max(p0[1], p1[1]);
            var poly = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
            out.beziers.push(polyToBez(poly));
            out.groups.push({ s: out.beziers.length - 1, e: out.beziers.length - 1, kind: 'fill' });
            out.notes.push(String(node.typename) + ' 按包围盒近似: ' + (node.name || ''));
        } catch (eB) {}
    }
    function textOutlineInto(tf, out, reader) {
        var dup = null, gol = null;
        try {
            dup = tf.duplicate();
            gol = dup.createOutline();
            collectRegion(gol, out, reader, 0);
        } catch (e) {
            try { if (gol) gol.remove(); } catch (e2) {}
            bboxRectInto(tf, out, reader);
        } finally {
            try { if (gol) gol.remove(); } catch (e3) {}
        }
    }
    function collectRegion(node, out, reader, depth) {
        if (!node || depth > 24) return;
        try { if (node.hidden) return; } catch (eH) {}
        var t = String(node.typename);
        if (t === 'PathItem') { readPathInto(node, out, reader); return; }
        if (t === 'CompoundPathItem') {
            /* 复合路径的全部子路径必须作为"一个分组"做包含关系归一化(外圈负/孔正),
             * 否则孔会被当成实心子路径(旧的按子路径分组的写法会把圆环填死)。 */
            try {
                var cStart = out.beziers.length, cGStart = out.groups.length;
                for (var i = 0; i < node.pathItems.length; i++) readPathInto(node.pathItems[i], out, reader);
                var cEnd = out.beziers.length - 1;
                if (cEnd >= cStart) {
                    /* 把这次加入的所有分组并成一个 fill 分组(范围内子路径做整体定号) */
                    out.groups.length = cGStart;
                    out.groups.push({ s: cStart, e: cEnd, kind: 'fill' });
                }
            } catch (eC) {}
            return;
        }
        if (t === 'GroupItem') {
            var kids = null;
            try { kids = node.pageItems; } catch (eG) { return; }
            if (node.clipped && kids.length) { collectRegion(kids[0], out, reader, depth + 1); return; }
            for (var j = 0; j < kids.length; j++) collectRegion(kids[j], out, reader, depth + 1);
            return;
        }
        if (t === 'TextFrame') { textOutlineInto(node, out, reader); return; }
        if (t === 'Layer') {
            try { for (var k = 0; k < node.pageItems.length; k++) collectRegion(node.pageItems[k], out, reader, depth + 1); } catch (eL) {}
            return;
        }
        bboxRectInto(node, out, reader);
    }
    /* 环绕方向归一化: 外框统一取负号(与 compoundPath 命令的规范化方向一致), 洞取正号;
     * 这样重叠外框的非零环绕数不会互相抵消, 复合路径 = 精确联合(与 PS 版选区联合等价)。 */
    function normalizeRegion(out) {
        var i, j;
        for (var g = 0; g < out.groups.length; g++) {
            var grp = out.groups[g];
            if (grp.e > grp.s) {
                /* 一个源对象里的多条子路径(复合路径): 最大面积=外框, 按包含深度交替定号 */
                var polys = [], areas = [], idxs = [];
                for (i = grp.s; i <= grp.e; i++) {
                    polys[i] = bezToPoly(out.beziers[i]);
                    areas[i] = Math.abs(signedArea(polys[i]));
                    idxs.push(i);
                }
                idxs.sort(function (x, y) { return areas[y] - areas[x]; });
                for (i = 0; i < idxs.length; i++) {
                    var id = idxs[i], cen = [0, 0];
                    var pp = polys[id];
                    for (j = 0; j < pp.length; j++) { cen[0] += pp[j][0]; cen[1] += pp[j][1]; }
                    cen[0] /= pp.length; cen[1] /= pp.length;
                    var depthN = 0;
                    for (j = 0; j < idxs.length; j++) {
                        if (idxs[j] === id) continue;
                        if (areas[idxs[j]] <= areas[id]) continue;
                        if (pointInPoly(cen, polys[idxs[j]])) depthN++;
                    }
                    out.beziers[id] = forceSign(out.beziers[id], (depthN % 2 === 0) ? -1 : 1);
                }
            } else if (grp.kind === 'fill') {
                out.beziers[grp.s] = forceSign(out.beziers[grp.s], -1);
            } else if (grp.kind === 'ribbonOut') {
                out.beziers[grp.s] = forceSign(out.beziers[grp.s], -1);
            } else if (grp.kind === 'ribbonIn') {
                out.beziers[grp.s] = forceSign(out.beziers[grp.s], 1);
            }
        }
    }
    /* 区域数据缓存: GUI 的分析/建议与 generate 共用, 避免重复取样。 */
    var regionCache = {};
    function regionKeyOf(item) {
        try { if (item.uuid) return String(item.uuid); } catch (eU) {}
        try { return String(item.typename) + '#' + String(item.name) + '#' + String(item.index); } catch (eI) {}
        return String(item.typename) + '#' + String(item.name);
    }
    function clearRegionCache() { regionCache = {}; pathReadCache = {}; }
    function getRegionData(doc, item) {
        var key = regionKeyOf(item);
        if (regionCache[key]) return regionCache[key];
        regStats.n = 0; regStats.t = new Date().getTime();
        var reader = readerFor(doc);
        var out = { beziers: [], groups: [], notes: [] };
        collectRegion(item, out, reader, 0);
        normalizeRegion(out);
        var subs = [];
        for (var i = 0; i < out.beziers.length; i++) subs.push(mkSub(bezToPoly(out.beziers[i])));
        /* 注: 重叠子路径不再做联合运算 —— 本移植的整套判定(栅格/裁剪钥匙孔路径)都按
         * 非零环绕工作, 同号重叠外框自然表现为并集(非零≠0); 联合轮廓(unionOutline)
         * 仅保留给"扣除已生成区域"使用(那里的输入本身是无重叠的干净环)。 */
        var data = { subs: subs, beziers: out.beziers, bounds: subsBBox(subs), notes: out.notes, unionized: false };
        regionCache[key] = data;
        return data;
    }
    function mkRectBez(x0, y0, x1, y1) {
        return polyToBez([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    }

    /* ---------------- 区域联合轮廓(非零环绕等价) ----------------
     * Illustrator 的 compoundPath 命令会把复合路径规范成"奇偶填充": 两个重叠对象会被挖洞。
     * 因此当区域内部存在重叠(多对象叠放、描边带、交叉飘带等)时, 这里用
     * "扫描线求环绕 + 行进方块(marching squares)追踪等值线 + RDP 简化" 生成
     * 与 PS 版选区联合完全等价的边界, 精度约为一个网格步长(默认 ≤ 画布/1024, ≥0.6pt)。 */
    function subsMaxCoverage(subs) {
        var bb = subsBBox(subs);
        if (!bb) return 0;
        var dim = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
        var cell = Math.max(8, dim / 128);
        var G = buildParityGrid(subs, cell);
        if (!G) return 0;
        var mx = 0;
        for (var i = 0; i < G.par.length; i++) { var v = G.par[i]; if (v < 0) v = -v; if (v > mx) mx = v; }
        return mx;
    }
    /* 多集合扫描线 + 行进方块: 按 keepFn(各集合环绕数) 生成边界轮廓。
     * 用于: 联合(keepFn=wA!=0) 与 相减(keepFn=wA!=0 && wB==0) —— 与 PS 版选区布尔等价,
     * 全程确定性, 不依赖 Illustrator 菜单命令。 */
    function outlineFromSubsets(sets, keepFn, cellHint) {
        var i, j, k;
        var bb = null;
        for (i = 0; i < sets.length; i++) {
            var b = subsBBox(sets[i]);
            if (!b) continue;
            if (!bb) bb = [b[0], b[1], b[2], b[3]];
            else {
                if (b[0] < bb[0]) bb[0] = b[0]; if (b[1] < bb[1]) bb[1] = b[1];
                if (b[2] > bb[2]) bb[2] = b[2]; if (b[3] > bb[3]) bb[3] = b[3];
            }
        }
        if (!bb) return [];
        var dim = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
        var cell = cellHint || Math.max(0.6, dim / 1024);
        var x0 = bb[0] - cell, y0 = bb[1] - cell;
        var C = Math.max(2, Math.ceil((bb[2] - bb[0]) / cell) + 2);
        var R = Math.max(2, Math.ceil((bb[3] - bb[1]) / cell) + 2);
        var guard = 0;
        while (C * R > 3000000 && guard++ < 8) {
            cell *= 1.5;
            C = Math.max(2, Math.ceil((bb[2] - bb[0]) / cell) + 2);
            R = Math.max(2, Math.ceil((bb[3] - bb[1]) / cell) + 2);
        }
        /* 每个集合单独建"行-边"表 */
        var rowEdgesBySet = [];
        for (k = 0; k < sets.length; k++) {
            var subs = sets[k];
            var rowEdges = new Array(R);
            for (i = 0; i < R; i++) rowEdges[i] = null;
            for (i = 0; i < subs.length; i++) {
                var pts = subs[i].entireSubPath, n = pts.length;
                if (n < 3) continue;
                for (j = 0; j < n; j++) {
                    var a = pts[j].anchor, b2 = pts[(j + 1) % n].anchor;
                    var ay = a[1], by = b2[1];
                    if (ay === by) continue;
                    var r0 = Math.floor((Math.min(ay, by) - y0) / cell); if (r0 < 0) r0 = 0; if (r0 >= R) r0 = R - 1;
                    var r1 = Math.floor((Math.max(ay, by) - y0) / cell); if (r1 < 0) r1 = 0; if (r1 >= R) r1 = R - 1;
                    for (var r = r0; r <= r1; r++) {
                        if (!rowEdges[r]) rowEdges[r] = [];
                        rowEdges[r].push(a[0], ay, b2[0], by);
                    }
                }
            }
            rowEdgesBySet.push(rowEdges);
        }
        var segs = [];
        function emitCell(c, r, p00, p10, p01, p11) {
            var Lx = x0 + (c + 0.5) * cell, Rx = x0 + (c + 1.5) * cell;
            var Ty = y0 + (r - 0.5) * cell, By = y0 + (r + 0.5) * cell;
            var Mx = x0 + (c + 1) * cell, My = y0 + r * cell;
            var idx = (p00 ? 8 : 0) | (p10 ? 4 : 0) | (p01 ? 2 : 0) | (p11 ? 1 : 0);
            if (idx === 0 || idx === 15) return;
            switch (idx) {
                case 1: segs.push([Mx, By, Rx, My]); break;
                case 2: segs.push([Lx, My, Mx, By]); break;
                case 3: segs.push([Lx, My, Rx, My]); break;
                case 4: segs.push([Mx, Ty, Rx, My]); break;
                case 5: segs.push([Mx, Ty, Mx, By]); break;
                case 6: segs.push([Mx, Ty, Rx, My]); segs.push([Lx, My, Mx, By]); break;
                case 7: segs.push([Mx, Ty, Lx, My]); break;
                case 8: segs.push([Mx, Ty, Lx, My]); break;
                case 9: segs.push([Mx, Ty, Lx, My]); segs.push([Mx, By, Rx, My]); break;
                case 10: segs.push([Mx, Ty, Mx, By]); break;
                case 11: segs.push([Mx, Ty, Rx, My]); break;
                case 12: segs.push([Lx, My, Rx, My]); break;
                case 13: segs.push([Lx, My, Mx, By]); break;
                case 14: segs.push([Mx, By, Rx, My]); break;
            }
        }
        var prev = null;
        var wCur = new Array(sets.length);
        for (var r2 = 0; r2 < R; r2++) {
            var y = y0 + (r2 + 0.5) * cell;
            var cur = new Array(C);
            for (k = 0; k < sets.length; k++) wCur[k] = 0;
            /* 各集合在本行的交点 */
            var xsBySet = new Array(sets.length);
            for (k = 0; k < sets.length; k++) {
                var re = rowEdgesBySet[k][r2], xs = null;
                if (re) {
                    xs = [];
                    for (var s2 = 0; s2 < re.length; s2 += 4) {
                        var ay2 = re[s2 + 1], by2 = re[s2 + 3], dir = 0;
                        if (ay2 <= y && by2 > y) dir = 1; else if (by2 <= y && ay2 > y) dir = -1;
                        if (dir) xs.push([re[s2] + (y - ay2) * (re[s2 + 2] - re[s2]) / (by2 - ay2), dir]);
                    }
                    xs.sort(function (m, n2) { return m[0] - n2[0]; });
                }
                xsBySet[k] = xs;
            }
            var xis = new Array(sets.length);
            for (k = 0; k < sets.length; k++) xis[k] = 0;
            for (var c2 = 0; c2 < C; c2++) {
                var cx = x0 + (c2 + 0.5) * cell;
                for (k = 0; k < sets.length; k++) {
                    var xss = xsBySet[k];
                    if (xss) while (xis[k] < xss.length && xss[xis[k]][0] < cx) { wCur[k] += xss[xis[k]][1]; xis[k]++; }
                }
                cur[c2] = keepFn.apply(null, wCur) ? 1 : 0;
            }
            if (prev) {
                for (var c3 = 0; c3 < C - 1; c3++) emitCell(c3, r2, prev[c3], prev[c3 + 1], cur[c3], cur[c3 + 1]);
            }
            prev = cur;
            if (r2 % 256 === 0 && r2 > 0) plog('轮廓扫描: 行 ' + r2 + '/' + R + ' 段=' + segs.length);
        }
        /* 无向缝合: 把线段按端点接成闭合环 */
        var map = {}, i2;
        function key(x, y) { return Math.round(x * 100) + '_' + Math.round(y * 100); }
        for (i2 = 0; i2 < segs.length; i2++) {
            var sg = segs[i2];
            var k1 = key(sg[0], sg[1]), k2 = key(sg[2], sg[3]);
            if (!map[k1]) map[k1] = [];
            if (!map[k2]) map[k2] = [];
            map[k1].push(i2); map[k2].push(i2);
        }
        var used = new Array(segs.length), loops = [];
        for (i2 = 0; i2 < segs.length; i2++) {
            if (used[i2]) continue;
            used[i2] = true;
            var loop = [[segs[i2][0], segs[i2][1]]];
            var startK = key(segs[i2][0], segs[i2][1]);
            var curX = segs[i2][2], curY = segs[i2][3];
            var curK = key(curX, curY);
            var g2 = 0;
            while (g2++ < 500000) {
                loop.push([curX, curY]);
                if (curK === startK) break;
                var cands = map[curK], nextIdx = -1;
                if (cands) {
                    for (var m = 0; m < cands.length; m++) {
                        if (!used[cands[m]]) { nextIdx = cands[m]; break; }
                    }
                }
                if (nextIdx < 0) break;
                used[nextIdx] = true;
                var sg2s = segs[nextIdx];
                var e1k = key(sg2s[0], sg2s[1]), e2k = key(sg2s[2], sg2s[3]);
                if (e1k === curK) { curX = sg2s[2]; curY = sg2s[3]; curK = e2k; }
                else { curX = sg2s[0]; curY = sg2s[1]; curK = e1k; }
            }
            if (loop.length >= 4) {
                var chk = key(loop[0][0], loop[0][1]) === key(loop[loop.length - 1][0], loop[loop.length - 1][1]);
                if (chk) loop.pop();
                var simp = rdpClosed(loop, Math.max(cell * 1.2, 0.6));
                if (simp.length >= 3) loops.push(simp);
            }
            if (loops.length > 4000) break;
        }
        return loops;
    }
    function unionOutline(subs, cell) {
        return outlineFromSubsets([subs], function (wA) { return wA !== 0; }, cell);
    }

    /* 元素整体在区域外时才跳过(保守判定, 给边缘留 2 格余量, 不会误删贴边内容)。
     * 生成器用它跳过区域外元素: 与裁剪阶段丢弃等价, 稀疏/条形区域能省掉绝大部分几何。 */
    function elemOutsideGrid(G, cx, cy, r) {
        if (!G) return false;
        var m = 2 * G.cell;
        return gridRectOutside(G, cx - r - m, cy - r - m, cx + r + m, cy + r + m);
    }
    function rowOutsidePolys(G, pts) {
        if (!G || !pts || pts.length < 2) return false;
        var step = Math.max(1, Math.floor(pts.length / 8)), i;
        for (i = 0; i < pts.length; i += step) {
            if (!elemOutsideGrid(G, pts[i][0], pts[i][1], 0)) return false;
        }
        var last = pts[pts.length - 1];
        return elemOutsideGrid(G, last[0], last[1], 0);
    }

    /* ================= 文档写入与剪裁蒙版 ================= */
    function buildPathItemFromBez(parent, bez, black) {
        var p = parent.pathItems.add();
        var n = bez.pts.length, i;
        /* 逐点构建: setEntirePath 的数组在 1000~2500 点以上会报 Illegal Argument,
         * 而 pathPoints.add 逐点在数千点规模下既稳定又足够快(6000 点约 0.2 秒)。 */
        for (i = 0; i < n; i++) {
            var s = bez.pts[i];
            var pt = p.pathPoints.add();
            pt.anchor = [s.a[0], -s.a[1]];
            pt.leftDirection = [s.l[0], -s.l[1]];
            pt.rightDirection = [s.r[0], -s.r[1]];
            try { pt.pointType = (s.t === 'smooth') ? PointType.SMOOTH : PointType.CORNER; } catch (eT) {}
        }
        try { p.closed = bez.closed !== false; } catch (eC) {}
        /* 必须给所有路径显式填色 + filled=true:
         * 未设填色的路径在 AI 里会变成 filled=false, 会被剪裁完全忽略。
         * 剪裁路径不会被绘制, 颜色本身无影响。 */
        p.filled = true; p.stroked = false;
        var col = new RGBColor(); col.red = 0; col.green = 0; col.blue = 0;
        p.fillColor = col;
        return p;
    }
    /* 在输出组 shapeHost 里建立区域剪裁蒙版。
     * 走"钥匙孔"路线, 完全绕开 makeMask 菜单命令(实测该命令在脚本连续调用下会随机不生效,
     * 且偶发把内容裁成空白):
     *   1) 把所有蒙版环按包含关系定号(外框负、洞正), 保证非零环绕语义正确;
     *   2) 用零宽"桥"把多环(含孔洞/多岛)串成一条自贴的闭合路径 —— 桥来回各走一次,
     *      对奇偶与非零两种填充规则都不改变填充区域, 曲线手柄全部保留;
     *   3) 单条路径放到组顶, 用 clipped 属性(确定性 DOM 属性, 嵌套组也可靠)建立剪裁。 */
    function clonePt(p) { return { a: [p.a[0], p.a[1]], l: [p.l[0], p.l[1]], r: [p.r[0], p.r[1]], t: p.t }; }
    function cornerPt(p) { return { a: [p.a[0], p.a[1]], l: [p.a[0], p.a[1]], r: [p.a[0], p.a[1]], t: 'corner' }; }
    function normalizeLoopSigns(beziers) {
        var n = beziers.length, out = [], i, j;
        if (!n) return out;
        var polys = [], areas = [];
        for (i = 0; i < n; i++) { polys.push(bezToPoly(beziers[i])); areas.push(Math.abs(signedArea(polys[i]))); }
        for (i = 0; i < n; i++) {
            var cen = [0, 0], pp = polys[i];
            for (j = 0; j < pp.length; j++) { cen[0] += pp[j][0]; cen[1] += pp[j][1]; }
            cen[0] /= pp.length; cen[1] /= pp.length;
            var depth = 0;
            for (j = 0; j < n; j++) {
                if (j === i || areas[j] <= areas[i]) continue;
                if (pointInPoly(cen, polys[j])) depth++;
            }
            out.push(forceSign(beziers[i], (depth % 2 === 0) ? -1 : 1));
        }
        return out;
    }
    function keyholePts(beziers) {
        var pts = [];
        function emitLoop(L) {
            pts.push(cornerPt(L.pts[0]));      // 零长接点: 切断上一段桥对曲线手柄的影响
            for (var i = 0; i < L.pts.length; i++) pts.push(clonePt(L.pts[i]));
            pts.push(cornerPt(L.pts[0]));      // 闭合复制(直出桥)
        }
        var anchor = beziers[0].pts[0];
        emitLoop(beziers[0]);
        for (var k = 1; k < beziers.length; k++) {
            pts.push(cornerPt(anchor));
            pts.push(cornerPt(beziers[k].pts[0]));
            emitLoop(beziers[k]);
        }
        pts.push(cornerPt(anchor));
        return pts;
    }
    function buildClipFor(master, shapeHost, maskBeziers) {
        if (!maskBeziers.length) throw new Error('区域轮廓为空, 无法建立剪裁蒙版');
        app.activeDocument = master;
        var norm = normalizeLoopSigns(maskBeziers);
        var clip = null;
        if (norm.length === 1) {
            clip = buildPathItemFromBez(shapeHost, norm[0], false);
        } else {
            clip = buildPathItemFromBez(shapeHost, { pts: keyholePts(norm), closed: true }, false);
        }
        clip.moveToBeginning(shapeHost);
        plog('剪裁路径: 环=' + norm.length + ' 类型=' + String(clip.typename) + ' 点数=' + clip.pathPoints.length + ' 填充=' + clip.filled + ' 闭合=' + clip.closed + ' 组内位置=' + clip.parent.pageItems[0].uuid + '/' + clip.uuid);
        var lastErr = '';
        for (var attempt = 0; attempt < 2 && !shapeHost.clipped; attempt++) {
            try { shapeHost.clipped = true; } catch (eCl) { lastErr = (eCl && eCl.message) ? eCl.message : String(eCl); }
        }
        if (!shapeHost.clipped) throw new Error('剪裁蒙版建立失败' + (lastErr ? (': ' + lastErr) : ''));
        return clip;
    }

    /* ================= 区域裁剪: 只保留真正落在区域里的纹样 =================
     * 与 PS 版相同的"细网格奇偶栅格"加速, 唯一区别: 内部全部用非零环绕规则
     * (本移植的区域轮廓是多对象联合的复合路径, 重叠外框同为负号, 用环绕数才是正确的"在区域内")。 */
    function segIntersect(ax, ay, bx, by, cx, cy, dx2, dy2) {
        var d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        var d2 = (bx - ax) * (dy2 - ay) - (by - ay) * (dx2 - ax);
        var d3 = (dx2 - cx) * (ay - cy) - (dy2 - cy) * (ax - cx);
        var d4 = (dx2 - cx) * (by - cy) - (dy2 - cy) * (bx - cx);
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    }
    function buildParityGrid(subs, cellPx) {
        var bb = subsBBox(subs);
        if (!bb) return null;
        var cell = Math.max(4, cellPx || 12);
        var cols = Math.max(1, Math.ceil((bb[2] - bb[0]) / cell) + 1);
        var rows = Math.max(1, Math.ceil((bb[3] - bb[1]) / cell) + 1);
        while ((cols + 1) * (rows + 1) > 65536) {
            cell *= 1.25;
            cols = Math.max(1, Math.ceil((bb[2] - bb[0]) / cell) + 1);
            rows = Math.max(1, Math.ceil((bb[3] - bb[1]) / cell) + 1);
        }
        var cellEdges = new Array(cols * rows);
        var rowSegs = new Array(rows), i;
        for (i = 0; i < rows; i++) rowSegs[i] = null;
        function addEdge(ax, ay, bx, by) {
            if (ay !== by) {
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
            var pts = subs[p].entireSubPath, n = pts.length;
            if (n < 3) continue;
            for (var j = 0; j < n; j++) {
                var a = pts[j].anchor, b = pts[(j + 1) % n].anchor;
                addEdge(a[0], a[1], b[0], b[1]);
            }
        }
        /* 逐行扫描线求每格"格心环绕数(非零=在区域内)" */
        var par = new Array(cols * rows);
        for (i = 0; i < par.length; i++) par[i] = 0;
        for (var r2 = 0; r2 < rows; r2++) {
            var segs = rowSegs[r2];
            if (!segs || !segs.length) continue;
            var yMid = bb[1] + (r2 + 0.5) * cell, xs = [];
            for (var s = 0; s < segs.length; s += 4) {
                var ay = segs[s + 1], by = segs[s + 3], dir = 0;
                if (ay <= yMid && by > yMid) dir = 1;
                else if (by <= yMid && ay > yMid) dir = -1;
                if (dir) xs.push([segs[s] + (yMid - ay) * (segs[s + 2] - segs[s]) / (by - ay), dir]);
            }
            if (!xs.length) continue;
            xs.sort(function (m, n2) { return m[0] - n2[0]; });
            var xi = 0, wnd = 0;
            for (var c = 0; c < cols; c++) {
                var cxx = bb[0] + (c + 0.5) * cell;
                while (xi < xs.length && xs[xi][0] < cxx) { wnd += xs[xi][1]; xi++; }
                par[r2 * cols + c] = wnd;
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
        /* 性能关键: 只看格心环绕数(O(1))。栅格步距现在建得很细(约 1.5~2.5pt),
         * 边界处最多差一格, 与蒙版/简化容差同量级, 对本工具的用途足够。 */
        var c = Math.floor((x - G.bb[0]) / G.cell), r = Math.floor((y - G.bb[1]) / G.cell);
        if (c < 0 || r < 0 || c >= G.cols || r >= G.rows) return false;
        return G.par[r * G.cols + c] !== 0;
    }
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
        var step = Math.max(stepPx || 6, 2), out = [], dropped = 0;
        var bb = G.bb, cell = G.cell, cols = G.cols, rows = G.rows;
        for (var i = 0; i < polys.length; i++) {
            var p = polys[i];
            if (!p || p.length < 3) { dropped++; continue; }
            var px0, py0, px1, py1;
            var pbb = p._bb;
            if (pbb) { px0 = pbb[0]; py0 = pbb[1]; px1 = pbb[2]; py1 = pbb[3]; }
            else {
                px0 = 1e18; py0 = 1e18; px1 = -1e18; py1 = -1e18;
                for (var q = 0; q < p.length; q++) {
                    var pt = p[q];
                    if (pt[0] < px0) px0 = pt[0]; if (pt[0] > px1) px1 = pt[0];
                    if (pt[1] < py0) py0 = pt[1]; if (pt[1] > py1) py1 = pt[1];
                }
            }
            var keep = false;
            if (px0 >= bb[0] && py0 >= bb[1] && px1 <= bb[2] && py1 <= bb[3]) {
                var c0 = Math.floor((px0 - bb[0]) / cell), c1 = Math.floor((px1 - bb[0]) / cell);
                var r0 = Math.floor((py0 - bb[1]) / cell), r1 = Math.floor((py1 - bb[1]) / cell);
                if (c0 < 0) c0 = 0; if (c1 >= cols) c1 = cols - 1;
                if (r0 < 0) r0 = 0; if (r1 >= rows) r1 = rows - 1;
                var s0 = G.sat, w = G.w;
                var ec = s0[(r1 + 1) * w + (c1 + 1)] - s0[r0 * w + (c1 + 1)] - s0[(r1 + 1) * w + c0] + s0[r0 * w + c0];
                if (ec === 0) {
                    if (G.par[r0 * cols + c0] !== 0) out.push(p); else dropped++;
                    continue;
                }
            }
            for (var j = 0; j < p.length && !keep; j++) {
                var a = p[j], b2 = p[(j + 1) % p.length];
                var dx = b2[0] - a[0], dy = b2[1] - a[1];
                var len = Math.sqrt(dx * dx + dy * dy);
                var nSeg = Math.max(1, Math.ceil(len / step));
                for (var s = 0; s <= nSeg; s++) {
                    var t = s / nSeg;
                    if (gridPointInside(G, a[0] + dx * t, a[1] + dy * t)) { keep = true; break; }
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
            var a2 = poly[i], b2 = poly[(i + 1) % n];
            out.push([a2[0], a2[1]]);
            var L2 = seg[i], nsub = Math.floor(L2 / spacing);
            for (var m = 1; m <= nsub; m++) {
                var t = m / (nsub + 1);
                out.push([a2[0] + (b2[0] - a2[0]) * t, a2[1] + (b2[1] - a2[1]) * t]);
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
        var sign = signedArea(base) >= 0 ? 1 : -1;
        var offsets = [];
        for (var k = 0; k < n; k++) {
            var np = en[(k - 1 + n) % n], nn = en[k];
            var n1x = np[0] * sign, n1y = np[1] * sign, n2x = nn[0] * sign, n2y = nn[1] * sign;
            var denom = 1 + (n1x * n2x + n1y * n2y);
            if (denom < 0.5) denom = 0.5;
            offsets.push([(n1x + n2x) / denom, (n1y + n2y) / denom]);
        }
        return offsets;
    }
    function genContour(subs, cfg) {
        var polys = [], polyList = [], bestA = 0, refSign = 0, i, j;
        for (i = 0; i < subs.length; i++) {
            var pts = subs[i].entireSubPath, poly = [];
            for (j = 0; j < pts.length; j++) poly.push([pts[j].anchor[0], pts[j].anchor[1]]);
            polyList.push(poly);
        }
        for (i = 0; i < polyList.length; i++) { var a = signedArea(polyList[i]); if (Math.abs(a) > bestA) { bestA = Math.abs(a); refSign = (a >= 0) ? 1 : -1; } }
        if (bestA < 1) return [];
        var half = cfg.linePx / 2, step = cfg.linePx + cfg.gapMidPx, maxRings = 400;
        var contourPoints = 0;
        var maxBase = 400;
        for (i = 0; i < polyList.length; i++) {
            var a2 = signedArea(polyList[i]); if (a2 === 0) continue;
            if (((a2 >= 0) ? 1 : -1) !== refSign) continue;
            if (polyList[i].length < 3) continue;
            var perim = 0;
            for (j = 0; j < polyList[i].length; j++) {
                var pa = polyList[i][j], pb = polyList[i][(j + 1) % polyList[i].length];
                perim += Math.sqrt((pb[0] - pa[0]) * (pb[0] - pa[0]) + (pb[1] - pa[1]) * (pb[1] - pa[1]));
            }
            var spacing = Math.max(0.5, cfg.linePx / 4, perim / maxBase);
            var base = resamplePoly(polyList[i], spacing, maxBase); if (base.length < 3) continue;
            var baseArea = signedArea(base), offsets = computeOffsets(base);
            var d = half, ringCount = 0, prevArea = Math.abs(baseArea);
            while (ringCount < maxRings) {
                var ring = [];
                for (j = 0; j < base.length; j++) ring.push([base[j][0] + offsets[j][0] * d, base[j][1] + offsets[j][1] * d]);
                var ra = signedArea(ring);
                if (ra * baseArea <= 0) break;
                if (Math.abs(ra) >= prevArea - 1e-6) break;
                if (Math.abs(ra) < step * step) break;
                contourPoints += ring.length * 2;
                if (contourPoints > 250000 || polys.length >= 60000)
                    throw new Error('轮廓纹生成超过安全预算（250000节点），请拆分区域或手动加大间距；未截断纹样');
                polys.push(offsetPolyline(ring, half));
                prevArea = Math.abs(ra); d += step; ringCount++;
            }
        }
        return polys;
    }

    /* ---------------- 纹样生成 (单位 px, 与 PS 版逐行一致) ---------------- */
    function gapFor(b, cfg, x, y) {
        var u;
        if (cfg.gradientAxis === 'vertical') { u = (y - b.y0) / (b.y1 - b.y0); if (cfg.denseEnd === 'top') u = 1 - u; }
        else if (cfg.gradientAxis === 'horizontal') { u = (x - b.x0) / (b.x1 - b.x0); if (cfg.denseEnd === 'left') u = 1 - u; }
        else return cfg.gapMidPx;
        u = clamp(u, 0, 1);
        return cfg.gapSparsePx + (cfg.gapDensePx - cfg.gapSparsePx) * smooth(u);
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
        poly._bb = [bx0, by0, bx1, by1];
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
    function genFacet(b, cfg) {
        var p = projections(b, cfg), polys = [], ss = p.smin, guard = 0;
        var G = cfg.regionGrid;
        while (ss <= p.smax && guard < 300000) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var ax = px + p.tmin * p.dx, ay = py + p.tmin * p.dy;
            var bx = px + p.tmax * p.dx, by = py + p.tmax * p.dy;
            if (G && rowOutsidePolys(G, [[ax, ay], [(ax + bx) / 2, (ay + by) / 2], [bx, by]])) { ss += cfg.linePx + gap; guard++; continue; }
            var poly = ribbon2(ax, ay, bx, by, cfg.linePx / 2);
            if (poly) polys.push(poly);
            ss += cfg.linePx + gap;
            guard++;
        }
        return polys;
    }
    function genFlow(b, cfg) {
        var p = projections(b, cfg), polys = [], ss = p.smin;
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1, samples = 24;
        var G = cfg.regionGrid;
        while (ss <= p.smax) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / samples;
            for (var i = 0; i <= samples; i++) {
                var t = p.tmin + i * step, f = amp * Math.sin(2 * Math.PI * t / wave);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            if (G && rowOutsidePolys(G, pts)) { ss += cfg.linePx + gap; continue; }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
        }
        return polys;
    }
    /* 随形流场: 沿矢量分析得到的 8x8 角度场积分出流线; 没有场时退回普通 genFlow。 */
    function genContentFlow(b, cfg) {
        var F = cfg.flowField;
        if (!F || !F.nx || !F.ny || !F.cos2) return genFlow(b, cfg);
        var pitch = cfg.linePx + cfg.gapMidPx;
        var cell = Math.max(pitch, cfg.linePx * 1.5);
        var seedStep = cell * 0.5;
        function dirAt(x, y) {
            var u = (x - F.x0) / (F.x1 - F.x0) * (F.nx - 1);
            var v = (y - F.y0) / (F.y1 - F.y0) * (F.ny - 1);
            if (u < 0) u = 0; if (u > F.nx - 1) u = F.nx - 1;
            if (v < 0) v = 0; if (v > F.ny - 1) v = F.ny - 1;
            var x0 = Math.floor(u), y0 = Math.floor(v);
            var x1 = Math.min(F.nx - 1, x0 + 1), y1 = Math.min(F.ny - 1, y0 + 1);
            var fx = u - x0, fy = v - y0;
            var i00 = y0 * F.nx + x0, i10 = y0 * F.nx + x1, i01 = y1 * F.nx + x0, i11 = y1 * F.nx + x1;
            var c = F.cos2[i00] * (1 - fx) * (1 - fy) + F.cos2[i10] * fx * (1 - fy) + F.cos2[i01] * (1 - fx) * fy + F.cos2[i11] * fx * fy;
            var s = F.sin2[i00] * (1 - fx) * (1 - fy) + F.sin2[i10] * fx * (1 - fy) + F.sin2[i01] * (1 - fx) * fy + F.sin2[i11] * fx * fy;
            if (Math.abs(c) + Math.abs(s) < 1e-9) return cfg.dirRad;
            return 0.5 * Math.atan2(s, c);
        }
        var gx0 = Math.floor(b.x0 / cell) - 1, gy0 = Math.floor(b.y0 / cell) - 1;
        var gx1 = Math.ceil(b.x1 / cell) + 1, gy1 = Math.ceil(b.y1 / cell) + 1;
        var gw = gx1 - gx0 + 1;
        var occ = new Array(gw * (gy1 - gy0 + 1));
        for (var oi = 0; oi < occ.length; oi++) occ[oi] = 0;
        function mark(x, y) {
            var cx = Math.floor(x / cell) - gx0, cy = Math.floor(y / cell) - gy0;
            if (cx >= 0 && cy >= 0 && cx < gw && cy < gy1 - gy0 + 1) occ[cy * gw + cx] = 1;
        }
        function isOcc(x, y) {
            var cx = Math.floor(x / cell) - gx0, cy = Math.floor(y / cell) - gy0;
            if (cx < 0 || cy < 0 || cx >= gw || cy >= gy1 - gy0 + 1) return false;
            return occ[cy * gw + cx] === 1;
        }
        function openArea(x, y) {
            var a = dirAt(x, y);
            var px2 = -Math.sin(a) * cell * 0.4, py2 = Math.cos(a) * cell * 0.4;
            return !isOcc(x + px2, y + py2) && !isOcc(x - px2, y - py2);
        }
        var polys = [], guard = 0;
        var traceStep = Math.max(cfg.linePx * 0.8, cell * 0.3);
        function traceOne(sx, sy, sgn) {
            var pts = [], x = sx, y = sy, prevA = dirAt(sx, sy), cum = 0;
            for (var step = 0; step < 600; step++) {
                var a = dirAt(x, y);
                var dA = a - prevA;
                while (dA > Math.PI / 2) dA -= Math.PI;
                while (dA < -Math.PI / 2) dA += Math.PI;
                if (Math.abs(dA) > 0.9) break;
                var nx2 = x + sgn * Math.cos(a) * traceStep, ny2 = y + sgn * Math.sin(a) * traceStep;
                if (nx2 < b.x0 - pitch || nx2 > b.x1 + pitch || ny2 < b.y0 - pitch || ny2 > b.y1 + pitch) break;
                if (isOcc(nx2, ny2)) break;
                x = nx2; y = ny2; prevA = a;
                pts.push([x, y]);
                cum += Math.abs(dA);
                if (cum > Math.PI * 0.8) break;
            }
            return pts;
        }
        for (var sy = b.y0 + seedStep * 0.5; sy < b.y1 && guard < 20000; sy += seedStep) {
            for (var sx = b.x0 + seedStep * 0.5; sx < b.x1 && guard < 20000; sx += seedStep) {
                if (isOcc(sx, sy) || !openArea(sx, sy)) continue;
                var back = traceOne(sx, sy, -1);
                back.reverse();
                var line = back.concat([[sx, sy]], traceOne(sx, sy, 1));
                if (line.length < 3) continue;
                for (var mi = 0; mi < line.length; mi++) mark(line[mi][0], line[mi][1]);
                polys.push(offsetPolyline(line, cfg.linePx / 2));
                guard++;
            }
        }
        return polys.length ? polys : genFlow(b, cfg);
    }
    function tri(u) { var f = u - Math.floor(u); return f < 0.5 ? 4 * f - 1 : 3 - 4 * f; }
    function parallelFamily(b, cfg, dispFn, samples) {
        var p = projections(b, cfg);
        var polys = [], ss = p.smin, guard = 0;
        var G = cfg.regionGrid;
        while (ss <= p.smax && guard < 300000) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / samples;
            for (var i = 0; i <= samples; i++) {
                var t = p.tmin + i * step, f = dispFn(t);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            if (G && rowOutsidePolys(G, pts)) { ss += cfg.linePx + gap; guard++; continue; }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
            guard++;
        }
        return polys;
    }
    function genWave(b, cfg) {
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        return parallelFamily(b, cfg, function (t) { return amp * Math.sin(2 * Math.PI * t / wave); }, 24);
    }
    function genZigzag(b, cfg) {
        var amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        return parallelFamily(b, cfg, function (t) { return amp * tri(t / wave); }, 40);
    }
    function genChevron(b, cfg) {
        var p = projections(b, cfg), ba = cfg.branchAngleRad || (Math.PI / 4), polys = [];
        polys.push(offsetPolyline([[p.cx + p.tmin * p.dx, p.cy + p.tmin * p.dy], [p.cx + p.tmax * p.dx, p.cy + p.tmax * p.dy]], cfg.linePx / 2));
        var sinBa = Math.sin(ba); if (sinBa < 0.2) sinBa = 0.2;
        var pitch = (cfg.linePx + cfg.gapMidPx) / sinBa;
        var L = (p.smax - p.smin) + cfg.linePx;
        for (var s = 0; s < 2; s++) {
            var ang = cfg.dirRad + (s === 0 ? ba : -ba);
            var vx = Math.cos(ang), vy = Math.sin(ang);
            var startT = p.tmin + (s === 0 ? 0 : pitch / 2);
            for (var t = startT; t <= p.tmax + pitch; t += pitch) {
                var S = [p.cx + t * p.dx, p.cy + t * p.dy];
                var rb = ribbon2(S[0], S[1], S[0] + L * vx, S[1] + L * vy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
        }
        return polys;
    }
    function genFeather(b, cfg) {
        var p = projections(b, cfg), ba = cfg.branchAngleRad || (Math.PI / 4), polys = [];
        polys.push(offsetPolyline([[p.cx + p.tmin * p.dx, p.cy + p.tmin * p.dy], [p.cx + p.tmax * p.dx, p.cy + p.tmax * p.dy]], cfg.linePx / 2));
        var sinBa = Math.sin(ba); if (sinBa < 0.2) sinBa = 0.2;
        var pitch = (cfg.linePx + cfg.gapMidPx) / sinBa;
        var L = (p.smax - p.smin) + cfg.linePx;
        for (var s = 0; s < 2; s++) {
            var a0 = cfg.dirRad + (s === 0 ? ba : -ba), a1 = cfg.dirRad + (s === 0 ? ba * 2.2 : -ba * 2.2);
            var startT = p.tmin + (s === 0 ? 0 : pitch / 2);
            for (var t = startT; t <= p.tmax + pitch; t += pitch) {
                var S = [p.cx + t * p.dx, p.cy + t * p.dy], pts = [];
                for (var i = 0; i <= 8; i++) {
                    var u = i / 8, ang = a0 + (a1 - a0) * u, len = L * u;
                    pts.push([S[0] + len * Math.cos(ang), S[1] + len * Math.sin(ang)]);
                }
                polys.push(offsetPolyline(pts, cfg.linePx / 2));
            }
        }
        return polys;
    }
    function genBilateral(b, cfg) {
        var p = projections(b, cfg), polys = [], ss = p.smin, amp = cfg.ampPx || 0, wave = cfg.wavePx || 1;
        var gapBand = cfg.linePx + cfg.gapMidPx;
        var G = cfg.regionGrid;
        while (ss <= p.smax) {
            if (Math.abs(ss) < gapBand / 2) { ss += cfg.linePx + cfg.gapMidPx; continue; }
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny;
            var gap = gapFor(b, cfg, px, py);
            var pts = [], step = (p.tmax - p.tmin) / 24;
            for (var i = 0; i <= 24; i++) {
                var t = p.tmin + i * step, f = amp * Math.sin(2 * Math.PI * t / wave);
                pts.push([px + t * p.dx + f * p.nx, py + t * p.dy + f * p.ny]);
            }
            if (G && rowOutsidePolys(G, pts)) { ss += cfg.linePx + gap; continue; }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
            ss += cfg.linePx + gap;
        }
        return polys;
    }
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
        var p = projections(b, cfg), cell = unitCellPx(cfg, 2, 5), half = cfg.linePx / 2, polys = [];
        var row = p.smin;
        while (row <= p.smax + cell) {
            var pts = [], t = p.tmin, up = true;
            while (t < p.tmax) {
                var o = row + (up ? cell / 2 : -cell / 2);
                pts.push([p.cx + t * p.dx + o * p.nx, p.cy + t * p.dy + o * p.ny]);
                t += cell / 2;
                up = !up;
            }
            if (pts.length >= 2) polys.push(offsetPolyline(pts, half));
            row += cell / 2;
        }
        return polys;
    }
    function genMeander(b, cfg) {
        var p = projections(b, cfg), half = cfg.linePx / 2, polys = [];
        var pitch = cfg.linePx + cfg.gapMidPx;
        var cell = unitCellPx(cfg, 1, 2.5);
        var rowStep = cell + pitch;
        var rows = Math.max(1, Math.round((p.smax - p.smin) / rowStep));
        for (var r = 0; r < rows; r++) {
            var o = p.smin + rowStep * (r + 0.5), pts = [], t = p.tmin;
            var ph = (r % 2) ? cell : 0;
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
        var G = cfg.regionGrid;
        var cut = w + gap, cell = L + cut;
        var bend = Math.min(Math.abs(cfg.ampPx), L * 0.30);
        var slope = Math.PI * bend / cell;
        var pitch = (w + cfg.gapMidPx) * Math.sqrt(1 + slope * slope);
        for (var ss = p.smin - bend, row = 0; ss <= p.smax + bend; ss += pitch, row++) {
            var phase = (row % 2) * cell / 2;
            var first = Math.floor((p.tmin - phase) / cell) - 1;
            var last = Math.ceil((p.tmax - phase) / cell) + 1;
            for (var j = first; j < last; j++) {
                if (G) {
                    var tc0 = j * cell + phase + cut / 2 + L / 2;
                    var cxm = p.cx + tc0 * p.dx + (ss + bend) * p.nx, cym = p.cy + tc0 * p.dy + (ss + bend) * p.ny;
                    if (elemOutsideGrid(G, cxm, cym, L / 2 + bend + w)) continue;
                }
                var pts = [];
                for (var k = 0; k <= 24; k++) {
                    var t = j * cell + phase + cut / 2 + L * k / 24;
                    var sn = ss + bend * Math.sin(Math.PI * t / cell);
                    pts.push([p.cx + t * p.dx + sn * p.nx, p.cy + t * p.dy + sn * p.ny]);
                }
                polys.push(offsetPolyline(pts, w / 2));
            }
        }
        return polys;
    }
    function resolveCoord(v, totalPx, scale) { return (typeof v !== 'number') ? totalPx / 2 : (v <= 1 ? v * totalPx : v * scale); }
    function maxDistFrom(b, cx, cy) {
        var corners = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]], R = 0;
        for (var k = 0; k < 4; k++) { var dx = corners[k][0] - cx, dy = corners[k][1] - cy; var d = Math.sqrt(dx * dx + dy * dy); if (d > R) R = d; }
        return R;
    }
    function defaultInnerRadius(cfg, R) {
        if (cfg.innerRadiusPx > 0) return Math.max(cfg.innerRadiusPx, cfg.linePx);
        var pitch = cfg.linePx + cfg.gapMidPx;
        var r0 = Math.max(cfg.linePx * 4, pitch * 8);
        if (R && r0 > R * 0.6) r0 = R * 0.6;
        return Math.max(r0, cfg.linePx);
    }
    function withDir(cfg, ang) { var o = {}; for (var k in cfg) o[k] = cfg[k]; o.dirRad = ang; return o; }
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
        var r0 = defaultInnerRadius(cfg, R);
        var arc = cfg.fanArcRad || (Math.PI * 2 / 3), base = cfg.dirRad - arc / 2;
        var target = cfg.linePx + cfg.gapDensePx;
        var n = Math.max(1, Math.floor(arc * r0 / target)), step = arc / n, polys = [];
        function fill(a0, a1, depth) {
            if (depth >= 8) return;
            var mid = (a0 + a1) / 2;
            var start = Math.max(r0, 2 * target / (a1 - a0));
            if (start >= R) return;
            polys.push(wedge(cx, cy, start, R, mid, cfg.linePx));
            fill(a0, mid, depth + 1);
            fill(mid, a1, depth + 1);
        }
        for (var i = 0; i <= n; i++)
            polys.push(wedge(cx, cy, r0, R, base + step * i, cfg.linePx));
        for (var j = 0; j < n; j++) fill(base + step * j, base + step * (j + 1), 0);
        return polys;
    }
    function genConcentric(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, R = maxDistFrom(b, cx, cy) + cfg.linePx, polys = [];
        var r = cfg.innerRadiusPx + cfg.linePx / 2, guard = 0; if (r < cfg.linePx) r = cfg.linePx;
        while (r < R && guard < 100000) { polys.push(circleRibbon(cx, cy, r, cfg.linePx / 2)); r += cfg.linePx + cfg.gapMidPx; guard++; }
        return polys;
    }
    function genRipple(b, cfg) {
        var d = cfg.wavePx || 40, polys = [];
        for (var k = -1; k <= 1; k++) {
            var cc = {}; for (var key in cfg) cc[key] = cfg[key];
            cc.cxPx = cfg.cxPx + k * d * Math.cos(cfg.dirRad);
            cc.cyPx = cfg.cyPx + k * d * Math.sin(cfg.dirRad);
            polys = polys.concat(genConcentric(b, cc));
        }
        return polys;
    }
    function genVortex(b, cfg) {
        var cx = cfg.cxPx, cy = cfg.cyPx, R = maxDistFrom(b, cx, cy);
        var a = cfg.innerRadiusPx + cfg.linePx; if (a < cfg.linePx) a = cfg.linePx;
        var grow = (cfg.linePx + cfg.gapMidPx) / (2 * Math.PI), thMax = (R - a) / grow; if (thMax <= 0) return [];
        var steps = 600, polys = [];
        for (var arm = 0; arm < 2; arm++) {
            var pts = [];
            for (var i = 0; i <= steps; i++) { var th = thMax * i / steps + arm * Math.PI, r = a + grow * (thMax * i / steps); pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)]); }
            polys.push(offsetPolyline(pts, cfg.linePx / 2));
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
            polys.push(ellipseRibbon(cx + mid * Math.cos(ang), cy + mid * Math.sin(ang), petalRadius, w, ang, cfg.linePx / 2));
        }
        polys.push(circleRibbon(cx, cy, inner * 0.7, cfg.linePx / 2));
        return polys;
    }
    function genDiamond(b, cfg) { return genFacet(b, withDir(cfg, cfg.dirRad + Math.PI / 4)).concat(genFacet(b, withDir(cfg, cfg.dirRad - Math.PI / 4))); }
    function genTriLattice(b, cfg) { return genFacet(b, withDir(cfg, cfg.dirRad)).concat(genFacet(b, withDir(cfg, cfg.dirRad + Math.PI / 3))).concat(genFacet(b, withDir(cfg, cfg.dirRad - Math.PI / 3))); }
    function hexRibbon(cx, cy, r, half) {
        var pts = [];
        for (var i = 0; i < 6; i++) { var th = Math.PI / 6 + i * Math.PI / 3; pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)]); }
        pts.push([pts[0][0], pts[0][1]]);
        return offsetPolyline(pts, half);
    }
    function genHex(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var r = unitCellPx(cfg, 1, 3);
        var e = r - (pitch + cfg.linePx / 2) / Math.sqrt(3);
        if (e < r * 0.45) e = r * 0.45;
        var half = cfg.linePx / 2, polys = [], dx = Math.sqrt(3) * r, dy = 1.5 * r, row = 0;
        for (var y = b.y0 - dy; y < b.y1 + dy; y += dy) {
            var off = (row % 2) * dx / 2;
            for (var x = b.x0 - dx + off; x < b.x1 + dx; x += dx) polys.push(hexRibbon(x, y, e, half));
            row++;
        }
        return polys;
    }
    function genDiamondTri(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var d = unitCellPx(cfg, 3, 6);
        var half = cfg.linePx / 2;
        var innerW = Math.max(cfg.minLinePx || cfg.linePx, cfg.linePx * 0.7);
        var polys = [], rows = 0, y = b.y0 - d;
        var G = cfg.regionGrid;
        while (y < b.y1 + d) {
            var off = (rows % 2) ? d : 0;
            for (var x = b.x0 - d + off; x < b.x1 + d; x += d * 2) {
                if (G && elemOutsideGrid(G, x, y, d * 1.2)) continue;
                var e = d - pitch / 2;
                if (e < d * 0.3) e = d * 0.3;
                var c = [[x, y - e], [x + e, y], [x, y + e], [x - e, y]];
                polys.push(offsetPolyline(c.concat([c[0]]), half));
                var cuts = [];
                for (var k = 1; k <= 2; k++) {
                    var ek = e - k * 2 * pitch;
                    if (ek < e * 0.25) break;
                    cuts.push([x - ek - pitch, x - ek + pitch]);
                    cuts.push([x + ek - pitch, x + ek + pitch]);
                    var ck = [[x, y - ek], [x + ek, y], [x, y + ek], [x - ek, y]];
                    polys.push(offsetPolyline(ck.concat([ck[0]]), innerW / 2));
                }
                var segs = [[x - e, x + e]];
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
                    if (segs[sj][1] - segs[sj][0] < pitch) continue;
                    polys.push(offsetPolyline([[segs[sj][0], y], [segs[sj][1], y]], half));
                }
            }
            y += d; rows++;
        }
        return polys;
    }
    function genMoireRadial(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var R0 = maxDistFrom(b, cfg.cxPx, cfg.cyPx) + cfg.linePx + cfg.gapSparsePx;
        var autoInner = !(cfg.innerRadiusPx > 0);
        var r0 = autoInner ? Math.max(R0 * 0.25, pitch * 6) : Math.max(cfg.innerRadiusPx, cfg.linePx);
        if (r0 > R0 * 0.7) r0 = R0 * 0.7;
        var dtheta = (cfg.linePx + cfg.gapDensePx) / r0;
        var n = Math.floor(2 * Math.PI / dtheta);
        if (n < 24) n = 24;
        if (n > 720) n = 720;
        var amp = (cfg.ampPx && cfg.ampPx > 0) ? Math.max(cfg.ampPx, cfg.linePx * 2) : Math.max(cfg.linePx * 3, pitch * 2);
        var groups = [[0, 0], [1, 0], [0.34, 0.94]];
        var step = 2 * Math.PI / n;
        var polys = [];
        for (var g = 0; g < groups.length; g++) {
            var cx = cfg.cxPx + groups[g][0] * amp, cy = cfg.cyPx + groups[g][1] * amp;
            var Rg = maxDistFrom(b, cx, cy) + cfg.linePx + cfg.gapSparsePx;
            var ph = g / (groups.length * n);
            function pushFan(k, m, rIn, rOut) {
                if (m < 1 || rOut <= rIn) return;
                var span = Math.pow(2, k), off = (span - 1) / 2;
                for (var j = 0; j < m; j++) {
                    var th = (j * span + off + ph) * step;
                    var d0 = cfg.linePx / (2 * rIn), d1 = cfg.linePx / (2 * rOut);
                    polys.push([
                        [cx + rIn * Math.cos(th - d0), cy + rIn * Math.sin(th - d0)],
                        [cx + rOut * Math.cos(th - d1), cy + rOut * Math.sin(th - d1)],
                        [cx + rOut * Math.cos(th + d1), cy + rOut * Math.sin(th + d1)],
                        [cx + rIn * Math.cos(th + d0), cy + rIn * Math.sin(th + d0)]
                    ]);
                }
            }
            pushFan(0, n, r0, Rg);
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
    function genChecker(b, cfg) {
        var cell = cfg.wavePx || 24, polys = [], r = 0;
        for (var y = b.y0; y < b.y1; y += cell) {
            var c2 = 0;
            for (var x = b.x0; x < b.x1; x += cell) {
                var cb = { x0: x, y0: y, x1: Math.min(x + cell, b.x1), y1: Math.min(y + cell, b.y1) };
                var cc = withDir(cfg, cfg.dirRad + (((r + c2) % 2 === 0) ? 0 : Math.PI / 2));
                cc.gradientAxis = 'none'; cc.marginPx = 0;
                polys = polys.concat(genFacet(cb, cc));
                c2++;
            }
            r++;
        }
        return polys;
    }
    function genCarbon(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var L = Math.min(cfg.segLenPx || pitch * 4, pitch * 4);
        var cell = L + cfg.gapMidPx;
        var p = projections(b, withDir(cfg, cfg.dirRad + Math.PI / 4));
        var polys = [], row = 0;
        var G = cfg.regionGrid;
        for (var ss = p.smin; ss <= p.smax; ss += pitch) {
            var phase = (row % 2) * cell / 2;
            for (var t = p.tmin - cell + phase; t < p.tmax; t += cell) {
                var x = p.cx + t * p.dx + ss * p.nx, y = p.cy + t * p.dy + ss * p.ny;
                if (G && elemOutsideGrid(G, x + L * p.dx / 2, y + L * p.dy / 2, L / 2 + cfg.linePx)) continue;
                var rb = ribbon2(x, y, x + L * p.dx, y + L * p.dy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
            row++;
        }
        return polys;
    }
    function genScale(b, cfg) {
        var cell = unitCellPx(cfg, 2, 3), half = cfg.linePx / 2, polys = [], row = 0;
        var rr = cell * 0.36, rOut = rr + half;
        var uc = new Array(17), us = new Array(17);
        for (var u = 0; u <= 16; u++) { var th0 = Math.PI + Math.PI * u / 16; uc[u] = Math.cos(th0); us[u] = Math.sin(th0); }
        var G = cfg.regionGrid;
        for (var y = b.y0; y < b.y1; y += cell * 0.65) {
            var off = (row % 2) * cell / 2;
            for (var x = b.x0 + off; x < b.x1; x += cell) {
                if (G && gridRectOutside(G, x - rOut - half, y - rOut - half, x + rOut + half, y + half)) continue;
                var pts = [];
                for (var i = 0; i <= 16; i++) pts.push([x + cell * 0.36 * uc[i], y + cell * 0.36 * us[i]]);
                polys.push(offsetPolyline(pts, half));
            }
            row++;
        }
        return polys;
    }
    function genDash(b, cfg) {
        var p = projections(b, cfg), dash = cfg.segLenPx || 12, gap = cfg.gapMidPx;
        var cell = dash + gap, polys = [], ss = p.smin, row = 0;
        var G = cfg.regionGrid;
        while (ss <= p.smax) {
            var px = p.cx + ss * p.nx, py = p.cy + ss * p.ny, g = gapFor(b, cfg, px, py);
            var phase = (row % 2) * cell / 2;
            for (var t = p.tmin - cell + phase; t < p.tmax; t += cell) {
                var e = Math.min(t + dash, p.tmax);
                if (G) {
                    var tc = (t + e) / 2;
                    if (elemOutsideGrid(G, px + tc * p.dx, py + tc * p.dy, dash / 2 + cfg.linePx)) continue;
                }
                var rb = ribbon2(px + t * p.dx, py + t * p.dy, px + e * p.dx, py + e * p.dy, cfg.linePx / 2);
                if (rb) polys.push(rb);
            }
            ss += cfg.linePx + g;
            row++;
        }
        return polys;
    }
    function genDots(b, cfg) {
        var pitch = cfg.linePx + cfg.gapMidPx;
        var cell = unitCellPx(cfg, 2, 3);
        var r = cfg.ampPx || cfg.linePx * 3;
        var rMax = (cell - cfg.gapMidPx) / 2 - cfg.linePx / 2;
        if (rMax < cfg.linePx / 2) rMax = cfg.linePx / 2;
        if (r > rMax) r = rMax;
        if (r < cfg.linePx / 2) r = cfg.linePx / 2;
        var half = cfg.linePx / 2, polys = [], row = 0;
        var G = cfg.regionGrid;
        if (!(cell > 0) || !isFinite(cell) || !isFinite(r) || !isFinite(half)) throw new Error('点阵参数无效');
        var template = circleRibbon(0, 0, r, half), nodeCount = template.length;
        var candidateCount = 0, candidateRow = 0;
        plog('点阵预检: 步距=' + cell.toFixed(3) + 'px 单点节点=' + nodeCount + ' 预算=250000节点');
        for (var yy = b.y0; yy < b.y1; yy += cell) {
            var phase = (candidateRow % 2) * cell / 2;
            for (var xx = b.x0 + phase; xx < b.x1; xx += cell) {
                if (G && gridRectOutside(G, xx - r - half, yy - r - half, xx + r + half, yy + r + half)) continue;
                candidateCount++;
                if (candidateCount * nodeCount > 250000 || candidateCount > 60000)
                    throw new Error('点阵预检超过安全预算: 至少 ' + candidateCount + ' 个候选点 / ' + (candidateCount * nodeCount) + ' 节点。请缩小本层区域、分区域生成或手动加大间距；未自动改变疏密、未截断纹样。边界候选按保守预算计入。');
            }
            candidateRow++;
            if (candidateRow % 32 === 0) plog('点阵预检进度: 行=' + candidateRow + ' 候选=' + candidateCount);
        }
        plog('点阵预检通过: 候选=' + candidateCount + ' 节点上限=' + (candidateCount * nodeCount));
        for (var y = b.y0; y < b.y1; y += cell) {
            var off = (row % 2) * cell / 2;
            for (var x = b.x0 + off; x < b.x1; x += cell) {
                if (G && gridRectOutside(G, x - r - half, y - r - half, x + r + half, y + r + half)) continue;
                var dot = [];
                for (var di = 0; di < template.length; di++) dot.push([x + template[di][0], y + template[di][1]]);
                dot._bb = [x - r - half, y - r - half, x + r + half, y + r + half];
                polys.push(dot);
            }
            row++;
        }
        return polys;
    }

    /* ================= 母版构建辅助 ================= */
    function nowMs() { return new Date().getTime(); }
    /* 形状分批(与 PS 版相同的预算): 每批 ≤900 条子路径且 ≤10000 节点, 单区域 ≤60000 条 / 250000 节点。 */
    function planShapeBatches(polys) {
        var batches = [], start = 0, points = 0, total = 0;
        var maxPaths = MAX_SUBPATHS, maxPoints = 10000;
        for (var i = 0; i < polys.length; i++) {
            var n = polys[i].length;
            if (n > MAX_SUB_POINTS) throw new Error('单条路径节点数 ' + n + ' 超过子路径上限 ' + MAX_SUB_POINTS + '；未截断纹样');
            if (i > start && (i - start >= maxPaths || points + n > maxPoints)) {
                batches.push({ start: start, end: i, points: points });
                start = i; points = 0;
            }
            points += n; total += n;
            if (total > 250000 || i >= 60000)
                throw new Error('单区域纹样超过安全预算（60000 条 / 250000 节点），实际 ' + (i + 1) + ' 条 / ' + total + ' 节点；请放大「容差」、加大线宽净隙或拆成多个区域分次生成；未截断纹样');
        }
        if (start < polys.length) batches.push({ start: start, end: polys.length, points: points });
        return { batches: batches, points: total };
    }
    function createPatternBatch(host, chunk, name) {
        var bg = host.groupItems.add();
        bg.name = name;
        var col = new RGBColor(); col.red = 0; col.green = 0; col.blue = 0;
        for (var i = 0; i < chunk.length; i++) {
            var poly = chunk[i];
            var p = bg.pathItems.add();
            var anchors = [];
            for (var j = 0; j < poly.length; j++) anchors.push([poly[j][0], -poly[j][1]]);
            p.setEntirePath(anchors);
            p.closed = true; p.filled = true; p.stroked = false;
            p.fillColor = col;
        }
        return bg;
    }
    /* 剪裁路径用的贝塞尔数据按 |面积| 截到上限(与蒙版子路径截断同一规则) */
    function capBeziers(beziers, maxN) {
        if (beziers.length <= maxN) return beziers;
        var arr = [];
        for (var i = 0; i < beziers.length; i++) arr.push({ b: beziers[i], a: Math.abs(signedArea(bezToPoly(beziers[i]))) });
        arr.sort(function (x, y) { return y.a - x.a; });
        var out = [];
        for (i = 0; i < maxN; i++) out.push(arr[i].b);
        return out;
    }
    /* 母版结构验证: 顶层只允许 ZG_OUT__ 项; 剪裁组数 = 预期层数; 纹样路径数 > 0。 */
    function validateMaster(doc, expected, requireClip, wpx, hpx) {
        var hosts = 0, shapes = 0;
        function countGroup(grp) {
            var maskSkipIdx = grp.clipped ? 0 : -1;
            var items = grp.pageItems;
            for (var i = 0; i < items.length; i++) {
                var it = items[i], t = '';
                try { t = String(it.typename); } catch (e0) { continue; }
                if (t === 'PathItem') { if (i !== maskSkipIdx) shapes++; }
                else if (t === 'CompoundPathItem') { if (i !== maskSkipIdx) { try { shapes += it.pathItems.length; } catch (e1) {} } }
                else if (t === 'GroupItem') {
                    if (it.clipped) hosts++;
                    countGroup(it);
                }
            }
        }
        for (var li = 0; li < doc.layers.length; li++) {
            var lay = doc.layers[li], items = lay.pageItems;
            for (var gi = 0; gi < items.length; gi++) {
                var g = items[gi];
                if (String(g.typename) !== 'GroupItem' || String(g.name).indexOf('ZG_OUT__') !== 0)
                    throw new Error(String(g.name) + ': 出现非 ZG_OUT 输出项');
                if (g.clipped) {
                    hosts++;
                    /* 注: 剪裁路径被挂为蒙版后, AI 的 filled 读数恒为 false(正常行为),
                     * 不能用它校验; 蒙版有效性以 clipped 标志 + 建立时的显式填色为准。 */
                }
                countGroup(g);
            }
        }
        if (requireClip && hosts !== expected)
            throw new Error('母版剪裁组数不符: 期望 ' + expected + '，实际 ' + hosts);
        if (!shapes) throw new Error('母版没有可用纹样路径');
        return shapes;
    }

    /* ================= 图层枚举 ================= */
    function effectiveVisible(node) {
        var cur = node, guard = 0;
        while (cur && guard++ < 40) {
            try {
                if (String(cur.typename) === 'Layer') { if (!cur.visible) return false; }
                else if (cur.hidden) return false;
            } catch (e) {}
            try {
                var p = cur.parent;
                if (!p || String(p.typename) === 'Document') break;
                cur = p;
            } catch (e2) { break; }
        }
        return true;
    }
    function boundsInPS(node, reader) {
        var b = null;
        function walk(n) {
            try { if (n.hidden) return; } catch (eH) {}
            var t = String(n.typename);
            if (t === 'Layer') {
                if (!n.visible) return;
                for (var i = 0; i < n.pageItems.length; i++) walk(n.pageItems[i]);
                return;
            }
            if (t === 'GroupItem') { for (var j = 0; j < n.pageItems.length; j++) walk(n.pageItems[j]); return; }
            if (t === 'CompoundPathItem') { for (var k = 0; k < n.pathItems.length; k++) walk(n.pathItems[k]); return; }
            try {
                var vb = n.visibleBounds;
                if (!vb || vb[2] - vb[0] <= 0 || vb[3] - vb[1] <= 0) return;
                var p0 = reader.toPS(vb[0], vb[1]), p1 = reader.toPS(vb[2], vb[3]);
                var x0 = Math.min(p0[0], p1[0]), x1 = Math.max(p0[0], p1[0]);
                var y0 = Math.min(p0[1], p1[1]), y1 = Math.max(p0[1], p1[1]);
                if (!b) b = [x0, y0, x1, y1];
                else {
                    if (x0 < b[0]) b[0] = x0; if (y0 < b[1]) b[1] = y0;
                    if (x1 > b[2]) b[2] = x1; if (y1 > b[3]) b[3] = y1;
                }
            } catch (eV) {}
        }
        walk(node);
        return b;
    }
    function uuidOf(item) {
        try { var u = item.uuid; if (u) return String(u); } catch (e) {}
        return null;
    }
    function collectLayers(doc, out) {
        var reader = readerFor(doc);
        function walkGroup(grp, prefix) {
            var p = prefix + grp.name;
            try {
                for (var i = 0; i < grp.pageItems.length; i++) {
                    var it = grp.pageItems[i];
                    if (String(it.typename) === 'GroupItem') walkGroup(it, p + '/');
                }
            } catch (eW) {}
            out.push({ item: grp, id: uuidOf(grp), path: p, name: grp.name, type: 'Group', kind: 'GroupItem', visible: effectiveVisible(grp), bounds: boundsInPS(grp, reader) });
        }
        for (var li = 0; li < doc.layers.length; li++) {
            var layer = doc.layers[li];
            try {
                for (var gi = 0; gi < layer.pageItems.length; gi++) {
                    var it2 = layer.pageItems[gi];
                    if (String(it2.typename) === 'GroupItem') walkGroup(it2, layer.name + '/');
                }
            } catch (eL) {}
            out.push({ item: layer, id: uuidOf(layer), path: layer.name, name: layer.name, type: 'Layer', kind: 'Layer', visible: layer.visible, bounds: boundsInPS(layer, reader) });
        }
        return out;
    }
    function findLayerNode(doc, uuid, path) {
        if (uuid) {
            function search(container) {
                var items = null;
                try { items = container.pageItems; } catch (e) { return null; }
                for (var i = 0; i < items.length; i++) {
                    var it = items[i];
                    if (uuidOf(it) === uuid) return it;
                    if (String(it.typename) === 'GroupItem') { var r = search(it); if (r) return r; }
                }
                return null;
            }
            for (var li = 0; li < doc.layers.length; li++) {
                var l = doc.layers[li];
                if (uuidOf(l) === uuid) return l;
                var rr = search(l);
                if (rr) return rr;
            }
        }
        /* 回退: 按路径段逐级匹配 */
        if (!path) return null;
        var parts = String(path).split('/'), cur = null, found = null;
        for (var pi = 0; pi < parts.length; pi++) {
            found = null;
            var pool = (pi === 0) ? doc.layers : cur.pageItems;
            for (var ci = 0; ci < pool.length; ci++) {
                if (String(pool[ci].name) === parts[pi]) { found = pool[ci]; break; }
            }
            if (!found) return null;
            cur = found;
        }
        return cur;
    }

    /* ================= 编排 ================= */
    function generate(config) {
        var src = config.sourceDoc;
        var oldUi = app.userInteractionLevel;
        var master = null, saved = false;
        var report = [];
        var dflt = config.defaults || {};
        var layers = config.layers || [];
        var pxPerMm = config.pxPerMm || (72 / 25.4);
        var ab = abOf(src);
        var wpx = num(config.widthPt, ab.w), hpx = num(config.heightPt, ab.h);
        var ts = stamp();
        /* 注: 不在这里清空区域缓存 —— 面板/脚本入口(刷新、自检)已经清过,
         * 生成阶段复用"建议/分析"阶段读过的区域数据可显著提速;
         * 换文档或改动源文档后请在入口处重新清空(见 ZI_ensureInfos / GUI 启动 / job 入口)。 */

        function log(m) { report.push(m); if (String(m).indexOf('NOLINES') === 0) plog(m); }

        var outFolderEarly = new Folder(config.outputDir);
        if (!outFolderEarly.exists) { try { outFolderEarly.create(); } catch (e) {} }
        var progressFile = new File(config.outputDir + '/zg_progress.txt');
        try {
            progressFile.encoding = 'UTF8';
            if (progressFile.open('w')) { progressFile.write('RUN ' + ts + ' (Illustrator 版核心 ' + ZG_CORE_VERSION + ')\n'); progressFile.close(); }
        } catch (e0) {}
        function plog(m) {
            try {
                progressFile.encoding = 'UTF8';
                if (!progressFile.open('a')) { progressFile.open('w'); }
                progressFile.write(String(nowMs()) + '  ' + m + '\n');
                progressFile.close();
            } catch (e) {}
        }
        plogImpl = plog;

        var stage = '准备';
        try {
            app.activeDocument = src;
            try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (eU0) {}
            plog('环境: Illustrator ' + app.version + ' / 核心版本 ' + ZG_CORE_VERSION);
            try { if (src.documentColorSpace !== DocumentColorSpace.RGB) log('警告: 源文档非 RGB, 母版恒为 RGB。'); } catch (eCS) {}

            stage = '建立母版文档';
            master = app.documents.add(DocumentColorSpace.RGB, wpx, hpx);
            app.activeDocument = master;
            try { master.artboards[0].artboardRect = [0, 0, wpx, -hpx]; } catch (eA) {}
            var masterLayer = master.layers[0];
            masterLayer.name = '折光纹母版';
            plog('开始: 图层 ' + layers.length + ' 画布 ' + Math.round(wpx) + 'x' + Math.round(hpx) + 'pt');

            var noOverlap = (config.noOverlap !== false) && !config.fast;
            var usedPolys = [], usedBox = null;
            var idx = 0, made = 0, failed = [], covered = 0, hiddenCount = 0;
            var groupByPath = {}, madePaths = [], containerPaths = {};
            var hiddenGroups = [];
            var clipJobs = [];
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
                for (var j = parts.length - 2; j >= 0; j--) {
                    var seg = parts.slice(0, j + 1).join('/');
                    if (containerPaths[seg] && groupByPath[seg]) return groupByPath[seg];
                }
                return null;
            }
            function keepContainerForChildren(p, hideOutFlag, L2) {
                if (!hasGeneratedChild(p)) return null;
                try {
                    idx++;
                    var cG = masterLayer.groupItems.add();
                    cG.name = 'ZG_OUT__' + pad3(idx) + '__' + sanitize((L2 && L2.output_name) || leafName(p));
                    cG.hidden = !!hideOutFlag;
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
            function mergeUsedBox(bb) {
                if (!bb) return;
                usedBox = usedBox
                    ? [Math.min(usedBox[0], bb[0]), Math.min(usedBox[1], bb[1]), Math.max(usedBox[2], bb[2]), Math.max(usedBox[3], bb[3])]
                    : [bb[0], bb[1], bb[2], bb[3]];
            }

            for (var li = 0; li < layers.length; li++) {
                var L = layers[li];
                var srcPath = L.source_path || '';
                var enabled = L.enabled !== false;
                var hideOut = isNoRefraction(srcPath);
                if (!enabled) { log('SKIP ' + srcPath); continue; }
                var node = findLayerNode(src, L.source_uuid, srcPath);
                if (!node) { log('MISSING 未找到图层: ' + srcPath); continue; }

                var group = null;
                try {
                    var pattern = L.pattern || dflt.pattern || 'facet';
                    var lineMm = num(L.line_mm, num(dflt.line_mm, 0.15));
                    var minLineMm = num(L.min_line_mm, num(dflt.min_line_mm, 0.10));
                    var gapDenseMm = num(L.gap_dense_mm, num(dflt.gap_dense_mm, 0.12));
                    var gapMidMm = num(L.gap_mid_mm, num(dflt.gap_mid_mm, 0.15));
                    var gapSparseMm = num(L.gap_sparse_mm, num(dflt.gap_sparse_mm, 0.20));
                    if (lineMm < minLineMm) throw new Error(srcPath + ': line_mm ' + lineMm + ' 小于 min_line_mm ' + minLineMm);
                    if (!(lineMm > 0)) throw new Error(srcPath + ': 线宽必须大于 0（为 0 会导致纹样步距为 0 而陷入死循环）');
                    if (!(gapMidMm > 0)) throw new Error(srcPath + ': 中隙必须大于 0（为 0 会导致纹样步距为 0 而陷入死循环）');
                    if (!(gapDenseMm <= gapMidMm && gapMidMm <= gapSparseMm)) throw new Error(srcPath + ': 净隙需 dense<=mid<=sparse');

                    var cfg = {
                        linePx: lineMm * pxPerMm, minLinePx: minLineMm * pxPerMm,
                        gapDensePx: gapDenseMm * pxPerMm, gapMidPx: gapMidMm * pxPerMm, gapSparsePx: gapSparseMm * pxPerMm,
                        dirRad: num(L.direction_deg, num(dflt.direction_deg, 0)) * Math.PI / 180,
                        ampPx: num(L.amplitude_mm, num(dflt.amplitude_mm, 0.9)) * pxPerMm,
                        wavePx: num(L.wavelength_mm, num(dflt.wavelength_mm, 12)) * pxPerMm,
                        segLenPx: num(L.segment_length_mm, num(dflt.segment_length_mm, 2)) * pxPerMm,
                        gradientAxis: L.gradient_axis || dflt.gradient_axis || 'none',
                        denseEnd: L.dense_end || dflt.dense_end || 'bottom',
                        branchAngleRad: num(L.branch_angle_deg, num(dflt.branch_angle_deg, 45)) * Math.PI / 180,
                        fanArcRad: num(L.fan_arc_deg, num(dflt.fan_arc_deg, 120)) * Math.PI / 180,
                        petalCount: Math.max(2, Math.round(num(L.petal_count, num(dflt.petal_count, 14)))),
                        cxPx: resolveCoord(L.center_x, wpx, pxPerMm),
                        cyPx: resolveCoord(L.center_y, hpx, pxPerMm),
                        innerRadiusPx: num(L.inner_radius_mm, num(dflt.inner_radius_mm, 0)) * pxPerMm
                    };

                    stage = '取样区域: ' + srcPath;
                    var rd = null;
                    if (config.fast) {
                        var cb = boundsInPS(node, readerFor(src));
                        if (!cb || cb[2] <= cb[0] || cb[3] <= cb[1]) { log('EMPTY 区域为空, 跳过: ' + srcPath); continue; }
                        rd = { subs: [mkSub([[cb[0], cb[1]], [cb[2], cb[1]], [cb[2], cb[3]], [cb[0], cb[3]]])], beziers: [mkRectBez(cb[0], cb[1], cb[2], cb[3])], bounds: cb, notes: [] };
                    } else {
                        rd = getRegionData(src, node);
                    }
                    plog('[' + (li + 1) + '/' + layers.length + '] ' + srcPath + ' 纹样=' + pattern + ' 区域子路径=' + rd.subs.length);
                    for (var nt = 0; nt < rd.notes.length && nt < 3; nt++) plog('取样备注: ' + rd.notes[nt]);
                    if (!rd.subs.length) { log('EMPTY 区域为空, 跳过: ' + srcPath); continue; }
                    var bb = rd.bounds;
                    if (!bb || !isFinite(bb[0]) || !isFinite(bb[1]) || !isFinite(bb[2]) || !isFinite(bb[3]) || bb[2] <= bb[0] || bb[3] <= bb[1])
                        throw new Error(srcPath + ': 区域轮廓没有有效锚点');
                    if (bb[0] < -wpx || bb[1] < -hpx || bb[2] > wpx * 2 || bb[3] > hpx * 2)
                        throw new Error(srcPath + ': 区域边界异常，疑似坐标单位错误: ' + bb[0] + ',' + bb[1] + '..' + bb[2] + ',' + bb[3]);
                    var b = { x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] };
                    var maskSubs = rd.subs, maskBeziers = rd.beziers;

                    /* ---- 扣除已生成区域(子层优先): 内部扫描线布尔(确定性, 与非零环绕等价) ----
                     * 不再使用 Illustrator 路径查找器: 其展开结果在复杂输入下不可靠。 */
                    if (noOverlap && usedBox && boxesIntersect(bb, usedBox)) {
                        stage = '扣除已生成区域: ' + srcPath;
                        var tBool = nowMs();
                        try {
                            plog('扣除步骤: 扫描线相减(' + rd.subs.length + ' 条区域子路径, 已用集合 ' + usedPolys.length + ' 组)...');
                            var usedFlat = [];
                            for (var uf = 0; uf < usedPolys.length; uf++)
                                for (var uf2 = 0; uf2 < usedPolys[uf].length; uf2++) usedFlat.push(usedPolys[uf][uf2]);
                            var keptLoops = outlineFromSubsets([rd.subs, usedFlat], function (wA, wB) { return wA !== 0 && wB === 0; }, 0);
                            if (!keptLoops || !keptLoops.length) {
                                covered++;
                                plog('COVERED 已被先做的层完全覆盖, 跳过: ' + srcPath);
                                log('COVERED 已被先做的层完全覆盖, 跳过: ' + srcPath);
                                keepContainerForChildren(srcPath, hideOut, L);
                                continue;
                            }
                            var subs2 = [], bez2 = [];
                            for (var kk = 0; kk < keptLoops.length; kk++) {
                                subs2.push(mkSub(keptLoops[kk]));
                                bez2.push(polyToBez(keptLoops[kk]));
                            }
                            maskSubs = subs2; maskBeziers = bez2;
                            var mb0 = subsBBox(maskSubs);
                            if (mb0 && mb0[2] > mb0[0] && mb0[3] > mb0[1])
                                b = { x0: mb0[0], y0: mb0[1], x1: mb0[2], y1: mb0[3] };
                            plog('扣除完成: 子路径 ' + rd.subs.length + ' -> ' + maskSubs.length + ' ms=' + (nowMs() - tBool));
                        } catch (eBool) {
                            noOverlap = false;
                            maskSubs = rd.subs; maskBeziers = rd.beziers;
                            plog('警告: 扣除已生成区域失败, 已关闭「避免重复生成」: ' + (eBool && eBool.message ? eBool.message : String(eBool)));
                            log('警告: 扣除已生成区域失败, 已关闭「避免重复生成」');
                        }
                    }
                    /* ---- 蒙版边界简化 ---- */
                    var sim = simplifyMaskSubs(maskSubs, cfg);
                    if (sim.dropped) plog('蒙版简化: 子路径 ' + maskSubs.length + ' -> ' + sim.subs.length + ' (丢碎屑 ' + sim.dropped + ', 保留面积 ' + (sim.areaAll > 0 ? Math.round(100 * sim.areaKept / sim.areaAll) : 100) + '%)');
                    if (!sim.subs.length) {
                        covered++;
                        plog('COVERED 剩余区域仅碎屑(小于纹样尺度), 跳过本层纹样: ' + srcPath);
                        log('COVERED 剩余区域仅碎屑, 跳过: ' + srcPath);
                        keepContainerForChildren(srcPath, hideOut, L);
                        continue;
                    }
                    maskSubs = sim.subs;
                    var mbSim = subsBBox(maskSubs);
                    if (mbSim && mbSim[2] > mbSim[0] && mbSim[3] > mbSim[1]) b = { x0: mbSim[0], y0: mbSim[1], x1: mbSim[2], y1: mbSim[3] };
                    plog('bbox ' + b.x0 + ',' + b.y0 + '..' + b.x1 + ',' + b.y1 + ' linePx=' + cfg.linePx + ' gapMid=' + cfg.gapMidPx + ' gapSparse=' + cfg.gapSparsePx + ' dirRad=' + cfg.dirRad);

                    /* 已用区域登记: 以本层实际裁切(简化后)的蒙版作为后续层的扣除对象 */
                    if (noOverlap) {
                        try {
                            var usedEntry = [];
                            for (var ue = 0; ue < maskSubs.length; ue++) usedEntry.push(maskSubs[ue]);
                            usedPolys.push(usedEntry);
                            mergeUsedBox(subsBBox(maskSubs));
                        } catch (eUsed) {
                            noOverlap = false;
                            plog('警告: 已用区域登记失败, 已关闭「避免重复生成」: ' + (eUsed && eUsed.message ? eUsed.message : String(eUsed)));
                        }
                    }

                    if (Math.max(b.x1 - b.x0, b.y1 - b.y0) < cfg.linePx * 2) {
                        covered++;
                        plog('COVERED 剩余区域过小(' + Math.round(b.x1 - b.x0) + 'x' + Math.round(b.y1 - b.y0) + 'px < 2 线宽), 跳过本层纹样: ' + srcPath);
                        log('COVERED 剩余区域过小, 跳过: ' + srcPath);
                        keepContainerForChildren(srcPath, hideOut, L);
                        continue;
                    }

                    var polys;
                    stage = '生成纹样: ' + srcPath;
                    var tGen0 = nowMs();
                    var regionGrid = null;
                    if (pattern !== 'contour' && pattern !== 'topographic') {
                        var mbG = subsBBox(maskSubs);
                        if (mbG) {
                            /* 栅格建细(≈1.5pt 起): 命中测试改为 O(1) 格心判定后, 精细栅格才能保持边界精度;
                             * 同时供生成器做"区域外元素跳过"。 */
                            var cellG = Math.max(1.5, Math.max(mbG[2] - mbG[0], mbG[3] - mbG[1]) / 400);
                            plog('开始区域索引: 子路径=' + maskSubs.length + ' cell=' + cellG.toFixed(2));
                            regionGrid = buildParityGrid(maskSubs, cellG);
                            plog('区域索引完成: ' + regionGrid.cols + 'x' + regionGrid.rows);
                        }
                        cfg.regionGrid = regionGrid;
                    }
                    if (pattern === 'content_flow' && !cfg.flowField) {
                        var anF = L.analysis || analyzePolys(rd.subs, wpx, hpx);
                        if (anF && anF.ok && anF.field) cfg.flowField = anF.field;
                    }
                    plog('开始纹样几何: ' + pattern);
                    if (pattern === 'parallel' || pattern === 'facet') polys = genFacet(b, cfg);
                    else if (pattern === 'flow') polys = genFlow(b, cfg);
                    else if (pattern === 'content_flow') polys = genContentFlow(b, cfg);
                    else if (pattern === 'wave') polys = genWave(b, cfg);
                    else if (pattern === 'zigzag') polys = genZigzag(b, cfg);
                    else if (pattern === 'chevron') polys = genChevron(b, cfg);
                    else if (pattern === 'feather') polys = genFeather(b, cfg);
                    else if (pattern === 'herringbone') polys = genHerringbone(b, cfg);
                    else if (pattern === 'bilateral_flow') polys = genBilateral(b, cfg);
                    else if (pattern === 'meander') polys = genMeander(b, cfg);
                    else if (pattern === 'contour' || pattern === 'topographic') polys = genContour(maskSubs, cfg);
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

                    plog('纹样几何返回: 候选多边形=' + polys.length);
                    polys = normalizePolys(polys);
                    var tGen1 = nowMs();
                    if (!polys.length) { log('NOLINES 区域过小未产生线, 跳过: ' + srcPath); continue; }

                    if (pattern !== 'contour' && pattern !== 'topographic') {
                        var filt = filterPolysToRegion(polys, maskSubs, cfg.linePx, regionGrid);
                        if (filt.dropped) plog('区域裁剪: 纹样 ' + polys.length + ' -> ' + filt.polys.length + ' (丢掉区域外的 ' + filt.dropped + ' 条)');
                        polys = filt.polys;
                        if (!polys.length) { log('NOLINES 区域过小未产生线, 跳过: ' + srcPath); continue; }
                    }
                    var tFilt1 = nowMs();
                    var plan = planShapeBatches(polys);
                    plog('纹样完成: 多边形 ' + polys.length + ' 节点 ' + plan.points + ' ms(生成=' + (tGen1 - tGen0) + ' 裁剪=' + (tFilt1 - tGen1) + ')');

                    idx++;
                    var outName = sanitize(L.output_name || leafName(srcPath));
                    var groupName = 'ZG_OUT__' + pad3(idx) + '__' + outName;
                    group = masterLayer.groupItems.add();
                    group.name = groupName;
                    var shapeHost = group;
                    if (hasGeneratedChild(srcPath)) {
                        var subG = null, containerOK = false;
                        try {
                            subG = group.groupItems.add();
                            subG.name = groupName + ' 本层纹样';
                            containerOK = true;
                        } catch (eCg) { containerOK = false; }
                        if (containerOK) { shapeHost = subG; containerPaths[srcPath] = true; }
                        else { try { if (subG) subG.remove(); } catch (eRm) {} plog('警告: 无法建立容器组, 本层按单层结构输出(该层子级不嵌套): ' + srcPath); }
                    }
                    groupByPath[srcPath] = group;
                    madePaths.push(srcPath);

                    var cnt = 0;
                    for (var bi = 0; bi < plan.batches.length; bi++) {
                        var batch = plan.batches[bi];
                        stage = '建立纹样路径: ' + srcPath + ' 批 ' + (bi + 1) + '/' + plan.batches.length;
                        var chunk = polys.slice(batch.start, batch.end);
                        createPatternBatch(shapeHost, chunk, outName + '_shape' + (cnt + 1));
                        cnt++;
                        chunk = null;
                    }
                    plog('纹样路径完成: ' + cnt + ' 批, 共 ' + polys.length + ' 条');

                    if (!config.fast) {
                        stage = '建立剪裁蒙版: ' + srcPath;
                        var capBez = capBeziers(maskBeziers, MAX_SUBPATHS);
                        plog('已准备区域轮廓, 挂剪裁蒙版(子路径 ' + capBez.length + ')...');
                        buildClipFor(master, shapeHost, capBez);
                        clipJobs.push({ host: shapeHost, maskBeziers: capBez, name: groupName });
                        plog('剪裁蒙版完成');
                    } else {
                        plog('警告: fast=1，仅按矩形边界生成，不用于生产交付');
                    }

                    group.hidden = !!hideOut;
                    if (hideOut) { hiddenCount++; hiddenGroups.push(group); }
                    made++;
                    log((hideOut ? 'OK(hidden) ' : 'OK ') + srcPath + ' -> ' + groupName + ' | ' + pattern + ' 线数=' + polys.length + ' 批次=' + cnt + ' 剪裁=' + (!config.fast ? '是' : '否(诊断模式)') + ' 子路径=' + rd.subs.length + ' 蒙版=' + maskSubs.length);
                } catch (layerErr) {
                    var lmsg = (layerErr && layerErr.message) ? layerErr.message : String(layerErr);
                    plog('失败(已跳过该层): ' + srcPath + ' | ' + lmsg);
                    log('FAIL ' + srcPath + ' | ' + lmsg);
                    failed.push(srcPath + ' | ' + lmsg);
                    delete groupByPath[srcPath];
                    try { if (group) group.remove(); } catch (e4) {}
                    try { app.activeDocument = master; } catch (e5) {}
                    continue;
                }
            }

            /* 按源图层层级嵌套输出组 */
            var nested = 0, nestFail = 0;
            for (var np = 0; np < madePaths.length; np++) {
                var npPath = madePaths[np], npGroup = groupByPath[npPath];
                if (!npGroup) continue;
                var parentG = nearestAncestorGroup(npPath);
                if (parentG && parentG !== npGroup) {
                    try { npGroup.move(parentG, ElementPlacement.INSIDE); nested++; }
                    catch (eNest) { nestFail++; plog('警告: 组嵌套失败 ' + npPath); }
                }
            }
            var emptyC = 0;
            for (var eci = 0; eci < madePaths.length; eci++) {
                var eg = groupByPath[madePaths[eci]];
                if (eg && !eg.pageItems.length) { try { eg.remove(); emptyC++; } catch (eEc) {} }
            }
            if (emptyC) plog('已清理空容器组: ' + emptyC + ' 个');
            plog('输出组父子级: 已嵌套 ' + nested + ' 组, 失败 ' + nestFail + ' 组');

            /* ---- 收尾: 统一重新断言剪裁与隐藏 ----
             * 实测 Illustrator 在后续增删/移动图层与组时会悄悄重置组上的 clipped/hidden 状态
             * (与 Photoshop 版当年 visible 被还原的问题同类)。这里在所有结构操作结束后,
             * 对每个输出组重新置一次 clipped 并回读; 无效则重建剪裁蒙版。 */
            var clipFixed = 0, clipRebuilt = 0, clipBad = 0;
            for (var cj = 0; cj < clipJobs.length; cj++) {
                var job = clipJobs[cj];
                var okNow = false;
                try {
                    job.host.clipped = false;
                    job.host.clipped = true;
                    okNow = job.host.clipped;
                } catch (eRe) { okNow = false; }
                if (okNow) { clipFixed++; continue; }
                try {
                    var oldTop = job.host.pageItems[0];
                    if (String(oldTop.typename) === 'PathItem') oldTop.remove();
                } catch (eTop) {}
                try {
                    buildClipFor(master, job.host, job.maskBeziers);
                    clipRebuilt++;
                } catch (eReb) {
                    clipBad++;
                    plog('警告: 剪裁重建失败 ' + job.name + ': ' + (eReb && eReb.message ? eReb.message : String(eReb)));
                }
            }
            if (clipRebuilt || clipBad) plog('剪裁断言: 复核 ' + clipFixed + ', 重建 ' + clipRebuilt + ', 失败 ' + clipBad);
            if (hiddenGroups.length) {
                var hidFail2 = 0;
                for (var hg2 = 0; hg2 < hiddenGroups.length; hg2++) {
                    try { hiddenGroups[hg2].hidden = true; if (!hiddenGroups[hg2].hidden) hidFail2++; } catch (eH2) { }
                }
                if (hidFail2) plog('警告: 有 ' + hidFail2 + ' 个隐藏组未复位');
            }

            stage = '母版结构验证';
            /* 校验前转储: 便于定位剪裁路径被意外改动的情况 */
            try {
                function dumpClipState(grp, pathNow) {
                    var items = grp.pageItems;
                    for (var i = 0; i < items.length; i++) {
                        var it = items[i];
                        if (String(it.typename) !== 'GroupItem') continue;
                        if (it.clipped) {
                            var top = null;
                            try { top = it.pageItems[0]; } catch (e0) {}
                            plog('校验前: ' + pathNow + '/' + it.name + ' 顶部=' + (top ? (String(top.typename) + ' filled=' + top.filled + ' pts=' + (top.pathPoints ? top.pathPoints.length : '?')) : 'null'));
                        }
                        dumpClipState(it, pathNow + '/' + it.name);
                    }
                }
                for (var dli = 0; dli < master.layers.length; dli++) dumpClipState(master.layers[dli], master.layers[dli].name);
            } catch (eDump) {}
            var qaShapeCount = validateMaster(master, made, !config.fast, wpx, hpx);
            log('MASTER_QA PASS | 组=' + made + ' 路径=' + qaShapeCount + (!config.fast ? ' 全部为黑色填充+剪裁蒙版' : ' 剪裁蒙版=诊断模式未建立'));

            stage = '保存母版';
            var outFolder = new Folder(config.outputDir);
            if (!outFolder.exists) outFolder.create();
            var aiFile = new File(outFolder.fsName + '/ZG_master_' + ts + '.ai');
            if (aiFile.exists) aiFile.remove();
            master.saveAs(aiFile);
            saved = true;
            plog('完成: ' + aiFile.fsName);
            plog('失败层=' + failed.length + '; 被覆盖跳过=' + covered);

            report.unshift('折光纹母版生成报告 (Illustrator 版)', '时间: ' + new Date().toString(), '源: ' + src.name,
                '画布: ' + Math.round(wpx) + 'x' + Math.round(hpx) + ' pt (72dpi 等价)', '输出: ' + aiFile.fsName,
                '生成组数: ' + made, '未生成/跳过: ' + (layers.length - made), '失败层: ' + failed.length,
                '避免重复生成: ' + (config.noOverlap !== false && !config.fast ? '开(子层优先, 被覆盖跳过 ' + covered + ' 层)' : '关'),
                '不折光命名(已生成但隐藏): ' + hiddenCount + ' 组',
                '输出组父子级: 已嵌套 ' + nested + ' 组, 失败 ' + nestFail + ' 组', '');
            var repFile = new File(outFolder.fsName + '/master_report_' + ts + '.txt');
            repFile.encoding = 'UTF8';
            if (repFile.open('w')) { repFile.write('\uFEFF' + report.join('\r\n')); repFile.close(); }

            return { count: made, failed: failed, report: report, ai: aiFile.fsName };
        } catch (e) {
            plog('终止: ' + stage + ' | ' + (e && e.message ? e.message : String(e)));
            throw new Error(stage + ' 失败: ' + (e && e.message ? e.message : String(e)));
        } finally {
            if (master && !saved) { try { master.close(SaveOptions.DONOTSAVECHANGES); } catch (eMC) {} }
            try { app.userInteractionLevel = oldUi; } catch (eUR) {}
        }
    }

    ZG.generate = generate;
    ZG.collectLayers = collectLayers;
    /* 供面板宿主注册外部进度记录器(分析/建议阶段无输出目录, 用固定文件回放进度) */
    ZG.setLogger = function (fn) { plogImpl = (typeof fn === 'function') ? fn : null; };
    ZG.suggest = suggest;
    ZG.suggestAll = suggestAll;
    ZG.suggestFor = suggestFor;
    ZG.PATTERN_FAMILY = PATTERN_FAMILY;
    ZG.isNoRefraction = isNoRefraction;
    ZG.getRegionData = getRegionData;
    ZG.clearRegionCache = clearRegionCache;
    ZG.regionKeyOf = regionKeyOf;
    ZG.analyzePolys = analyzePolys;
    ZG.analyzeItem = function (doc, item, wpx, hpx) {
        var rd = getRegionData(doc, item);
        var f = analyzePolys(rd.subs, wpx, hpx);
        f.region = rd;
        return f;
    };
    ZG.sanitize = sanitize;
    ZG.num = num;
    /* 仅供 scripts/ 下的自检脚本调用, 不参与生成流程。 */
    ZG.__selftest = {
        isNoRefraction: isNoRefraction,
        limitSubs: limitSubs,
        simplifyMaskSubs: simplifyMaskSubs,
        subSignedArea: subSignedArea,
        subPerimeter: subPerimeter,
        unionOutline: unionOutline,
        subsMaxCoverage: subsMaxCoverage,
        genMoireRadial: genMoireRadial,
        genContentFlow: genContentFlow,
        analyzePolys: analyzePolys,
        filterPolysToRegion: filterPolysToRegion,
        buildParityGrid: buildParityGrid,
        gridPointInside: gridPointInside,
        gridRectOutside: gridRectOutside,
        genScale: genScale,
        genDots: genDots,
        genContour: genContour,
        circleRibbon: circleRibbon,
        offsetPolyline: offsetPolyline,
        mkSub: mkSub,
        subsBBox: subsBBox,
        bezToPoly: bezToPoly,
        polyToBez: polyToBez,
        signedArea: signedArea,
        pointInPoly: pointInPoly,
        collectRegion: collectRegion,
        readPathInto: readPathInto,
        readPathPoints: readPathPoints,
        normalizeRegion: normalizeRegion,
        readerFor: readerFor,
        pathCacheCount: function () { var n = 0; for (var k in pathReadCache) if (pathReadCache.hasOwnProperty(k)) n++; return n; },
        MAX_SUBPATHS: MAX_SUBPATHS
    };
}());
