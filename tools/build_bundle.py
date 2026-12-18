# -*- coding: utf-8 -*-
"""打包折光纹工具箱: 把 refraction_core.jsx + generate_refraction_gui.jsx 合并为
一个"加密单文件" .jsx(拖入 Photoshop 即运行), 输出到 成品/。

- 源文件不改动; 所有拼接/替换只发生在内存里。
- 加密: 逐 UTF-16 码元 XOR 32 字符密钥, 再转义进 JS 字符串常量; 运行时解密 eval。
- 支持无头测试: 设全局 ZG_BUNDLE_DRYRUN 时只布局不弹窗(仅打包版有这一段)。

用法: python tools/build_bundle.py [输出文件夹]   (默认 成品/)
"""
import io, os, shutil, struct, sys
from build_live import build as build_preview

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.join(ROOT, 'scripts', 'refraction_core.jsx')
GUI = os.path.join(ROOT, 'scripts', 'generate_refraction_gui.jsx')
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, '成品')
OUT_SCRIPTS = os.path.join(OUT, 'scripts')
OUT_SCRIPT = os.path.join(OUT_SCRIPTS, '折光纹工具箱.jsx')

KEY = 'ZG.Refraction.Pattern.Master.2026'

HEADER = u"""#target photoshop
/* 折光纹工具箱 · Refraction Pattern Master (打包版)
 * 用法: 在 Photoshop 中打开要处理的 PSD, 把本文件拖进 Photoshop 窗口即可弹出界面;
 *       也可以走 文件 -> 脚本 -> 浏览 选中本文件。
 * 版权: © 2026 gilsophia, 保留所有权利。禁止修改与二次分发, 详见同目录 LICENSE.txt。
 * 本文件为加密打包产物; 请勿手工编辑(会被打包脚本覆盖)。
 */
"""


def read(p):
    s = io.open(p, encoding='utf-8-sig').read()
    return s.replace('\r\n', '\n')


def build_payload():
    core = read(CORE)
    gui = read(GUI)

    lines = gui.split('\n')
    if lines and lines[0].startswith('#target'):
        lines = lines[1:]
    # 去掉"找核心并 evalFile"的引导块(核心已内置), 保留 findCore() 只为定位脚本目录
    i0 = next(i for i, l in enumerate(lines) if 'var coreFile = findCore();' in l)
    i1 = next(i for i, l in enumerate(lines) if l.strip() == 'main();')
    lines = lines[:i0] + [
        '        findCore();   // 打包版: 只用于定位脚本目录(预览图/错误日志路径); 核心已内置'
    ] + lines[i1:]
    # 无头测试开关(仅打包版)
    ishow = next(i for i, l in enumerate(lines) if l.strip() == 'dlg.show();')
    ind = lines[ishow][:len(lines[ishow]) - len(lines[ishow].lstrip())]
    lines = lines[:ishow] + [
        ind + 'if (typeof ZG_BUNDLE_DRYRUN !== "undefined" && ZG_BUNDLE_DRYRUN) {',
        ind + '    try { dlg.layout.layout(true); } catch (eDry) {}',
        ind + '} else {',
        ind + '    dlg.show();',
        ind + '}',
    ] + lines[ishow + 1:]
    gui = '\n'.join(lines)

    payload = core + '\n' + gui
    return payload


def js_escape_unit(u):
    """把一个 UTF-16 码元转成可安全放进双引号 JS 字符串的写法。
    注意: ExtendScript(旧 Mozilla 内核) 的源码解析器会吞掉/特殊处理若干不可见字符
    (U+2060 WORD JOINER、U+0085 NEL、各种零宽与格式字符), 所以除可打印 ASCII 外
    一律用 \\uXXXX 转义, 保证解码逐码元一致。"""
    if u == 0x22:
        return '\\"'
    if u == 0x5C:
        return '\\\\'
    if 0x20 <= u <= 0x7E:
        return chr(u)
    return '\\u%04x' % u


