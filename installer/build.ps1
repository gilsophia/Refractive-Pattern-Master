$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$src=Join-Path $root '成品'
$fw=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc=Join-Path $fw 'csc.exe'
$icon=Join-Path $src 'branding\ZG_logo.ico'
$logo=Join-Path $src 'branding\ZG_refraction_logo_1000.png'
$work=Join-Path $PSScriptRoot '.build'
$dist=Join-Path $root 'dist'
New-Item -ItemType Directory -Path $work,$dist -Force | Out-Null
$program=Join-Path $work 'Launcher.exe'
$setup=Join-Path $work 'Setup.exe'
$guide=Join-Path $work '使用说明.txt'
$hashFile=Join-Path $work 'hashes.txt'
$license=Join-Path $PSScriptRoot 'LICENSE.txt'
$more=Get-Content -LiteralPath (Join-Path $src '使用说明.txt') -Raw -Encoding UTF8
$start=$more.IndexOf('【2026.12')
$end=$more.IndexOf('【怎么用】')
if($start -lt 0 -or $end -le $start){throw 'Cannot locate current GUI instructions'}
$details=$more.Substring($start,$end-$start).Trim()
$intro=@"
折光纹工具箱   /   Photoshop 图层实时预览版   /   2026.12.15
© 2026 Gil_Sophia

【第一次使用】
1. 在 Photoshop 中打开要处理的 PSD，先保存源文件。
2. 双击桌面的「折光纹工具箱【Ps】」。首次读取画面需要一点时间，请等待工具箱弹出。
3. 选中图层，调节参数。点「摆动一次」看反光，点「看黑白排线」看纹路。
4. 点「生成」并选一个输出文件夹。新的 ZG_master 母版与检查报告会保存在那里。
   只想生成折光纹时无需拆层。「执行拆层」会改变源图层结构，并先另存副本。

【许可对象】麦德龙纸片超市批发，仅限内部批发业务。
【排除对象】有球U95，以及与作者非友人关系的苏丹的游戏·图奈属性人士。
完整许可见同目录的 LICENSE.txt。禁止二改、二传。

【如果双击没有打开】
请确认 Photoshop 已打开目标文件，并关闭其他弹窗。也可右键桌面快捷方式，点「打开文件所在的位置」，将 scripts 文件夹里的「折光纹工具箱.jsx」拖入 Photoshop。请把 ZGPreview.exe 和脚本保存在一起。
适用 Windows 10/11 x64，需已安装 Photoshop。实时预览在本机计算，使用系统的 .NET Framework 和 Chakra。若预览不可用，请确认预览程序完整。
卸载时，先关闭工具箱，右键桌面快捷方式打开文件所在的位置。删除该版本的安装文件夹及对应的桌面快捷方式即可。请将自己的作品保存在安装目录之外。

$details
"@
[IO.File]::WriteAllText($guide,$intro,[Text.UTF8Encoding]::new($true))
$flags=@('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',"/win32icon:$icon",
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:Microsoft.CSharp.dll')
& $csc @flags "/out:$program" (Join-Path $PSScriptRoot 'Launcher.cs')
if($LASTEXITCODE -ne 0){throw 'Launcher compilation failed'}
$files=@($program,(Join-Path $src 'scripts\折光纹工具箱.jsx'),(Join-Path $src 'scripts\ZGPreview.exe'),$icon,$guide,$license)
$hashes=@()
for($i=0;$i -lt $files.Length;$i++){
    $hashes+=(Get-FileHash -LiteralPath $files[$i] -Algorithm SHA256).Hash
    $flags+="/resource:$($files[$i]),File$i"
}
[IO.File]::WriteAllLines($hashFile,[string[]]$hashes,[Text.Encoding]::ASCII)
& $csc @flags "/resource:$hashFile,Hashes" "/resource:$logo,Logo" "/out:$setup" (Join-Path $PSScriptRoot 'Installer.cs')
if($LASTEXITCODE -ne 0){throw 'Installer compilation failed'}
$out=Join-Path $dist '折光纹工具箱【Ps】_仅限麦德龙群内成员使用.exe'
Copy-Item -LiteralPath $setup -Destination $out -Force
Get-FileHash -LiteralPath $out | Format-List Path,Hash
