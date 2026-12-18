#target photoshop
/* 折光纹工具箱 / Refraction pattern master — 母版生成宏 (手动分配模式, 不需要 job.json)
 * 运行: 文件 -> 脚本 -> 浏览 -> generate_refraction_gui.jsx
 * 列出源 PSD 全部图层, 弹窗逐层勾选启用、选纹样、填参数, 点生成即可产出独立母版 PSD。
 * 使用模态 dialog (可靠常驻) + 紧凑多列布局, 避免窗口过长。 */
(function () {
    var scriptDir = '';
    /* 定位同目录的 refraction_core.jsx。
     * 用 $.fileName(本脚本被运行时的真实路径) 推导, 不写死任何绝对路径, 换电脑/换目录都能用。
     * 先用 Folder.getFiles 直接取 File 对象(不做路径字符串拼接), 这样中文/非 ASCII 路径、
     * Windows 反斜杠与 macOS 正斜杠的差异都不会出问题; 取不到再退回手拼路径。 */
    function findCore() {
        var sf = null;
        try { sf = new File($.fileName); } catch (e0) { sf = null; }
        if (!sf || !sf.exists || !sf.parent) return null;
        scriptDir = sf.parent.fsName;
        try {
            var cand = sf.parent.getFiles('refraction_core.jsx');
            if (cand && cand.length) return cand[0];
        } catch (e1) {}
        var f = new File(scriptDir + '/refraction_core.jsx');
        return f.exists ? f : null;
    }

    var PATTERNS = ['parallel', 'facet', 'flow', 'wave', 'zigzag', 'chevron', 'feather', 'herringbone', 'bilateral_flow', 'meander', 'contour', 'topographic', 'fan', 'concentric', 'ripple', 'vortex', 'petal_rosette', 'diamond_lattice', 'diamond_tri', 'moire_radial', 'triangle_lattice', 'hex_lattice', 'checker', 'carbon_fiber', 'scale', 'dash_field', 'dot_field', 'short_curve'];
    /* 纹样键 -> 中文名(取自 references/design-logic.md 的定稿命名)。下拉菜单显示中文, 内部仍用键名传参。 */
    var PATTERN_LABELS = {
        parallel: '单向平行纹', facet: '折面平行纹', flow: '顺势流线', wave: '平行波纹', zigzag: '连续折线纹',
        chevron: '鱼骨纹', feather: '羽片纹', herringbone: '人字错列纹', bilateral_flow: '双向流线',
        meander: '回纹', contour: '等距轮廓纹', topographic: '地形等高纹', fan: '扇形纹',
        concentric: '同心纹', ripple: '涟漪纹',
        vortex: '涡旋流场', petal_rosette: '花瓣玫瑰纹', diamond_lattice: '菱形网格', diamond_tri: '三角菱格纹',
        moire_radial: '辐射摩尔纹', triangle_lattice: '三角网格',
        hex_lattice: '六角蜂巢纹', checker: '棋盘方向纹', carbon_fiber: '碳纤维纹', scale: '鳞片纹',
        dash_field: '错相短线场', dot_field: '点阵纹', short_curve: '稠密短曲线'
    };
    function patternLabel(key) { return PATTERN_LABELS[key] || String(key); }
    function patternLabelList() {
        var out = [];
        for (var i = 0; i < PATTERNS.length; i++) out.push(patternLabel(PATTERNS[i]));
        return out;
    }
    var DEFAULT_PATTERN = 'facet';
    var LIGHT_LABELS = ['原版', '柔和', '强折光'];
    var MIN_LINE_MM = 0.10;
    /* 手动拆层的分类模式 */
    var SPLIT_MODES = ['auto', 'character', 'scenery', 'interior'];
    var SPLIT_MODE_LABELS = { auto: '自动', character: '人物', scenery: '景色', interior: '室内' };
    function splitModeLabel(key) { return SPLIT_MODE_LABELS[key] || String(key); }
    function splitModeIndex(key) { for (var m = 0; m < SPLIT_MODES.length; m++) if (SPLIT_MODES[m] === key) return m; return 0; }

    function DEFAULTS() {
        return {
            enabled: true,
            pattern: DEFAULT_PATTERN, lightIndex: 2,
            line_mm: '0.15', gap_dense_mm: '0.12', gap_mid_mm: '0.15', gap_sparse_mm: '0.20',
            direction_deg: '0', amplitude_mm: '0.9', wavelength_mm: '12', segment_length_mm: '2',
            inner_radius_mm: '0', center_x: '', center_y: '', path_tolerance_px: '1.0', alpha_threshold_pct: '25',
            extra: '', color_threshold: '18',
            split: false,          // 手动拆层: 勾选后点"执行拆分"处理该层
            split_mode: 'auto'     // auto|character|scenery|interior
        };
    }
    function copyDefaults() { var d = DEFAULTS(), o = {}; for (var k in d) o[k] = d[k]; return o; }

    function main() {
        if (!app.documents.length) { alert('请先打开源 PSD。'); return; }
        var src = app.activeDocument;

        var infos = [];
        ZG.collectLayers(src, '', infos);
        if (!infos.length) { alert('源文档没有图层。'); return; }

        var autoFlow = ZG.detectSingleArtwork(src, infos);
        var asg = [];
        function useAutoFlow(k, a) {
            if (autoFlow.index < 0) return;
            a.enabled = k === autoFlow.index;
            if (a.enabled) {
                a.pattern = 'flow';
                a.direction_deg = '0';
                a.color_threshold = '18';
            }
        }
        var i;
        /* 一次性给出全部建议: 名字规则选候选集, 再按"相邻区块不同纹样/不同家族 + 全库用量轮换"定稿。 */
        var initialSugg = ZG.suggestAll(infos, src.width.as('px'), src.height.as('px'));
        for (i = 0; i < infos.length; i++) {
            var a = copyDefaults();
            var s0 = initialSugg[i];
            a.pattern = s0.pattern;
            a.direction_deg = String(s0.direction_deg);
            a.enabled = infos[i].visible && !s0.skip; // 隐藏层、整图合成层和明确排除层默认不生成
            useAutoFlow(i, a);
            asg.push(a);
        }

        var dlg = new Window('dialog', '折光纹工具箱 · 2026.12 图层实时预览版');
        dlg.orientation = 'column';
        dlg.alignChildren = 'left';
        dlg.preferredSize.width = 950;

        dlg.add('statictext', undefined, '源: ' + src.name + '   Photoshop ' + app.version + '  (共 ' + infos.length + ' 层; 最小线宽固定 ' + MIN_LINE_MM + ' mm)');

        // ---- 图层列表 ----
        dlg.add('statictext', undefined, '图层分配（点选一行编辑，子层优先。检测到单个画面层时自动启用顺势流线，线稿可手动勾选）');
        var lb = dlg.add('listbox', undefined, undefined);
        lb.preferredSize.width = 916; lb.preferredSize.height = 150;

        function rowText(idx, values) {
            var a = values || asg[idx];
            var tag = a.pattern === 'flow' && Number(a.color_threshold) > 0 ? ' [色差 ' + a.color_threshold + ']' : '';
            return (a.enabled ? '[启用]' : '[跳过]') + (a.split ? ' [拆分:' + splitModeLabel(a.split_mode) + ']' : '') + tag + '  ' + '[' + LIGHT_LABELS[a.lightIndex] + '] ' + patternLabel(a.pattern) + '(' + a.pattern + ')  ' + infos[idx].path + (infos[idx].visible ? '' : '  (隐藏)');
        }
        function refreshList() {
            refreshingList = true;
            var sel = lb.selection ? lb.selection.index : 0;
            lb.removeAll();
            for (var n = 0; n < infos.length; n++) lb.add('item', rowText(n));
            if (sel >= 0 && sel < lb.items.length) lb.selection = lb.items[sel];
            refreshingList = false;
        }

        // ---- 参数与纹样预览并排显示 ----
        var body = dlg.add('group'); body.orientation = 'row'; body.alignChildren = ['left', 'top'];
        var p = body.add('panel', undefined, '当前图层参数');
        p.orientation = 'column';
        p.alignChildren = 'left';

        function fld2(row, label, val, w) {
            var g = row.add('group'); g.orientation = 'row'; g.alignChildren = 'left';
            g.add('statictext', undefined, label);
            var e = g.add('edittext', undefined, val);
            e.characters = w || 7;
            return e;
        }

        var r0 = p.add('group'); r0.orientation = 'row'; r0.alignChildren = 'left';
        var enabledCb = r0.add('checkbox', undefined, '生成折光纹');
        var noOverlapCb = r0.add('checkbox', undefined, '避免重复生成（子层优先）');
        noOverlapCb.value = true;
        noOverlapCb.helpTip = '按列表顺序生成时，每层只生成"尚未被先做的层占用"的部分，避免同一区域叠多套纹样变成实黑。列表为子层优先：细节纹样先占位，组容器与背景层只补空隙。';
        var anCb = r0.add('checkbox', undefined, '按画面建议');
        anCb.value = true;
        anCb.helpTip = '点"建议当前层/建议全部"时先分析画面（走向/一致度/弯折/径向/细节，每层约 1-2 秒），按内容修正纹样与方向；关闭则只用名称与几何规则。此选项仅影响建议按钮，单层色差分析自动执行。';
        r0.add('statictext', undefined, '   纹样:');
        var dd = r0.add('dropdownlist', undefined, patternLabelList());
        dd.selection = dd.items[0];
        r0.add('statictext', undefined, '折光强度');
        var lightDd = r0.add('dropdownlist', undefined, LIGHT_LABELS);
        lightDd.selection = lightDd.items[2];
        lightDd.helpTip = '原版保留上一版的纹样。柔和与强折光按当前纹样调整走势或疏密。';

        var r0b = p.add('group'); r0b.orientation = 'row'; r0b.alignChildren = 'left';
        var splitCb = r0b.add('checkbox', undefined, '手动拆层');
        splitCb.value = false;
        splitCb.helpTip = '可选操作，会改动源文档。按画面内容把当前图层拆成多个命名子图层（如 轮廓线稿/脸部/头发/衣物/天空/地面/墙面/书架…），原图层会变成一个组，组内保留一个隐藏的原始备份。\n勾选后点下方"执行拆层"；执行前会先把当前文档另存一份副本（文件名带 -拆分前副本）。\n分类模式：自动（按画面猜人物/景色）、人物、景色、室内。每层约半分钟。';
        var splitDd = r0b.add('dropdownlist', undefined, ['自动（推荐）', '人物', '景色', '室内']);
        splitDd.selection = splitDd.items[0];
        splitDd.helpTip = '内容拆分的分类模式：自动会先找脸部判断是否人物层；也可强制指定 人物/景色/室内 规则。';
        var eColor = fld2(r0b, '顺势流线色差阈值', '0', 4);
        eColor.helpTip = '自动模式默认 18。降低可跟随更细微的色差，提高可忽略杂色。填 0 使用常规流线。与透明阈值独立。';
        var thresholdSlider = r0b.add('slider', undefined, 0, 0, 255);
        thresholdSlider.preferredSize.width = 145;
        thresholdSlider.helpTip = eColor.helpTip;
        var flowStatus = r0b.add('statictext', undefined, '');
        flowStatus.preferredSize.width = 182;

        var r1 = p.add('group'); r1.orientation = 'row'; r1.alignChildren = 'left';
        var eLine = fld2(r1, '线宽mm', '0.15');
        var eDir = fld2(r1, '方向°', '0');
        var eAmp = fld2(r1, '振幅mm', '0.9');
        var eWave = fld2(r1, '波长mm', '12');

        var r2 = p.add('group'); r2.orientation = 'row'; r2.alignChildren = 'left';
        var eDense = fld2(r2, '密隙', '0.12');
        var eMid = fld2(r2, '中隙', '0.15');
        var eSparse = fld2(r2, '疏隙', '0.20');
        var eSeg = fld2(r2, '线长mm', '2');
        var eAlpha = fld2(r2, '透明阈值%', '25', 4);
        eAlpha.helpTip = '默认保留不透明度约 25% 以上的区域。柔光漏纹可调低，阴影被纳入可调高，50 恢复原取样方式。';

        var r3 = p.add('group'); r3.orientation = 'row'; r3.alignChildren = 'left';
        var eTol = fld2(r3, '容差px', '1.0');
        var eCx = fld2(r3, '中心X', '');
        var eCy = fld2(r3, '中心Y', '');
        eCx.helpTip = eCy.helpTip = '留空时自动居中到扣除重叠后的区域。填 0～1 表示画布比例，超过 1 为毫米。';
        eWave.helpTip = '折面纹用波长控制切面大小。多数增强纹样用波长调整光带间距。';
        var eInner = fld2(r3, '内径mm', '0');

        var r4 = p.add('group'); r4.orientation = 'row'; r4.alignChildren = 'left';
        var eExtra = fld2(r4, '高级参数', '', 34);
        var fillCb = r4.add('checkbox', undefined, '自动补大块空白（全局）');
        fillCb.value = true;
        fillCb.helpTip = '顺势流线、轮廓、等高、花瓣纹中断时补排线。保留蒙版孔洞。想保留花瓣间的留白可关闭。';

        var previewPanel = body.add('panel', undefined, '当前图层 · 实时预览');
        previewPanel.orientation = 'column'; previewPanel.alignChildren = 'left';
        previewPanel.preferredSize.width = 214;
        previewPanel.spacing = 4;
        var previewImage = previewPanel.add('image',undefined,undefined);
        previewImage.preferredSize = [188, 188];
        previewImage.onDraw = function () {
            if (this.sample) this.graphics.drawImage(this.sample, 0, 0, this.size.width, this.size.height);
        };
        var previewName = previewPanel.add('statictext', undefined, '');
        previewName.preferredSize.width = 194;
        var tiltRow = previewPanel.add('group');
        tiltRow.spacing = 4;
        var tilt = tiltRow.add('slider', undefined, 0, -48, 48);
        tilt.preferredSize.width = 133;
        tilt.helpTip = '左右拖动模拟转动当前图层。每格 2°，不改变图层排线方向。';
        var angleBtn = tiltRow.add('button', undefined, '0°');
        angleBtn.preferredSize = [51, 24];
        angleBtn.helpTip = '点击回正到 0°';
        var playRow = previewPanel.add('group');
        playRow.spacing = 6;
        var simulate = true;
        var foil = playRow.add('button', undefined, '看黑白排线');
        foil.preferredSize = [92, 25];
        foil.helpTip = '对照当前图层的反光和黑白排线。';
        var play = playRow.add('button', undefined, '摆动一次');
        play.preferredSize = [90, 25];
        play.helpTip = '左右摆动约 3 秒后回到当前角度';
        var previewNote = previewPanel.add('statictext', undefined, '');
        previewNote.preferredSize.width = 194;

        // Local, session-scoped renderer. Only numerical thumbnail and pattern data
        // cross the boundary. The helper never receives PSDs, layer names or paths.
        var pack = null, playing = false, painting = false, loadingFields = false;
        var samples = autoFlow.samples || {}, activeSample = null, sentSample = null;
        var liveDir = new Folder(Folder.temp.fsName + '/ZGPreview_1215b');
        var liveExe = new File(scriptDir + '/ZGPreview.exe');
        var session = 's' + new Date().getTime() + Math.floor(Math.random()*100000000);
        var sequence=0, lastReply=0, ppi=src.resolution, changing=false;
        function sendRequest(text) {
            if (!liveDir.exists && !liveDir.create()) throw Error('TEMP');
            var stem=session+'_'+(++sequence);
            var tmp=new File(liveDir.fsName+'/'+stem+'.work');
            if (!tmp.open('w')) throw Error('TEMP');
            try { tmp.encoding='BINARY'; tmp.write(text); } finally { tmp.close(); }
            if (!tmp.rename(stem+'.req')) { tmp.remove(); throw Error('TEMP'); }
            return liveDir.fsName+'/'+stem;
        }
        function closePreview() {
            playing=false;
            if (lastReply && new Date().getTime()-lastReply<85000) {
                try { sendRequest('END'); } catch (ignore) {}
            }
            lastReply=0;
        }
        function askRenderer(deg,style) {
            if (!liveExe.exists) throw Error('HOST');
            var now=new Date().getTime(), launch=!lastReply || now-lastReply>80000;
            var text=deg+'\n'+style+'\n'+pack.settings+'\n';
            var stem=sendRequest(text+(launch || activeSample!==sentSample ? activeSample.body : ''));
            var reply=new File(stem+'.out'), request=new File(stem+'.req');
            try {
                if (launch && !liveExe.execute()) throw Error('HOST');
                var retried=false;
                while (!reply.exists) {
                    var elapsed=new Date().getTime()-now;
                    if (!retried && elapsed>350 && request.exists) {
                        retried=true; liveExe.execute();
                    }
                    if (elapsed>4500) { lastReply=0; throw Error('TIME'); }
                    $.sleep(5);
                }
                if (!reply.open('r')) throw Error('TEMP');
                var packet;
                try { reply.encoding='BINARY';packet=reply.read(); } finally { reply.close(); }
                lastReply=new Date().getTime();
                var stop=packet.indexOf('\n'),meta=packet.substring(0,stop);
                if (meta==='ERR MISS' && sentSample) {
                    sentSample=null; return askRenderer(deg,style);
                }
                if (meta.indexOf('ERR ')===0) throw Error(meta.substr(4));
                if (stop<0 || packet.substr(stop+2,3)!=='PNG') throw Error('FRAME');
                sentSample=activeSample;
                pack.info=meta.split(',');
                return ScriptUI.newImage(packet.substr(stop+1));
            } finally {
                if (reply.exists) reply.remove();
                if (request.exists) request.remove();
            }
        }
        function setSample(image) {
            previewImage.sample = image;
            if (dlg.visible) { previewImage.visible = false; previewImage.visible = true; }
        }
        function previewError(err) {
            var code=String(err.message || err);
            pack=null; playing=false;
            setSample(null);
            tilt.enabled=angleBtn.enabled=play.enabled=false;
            var reasons={EMPTY:'当前阈值下没有可见区域',PARAM:'请检查线宽、间隙和参数',
                SAMPLE:'取样失败，悬停查看原因',HOST:'缺少 ZGPreview.exe',TIME:'预览超时，请重试'};
            previewNote.text=reasons[code] || '预览暂不可用';
            previewNote.helpTip=err.detail || code;
            if (dlg.visible) dlg.update();
        }
        function showTilt(deg) {
            if (painting || !pack) return;
            painting=true;
            try {
                var index=Math.max(0,Math.min(48,Math.round(deg/2)+24));
                var slot=simulate?index:49;
                if (!pack.frames[slot]) pack.frames[slot]=askRenderer((index-24)*2,simulate?1:0);
                setSample(pack.frames[slot]);
                tilt.value=(index-24)*2;
                angleBtn.text=(index>24?'+':'')+tilt.value+'°';
                tilt.enabled=angleBtn.enabled=simulate;
                play.enabled=simulate && !playing;
                previewNote.text=(simulate?'反光':'黑白')+' · '+(pack.info[1]==='1'?'密纹简化显示':'当前层缩览');
                previewNote.helpTip='按当前层的画面、透明度和参数计算。极密的纹路按比例放宽以减少干涉。最终轮廓和跨层避让以 PSD 为准。';
                if (pack.key==='flow') {
                    if (pack.threshold===0) flowStatus.text='常规流线';
                    else if (Number(pack.info[0])>0) flowStatus.text='色差引导 · '+pack.info[0]+' 格';
                    else flowStatus.text='色差不足 · 常规流线';
                }
            } catch (err) { previewError(err); }
            finally { painting=false; }
            if (dlg.visible) dlg.update();
        }
        function sampleFailure(img) {
            var error=Error('SAMPLE');
            error.detail=img && img.err ? String(img.err) : '请检查图层及剪贴基底是否可见';
            throw error;
        }
        function layerPreview(k) {
            var id=infos[k].id;
            if (activeSample && activeSample.id===id) return activeSample;
            if (dlg.visible) {
                setSample(null);
                previewNote.text='正在读取当前图层…'; dlg.update();
            }
            var img=samples[id];
            if (!img) {
                img=ZG.sampleFlowRGB(src,infos[k].layer,null);
                if (!img || !img.ok) sampleFailure(img);
                samples[id]=img;
            }
            var alpha=img.alpha;
            var clip=ZG.previewClipBase(src,infos[k].layer);
            if (clip) {
                if (!clip.visible) throw Error('EMPTY');
                var base=samples[clip.id] || ZG.sampleFlowRGB(src,clip,null);
                if (!base || !base.ok || base.w!==img.w || base.h!==img.h) sampleFailure(base);
                samples[clip.id]=base;
                alpha=[];
                for(var j=0;j<img.alpha.length;j++) alpha.push(Math.min(img.alpha[j],base.alpha[j]));
            }
            var bd=infos[k].bounds, bounds=[];
            if (bd) for (var m=0;m<4;m++) bounds.push(Math.round(bd[m].as('px')));
            return {id:id,body:'{"bounds":['+bounds.join(',')+'],"w":'+img.w+',"h":'+img.h+',"srcW":'+img.srcW+',"srcH":'+img.srcH+
                ',"rgb":['+img.rgb.join(',')+'],"alpha":['+alpha.join(',')+']'+
                (clip?',"sourceAlpha":['+img.alpha.join(',')+']':'')+'}'};
        }
        function updatePreview(key) {
            if (loadingFields || changing || painting) return;
            var k=selectedIndex();
            if (k<0) return;
            changing=true;playing=false;
            try {
                eColor.enabled=thresholdSlider.enabled=key==='flow';
                var a={}; readFields(a);
                if (lb.items[k] && lb.items[k].text!==rowText(k,a)) lb.items[k].text=rowText(k,a);
                previewName.text=patternLabel(key)+' · '+LIGHT_LABELS[a.lightIndex];
                previewName.helpTip=infos[k].path;
                thresholdSlider.value=Math.min(255,Math.max(0,Number(a.color_threshold)||0));
                if (key==='flow') {
                    if (!/^\d{1,3}$/.test(a.color_threshold) || Number(a.color_threshold)>255) {
                        flowStatus.text='请输入 0～255 的整数';
                        throw Error('PARAM');
                    }
                } else flowStatus.text='色差仅用于顺势流线';
                var entry={light_strength:a.lightIndex*50,fill_voids:fillCb.value?1:0};
                fillParameters(a,entry);
                var parts=['"pattern":"'+key+'"'];
                for (var prop in entry) if (/^[a-z][a-z0-9_]*$/.test(prop) &&
                    typeof entry[prop]==='number' && isFinite(entry[prop])) parts.push('"'+prop+'":'+entry[prop]);
                var settings='"ppi":'+ppi+',"params":{'+parts.join(',')+'}';
                var sample=layerPreview(k);
                if (!pack || sample!==activeSample || pack.settings!==settings) {
                    activeSample=sample;
                    pack={key:key,threshold:entry.color_threshold,settings:settings,frames:[]};
                }
                showTilt(tilt.value);
            } catch (err) { previewError(err); }
            finally { changing=false; }
        }
        function redrawFields() { updatePreview(selectedPatternKey()); }
        var watches=[eColor,eAlpha,eLine,eDir,eAmp,eWave,eDense,eMid,eSparse,eSeg,eTol,eCx,eCy,eInner,eExtra];
        for (var watch=0;watch<watches.length;watch++)
            watches[watch].onChanging=watches[watch].onChange=redrawFields;
        thresholdSlider.onChanging=thresholdSlider.onChange=function () {
            if (changing || loadingFields) return;
            eColor.text=String(Math.round(this.value)); redrawFields();
        };
        fillCb.onClick=redrawFields;

        foil.onClick = function () {
            simulate = !simulate;
            foil.text = simulate ? '看黑白排线' : '看金箔模拟';
            updatePreview(selectedPatternKey());
        };
        tilt.onChanging = tilt.onChange = function () {
            if (!painting) { playing = false; showTilt(this.value); }
        };
        angleBtn.onClick = function () { playing = false; showTilt(0); };
        // Photoshop ScriptUI has no repeating timer. Bound playback to one
        // cycle and skip late frames instead of queuing work on the host.
        play.onClick = function () {
            if (playing || !pack || !simulate) return;
            var start = tilt.value, phase = Math.asin(start / 48);
            var clock = new Date().getTime(), duration = 3200, last = start;
            playing = true;
            play.enabled = false;
            try {
                for (var n = 0; n < 400 && playing && dlg.visible; n++) {
                    var elapsed = new Date().getTime() - clock;
                    if (elapsed >= duration) break;
                    var deg = 2 * Math.round(24 * Math.sin(phase + 2 * Math.PI * elapsed / duration));
                    if (last !== deg) { showTilt(deg); last = deg; }
                    var remaining = 32 - (new Date().getTime() - clock - elapsed);
                    if (remaining > 0) $.sleep(remaining);
                }
                if (playing && dlg.visible) showTilt(start);
            } finally {
                playing = false;
                play.enabled = !!pack && simulate;
            }
        };

        // ---- 编辑逻辑 ----
        function selectedIndex() { return lb.selection ? lb.selection.index : -1; }
        function patIndex(name) { for (var m = 0; m < PATTERNS.length; m++) if (PATTERNS[m] === name) return m; return 0; }
        function selectedPatternKey() {   // 下拉菜单显示中文, 取键名按索引回查
            return (dd.selection && dd.selection.index >= 0 && dd.selection.index < PATTERNS.length) ? PATTERNS[dd.selection.index] : DEFAULT_PATTERN;
        }
        function loadIntoFields(idx) {
            loadingFields = true;
            var a = asg[idx];
            enabledCb.value = a.enabled;
            splitCb.value = !!a.split;
            splitDd.selection = splitDd.items[splitModeIndex(a.split_mode)];
            lightDd.selection = lightDd.items[a.lightIndex];
            dd.selection = dd.items[patIndex(a.pattern)];
            eColor.text = a.color_threshold;
            eLine.text = a.line_mm; eDir.text = a.direction_deg; eAmp.text = a.amplitude_mm; eWave.text = a.wavelength_mm;
            eDense.text = a.gap_dense_mm; eMid.text = a.gap_mid_mm; eSparse.text = a.gap_sparse_mm; eSeg.text = a.segment_length_mm;
            eAlpha.text = a.alpha_threshold_pct; eTol.text = a.path_tolerance_px; eCx.text = a.center_x; eCy.text = a.center_y; eInner.text = a.inner_radius_mm; eExtra.text = a.extra;
            loadingFields = false;
            updatePreview(a.pattern);
            updateHint(idx);
        }
        function readFields(a) {
            a.enabled = enabledCb.value;
            a.split = splitCb.value;
            a.split_mode = SPLIT_MODES[splitDd.selection.index] || 'auto';
            a.pattern = selectedPatternKey();
            a.color_threshold = eColor.text;
            a.lightIndex = lightDd.selection ? lightDd.selection.index : 2;
            a.line_mm = eLine.text; a.direction_deg = eDir.text; a.amplitude_mm = eAmp.text; a.wavelength_mm = eWave.text;
            a.gap_dense_mm = eDense.text; a.gap_mid_mm = eMid.text; a.gap_sparse_mm = eSparse.text;
            a.segment_length_mm = eSeg.text; a.alpha_threshold_pct = eAlpha.text; a.path_tolerance_px = eTol.text; a.center_x = eCx.text; a.center_y = eCy.text; a.inner_radius_mm = eInner.text; a.extra = eExtra.text;
        }
        function fieldsToAssign(idx) {
            readFields(asg[idx]);
            updateHint(idx);
        }
        var editingIndex = -1, refreshingList = false;
        lightDd.onChange = dd.onChange = function () { updatePreview(selectedPatternKey()); };
        splitCb.onClick = function () { var k = selectedIndex(); if (k < 0) return; asg[k].split = splitCb.value; refreshList(); };
        splitDd.onChange = function () { var k = selectedIndex(); if (k < 0) return; asg[k].split_mode = SPLIT_MODES[splitDd.selection.index] || 'auto'; refreshList(); };
        lb.onChange = function () {
            if (refreshingList) return;
            var k = selectedIndex();
            if (editingIndex >= 0 && editingIndex !== k) fieldsToAssign(editingIndex);
            editingIndex = k;
            if (k >= 0) loadIntoFields(k);
        };

        var hint = dlg.add('statictext', undefined, '');
        function updateHint(k) {
            if (k < 0) { hint.text = ''; return; }
            if (autoFlow.index === k) {
                hint.text = '检测到一个可用画面层，已排除 ' + autoFlow.lines.length + ' 个线稿层。顺势流线默认按色差走线，填 0 恢复常规流线。可自由更换纹样。';
                return;
            }
            if (autoFlow.error) { hint.text = '自动识别未完成，保留常规分配。' + autoFlow.error; return; }
            var pats = [];
            for (var n = 0; n < infos.length; n++) pats.push(asg[n].pattern);
            var s = ZG.suggestFor(infos, src.width.as('px'), src.height.as('px'), k, pats);
            hint.text = '建议: ' + (s.skip ? '[跳过] ' : '') + patternLabel(s.pattern) + '(' + s.pattern + ')' + (s.reason ? '  ' + s.reason : '');
        }
        var aReuse = {}, analysisCache = {};
        /* 按需分析画面内容(结果按图层 id 缓存); 关闭勾选时返回 null。 */
        function analysisOf(k) {
            if (!anCb.value) return null;
            var id = infos[k].id;
            if (analysisCache[id] !== undefined) return analysisCache[id];
            var an = ZG.analyzeLayer(src, infos[k].layer, aReuse);
            analysisCache[id] = an;
            return an;
        }
        function applySuggest(k) {
            infos[k].analysis = analysisOf(k);
            var pats = [];
            for (var n = 0; n < infos.length; n++) pats.push(asg[n].pattern);
            var s = ZG.suggestFor(infos, src.width.as('px'), src.height.as('px'), k, pats);
            asg[k].pattern = s.pattern;
            asg[k].direction_deg = String(s.direction_deg);
            asg[k].enabled = !s.skip;
            useAutoFlow(k, asg[k]);
            return s;
        }
        function applySuggestAll() {
            for (var k = 0; k < infos.length; k++) {
                if (anCb.value) {
                    hint.text = '读取画面内容 ' + (k + 1) + '/' + infos.length + ' …';
                    try { dlg.update(); } catch (eU) {}
                }
                infos[k].analysis = analysisOf(k);
            }
            var sugg = ZG.suggestAll(infos, src.width.as('px'), src.height.as('px'));
            for (var n = 0; n < infos.length; n++) {
                asg[n].pattern = sugg[n].pattern;
                asg[n].direction_deg = String(sugg[n].direction_deg);
                asg[n].enabled = !sugg[n].skip;
                useAutoFlow(n, asg[n]);
            }
        }

        // ---- 按钮 (紧凑两行) ----
        var gb1 = dlg.add('group'); gb1.orientation = 'row'; gb1.alignChildren = 'left';
        var bSuggest = gb1.add('button', undefined, '建议当前层');
        var bSuggestAll = gb1.add('button', undefined, '建议全部');
        var bApply = gb1.add('button', undefined, '应用到当前层');
        var bFacet = gb1.add('button', undefined, '启用层改用折面纹');
        bFacet.helpTip = '只修改已启用层的纹样和方向，逐层错开 37°，保留线宽和间隙。';
        bFacet.onClick = function () {
            var k = selectedIndex(), count = 0;
            if (k >= 0) fieldsToAssign(k);
            for (var n = 0; n < asg.length; n++) if (asg[n].enabled) {
                asg[n].pattern = 'facet';
                asg[n].direction_deg = String((37 * count++) % 180);
            }
            refreshList();
            if (k >= 0) loadIntoFields(k);
        };
        var bLight = gb1.add('button', undefined, '强度应用到启用层');
        bLight.helpTip = '只同步折光强度，保留各层已选的纹样、方向与线宽。';
        bLight.onClick = function () {
            var k=selectedIndex();
            if (k<0) return;
            fieldsToAssign(k);
            for (var n=0;n<asg.length;n++) if (asg[n].enabled) asg[n].lightIndex=asg[k].lightIndex;
            refreshList();
        };
        var bApplyAll = gb1.add('button', undefined, '线宽/间隙应用到全部');
        bSuggest.onClick = function () { var k = selectedIndex(); if (k < 0) { alert('请先点选一个图层'); return; } applySuggest(k); loadIntoFields(k); refreshList(); };
        bSuggestAll.onClick = function () { applySuggestAll(); refreshList(); if (lb.items.length) {
            var index=autoFlow.index>=0?autoFlow.index:0;
            refreshingList=true; lb.selection=lb.items[index]; refreshingList=false;
            editingIndex=index; loadIntoFields(index);
        } };
        bApply.onClick = function () { var k = selectedIndex(); if (k < 0) { alert('请先点选一个图层'); return; } fieldsToAssign(k); refreshList(); };
        bApplyAll.onClick = function () {
            var k = selectedIndex();
            if (k < 0) { alert('请先点选一个图层'); return; }
            fieldsToAssign(k);
            var source = asg[k];
            for (var n = 0; n < infos.length; n++) if (asg[n].enabled) {
                asg[n].line_mm = source.line_mm;
                asg[n].gap_dense_mm = source.gap_dense_mm;
                asg[n].gap_mid_mm = source.gap_mid_mm;
                asg[n].gap_sparse_mm = source.gap_sparse_mm;
            }
            refreshList();
        };

        var gb2 = dlg.add('group'); gb2.orientation = 'row'; gb2.alignChildren = 'left';
        var bAllOn = gb2.add('button', undefined, '全部启用');
        var bAllOff = gb2.add('button', undefined, '全部禁用');
        bAllOn.onClick = function () { for (var n = 0; n < infos.length; n++) asg[n].enabled = true; refreshList(); };
        bAllOff.onClick = function () { for (var n = 0; n < infos.length; n++) asg[n].enabled = false; refreshList(); };
        gb2.add('statictext', undefined, '   ');
        var bSplit = gb2.add('button', undefined, '执行拆层');
        gb2.add('statictext', undefined, '          ');
        var bGen = gb2.add('button', undefined, '生成');
        var bCancel = gb2.add('button', undefined, '取消');

        var ok = false;
        bGen.onClick = function () {
            var k = selectedIndex(); if (k >= 0) fieldsToAssign(k);
            var enabledCount = 0; for (var n = 0; n < asg.length; n++) if (asg[n].enabled) enabledCount++;
            if (!enabledCount) { alert('没有启用任何图层。请先逐层确认并勾选“生成折光纹”。'); return; }
            for (var j = 0; j < asg.length; j++) {
                var item = asg[j];
                if (item.enabled && item.pattern === 'flow' &&
                    (!/^\d{1,3}$/.test(item.color_threshold) || Number(item.color_threshold)>255)) {
                    alert(infos[j].path + ' 的色差阈值需要填 0～255 的整数。');
                    return;
                }
            }
            ok = true; dlg.close();
        };
        bCancel.onClick = function () { dlg.close(); };

        // ---- 手动拆层 ----
        /* 先另存副本, 再逐层拆分; 拆完重建图层列表(文档结构已改变)。 */
        function savePreSplitCopy() {
            var opts = new PhotoshopSaveOptions();
            try { opts.embedColorProfile = true; } catch (e0) {}
            try { opts.alphaChannels = true; } catch (e1) {}
            try { opts.layers = true; } catch (e2) {}
            var target = null;
            var sourceDir = null;
            try { sourceDir = src.path; } catch (eUnsaved) {}
            if (sourceDir) {
                var nm = String(src.name).replace(/\.(psd|psb|tif|tiff|png)$/i, '');
                target = new File(sourceDir.fsName + '/' + nm + '-拆分前副本.psd');
            } else {
                var dir = Folder.selectDialog('当前文档尚未保存过。请选择存放"拆分前副本"的目录');
                if (!dir) return null;
                target = new File(dir.fsName + '/' + String(src.name) + '-拆分前副本.psd');
            }
            var basePath = target.fsName.replace(/\.psd$/i, ''), suffix = 1;
            while (target.exists) target = new File(basePath + '-' + (suffix++) + '.psd');
            src.saveAs(target, opts, true);   // asCopy=true: 只写副本, 不影响当前文档
            return target;
        }
        function rebuildAfterSplit() {
            var previous = {};
            for (var pi = 0; pi < infos.length; pi++) previous[infos[pi].id] = asg[pi];
            infos = [];
            ZG.collectLayers(src, '', infos);
            if (!infos.length) { dlg.close(); return; }
            var sugg2 = ZG.suggestAll(infos, src.width.as('px'), src.height.as('px'));
            asg = [];
            for (var n2 = 0; n2 < infos.length; n2++) {
                var a2 = copyDefaults();
                a2.pattern = sugg2[n2].pattern;
                a2.direction_deg = String(sugg2[n2].direction_deg);
                a2.enabled = infos[n2].visible && !sugg2[n2].skip;
                if (previous[infos[n2].id]) { a2 = previous[infos[n2].id]; if (a2.split && !infos[n2].visible) a2.enabled = false; a2.split = false; }
                asg.push(a2);
            }
            analysisCache = {};
            if (ZG.detectSingleArtwork) {
                autoFlow = ZG.detectSingleArtwork(src, infos);
                samples = autoFlow.samples || {};
                activeSample = sentSample = null; pack = null;
                for (var ai=0; ai<asg.length; ai++) useAutoFlow(ai,asg[ai]);
            }
            editingIndex = -1;
            refreshList();
            if (lb.items.length) {
                var first = autoFlow.index >= 0 ? autoFlow.index : 0;
                lb.selection = lb.items[first]; editingIndex = first; loadIntoFields(first);
            }
        }
        function doSplit() {
            var k = selectedIndex(); if (k >= 0) fieldsToAssign(k);
            var targets = [];
            for (var n = 0; n < infos.length; n++) if (asg[n].split) targets.push(n);
            if (!targets.length) { alert('没有勾选要拆分的图层。\n\n在图层行点选后，勾选参数区的“手动拆层”，再点“执行拆层”。'); return; }
            if (!confirm('手动拆层将修改源文档的图层结构\n\n将对 ' + targets.length + ' 个图层按画面内容拆分成多个命名子图层：\n原图层会变成一个组，组内保留一个隐藏的原始备份。\n\n执行前会先把当前文档另存一份副本（文件名带“-拆分前副本”）。\n每层约需半分钟，请勿操作 Photoshop。\n\n继续？')) return;
            var copyFile = null;
            hint.text = '正在另存拆分前副本 …';
            try { dlg.update(); } catch (eU0) {}
            try {
                copyFile = savePreSplitCopy();
                if (!copyFile) { hint.text = '已取消拆分'; return; }
            } catch (eS) {
                if (!confirm('另存副本失败：' + (eS && eS.message ? eS.message : String(eS)) + '\n\n仍要继续拆分吗？（建议先手动另存一份）')) { hint.text = ''; return; }
            }
            var done = [], fails = [];
            for (var t = 0; t < targets.length; t++) {
                var idx = targets[t];
                hint.text = '内容拆分 ' + (t + 1) + '/' + targets.length + '：' + infos[idx].path + ' …（每层约半分钟）';
                try { dlg.update(); } catch (eU1) {}
                var r = null;
                try {
                    r = ZG.splitLayer(src, infos[idx].layer, aReuse, { mode: asg[idx].split_mode, k: 10, longSide: 256, minClassFrac: 0.003 });
                } catch (eX) {
                    r = { ok: false, err: (eX && eX.message ? eX.message : String(eX)) };
                }
                if (r && r.ok) {
                    var names = [];
                    for (var pi = 0; pi < r.parts.length; pi++) names.push(r.parts[pi].name + ' ' + Math.round(r.parts[pi].frac * 100) + '%');
                    done.push(infos[idx].path + ' → ' + r.group + '：' + names.join('、'));
                } else {
                    fails.push(infos[idx].path + '：' + (r && r.err ? r.err : '未知错误') + (r && r.errors && r.errors.length ? '；' + r.errors.join('；') : ''));
                }
            }
            hint.text = '';
            var msg = '内容拆分完成。\n\n成功 ' + done.length + ' 层：\n' + (done.length ? done.join('\n') : '（无）');
            if (fails.length) msg += '\n\n失败 ' + fails.length + ' 层：\n' + fails.join('\n');
            if (copyFile) msg += '\n\n拆分前副本：' + copyFile.fsName;
            alert(msg);
            try {
                rebuildAfterSplit();
            } catch (eR) {
                alert('拆分后刷新图层列表失败：' + (eR && eR.message ? eR.message : String(eR)) + '\n请关闭窗口后重新运行脚本。');
            }
        }
        bSplit.onClick = function () { doSplit(); };

        // ---- 生成逻辑 ----
        function parseNum(t) { var v = parseFloat(t); return isNaN(v) ? null : v; }
        function fillParameters(a, entry) {
            entry.color_threshold = a.pattern === 'flow' ? Number(a.color_threshold) : 0;
            var map = { alpha_threshold_pct: a.alpha_threshold_pct, line_mm: a.line_mm, gap_dense_mm: a.gap_dense_mm, gap_mid_mm: a.gap_mid_mm, gap_sparse_mm: a.gap_sparse_mm, direction_deg: a.direction_deg, amplitude_mm: a.amplitude_mm, wavelength_mm: a.wavelength_mm, segment_length_mm: a.segment_length_mm, inner_radius_mm: a.inner_radius_mm, center_x: a.center_x, center_y: a.center_y, path_tolerance_px: a.path_tolerance_px };
            for (var k in map) { var v = parseNum(map[k]); if (v !== null) entry[k] = v; }
            if (a.extra) {
                var parts = String(a.extra).split(',');
                for (var e2 = 0; e2 < parts.length; e2++) {
                    var kv = parts[e2].split('=');
                    if (kv.length === 2) { var key = kv[0].replace(/^\s+|\s+$/g, ''); var val = parseNum(kv[1]); if (key && val !== null) entry[key] = val; }
                }
            }
        }
        function doGenerate() {
            var outDir = Folder.selectDialog('选择输出目录');
            if (!outDir) return;
            var layers = [];
            for (var n = 0; n < infos.length; n++) {
                var a = asg[n];
                var entry = { source_path: infos[n].path, source_id: infos[n].id, enabled: a.enabled, pattern: a.pattern, light_strength: a.lightIndex * 50 };
                if (infos[n].analysis) entry.analysis = infos[n].analysis;
                if (a.pattern === 'flow' && samples[infos[n].id]) entry.colorSample = samples[infos[n].id];
                fillParameters(a, entry);
                layers.push(entry);
            }
            var config = {
                sourceDoc: src,
                widthPx: src.width.as('px'), heightPx: src.height.as('px'), ppi: src.resolution,
                outputDir: outDir.fsName,
                defaults: { min_line_mm: MIN_LINE_MM, fill_voids: fillCb.value ? 1 : 0 },
                fast: false,
                noOverlap: noOverlapCb.value,
                layers: layers
            };
            try {
                var res = ZG.generate(config);
                var msg = '折光纹母版已生成 (' + res.count + ' 组):\n' + res.psd;
                if (res.failed && res.failed.length) {
                    msg += '\n\n有 ' + res.failed.length + ' 层失败(已跳过, 其余正常输出):\n';
                    for (var f = 0; f < res.failed.length && f < 8; f++) msg += '· ' + res.failed[f] + '\n';
                    if (res.failed.length > 8) msg += '… 其余见 master_report 的 FAIL 行。\n';
                } else {
                    msg += '\n\n请按成品尺寸检查边缘与线距。各层的强度、取样阈值和补纹数量见输出目录的 master_report。';
                }
                alert(msg);
            } catch (e) {
                alert('生成出错:\n' + (e && e.message ? e.message : String(e)));
            }
        }

        refreshList();
        if (lb.items.length) {
            var first = autoFlow.index >= 0 ? autoFlow.index : 0;
            if (autoFlow.index<0) for (var fi=0;fi<asg.length;fi++) if (asg[fi].enabled) { first=fi; break; }
            refreshingList=true; lb.selection = lb.items[first]; refreshingList=false;
            editingIndex = first; loadIntoFields(first);
        }

        /* 关掉交互对话框: 分析/拆分/生成过程中的命令错误(如"合并可见图层不可用")不应弹窗卡住流程 */
        var oldDialogs = app.displayDialogs;
        try { app.displayDialogs = DialogModes.NO; } catch (eD0) {}
        try {
            dlg.show();
            if (!ok) return;
            closePreview();
            doGenerate();
        } finally {
            closePreview();
            if (aReuse.doc) { try { aReuse.doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eClose) {} aReuse.doc = null; }
            try { app.displayDialogs = oldDialogs; } catch (eD1) {}
        }
    }

    try {
        var coreFile = findCore();
        if (!coreFile) throw new Error('找不到 refraction_core.jsx。请确认它与 generate_refraction_gui.jsx 在同一个目录里, 并用 文件→脚本→浏览 打开本脚本。' + (scriptDir ? ('\n脚本目录: ' + scriptDir) : '\n(无法确定脚本目录: $.fileName 为空, 可能不是用 文件→脚本 运行的)'));
        $.evalFile(coreFile);
        main();
    } catch (e) {
        var msg = (e && e.message) ? e.message : String(e);
        var loc = '';
        if (e && e.fileName) loc += '\n文件: ' + e.fileName;
        if (e && e.line !== undefined) loc += '\n行: ' + e.line;
        var wroteLog = false;
        if (scriptDir) try {
            var lf = new File(scriptDir + '/zg_error_log.txt');
            lf.encoding = 'UTF8';
            if (lf.open('w')) { lf.write(msg + loc); lf.close(); wroteLog = true; }
        } catch (e2) {}
        alert('折光纹宏出错:\n' + msg + loc + (wroteLog ? '\n\n详情已写入脚本目录 zg_error_log.txt' : ''));
    }
}());
