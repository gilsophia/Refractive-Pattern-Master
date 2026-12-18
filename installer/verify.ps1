$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$stage=Join-Path $PSScriptRoot ('.build\qa-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$desktop=Join-Path $stage '模拟桌面'
New-Item -ItemType Directory -Path $desktop -Force | Out-Null
$installer=Join-Path $root 'dist\折光纹工具箱【Ps】_仅限麦德龙群内成员使用.exe'
$asm=[Reflection.Assembly]::LoadFile($installer)
$package=$asm.GetType('Package',$true)
$flags=[Reflection.BindingFlags]'NonPublic,Static'
$getTarget=$package.GetMethod('Target',$flags)
$install=$package.GetMethod('Install',$flags)
$target=$getTarget.Invoke($null,[string[]]@($stage))
$shell=New-Object -ComObject WScript.Shell
$protect=Join-Path $desktop '折光纹工具箱【Ps】.lnk'
$link=$shell.CreateShortcut($protect)
$link.TargetPath=Join-Path $stage '其他版本.exe'
$link.Save()
$oldHash=(Get-FileHash -LiteralPath $protect).Hash
$name=$install.Invoke($null,[string[]]@($target,$desktop))
if($name -ne '折光纹工具箱【Ps】 (2)' -or (Get-FileHash -LiteralPath $protect).Hash -ne $oldHash){throw 'Shortcut conflict'}
if($getTarget.Invoke($null,[string[]]@($stage)) -ne $target -or $install.Invoke($null,[string[]]@($target,$desktop)) -ne $name){throw 'Reinstall failed'}
$shortcut=$shell.CreateShortcut((Join-Path $desktop ($name+'.lnk')))
if($shortcut.TargetPath -ne (Join-Path $target '启动折光纹工具箱.exe') -or $shortcut.IconLocation.Split(',')[0] -ne (Join-Path $target 'branding\ZG_logo.ico')){throw 'Wrong shortcut'}
$source=Join-Path $root '成品'
foreach($part in 'scripts\折光纹工具箱.jsx','scripts\ZGPreview.exe','branding\ZG_logo.ico'){
    if((Get-FileHash -LiteralPath (Join-Path $source $part)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $target $part)).Hash){throw "Mismatch $part"}
}
foreach($doc in 'LICENSE.txt','使用说明.txt'){
    $s=Get-Content -LiteralPath (Join-Path $target $doc) -Raw -Encoding UTF8
    foreach($word in '麦德龙纸片超市批发','有球U95','与作者非友人关系的苏丹的游戏·图奈属性人士'){
        if(!$s.Contains($word)){throw "Missing $word"}
    }
    if($s.Contains('GrungeBW') -or $s.Contains('CEP') -or $s.Contains('15094')){throw 'Incorrect document'}
}
$normal=Join-Path $stage '空桌面'
New-Item -ItemType Directory -Path $normal | Out-Null
if($install.Invoke($null,[string[]]@($target,$normal)) -ne '折光纹工具箱【Ps】'){throw 'Wrong new link'}
$other=Join-Path $stage '旧版'
$collision=$getTarget.Invoke($null,[string[]]@($other))
New-Item -ItemType Directory -Path $collision -Force | Out-Null
Set-Content -LiteralPath (Join-Path $collision 'LICENSE.txt') -Value 'Keep'
if($getTarget.Invoke($null,[string[]]@($other)) -eq $collision){throw 'Version collision'}
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$form=$asm.GetType('Setup').GetConstructors([Reflection.BindingFlags]'NonPublic,Instance')[0].Invoke([string[]]@($target))
try {
    $form.Opacity=0
    $form.ShowInTaskbar=$false
    $form.Show()
    $form.Refresh()
    [Windows.Forms.Application]::DoEvents()
    $bmp=New-Object Drawing.Bitmap($form.Width,$form.Height)
    $form.DrawToBitmap($bmp,[Drawing.Rectangle]::new(0,0,$form.Width,$form.Height))
    $bmp.Save((Join-Path $PSScriptRoot '.build\window.png'),[Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
} finally { $form.Dispose() }
Set-Content -LiteralPath (Join-Path $PSScriptRoot '.build\qa.txt') -Value $target -Encoding UTF8
Write-Output "PASS isolated install, rerun, new link, collision protection, license and payload. $target"
