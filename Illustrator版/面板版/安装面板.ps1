# 安装"折光纹工具箱"面板到 Adobe Illustrator（CEP 扩展，用户级安装，无需管理员）
# 用法: 右键本文件 → 使用 PowerShell 运行
$ErrorActionPreference = 'Stop'

$src = Join-Path $PSScriptRoot 'com.zg.refraction.panel'
if (-not (Test-Path -LiteralPath (Join-Path $src 'CSXS\manifest.xml'))) { throw "未找到扩展文件（com.zg.refraction.panel\CSXS\manifest.xml）。请保持文件夹结构完整。" }

# 1) 复制扩展到用户级 CEP 目录
$extRoot = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
if (-not (Test-Path -LiteralPath $extRoot)) { New-Item -ItemType Directory -Path $extRoot -Force | Out-Null }
$dest = Join-Path $extRoot 'com.zg.refraction.panel'
if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
Copy-Item -LiteralPath $src -Destination $dest -Recurse -Force
Write-Host "扩展已安装到: $dest"

# 2) 打开开发调试模式（未签名扩展必需）
$vers = @('CSXS.8','CSXS.9','CSXS.10','CSXS.11','CSXS.12','CSXS.13','CSXS.14','CSXS.15')
foreach ($v in $vers) {
    $key = "HKCU:\Software\Adobe\$v"
    if (-not (Test-Path $key)) { New-Item -Path $key | Out-Null }
    New-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -PropertyType String -Force | Out-Null
}
Write-Host '已开启 CEP 调试模式（PlayerDebugMode=1，CSXS.8~15）。'

Write-Host ''
Write-Host '安装完成。请完全退出并重新启动 Illustrator，然后：'
Write-Host '  窗口 → 扩展功能（旧版） → 折光纹工具箱'
Write-Host '  （英文界面: Window → Extensions (Legacy) → 折光纹工具箱）'
Write-Host ''
Write-Host '如果找不到菜单，可在 窗口 → 扩展功能（旧版） 里勾选它；仍看不到时运行一次 卸载面板.ps1 再重装，'
Write-Host '并确认 Illustrator 版本为 2020 或更新（本机实测 2026）。'
