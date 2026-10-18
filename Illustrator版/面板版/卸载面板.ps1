# 卸载"折光纹工具箱"面板
$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.zg.refraction.panel'
if (Test-Path -LiteralPath $dest) {
    Remove-Item -LiteralPath $dest -Recurse -Force
    Write-Host "已删除: $dest"
} else {
    Write-Host '未找到已安装的面板（可能尚未安装）。'
}
Write-Host '提示: 调试模式注册表键（PlayerDebugMode）保留未动；如需关闭请手动删除 HKCU\Software\Adobe\CSXS.* 下的 PlayerDebugMode。'
Write-Host '请重启 Illustrator 使卸载生效。'
