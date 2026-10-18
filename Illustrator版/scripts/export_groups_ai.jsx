#target illustrator
/* 逐组导出 (Illustrator 版) — 打开生成的 ZG_master_*.ai 后运行本脚本。
 * 把母版里每个"带剪裁蒙版的纹样组"(任意嵌套深度) 分别导出为:
 *   <序号>__<组名>.ai    矢量母版组(可编辑)
 *   <序号>__<组名>.svg   矢量交换格式
 *   <序号>__<组名>.png   透明背景位图预览
 * 纯容器组不单独导出; 命名含"不折光"而被隐藏的组按设计跳过并记录。
 * 不覆盖源母版文件。 */
(function () {
    var src = null, tmp = null, rows = [], out = null;
    var oldUi = app.userInteractionLevel;
    function quote(v) { return '"' + String(v).replace(/"/g, '""') + '"'; }
    function safe(v) { return String(v).replace(/[\\\/:*?"<>|\x00-\x1f]/g, '_').substr(0, 90); }
    function pad(v) { return v < 10 ? '0' + v : String(v); }
    function stamp() {
        var d = new Date();
        function p(n) { return n < 10 ? '0' + n : String(n); }
        return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '_' + d.getMilliseconds();
    }
    function isZG(name) { return String(name).indexOf('ZG_OUT__') === 0; }
    /* 注意: Document/Layer 的 pageItems 会展开全部后代, 递归会重复访问;
     * 这里只用 groupItems(直接子编组)逐级递归。 */
    function collectGroups(container, groups, hidden, containers) {
        var gs = [];
        try { gs = container.groupItems; } catch (e) { return; }
        for (var i = 0; i < gs.length; i++) {
            var g = gs[i];
            if (isZG(g.name)) {
                if (g.clipped) {
                    if (g.hidden) hidden.push(g.name);
                    else groups.push(g);
                } else {
                    containers++;
                }
                /* 输出组内部还有子输出组(父子级嵌套), 继续收集 */
            }
            collectGroups(g, groups, hidden, containers);
        }
    }
    function leafShapes(g) {
        var n = 0, items = [];
        try { items = g.pageItems; } catch (e) { return 0; }
        for (var i = 0; i < items.length; i++) {
            var it = items[i], t = String(it.typename);
            if (t === 'PathItem') { if (!(g.clipped && i === 0)) n++; }
            else if (t === 'CompoundPathItem') { if (!(g.clipped && i === 0)) n += (it.pathItems.length ? 1 : 0); }
            else if (t === 'GroupItem') n += leafShapes(it);
        }
        return n;
    }
    try {
        if (!app.documents.length) throw new Error('请先打开生成的 ZG_master_*.ai 母版。');
        src = app.activeDocument;
        var groups = [], hidden = [], containers = 0;
        for (var li = 0; li < src.layers.length; li++) collectGroups(src.layers[li], groups, hidden, containers);
        if (!groups.length) throw new Error('没有可见的 ZG_OUT__ 纹样组（带剪裁蒙版）。');
        var parent = null;
        if (typeof ZG_EXPORT_PARENT !== 'undefined' && ZG_EXPORT_PARENT) parent = new Folder(String(ZG_EXPORT_PARENT));
        else if ($.global.ZG_EXPORT_PARENT) parent = new Folder(String($.global.ZG_EXPORT_PARENT));
        else parent = Folder.selectDialog('选择导出父目录');
        if (!parent) return;
        if (!parent.exists) throw new Error('导出父目录不存在: ' + parent.fsName);
        out = new Folder(parent.fsName + '/ZG_export_' + stamp());
        if (out.exists || !out.create()) throw new Error('无法创建唯一导出目录。');
        try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (eU) {}

        var ab = src.artboards[0].artboardRect;
        var w = ab[2] - ab[0], h = ab[1] - ab[3];
        var pngScale = 400;
        if ($.global.ZG_EXPORT_PNG_SCALE) pngScale = Math.max(50, Math.min(2000, $.global.ZG_EXPORT_PNG_SCALE));
        rows.push('source_group,file_base,width_pt,height_pt,shapes');
        for (var j = 0; j < groups.length; j++) {
            var grp = groups[j];
            var shapes = leafShapes(grp);
            if (!shapes) continue;
            var ob = grp.geometricBounds;
            tmp = app.documents.add(DocumentColorSpace.RGB, w, h);
            try { tmp.artboards[0].artboardRect = [ab[0], ab[1], ab[0] + w, ab[1] - h]; } catch (eA) {}
            app.activeDocument = src;
            src.selection = [grp];
            app.copy();
            app.activeDocument = tmp;
            app.paste();
            var pasted = null;
            try { pasted = tmp.selection[0]; } catch (eP) {}
            if (pasted) {
                var nb = pasted.geometricBounds;
                pasted.translate(ob[0] - nb[0], ob[1] - nb[1]);
            } else {
                throw new Error('跨文档复制失败: ' + grp.name);
            }
            var base = pad(j + 1) + '__' + safe(grp.name);
            var fAi = new File(out.fsName + '/' + base + '.ai');
            if (fAi.exists) fAi.remove();
            tmp.saveAs(fAi);
            var fSvg = new File(out.fsName + '/' + base + '.svg');
            if (fSvg.exists) fSvg.remove();
            try {
                var os = new ExportOptionsSVG();
                try { os.preserveEditability = true; } catch (eO1) {}
                try { os.svgId = false; } catch (eO2) {}
                tmp.exportFile(fSvg, ExportType.SVG, os);
            } catch (eSvg) {
                rows.push([quote(grp.name), quote(base + ' SVG FAILED ' + (eSvg && eSvg.message ? eSvg.message : '')), '', '', ''].join(','));
            }
            var fPng = new File(out.fsName + '/' + base + '.png');
            if (fPng.exists) fPng.remove();
            try {
                var op = new ExportOptionsPNG24();
                op.antiAliasing = true; op.transparency = true; op.artBoardClipping = true;
                var sc = Math.max(50, Math.min(2000, pngScale));
                if (sc !== 100) { op.horizontalScale = sc; op.verticalScale = sc; }
                tmp.exportFile(fPng, ExportType.PNG24, op);
            } catch (ePng) {
                rows.push([quote(grp.name), quote(base + ' PNG FAILED ' + (ePng && ePng.message ? ePng.message : '')), '', '', ''].join(','));
            }
            rows.push([quote(grp.name), quote(base), Math.round(w), Math.round(h), shapes].join(','));
            tmp.close(SaveOptions.DONOTSAVECHANGES); tmp = null;
        }
        var report = new File(out.fsName + '/export_manifest.csv');
        report.encoding = 'UTF8';
        if (!report.open('w')) throw new Error('无法写入清单。');
        report.write('\uFEFF' + rows.join('\n'));
        report.close();
        if (hidden.length) {
            var skipLog = new File(out.fsName + '/skipped_hidden_groups.txt');
            skipLog.encoding = 'UTF8';
            if (skipLog.open('w')) { skipLog.write('\uFEFF' + '按不折光命名隐藏、未导出的组:\r\n' + hidden.join('\r\n')); skipLog.close(); }
        }
        $.global.ZG_LAST_EXPORT = out.fsName;
        $.global.ZG_EXPORT_RESULT = { ok: true, count: groups.length, dir: out.fsName, hidden: hidden.length };
        if (typeof ZG_QUIET === 'undefined' && !$.global.ZG_QUIET) {
            alert('已导出 ' + groups.length + ' 组' + (hidden.length ? ('（跳过 ' + hidden.length + ' 个隐藏组）') : '') + ':\n' + out.fsName + '\n每个组含 .ai / .svg / .png 三种文件。');
        }
    } catch (e) {
        if (out && out.exists) {
            var err = new File(out.fsName + '/EXPORT_FAILED.txt');
            err.encoding = 'UTF8';
            if (err.open('w')) { err.write(String(e) + '\n' + (e && e.line ? ('line ' + e.line) : '')); err.close(); }
        }
        if ($.global.ZG_QUIET) { $.global.ZG_EXPORT_RESULT = { ok: false, error: (e && e.message ? e.message : String(e)) }; }
        else throw e;
    } finally {
        if (tmp) { try { tmp.close(SaveOptions.DONOTSAVECHANGES); } catch (eT) {} }
        if (src) { try { app.activeDocument = src; } catch (eS) {} }
        try { app.userInteractionLevel = oldUi; } catch (eU2) {}
    }
}());
