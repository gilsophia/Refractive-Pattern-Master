// 折光纹核心库 · Illustrator 版 自检脚本
// 用法: Illustrator → 文件 → 脚本 → 浏览 → selftest_core_ai.jsx
// 不建文档、不改文件, 只运行纯函数自检并校验环境。
(function () {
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
    var log = [], fail = 0;
    function chk(name, cond, extra) {
        log.push((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined && extra !== '' ? ('  [' + extra + ']') : ''));
        if (!cond) fail++;
    }
    try {
        var coreFile = findCore();
        if (!coreFile) throw new Error('找不到 refraction_core_ai.jsx（需与自检脚本同目录）');
        $.evalFile(coreFile);
        var t = ZG.__selftest;
        chk('核心版本读取', !!ZG_CORE_VERSION, ZG_CORE_VERSION);
        chk('Illustrator 环境', !!app.name, app.name + ' ' + app.version);
        chk('不折光标记识别', t.isNoRefraction('Silver（不做折光）') === true && t.isNoRefraction('普通层') === false);
        var subsA = [t.mkSub([[0, 0], [100, 0], [100, 100], [0, 100]])];
        var G = t.buildParityGrid(subsA, 10);
        chk('奇偶栅格 内部点', t.gridPointInside(G, 50, 50) === true);
        chk('奇偶栅格 外部点', t.gridPointInside(G, 150, 50) === false);
        var subsB = [t.mkSub([[0, 0], [100, 0], [100, 100], [0, 100]]), t.mkSub([[50, 50], [150, 50], [150, 150], [50, 150]])];
        var G2 = t.buildParityGrid(subsB, 10);
        chk('重叠联合(非零环绕)', t.gridPointInside(G2, 75, 75) === true);
        var outerS = t.mkSub([[0, 0], [200, 0], [200, 200], [0, 200]]);
        var holeS = t.mkSub([[50, 50], [50, 150], [150, 150], [150, 50]]);
        var G3 = t.buildParityGrid([outerS, holeS], 10);
        chk('孔洞判定', t.gridPointInside(G3, 20, 20) === true && t.gridPointInside(G3, 100, 100) === false);
        var uo = t.unionOutline(subsB, 1);
        chk('联合轮廓(重叠)', uo.length === 1 && uo[0].length >= 8, 'loops=' + uo.length + ' pts=' + (uo[0] ? uo[0].length : 0));
        var uo2 = t.unionOutline([outerS, holeS], 1);
        chk('联合轮廓(带孔)', uo2.length === 2, 'loops=' + uo2.length);
        chk('覆盖率检测', t.subsMaxCoverage(subsB) >= 2 && t.subsMaxCoverage([outerS, holeS]) === 1);
        chk('等距轮廓纹生成', t.genContour(subsA, { linePx: 2, gapMidPx: 2 }).length > 0);
        chk('点阵纹生成', t.genDots({ x0: 0, y0: 0, x1: 200, y1: 200 }, { linePx: 2, gapMidPx: 2, gapDensePx: 1.5, wavePx: 30, ampPx: 3, regionGrid: null }).length > 0);
        chk('辐射摩尔纹生成', t.genMoireRadial({ x0: 0, y0: 0, x1: 300, y1: 300 }, { linePx: 2, gapMidPx: 2, gapDensePx: 1.5, gapSparsePx: 3, cxPx: 150, cyPx: 150, innerRadiusPx: 0, ampPx: 0 }).length > 0);
        var an = t.analyzePolys([[[0, 0], [100, 0], [100, 100], [0, 100]]], 100, 100);
        chk('矢量画面分析', an.ok === true);
        var lf = new File(scriptDir + '/selftest_result.txt');
        lf.encoding = 'UTF8';
        if (lf.open('w')) {
            lf.write('\uFEFF' + '折光纹工具箱 · Illustrator 版 自检结果\r\n' +
                '时间: ' + new Date().toString() + '\r\n' +
                'Illustrator: ' + app.name + ' ' + app.version + '  核心: ' + ZG_CORE_VERSION + '\r\n\r\n' +
                log.join('\r\n') + '\r\n\r\n' + (fail ? ('未通过 ' + fail + ' 项') : '全部通过'));
            lf.close();
        }
        alert('折光纹核心自检: ' + (fail ? ('未通过 ' + fail + ' 项, 详见 selftest_result.txt') : '全部通过') + '\n\n' + log.join('\n'));
    } catch (e) {
        alert('自检出错:\n' + (e && e.message ? e.message : String(e)));
    }
}());
