/* 折光纹工具箱 · 面板版宿主 (CEP ScriptPath)
 * 面板通过 CSInterface.evalScript 调用这里的 ZI_* 函数; 生成/建议逻辑全部复用 refraction_core_ai.jsx。
 * 全部函数返回 JSON 字符串(ExtendScript 无 JSON, 本文件内置解析与序列化)。 */
var ZI_VERSION = '2026-10-12-panel0.1';
var ZI_DIR = '';
var ZI_infos = null;      // ZG.collectLayers 的结果(缓存)
var ZI_W = 0, ZI_H = 0, ZI_docName = '';
var ZI_analysis = {};     // 按图层 id 缓存的分析结果
var ZI_lastOut = '';

/* ---------- 定位自身目录与核心 ---------- */
function ZI_setDir(argJson) {
    /* 面板启动时会优先调用本函数, 直接告诉宿主扩展 jsx 目录(最可靠) */
    try {
        var d = '';
        try { d = zjParse(argJson); } catch (eP) { d = String(argJson).replace(/^"|"$/g, ''); }
        d = String(d).replace(/\\/g, '/');
        if (new File(d + '/refraction_core_ai.jsx').exists) {
            ZI_DIR = d;
            return zjStr({ ok: true, dir: ZI_DIR, prog: ZI_progPath() });
        }
        return zjStr({ ok: false, error: '目录中没有 refraction_core_ai.jsx: ' + d });
    } catch (e) { return zjErr(e); }
}
function ZI_resolveDir() {
    if (ZI_DIR) return ZI_DIR;
    function dirHasCore(dir) {
        try { return new File(dir + '/refraction_core_ai.jsx').exists; } catch (e) { return false; }
    }
    /* 1) $.fileName(以文件方式加载时可用) */
    try {
        var sf = new File($.fileName);
        if (sf && sf.exists && sf.parent && dirHasCore(sf.parent.fsName)) { ZI_DIR = sf.parent.fsName; return ZI_DIR; }
    } catch (e1) {}
    /* 2) 常规安装位置: %APPDATA%\Adobe\CEP\extensions\com.zg.refraction.panel\jsx */
    try {
        var cand = Folder.userData.fsName + '/Adobe/CEP/extensions/com.zg.refraction.panel/jsx';
        if (dirHasCore(cand)) { ZI_DIR = cand; return ZI_DIR; }
    } catch (e2) {}
    /* 3) 常见开发位置(用户主目录/桌面等)顺序尝试 */
    try {
        var roots = [Folder.myDocuments.fsName, Folder.desktop.fsName];
        for (var i = 0; i < roots.length; i++) {
            var c2 = roots[i] + '/com.zg.refraction.panel/jsx';
            if (dirHasCore(c2)) { ZI_DIR = c2; return ZI_DIR; }
        }
    } catch (e3) {}
    return '';
}
function ZI_loadCore() {
    if (typeof ZG !== 'undefined' && ZG && ZG.generate) return true;
    if (typeof $.global.ZG !== 'undefined' && $.global.ZG && $.global.ZG.generate) return true;
    var dir = ZI_resolveDir();
    if (!dir) return false;
    /* 注意: $.evalFile 在函数内调用时, 被加载文件顶层的 var 会落在局部作用域;
     * 因此加载后必须把 ZG 显式提升到 $.global, 供后续所有 evalScript 调用使用。 */
    $.evalFile(dir + '/refraction_core_ai.jsx');
    try { if (typeof ZG !== 'undefined' && ZG && ZG.generate) $.global.ZG = ZG; } catch (eG) {}
    try {
        if (typeof $.global.ZG !== 'undefined' && $.global.ZG && $.global.ZG.generate) return true;
    } catch (eG2) {}
    return (typeof ZG !== 'undefined' && ZG && ZG.generate) ? true : false;
}

