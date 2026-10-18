# 安装折光纹工具箱(Illustrator 版)到 Illustrator 的"文件 → 脚本"菜单
# 用法: 右键本文件 → 使用 PowerShell 运行（会请求管理员权限）
$ErrorActionPreference = 'Stop'

$sourceDir = $PSScriptRoot
$scriptsDir = Join-Path $sourceDir 'scripts'
$previewDir = Join-Path $sourceDir 'texture-preview'
if (-not (Test-Path -LiteralPath (Join-Path $scriptsDir '折光纹工具箱.jsx'))) { throw "未找到 scripts\折光纹工具箱.jsx，请保持文件夹结构完整。" }
if (-not (Test-Path -LiteralPath $previewDir)) { throw "未找到 texture-preview 文件夹。" }

# 需要管理员权限写入 Program Files
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '需要管理员权限，正在提升…'
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$PSCommandPath`"")
    exit
}

# 查找所有 Illustrator 安装
$targets = @()
Get-ChildItem -LiteralPath 'C:\Program Files\Adobe' -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'Adobe Illustrator*' } | ForEach-Object {
        $presets = Join-Path $_.FullName 'Presets'
        if (Test-Path -LiteralPath $presets) {
            Get-ChildItem -LiteralPath $presets -Directory | ForEach-Object {
                $cand1 = Join-Path $_.FullName '脚本'
                $cand2 = Join-Path $_.FullName 'Scripts'
                if (Test-Path -LiteralPath $cand1) { $targets += [pscustomobject]@{ App = $script:null; Preset = $_.FullName; Scripts = $cand1 } }
                elseif (Test-Path -LiteralPath $cand2) { $targets += [pscustomobject]@{ App = $null; Preset = $_.FullName; Scripts = $cand2 } }
            }
        }
    }
if (-not $targets -or $targets.Count -eq 0) { throw '未找到 Adobe Illustrator 的 Presets 脚本目录。可改为免安装使用：把 scripts\折光纹工具箱.jsx 拖进 Illustrator 窗口即可。' }

foreach ($t in $targets) {
    Copy-Item -Path (Join-Path $scriptsDir '*.jsx') -Destination $t.Scripts -Force
    $previewTarget = Join-Path $t.Preset 'texture-preview'
    if (-not (Test-Path -LiteralPath $previewTarget)) { New-Item -ItemType Directory -Path $previewTarget | Out-Null }
    Copy-Item -Path (Join-Path $previewDir '*') -Destination $previewTarget -Force
    Write-Host ("已安装到: " + $t.Scripts)
}

Write-Host ''
Write-Host '安装完成。打开 Illustrator 后:'
Write-Host '  文件 → 脚本 → 折光纹工具箱      （生成母版）'
Write-Host '  文件 → 脚本 → export_groups_ai  （打开母版后逐组导出）'
Write-Host '  文件 → 脚本 → selftest_core_ai  （环境自检）'
Write-Host ''
Write-Host '免安装替代：直接把 scripts\折光纹工具箱.jsx 拖进 Illustrator 窗口。
' 