def encode_chunks(payload, chunk_units=8192):
    raw = payload.encode('utf-16-le')
    units = list(struct.unpack('<%dH' % (len(raw) // 2), raw))
    chunks = []
    pos = 0
    for c0 in range(0, len(units), chunk_units):
        piece = []
        for u in units[c0:c0 + chunk_units]:
            e = u ^ ord(KEY[pos % len(KEY)])
            pos += 1
            piece.append(js_escape_unit(e))
        chunks.append(''.join(piece))
    return chunks


def build_loader(chunks):
    body = []
    for c in chunks:
        body.append('        "%s",' % c)
    return (HEADER +
            '(function () {\n'
            '    var K = "%s", KL = K.length;\n'
            '    var P = [\n%s\n    ];\n'
            '    var parts = [], pos = 0;\n'
            '    for (var i = 0; i < P.length; i++) {\n'
            '        var s = P[i], n = s.length, buf = new Array(n);\n'
            '        for (var j = 0; j < n; j++) {\n'
            '            buf[j] = String.fromCharCode(s.charCodeAt(j) ^ K.charCodeAt(pos %% KL));\n'
            '            pos++;\n'
            '        }\n'
            '        parts.push(buf.join(""));\n'
            '    }\n'
            '    eval(parts.join(""));\n'
            '}());\n' % (KEY, '\n'.join(body)))


def main():
    payload = build_payload()
    chunks = encode_chunks(payload)
    loader = build_loader(chunks)

    if not os.path.isdir(OUT_SCRIPTS):
        os.makedirs(OUT_SCRIPTS)
    io.open(OUT_SCRIPT, 'w', encoding='utf-8-sig').write(loader)

    # 预览器嵌入同一份核心。无需分发旧版固定样片。
    build_preview(OUT_SCRIPTS)
    src_brand = os.path.join(ROOT, 'branding')
    dst_brand = os.path.join(OUT, 'branding')
    if os.path.isdir(src_brand):
        if not os.path.isdir(dst_brand):
            os.makedirs(dst_brand)
        for n in os.listdir(src_brand):
            shutil.copy2(os.path.join(src_brand, n), os.path.join(dst_brand, n))
    lic = os.path.join(ROOT, 'LICENSE.txt')
    if os.path.isfile(lic):
        shutil.copy2(lic, os.path.join(OUT, 'LICENSE.txt'))

    # logo PNG -> ICO (多尺寸)
    try:
        from PIL import Image
        png = os.path.join(dst_brand, 'ZG_refraction_logo_1000.png')
        if os.path.isfile(png):
            im = Image.open(png).convert('RGBA')
            sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
            im.save(os.path.join(dst_brand, 'ZG_logo.ico'), sizes=sizes)
    except Exception as e:
        print('ICO 生成失败(可忽略):', e)

    readme = u"""折光纹工具箱（打包版）使用说明
================================

【2026.12 图层实时预览版】
- 打开工具箱时自动检查可见画面层。只有一个有效画面层时自动选中它并读取颜色，默认使用「顺势流线」。线稿层、隐藏层、组容器、文字、调整层和标记不折光的层不计入。多个画面层沿用逐层分配。
- 自动识别优先看线稿名称，也检查未命名的细灰黑线。误判时可以手动勾选图层和更换纹样。建议将线稿或线稿组明确命名为「线稿」。
- 「顺势流线色差阈值」默认 18，可填 1～255 的整数。数值低时对相近色更敏感，提高可忽略轻微杂色。填 0 使用常规流线。色差不足时自动回退。透明阈值独立控制蒙版覆盖。
- 调节阈值时会显示色差识别提示。点「生成」后选择输出目录，排线方向会随色块边缘和渐变调整。无需拆层，不改源 PSD。拖动色差滑杆或直接输入阈值，右侧随输入刷新。旧版随形流场已合并到顺势流线。

【当前图层 · 实时预览】
- 进入图层后在临时文档读取该层颜色和透明度。第一次取样需要几秒。调整参数时复用缩略图，点「生成」才输出 PSD。
- 色差滑杆对顺势流线有效。填 0 关闭色差引导。没有明显色差时回退到常规流线。相邻阈值可能产生相同效果。
- 在「折光强度」选原版、柔和或强折光。默认强折光。点「强度应用到启用层」，只改变已启用图层的强度，保留各层的纹样和方向。
- 原版沿用上一版的排线。折面平行纹本身已有多向切面，原版与强折光相同，柔和档减小切面的疏密差。
- 右侧默认开启「金箔模拟」。拖动滑杆可在 −48° 到 +48° 之间转动当前图层，点击角度数字回正。点「摆动一次」自动往返约 3 秒，结束后回到起始角度。
- 点「看黑白排线」可检查线条，再点「看金箔模拟」切回动态预览。反光视图叠加当前图层颜色。黑白视图显示排线。极密的细纹会等比例放宽并标注，轮廓细节和多层避让以最终 PSD 为准。预览角度不影响 PSD，实际反光请以打样为准。
- Windows 版请保留脚本旁的 ZGPreview.exe。它在本机计算缩略图，关闭对话框后退出，闲置后按需重启。
- 原有方向、线宽和间隙仍可调节。增强档会按纹样调整线距、格子大小或构图，三角网格与菱形网格会放大单元，减少交叉积黑。
- 最终线宽、净隙与材料折光请按成品尺寸检查和打样。切换回原版不会关闭蒙版覆盖修复。

【折面与蒙版】
- 点「启用层改用折面纹」，可让已勾选图层的排线方向依次错开 37°。只改一层时选择「折面平行纹」。
- 「波长mm」控制切面大小，默认 12。需要统一方向的细纹时选择「单向平行纹」。
- 「透明阈值%」默认 25，半透明柔光没出纹时可调低。阴影也被覆盖时可调高，50 对应旧取样方式。
- 中心坐标留空，自动对准扣除重叠后区域的包围盒中心。扇形纹默认整圈，原版可填中心 0.5、0.5 和高级参数 fan_arc_deg=120。
- 「自动补大块空白」默认开启，适用于色差引导的顺势流线、等距轮廓纹、地形等高纹、花瓣玫瑰纹。需要保留这些空白时取消勾选，或仅给当前层填高级参数 fill_voids=0。
- 蒙版仍为矢量，孔洞和有意留白会保留。最终折光强弱要结合材料和实际压纹打样确认。

【怎么用】
1. 在 Photoshop 里打开你要生成折光纹的 PSD（让它是当前活动文档）。
2. 把 scripts\\折光纹工具箱.jsx拖进 Photoshop 窗口松手，
   界面会直接弹出（等同以前的 文件→脚本→浏览 选中脚本）。
   备选：文件 → 脚本 → 浏览 → 选中 scripts\\折光纹工具箱.jsx。
3. 在界面里逐层确认：勾选要生成的层、选纹样、按需调参数；点"生成"后选择输出目录。
4. 仅需修改源图层结构时，勾选「手动拆层」并点「执行拆层」，
   会先自动另存一份 -拆分前副本.psd，再按画面内容把该层拆成多个子图层。

【注意事项】
- 需要 Photoshop 2020 或更新版本；源文档请先保存（生成过程不改动源文档，拆分前会自动备份）。
- 此版实时预览适用于 Windows 10/11 x64，使用系统自带的 .NET Framework 和 Chakra。
- 出错时会在 scripts 目录下写 zg_error_log.txt，可凭此反馈。
- 版权与授权见 LICENSE.txt：仅授权使用本工具及其生成成品，
  禁止修改（二改）与二次分发（二传）。
"""
    io.open(os.path.join(OUT, '使用说明.txt'), 'w', encoding='utf-8-sig').write(readme)

    print('payload chars:', len(payload))
    print('chunks:', len(chunks))
    print('bundle bytes:', os.path.getsize(OUT_SCRIPT))
    print('out:', OUT)


if __name__ == '__main__':
    main()
