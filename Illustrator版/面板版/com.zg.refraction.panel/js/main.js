/* 折光纹工具箱 · 面板版主逻辑
 * 面板负责 UI; 生成/建议/导出全部交给 jsx/panel_host.jsx（内部复用 refraction_core_ai.jsx）。 */
(function () {
    var cs = new CSInterface();
    var EXT = '';
    try { EXT = cs.getSystemPath('extension') || ''; } catch (eExt) { EXT = ''; }

    var PATTERNS = ['parallel', 'facet', 'flow', 'content_flow', 'wave', 'zigzag', 'chevron', 'feather', 'herringbone', 'bilateral_flow', 'meander', 'contour', 'topographic', 'fan', 'concentric', 'ripple', 'vortex', 'petal_rosette', 'diamond_lattice', 'diamond_tri', 'moire_radial', 'triangle_lattice', 'hex_lattice', 'checker', 'carbon_fiber', 'scale', 'dash_field', 'dot_field', 'short_curve'];
    var LABELS = {
        parallel: '单向平行纹', facet: '折面平行纹', flow: '顺势流线', content_flow: '随形流场', wave: '平行波纹', zigzag: '连续折线纹',
        chevron: '鱼骨纹', feather: '羽片纹', herringbone: '人字错列纹', bilateral_flow: '双向流线',
        meander: '回纹', contour: '等距轮廓纹', topographic: '地形等高纹', fan: '扇形纹',
        concentric: '同心纹', ripple: '涟漪纹',
        vortex: '涡旋流场', petal_rosette: '花瓣玫瑰纹', diamond_lattice: '菱形网格', diamond_tri: '三角菱格纹',
        moire_radial: '辐射摩尔纹', triangle_lattice: '三角网格',
        hex_lattice: '六角蜂巢纹', checker: '棋盘方向纹', carbon_fiber: '碳纤维纹', scale: '鳞片纹',
        dash_field: '错相短线场', dot_field: '点阵纹', short_curve: '稠密短曲线'
    };
    function patternLabel(k) { return LABELS[k] || String(k); }

    var PARAMS = [
        ['pLine', 'line_mm'], ['pDir', 'direction_deg'], ['pAmp', 'amplitude_mm'], ['pWave', 'wavelength_mm'],
        ['pDense', 'gap_dense_mm'], ['pMid', 'gap_mid_mm'], ['pSparse', 'gap_sparse_mm'], ['pSeg', 'segment_length_mm'],
        ['pCx', 'center_x'], ['pCy', 'center_y'], ['pInner', 'inner_radius_mm'], ['pTol', 'path_tolerance_px']
    ];
    var DEF = {
        line_mm: '0.15', direction_deg: '0', amplitude_mm: '0.9', wavelength_mm: '12',
        gap_dense_mm: '0.12', gap_mid_mm: '0.15', gap_sparse_mm: '0.20', segment_length_mm: '2',
        center_x: '0.5', center_y: '0.5', inner_radius_mm: '0', path_tolerance_px: '1.0', extra: ''
    };

    var S = { rows: [], sel: -1, busy: false, doc: '', pollTimer: null, baseStatus: '', progPath: '' };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function jsStr(s) {
        return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";
    }
    function callJSX(fn, arg, cb, timeoutMs) {
        var script = fn + '(' + (arg === undefined || arg === null ? '' : jsStr(JSON.stringify(arg))) + ')';
        var done = false;
        var timer = null;
        var t = timeoutMs;
        if (t === undefined) {
            /* 快速调用(状态/建议)默认 60 秒超时; 生成/导出/选目录等长操作不设超时 */
            t = (fn === 'ZI_state' || fn === 'ZI_setDir' || fn.indexOf('ZI_suggest') === 0) ? 60000 : 0;
        }
        if (t > 0) {
            timer = setTimeout(function () {
                if (done) return;
                done = true;
                cb({ ok: false, error: '宿主响应超时（' + Math.round(t / 1000) + ' 秒）。可重启 Illustrator 后重试；若反复出现请反馈。' });
            }, t);
        }
        cs.evalScript(script, function (res) {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            var j;
            if (res && res.indexOf('ERR') === 0) { cb({ ok: false, error: res }); return; }
            try { j = JSON.parse(res); } catch (e) { j = { ok: false, error: '返回无法解析: ' + String(res).substring(0, 200) }; }
            cb(j);
        });
    }
    function setStatus(msg, cls) {
        var el = $('status');
        el.className = cls || '';
        el.textContent = msg || '';
    }
    function modal(text, onOk) {
        $('maskText').textContent = text;
        var btns = $('maskBtns');
        btns.innerHTML = '';
        var b = document.createElement('button');
        b.textContent = '知道了';
        b.onclick = function () { $('mask').className = 'hidden'; if (onOk) onOk(); };
        btns.appendChild(b);
        $('mask').className = '';
    }
    function busy(on) {
        S.busy = !!on;
        var ids = ['btnRefresh', 'btnAllOn', 'btnAllOff', 'btnSugAll', 'btnSugCur', 'btnGen', 'btnExp', 'btnApplyAll'];
        for (var i = 0; i < ids.length; i++) {
            var el = $(ids[i]);
            if (el) el.disabled = !!on;
        }
    }
    function copyDef() {
        var o = {};
        for (var k in DEF) o[k] = DEF[k];
        return o;
    }
    function toFileUrl(p) {
        p = String(p).replace(/\\/g, '/');
        var parts = p.split('/'), out = [];
        for (var i = 0; i < parts.length; i++) out.push(encodeURIComponent(parts[i]));
        return 'file:///' + out.join('/');
    }
    /* ---------- 进度轮询（生成/分析期间读状态文件, 面板不被冻住） ---------- */
    function stopPoll() { if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; } }
    function readLastLine(path, cb) {
        try {
            var xhr = new XMLHttpRequest();
            var url = toFileUrl(path) + '?ts=' + (new Date().getTime());
            xhr.open('GET', url, true);
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) return;
                var txt = '';
                try { if (xhr.status === 0 || xhr.status === 200) txt = String(xhr.responseText || ''); } catch (eS) {}
                var lines = txt.split(/\r?\n/), last = '';
                for (var i = lines.length - 1; i >= 0; i--) {
                    if (lines[i].replace(/^\s+|\s+$/g, '') !== '') { last = lines[i]; break; }
                }
                cb(last);
            };
            xhr.send(null);
        } catch (e2) { cb(''); }
    }
    function startPoll(path, baseMsg) {
        stopPoll();
        S.baseStatus = baseMsg || '';
        S.pollTimer = setInterval(function () {
            readLastLine(path, function (line) {
                if (line) setStatus(S.baseStatus + ' ▸ ' + line, '');
            });
        }, 1500);
    }

    /* ---------- 渲染 ---------- */
    function optionList(selKey) {
        var h = '';
        for (var i = 0; i < PATTERNS.length; i++) {
            var k = PATTERNS[i];
            h += '<option value="' + k + '"' + (k === selKey ? ' selected' : '') + '>' + esc(patternLabel(k)) + '</option>';
        }
        return h;
    }
    function renderList() {
        var box = $('list');
        if (!S.rows.length) {
            box.innerHTML = '<div class="empty">' + (S.doc ? '源文档没有图层。' : '打开源文档后点"刷新"。') + '</div>';
            return;
        }
        var h = '';
        for (var i = 0; i < S.rows.length; i++) {
            var r = S.rows[i];
            var badges = '';
            if (!r.visible) badges += '<span class="badge skip">隐藏</span>';
            if (r.suggested && r.suggested.skip) badges += '<span class="badge skip">建议跳过</span>';
            if (r.suggested && r.suggested.hide) badges += '<span class="badge hide">不折光</span>';
            h += '<div class="row' + (i === S.sel ? ' sel' : '') + '" data-i="' + i + '">' +
                '<input type="checkbox" class="ck"' + (r.enabled ? ' checked' : '') + '>' +
                '<select>' + optionList(r.pattern) + '</select>' +
                '<span class="path" title="' + esc(r.path) + '">' + esc(r.path) + '</span>' + badges +
                '</div>';
        }
        box.innerHTML = h;
        var rows = box.querySelectorAll('.row');
        for (var j = 0; j < rows.length; j++) {
            (function (rowEl) {
                var idx = parseInt(rowEl.getAttribute('data-i'), 10);
                rowEl.addEventListener('click', function (ev) {
                    if (ev.target && (ev.target.tagName === 'SELECT' || ev.target.tagName === 'INPUT')) return;
                    selectRow(idx);
                });
                var ck = rowEl.querySelector('input.ck');
                ck.addEventListener('change', function () { S.rows[idx].enabled = ck.checked; });
                var sel = rowEl.querySelector('select');
                sel.addEventListener('change', function () {
                    S.rows[idx].pattern = sel.value;
                    if (idx === S.sel) updatePreview();
                });
            })(rows[j]);
        }
    }
    function selectRow(i) {
        S.sel = i;
        var rows = document.querySelectorAll('#list .row');
        for (var j = 0; j < rows.length; j++) {
            if (parseInt(rows[j].getAttribute('data-i'), 10) === i) rows[j].className = 'row sel';
            else rows[j].className = 'row';
        }
        loadParams();
    }
    function loadParams() {
        var r = S.rows[S.sel];
        $('curName').textContent = r ? r.path : '（未选择）';
        for (var i = 0; i < PARAMS.length; i++) {
            var el = $(PARAMS[i][0]);
            el.value = r ? String(r.params[PARAMS[i][1]]) : '';
            el.disabled = !r;
        }
        $('pExtra').value = r ? String(r.params.extra || '') : '';
        $('pExtra').disabled = !r;
        updatePreview();
    }
    function updatePreview() {
        var r = S.rows[S.sel];
        if (!r) {
            $('pImg').src = '';
            $('pName').textContent = '';
            $('pNote').textContent = '选择一行后显示纹样预览';
            return;
        }
        var key = r.pattern;
        var name = patternLabel(key) + '-' + key + '.png';
        var url = EXT ? toFileUrl(EXT + '/texture-preview/' + name) : ('texture-preview/' + encodeURIComponent(name));
        $('pImg').src = url;
        $('pName').textContent = patternLabel(key) + '（' + key + '）';
        $('pNote').textContent = '示意图；参数不实时重绘';
    }

    /* ---------- 动作 ---------- */
    function refresh() {
        if (S.busy) return;
        setStatus('正在读取文档图层…');
        callJSX('ZI_state', '', function (j) {
            if (!j.ok) {
                S.rows = []; S.sel = -1; S.doc = '';
                $('docInfo').textContent = '未连接文档';
                renderList(); loadParams();
                setStatus(j.error || '读取失败', 'err');
                return;
            }
            S.doc = j.doc;
            S.rows = [];
            for (var i = 0; i < j.layers.length; i++) {
                var L = j.layers[i], sg = L.suggested || {};
                var params = copyDef();
                params.direction_deg = String(sg.direction_deg !== undefined ? sg.direction_deg : 0);
                S.rows.push({
                    id: L.id, path: L.path, name: L.name, type: L.type, visible: L.visible,
                    enabled: !!L.visible && !sg.skip,
                    pattern: sg.pattern || 'facet',
                    params: params,
                    suggested: sg
                });
            }
            S.sel = S.rows.length ? 0 : -1;
            $('docInfo').textContent = '源: ' + j.doc + '（' + j.count + ' 层，画布 ' + Math.round(j.width) + '×' + Math.round(j.height) + ' pt）';
            renderList(); loadParams();
            setStatus('已读取 ' + j.count + " 个图层/编组。", 'ok');
        });
    }
    function applySuggestion(row, sg) {
        row.pattern = sg.pattern || row.pattern;
        row.params.direction_deg = String(sg.direction_deg !== undefined ? sg.direction_deg : row.params.direction_deg);
        /* 不折光(hide)层照常生成, 仅输出组隐藏; 只有 skip 或隐藏图层不勾选 */
        row.enabled = !sg.skip && row.visible;
        row.suggested = sg;
    }
    function suggestAll() {
        if (S.busy || !S.rows.length) return;
        if ($('ckAnalysis').checked) startPoll(S.progPath, '正在分析并生成建议…');
        setStatus('正在生成建议' + ($('ckAnalysis').checked ? '（含画面内容分析）' : '') + '…');
        callJSX('ZI_suggestAll', { analyze: $('ckAnalysis').checked }, function (j) {
            stopPoll();
            if (!j.ok) { setStatus(j.error || '建议失败', 'err'); return; }
            for (var i = 0; i < S.rows.length && i < j.suggestions.length; i++) applySuggestion(S.rows[i], j.suggestions[i]);
            renderList(); loadParams();
            setStatus('建议已应用到全部图层。', 'ok');
        });
    }
    function suggestCur() {
        if (S.busy || S.sel < 0) { setStatus('请先点选一个图层。', 'err'); return; }
        var pats = [];
        for (var i = 0; i < S.rows.length; i++) pats.push(S.rows[i].pattern);
        if ($('ckAnalysis').checked) startPoll(S.progPath, '正在分析当前层…');
        setStatus('正在生成建议…');
        callJSX('ZI_suggest', { index: S.sel, patterns: pats, analyze: $('ckAnalysis').checked }, function (j) {
            stopPoll();
            if (!j.ok) { setStatus(j.error || '建议失败', 'err'); return; }
            applySuggestion(S.rows[S.sel], j.suggestion);
            renderList(); loadParams();
            setStatus('建议: ' + patternLabel(j.suggestion.pattern) + (j.suggestion.reason ? '  ' + j.suggestion.reason : ''), 'ok');
        });
    }
    function assignmentOf(r) {
        var a = { id: r.id, path: r.path, enabled: r.enabled, pattern: r.pattern };
        for (var i = 0; i < PARAMS.length; i++) {
            var key = PARAMS[i][1];
            var v = parseFloat(r.params[key]);
            if (!isNaN(v)) a[key] = v;
        }
        if (r.params.extra) a.extra = String(r.params.extra);
        return a;
    }
    function doGenerate() {
        if (S.busy || !S.rows.length) return;
        var enabled = 0;
        for (var i = 0; i < S.rows.length; i++) if (S.rows[i].enabled) enabled++;
        if (!enabled) { setStatus('没有启用任何图层。请先勾选要生成的层。', 'err'); return; }
        busy(true);
        setStatus('请选择输出目录…');
        callJSX('ZI_pickFolder', '选择折光纹母版的输出目录', function (dir) {
            if (!dir.ok || !dir.path) { busy(false); stopPoll(); setStatus('已取消生成。'); return; }
            var payload = {
                noOverlap: $('ckNoOverlap').checked,
                fast: false,
                outputDir: dir.path,
                assignments: []
            };
            for (var i2 = 0; i2 < S.rows.length; i2++) payload.assignments.push(assignmentOf(S.rows[i2]));
            startPoll(dir.path + '/zg_progress.txt', '正在生成折光纹母版…（大文档需要一些时间，窗口显示"未响应"属正常）');
            setStatus('正在生成折光纹母版…大文档需要一些时间，请勿操作 Illustrator。');
            callJSX('ZI_generate', payload, function (j) {
                busy(false);
                stopPoll();
                if (!j.ok) { setStatus('生成出错: ' + j.error, 'err'); modal('生成出错：\n' + j.error); return; }
                var msg = '折光纹母版已生成（' + j.count + ' 组）：\n' + j.ai;
                if (j.failed && j.failed.length) {
                    msg += '\n\n有 ' + j.failed.length + ' 层失败（已跳过，其余正常输出）：\n';
                    for (var f = 0; f < j.failed.length && f < 8; f++) msg += '· ' + j.failed[f] + '\n';
                }
                setStatus('已生成 ' + j.count + ' 组: ' + j.ai, 'ok');
                modal(msg);
            });
        });
    }
    function doExport() {
        if (S.busy) return;
        busy(true);
        setStatus('请选择逐组导出的父目录…');
        callJSX('ZI_pickFolder', '选择逐组导出的父目录（当前活动文档需为 ZG_master_*.ai 母版）', function (dir) {
            if (!dir.ok || !dir.path) { busy(false); setStatus('已取消导出。'); return; }
            setStatus('正在逐组导出…');
            callJSX('ZI_export', { parent: dir.path }, function (j) {
                busy(false);
                if (!j.ok) { setStatus('导出出错: ' + j.error, 'err'); modal('导出出错：\n' + j.error); return; }
                setStatus('已导出 ' + j.count + ' 组到: ' + j.dir, 'ok');
                modal('已逐组导出 ' + j.count + ' 组（每组 .ai/.svg/.png）' + (j.hidden ? ('，跳过 ' + j.hidden + ' 个隐藏组') : '') + '：\n' + j.dir);
            });
        });
    }

    /* ---------- 初始化与事件 ---------- */
    function bind() {
        $('btnRefresh').onclick = refresh;
        $('btnAllOn').onclick = function () { for (var i = 0; i < S.rows.length; i++) S.rows[i].enabled = true; renderList(); };
        $('btnAllOff').onclick = function () { for (var i = 0; i < S.rows.length; i++) S.rows[i].enabled = false; renderList(); };
        $('btnSugAll').onclick = suggestAll;
        $('btnSugCur').onclick = suggestCur;
        $('btnGen').onclick = doGenerate;
        $('btnExp').onclick = doExport;
        $('btnApplyAll').onclick = function () {
            if (S.sel < 0) { setStatus('请先点选一个图层。', 'err'); return; }
            var src = S.rows[S.sel];
            for (var i = 0; i < S.rows.length; i++) {
                if (!S.rows[i].enabled) continue;
                S.rows[i].params.line_mm = src.params.line_mm;
                S.rows[i].params.gap_dense_mm = src.params.gap_dense_mm;
                S.rows[i].params.gap_mid_mm = src.params.gap_mid_mm;
                S.rows[i].params.gap_sparse_mm = src.params.gap_sparse_mm;
            }
            setStatus('线宽/间隙已应用到全部启用层。', 'ok');
        };
        for (var i = 0; i < PARAMS.length; i++) {
            (function (key) {
                var el = $(key);
                el.addEventListener('input', function () {
                    var r = S.rows[S.sel];
                    if (!r) return;
                    r.params[PARAMS_byId(key)] = el.value;
                });
            })(PARAMS[i][0]);
        }
        $('pExtra').addEventListener('input', function () {
            var r = S.rows[S.sel];
            if (r) r.params.extra = $('pExtra').value;
        });
    }
    function PARAMS_byId(id) {
        for (var i = 0; i < PARAMS.length; i++) if (PARAMS[i][0] === id) return PARAMS[i][1];
        return 'extra';
    }

    window.addEventListener('load', function () {
        bind();
        loadParams();
        S.progPath = EXT ? (EXT + '/jsx/zg_panel_progress.txt') : '';
        /* 先把扩展的 jsx 目录告诉宿主（最可靠的定位方式）, 再读取文档 */
        if (EXT) {
            callJSX('ZI_setDir', EXT + '/jsx', function () { refresh(); });
        } else {
            refresh();
        }
    });
}());