/* ---------- JSON (极简实现) ---------- */
function zjEsc(s) {
    var out = '', i, c, h;
    for (i = 0; i < s.length; i++) {
        c = s.charAt(i);
        var code = s.charCodeAt(i);
        if (c === '"') out += '\\"';
        else if (c === '\\') out += '\\\\';
        else if (c === '\n') out += '\\n';
        else if (c === '\r') out += '\\r';
        else if (c === '\t') out += '\\t';
        else if (code < 32) { h = code.toString(16); out += '\\u' + ('0000' + h).slice(-4); }
        else out += c;
    }
    return '"' + out + '"';
}
function zjStr(v) {
    if (v === null || v === undefined) return 'null';
    var t = typeof v;
    if (t === 'number') return isFinite(v) ? String(v) : 'null';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'string') return zjEsc(v);
    if (v instanceof Array) {
        var a = [];
        for (var i = 0; i < v.length; i++) a.push(zjStr(v[i]));
        return '[' + a.join(',') + ']';
    }
    var parts = [];
    for (var k in v) {
        if (!v.hasOwnProperty(k)) continue;
        if (typeof v[k] === 'function') continue;
        if (v[k] === undefined) continue;
        parts.push(zjEsc(String(k)) + ':' + zjStr(v[k]));
    }
    return '{' + parts.join(',') + '}';
}
function zjParse(text) {
    var i = 0;
    function ws() { while (i < text.length && (text.charAt(i) === ' ' || text.charAt(i) === '\t' || text.charAt(i) === '\n' || text.charAt(i) === '\r')) i++; }
    function err(m) { throw new Error('JSON parse error @' + i + ': ' + m); }
    function expect(t) { for (var k = 0; k < t.length; k++) if (text.charAt(i + k) !== t.charAt(k)) err('expected ' + t); i += t.length; }
    function value() {
        ws(); var ch = text.charAt(i);
        if (ch === '{') return obj();
        if (ch === '[') return arr();
        if (ch === '"') return str();
        if (ch === 't') { expect('true'); return true; }
        if (ch === 'f') { expect('false'); return false; }
        if (ch === 'n') { expect('null'); return null; }
        return number();
    }
    function obj() {
        i++; var o = {}; ws();
        if (text.charAt(i) === '}') { i++; return o; }
        while (true) {
            ws(); var key = str(); ws();
            if (text.charAt(i) !== ':') err('expected :'); i++;
            o[key] = value(); ws();
            var ch = text.charAt(i);
            if (ch === ',') { i++; continue; }
            if (ch === '}') { i++; return o; }
            err('expected , or }');
        }
    }
    function arr() {
        i++; var a = []; ws();
        if (text.charAt(i) === ']') { i++; return a; }
        while (true) {
            a.push(value()); ws();
            var ch = text.charAt(i);
            if (ch === ',') { i++; continue; }
            if (ch === ']') { i++; return a; }
            err('expected , or ]');
        }
    }
    function str() {
        i++; var out = '';
        while (true) {
            var ch = text.charAt(i);
            if (ch === '') err('unterminated string');
            if (ch === '"') { i++; return out; }
            if (ch === '\\') {
                var e = text.charAt(i + 1); i += 2;
                if (e === 'n') out += '\n';
                else if (e === 't') out += '\t';
                else if (e === 'r') out += '\r';
                else if (e === 'b') out += '\b';
                else if (e === 'f') out += '\f';
                else if (e === 'u') { var hx = text.substring(i, i + 4); i += 4; out += String.fromCharCode(parseInt(hx, 16)); }
                else out += e;
            } else { out += ch; i++; }
        }
    }
    function number() {
        var start = i;
        if (text.charAt(i) === '-' || text.charAt(i) === '+') i++;
        while (i < text.length && text.charAt(i) >= '0' && text.charAt(i) <= '9') i++;
        if (text.charAt(i) === '.') { i++; while (i < text.length && text.charAt(i) >= '0' && text.charAt(i) <= '9') i++; }
        if (text.charAt(i) === 'e' || text.charAt(i) === 'E') { i++; if (text.charAt(i) === '-' || text.charAt(i) === '+') i++; while (i < text.length && text.charAt(i) >= '0' && text.charAt(i) <= '9') i++; }
        var ss = text.substring(start, i);
        if (ss === '') err('expected number');
        return parseFloat(ss);
    }
    ws(); var v = value(); ws();
    if (i < text.length) err('trailing characters');
    return v;
}
function zjErr(e) {
    return zjStr({ ok: false, error: (e && e.message) ? (e.message + (e.line ? (' (line ' + e.line + ')') : '')) : String(e) });
}

/* ---------- 面板阶段进度(分析/建议): 写入 jsx 目录下的固定文件, 面板轮询显示 ---------- */
function ZI_progPath() {
    var dir = ZI_resolveDir();
    return (dir ? dir : Folder.temp.fsName) + '/zg_panel_progress.txt';
}
function ZI_setLoggerForPanel(on) {
    try {
        if (typeof ZG.setLogger !== 'function') return;
        if (!on) { ZG.setLogger(null); return; }
        var p = ZI_progPath();
        try { var old = new File(p); if (old.exists) old.remove(); } catch (eR) {}
        ZG.setLogger(function (m) {
            try {
                var lf = new File(p);
                lf.encoding = 'UTF8';
                if (!lf.open('a')) return;
                lf.write(String(new Date().getTime()) + '  ' + m + '\n');
                lf.close();
            } catch (e) {}
        });
    } catch (e) { try { ZG.setLogger(null); } catch (e2) {} }
}

