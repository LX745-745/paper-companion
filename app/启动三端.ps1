param([switch]$Board)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$paperPython = if (Test-Path -LiteralPath 'D:\Aconda\python.exe') { 'D:\Aconda\python.exe' } else { (Get-Command python).Source }
Push-Location -LiteralPath $projectRoot
try {
    & $paperPython (Join-Path $projectRoot 'start_local.py') --mobile
    if ($LASTEXITCODE -ne 0) { throw '电脑服务启动失败，请查看上方说明。' }
    if ($Board) {
        Write-Host '即将接续板卡。在终端输入 pi 用户密码；此窗口需保持运行以维持设备通道。'
        & $paperPython (Join-Path $projectRoot 'run_board.py') --attach
        if ($LASTEXITCODE -ne 0) { throw '板卡接续失败。电脑服务仍可继续使用。' }
    }
} finally { Pop-Location }
