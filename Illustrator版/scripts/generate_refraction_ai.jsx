#target illustrator
/* 折光纹母版生成宏 · Illustrator 版 (job.json 模式) — 与 折光纹工具箱.jsx 共用 refraction_core_ai.jsx
 * 运行: 文件 -> 脚本 -> 浏览 -> generate_refraction_ai.jsx -> 选择 job.json
 * 依据 job.json 的图层分配生成纯黑矢量折光纹, 另存独立母版 .ai。不覆盖源文档。
 * job.json 的 source_ai 为空时使用当前打开的文档; source_path 用图层/编组路径(如 人物/头发)。 */
(function () {
    function jsonParse(text) {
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
                    else if (e === 'u') { var hex = text.substring(i, i + 4); i += 4; out += String.fromCharCode(parseInt(hex, 16)); }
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

    var scriptDir = '';
    function findCore() {
        var sf = null;
        try { sf = new File($.fileName); } catch (e0) { sf = null; }
        if (!sf || !sf.exists || !sf.parent) return null;
        scriptDir = sf.parent.fsName;
        try {
            var cand = sf.parent.getFiles('refraction_core_ai.jsx');
            if (cand && cand.length) return cand[0];
        } catch (e1) {}
        var f = new File(scriptDir + '/refraction_core_ai.jsx');
        return f.exists ? f : null;
    }
    var coreFile = findCore();
    if (!coreFile) {
        alert('找不到 refraction_core_ai.jsx。请确认它与 generate_refraction_ai.jsx 在同一个目录里, 并用 文件→脚本→浏览 打开本脚本。' + (scriptDir ? ('\n脚本目录: ' + scriptDir) : ''));
        return;
    }
    $.evalFile(coreFile);

    function main() {
        var jobFile = null;
        if ($.global.ZG_TEST_JOB_FILE) jobFile = new File(String($.global.ZG_TEST_JOB_FILE));
        else jobFile = File.openDialog('选择 job.json 配置文件');
        if (!jobFile) return;
        jobFile.encoding = 'UTF-8';
        if (!jobFile.open('r')) throw new Error('无法读取 job.json');
        var text = jobFile.read(); jobFile.close();
        if (text.charAt(0) === '\uFEFF') text = text.substring(1);
        var job = jsonParse(text);

        var src = null, openedSrc = false;
        try {
            var srcPath = job.source_ai || job.source_file || job.source_psd || '';
            if (srcPath) { src = app.open(new File(String(srcPath))); openedSrc = true; }
            else if (app.documents.length) { src = app.activeDocument; }
            else { throw new Error('job.json 未指定 source_ai，且没有打开任何文档。'); }

            var ab = src.artboards[0].artboardRect;
            var wpt = ab[2] - ab[0], hpt = ab[1] - ab[3];
            if (job.canvas && job.canvas.width_pt && job.canvas.height_pt) {
                wpt = job.canvas.width_pt; hpt = job.canvas.height_pt;
            } else if (job.canvas && job.canvas.width_mm && job.canvas.height_mm) {
                wpt = job.canvas.width_mm * 72 / 25.4; hpt = job.canvas.height_mm * 72 / 25.4;
            }

            var layers = job.layers || [];
            if (!layers.length) throw new Error('job.json 的 layers 为空。');

            var config = {
                sourceDoc: src, widthPt: wpt, heightPt: hpt,
                outputDir: job.output_dir ? String(job.output_dir) : jobFile.parent.fsName,
                defaults: job.defaults || {},
                fast: job.fast === true,
                noOverlap: job.no_overlap !== false,
                layers: layers
            };
            try { ZG.clearRegionCache(); } catch (eClr) {}
            var res = ZG.generate(config);
            var msg = '折光纹母版已生成 (' + res.count + ' 组):\n' + res.ai;
            if (res.failed && res.failed.length) {
                msg += '\n\n有 ' + res.failed.length + ' 层失败(已跳过, 其余正常输出):\n';
                for (var f = 0; f < res.failed.length && f < 8; f++) msg += '· ' + res.failed[f] + '\n';
                if (res.failed.length > 8) msg += '… 其余见 master_report 的 FAIL 行。\n';
            }
            if ($.global.ZG_QUIET) { $.global.ZG_RESULT = { ok: true, count: res.count, ai: res.ai, failed: res.failed }; }
            else alert(msg);
        } finally {
            if (openedSrc && src && !$.global.ZG_KEEP_SOURCE) { try { src.close(SaveOptions.DONOTSAVECHANGES); } catch (eC) {} }
        }
    }

    try { main(); } catch (e) {
        if ($.global.ZG_QUIET) { $.global.ZG_RESULT = { ok: false, error: (e && e.message ? e.message : String(e)) }; }
        else alert('折光纹宏出错:\n' + (e && e.message ? e.message : String(e)));
    }
}());