/* ---------- 数据准备 ---------- */
function ZI_ensureInfos() {
    if (!ZI_loadCore()) throw new Error('核心库未找到: 请确认扩展内 jsx/refraction_core_ai.jsx 存在, 或重新安装面板。');
    if (!app.documents.length) throw new Error('请先在 Illustrator 中打开源文档。');
    var doc = app.activeDocument;
    var infos = [];
    ZG.collectLayers(doc, infos);
    var ab = doc.artboards[0].artboardRect;
    ZI_infos = infos;
    ZI_W = ab[2] - ab[0];
    ZI_H = ab[1] - ab[3];
    ZI_docName = doc.name;
    ZI_analysis = {};
    try { ZG.clearRegionCache(); } catch (eC) {}
    return doc;
}
function ZI_suggestionOf(k) {
    var sugg = ZG.suggestAll(ZI_infos, ZI_W, ZI_H);
    return sugg[k] || { pattern: 'facet', direction_deg: 0, skip: false, hide: false, reason: '' };
}
function ZI_slim(s) {
    return {
        pattern: s.pattern, direction_deg: s.direction_deg,
        skip: !!s.skip, hide: !!s.hide, reason: s.reason || ''
    };
}

/* ================= 供面板调用的接口 ================= */
function ZI_state() {
    try {
        var doc = ZI_ensureInfos();
        var sugg = ZG.suggestAll(ZI_infos, ZI_W, ZI_H);
        var layers = [];
        for (var i = 0; i < ZI_infos.length; i++) {
            var L = ZI_infos[i];
            layers.push({
                id: L.id, path: L.path, name: L.name, type: L.type, visible: L.visible,
                suggested: ZI_slim(sugg[i] || {})
            });
        }
        return zjStr({
            ok: true, doc: doc.name, width: ZI_W, height: ZI_H,
            count: ZI_infos.length, layers: layers, version: ZI_VERSION
        });
    } catch (e) { return zjErr(e); }
}

function ZI_suggestAll(argJson) {
    try {
        if (!ZI_infos) ZI_ensureInfos();
        var arg = argJson ? zjParse(argJson) : {};
        if (arg.analyze) {
            ZI_setLoggerForPanel(true);
            for (var i = 0; i < ZI_infos.length; i++) {
                var id = ZI_infos[i].id || ZI_infos[i].path;
                if (ZI_analysis[id] === undefined) {
                    try { ZI_analysis[id] = ZG.analyzeItem(app.activeDocument, ZI_infos[i].item, ZI_W, ZI_H); }
                    catch (eA) { ZI_analysis[id] = { ok: false }; }
                }
                ZI_infos[i].analysis = ZI_analysis[id];
            }
            ZI_setLoggerForPanel(false);
        }
        var sugg = ZG.suggestAll(ZI_infos, ZI_W, ZI_H);
        var out = [];
        for (var j = 0; j < sugg.length; j++) out.push(ZI_slim(sugg[j]));
        return zjStr({ ok: true, suggestions: out });
    } catch (e) { ZI_setLoggerForPanel(false); return zjErr(e); }
}

function ZI_suggest(argJson) {
    try {
        if (!ZI_infos) ZI_ensureInfos();
        var arg = zjParse(argJson);
        var k = arg.index;
        if (k < 0 || k >= ZI_infos.length) throw new Error('图层序号无效: ' + k);
        if (arg.analyze) {
            ZI_setLoggerForPanel(true);
            var id = ZI_infos[k].id || ZI_infos[k].path;
            if (ZI_analysis[id] === undefined) {
                try { ZI_analysis[id] = ZG.analyzeItem(app.activeDocument, ZI_infos[k].item, ZI_W, ZI_H); }
                catch (eA) { ZI_analysis[id] = { ok: false }; }
            }
            ZI_infos[k].analysis = ZI_analysis[id];
            ZI_setLoggerForPanel(false);
        }
        var s = ZG.suggestFor(ZI_infos, ZI_W, ZI_H, k, arg.patterns || []);
        return zjStr({ ok: true, suggestion: ZI_slim(s) });
    } catch (e) { ZI_setLoggerForPanel(false); return zjErr(e); }
}

