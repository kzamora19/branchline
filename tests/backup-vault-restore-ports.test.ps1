$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\scripts\backup-vault-restore-local.ps1'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Restore launcher does not parse.' }
$functionAst = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-RestorePortsAvailable' }, $true)
if (-not $functionAst) { throw 'Port preflight is missing.' }
. ([scriptblock]::Create($functionAst.Extent.Text))
$testRoot = Join-Path $env:TEMP ('branchline-port-test-' + [guid]::NewGuid().ToString('N'))
$configDir = Join-Path $testRoot 'supabase'
$config = Join-Path $configDir 'config.toml'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
try {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    Set-Content -LiteralPath $config -Value "[api]`nport = $port`n"
    $blocked = $false
    try { Assert-RestorePortsAvailable $testRoot } catch { $blocked = $_.Exception.Message -match 'LOCAL_RESTORE_PORT_CONFLICT' }
    if (-not $blocked) { throw 'An occupied recovery port was not rejected.' }
    $listener.Stop()
    Assert-RestorePortsAvailable $testRoot
    Set-Content -LiteralPath $config -Value '[api]'
    $blocked = $false
    try { Assert-RestorePortsAvailable $testRoot } catch { $blocked = $_.Exception.Message -match 'No local Supabase ports found' }
    if (-not $blocked) { throw 'A configuration without ports was not rejected.' }
    Write-Output 'RESTORE_PORT_PREFLIGHT_PASS'
} finally {
    $listener.Stop()
    Remove-Item -LiteralPath $config -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $configDir -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $testRoot -Force -ErrorAction SilentlyContinue
}