function ZI_generate(argJson) {
    try {
        if (!ZI_infos && !ZI_ensureInfos()) throw new Error('图层信息未就绪, 请先刷新。');
        if (!app.documents.length) throw new Error('源文档已关闭, 请重新打开并刷新。');
        if (ZI_docName && String(app.activeDocument.name) !== String(ZI_docName))
            throw new Error('活动文档已改变（当前: ' + app.activeDocument.name + '）。请点"刷新"重新读取图层后再生成。');
        var arg = zjParse(argJson);
        if (!arg.outputDir) throw new Error('未指定输出目录。');
        var assignments = arg.assignments || [];
        var layers = [];
        for (var i = 0; i < ZI_infos.length; i++) {
            var a = assignments[i] || {};
            var L = ZI_infos[i];
            var entry = {
                source_path: L.path,
                source_uuid: L.id,
                enabled: a.enabled !== false,
                pattern: a.pattern || 'facet'
            };
            if (L.analysis) entry.analysis = L.analysis;
            var keys = ['line_mm', 'gap_dense_mm', 'gap_mid_mm', 'gap_sparse_mm', 'direction_deg', 'amplitude_mm',
                'wavelength_mm', 'segment_length_mm', 'inner_radius_mm', 'center_x', 'center_y', 'path_tolerance_px',
                'gradient_axis', 'dense_end', 'branch_angle_deg', 'fan_arc_deg', 'petal_count'];
            for (var m = 0; m < keys.length; m++) {
                var v = a[keys[m]];
                if (typeof v === 'number' && isFinite(v)) entry[keys[m]] = v;
            }
            if (a.extra) {
                var parts = String(a.extra).split(',');
                for (var e2 = 0; e2 < parts.length; e2++) {
                    var kv = parts[e2].split('=');
                    if (kv.length === 2) {
                        var key = kv[0].replace(/^\s+|\s+$/g, '');
                        var val = parseFloat(kv[1]);
                        if (key && !isNaN(val)) entry[key] = val;
                    }
                }
            }
            layers.push(entry);
        }
        var doc = app.activeDocument;
        var config = {
            sourceDoc: doc,
            widthPt: ZI_W, heightPt: ZI_H,
            outputDir: String(arg.outputDir),
            defaults: { min_line_mm: 0.10 },
            fast: arg.fast === true,
            noOverlap: arg.noOverlap !== false,
            layers: layers
        };
        var res = ZG.generate(config);
        ZI_lastOut = res.ai;
        try { ZG.setLogger(null); } catch (eL) {}
        return zjStr({ ok: true, count: res.count, ai: res.ai, failed: res.failed || [] });
    } catch (e) { try { ZG.setLogger(null); } catch (eL2) {} return zjErr(e); }
}

function ZI_export(argJson) {
    try {
        if (!app.documents.length) throw new Error('请先打开 ZG_master_*.ai 母版。');
        var arg = argJson ? zjParse(argJson) : {};
        var dir = ZI_resolveDir();
        if (!dir) throw new Error('扩展目录定位失败。');
        var parent = arg.parent ? String(arg.parent) : '';
        if (parent) {
            var pf = new Folder(parent);
            if (!pf.exists) { try { pf.create(); } catch (eC) {} }
        }
        $.global.ZG_EXPORT_PARENT = parent;
        $.global.ZG_QUIET = true;
        $.global.ZG_EXPORT_RESULT = null;
        $.evalFile(dir + '/export_groups_ai.jsx');
        var r = $.global.ZG_EXPORT_RESULT;
        if (!r) return zjStr({ ok: false, error: '导出脚本没有返回结果。' });
        return zjStr(r);
    } catch (e) { return zjErr(e); }
}

function ZI_pickFolder(argJson) {
    try {
        var title = argJson ? String(argJson).replace(/^"|"$/g, '') : '选择目录';
        var f = Folder.selectDialog(title);
        return zjStr({ ok: true, path: f ? f.fsName : '' });
    } catch (e) { return zjErr(e); }
}

function ZI_version() { return zjStr({ ok: true, version: ZI_VERSION }); }

/* ---------- 显式导出到 $.global（跨 evalScript 调用最稳妥） ---------- */
try {
    $.global.ZI_setDir = ZI_setDir;
    $.global.ZI_state = ZI_state;
    $.global.ZI_suggest = ZI_suggest;
    $.global.ZI_suggestAll = ZI_suggestAll;
    $.global.ZI_generate = ZI_generate;
    $.global.ZI_export = ZI_export;
    $.global.ZI_pickFolder = ZI_pickFolder;
    $.global.ZI_version = ZI_version;
} catch (eEx) {}
/* 预加载核心（在扩展加载阶段完成, 减少首次交互等待） */
try { ZI_loadCore(); } catch (ePre) {}
