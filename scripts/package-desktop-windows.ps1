#!/usr/bin/env pwsh
# 构建并打包 MailLite Windows 桌面端（同时产出 NSIS 安装包 + 绿色便携版 .zip）
param(
  [ValidateSet("full", "lite")]
  [string]$Edition = "full",
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Version)) {
  $MainGo = Get-Content -Raw -Path (Join-Path $RootDir "cmd\mailbox-hub\main.go")
  if ($MainGo -match '(?m)^var\s+version\s*=\s*"(v[^"]+)"') {
    $Version = $Matches[1]
  } else {
    throw "Failed to extract version from cmd/mailbox-hub/main.go"
  }
}
$VerNum = $Version.TrimStart("v")
$AppName = if ($Edition -eq "lite") { "MailLite OnlyIn" } else { "MailLite" }
$ExecName = if ($Edition -eq "lite") { "MailLite-OnlyIn.exe" } else { "MailLite.exe" }
$Prefix = if ($Edition -eq "lite") { "MailLite-OnlyIn" } else { "MailLite-Full" }
$OutDir = Join-Path $RootDir "desktop\dist"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Push-Location (Join-Path $RootDir "web")
$OrigViteEdition = $env:VITE_EDITION
try {
  if ($Edition -eq "lite") {
    $env:VITE_EDITION = "lite"
  } else {
    Remove-Item Env:VITE_EDITION -ErrorAction SilentlyContinue
  }
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "npm frontend build failed with exit code $LASTEXITCODE" }
} finally {
  if ($null -ne $OrigViteEdition) {
    $env:VITE_EDITION = $OrigViteEdition
  } else {
    Remove-Item Env:VITE_EDITION -ErrorAction SilentlyContinue
  }
  Pop-Location
}

$ExeOut = Join-Path $OutDir $ExecName
$OrigGOOS = $env:GOOS
$OrigGOARCH = $env:GOARCH
$OrigCGO = $env:CGO_ENABLED

Push-Location (Join-Path $RootDir "desktop")
try {
  # 若已安装 wails3 则生成带高清满画布 .ico 与 PerMonitorV2 DPI 清单的 Windows .syso 资源
  if (Get-Command wails3 -ErrorAction SilentlyContinue) {
    wails3 generate syso -arch amd64 -icon "build/icons/appicon.ico" -manifest "build/windows/wails.exe.manifest" -out "maillite_windows_amd64.syso" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "wails3 generate syso failed with exit code $LASTEXITCODE" }
  }

  $env:CGO_ENABLED = "1"
  $env:GOOS = "windows"
  $env:GOARCH = "amd64"
  $BuildArgs = @("build", "-trimpath", "-ldflags=-s -w -H=windowsgui -X main.version=$Version", "-o", $ExeOut, ".")
  if ($Edition -eq "lite") {
    $BuildArgs = @("build", "-tags", "lite", "-trimpath", "-ldflags=-s -w -H=windowsgui -X main.version=$Version", "-o", $ExeOut, ".")
  }
  & go @BuildArgs
  if ($LASTEXITCODE -ne 0) { throw "go build failed" }
} finally {
  $env:GOOS = $OrigGOOS
  $env:GOARCH = $OrigGOARCH
  $env:CGO_ENABLED = $OrigCGO
  if (Test-Path "maillite_windows_amd64.syso") { Remove-Item -Force "maillite_windows_amd64.syso" }
  Pop-Location
}

if ($Edition -eq "lite") {
  Write-Host "==> Auditing Lite Windows desktop binary for zero outbound modules ..."
  $RawBytes = [System.IO.File]::ReadAllBytes($ExeOut)
  $BinaryText = [System.Text.Encoding]::GetEncoding("ISO-8859-1").GetString($RawBytes)
  $ForbiddenPattern = '(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)'
  if ($BinaryText -match $ForbiddenPattern) {
    throw "ERROR: Lite Windows desktop binary contains unexpected outbound symbol: $($Matches[0])"
  }
  Write-Host "    [OK] CLEAN: zero non-IMAP outbound symbols in Lite Windows binary"
}

# 1. 打包绿色便携版（内置空 maillite.portable 标记文件，解压即零写 C 盘直接运行）
$PortableDir = Join-Path $OutDir "portable-$Edition"
if (Test-Path $PortableDir) { Remove-Item -Recurse -Force $PortableDir }
New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null
Copy-Item $ExeOut (Join-Path $PortableDir $ExecName)
Set-Content -Path (Join-Path $PortableDir "maillite.portable") -Value "Portable mode enabled: all data stored in ./data/" -Encoding UTF8
$PortableZip = Join-Path $OutDir "$Prefix-$Version-windows-x64-portable.zip"
if (Test-Path $PortableZip) { Remove-Item -Force $PortableZip }
Compress-Archive -Path "$PortableDir\*" -DestinationPath $PortableZip -CompressionLevel Optimal
Remove-Item -Recurse -Force $PortableDir
Write-Host "==> Built Windows Portable ZIP: $PortableZip"

# 2. 打包 NSIS 安装程序（支持用户自定义安装路径，避免强制装 C 盘）
$MakensisBin = $null
$MakensisCmd = Get-Command makensis -ErrorAction SilentlyContinue
if ($MakensisCmd) {
  $MakensisBin = $MakensisCmd.Source
} else {
  foreach ($Candidate in @(
    "C:\Program Files (x86)\NSIS\makensis.exe",
    "C:\Program Files\NSIS\makensis.exe"
  )) {
    if (Test-Path $Candidate) {
      $MakensisBin = $Candidate
      break
    }
  }
}
if ($MakensisBin) {
  $SetupOut = Join-Path $OutDir "$Prefix-$Version-windows-x64-setup.exe"
  $NsiScript = Join-Path $RootDir "desktop\build\windows\maillite.nsi"
  $IconFile = Join-Path $RootDir "desktop\build\icons\appicon.ico"
  & $MakensisBin `
    "/DAPP_NAME=$AppName" `
    "/DEXEC_NAME=$ExecName" `
    "/DAPP_VERSION=$VerNum" `
    "/DOUT_FILE=$SetupOut" `
    "/DSOURCE_EXE=$ExeOut" `
    "/DICON_FILE=$IconFile" `
    $NsiScript
  if ($LASTEXITCODE -ne 0) { throw "makensis failed" }
  Write-Host "==> Built Windows NSIS Setup: $SetupOut"
} else {
  Write-Warning "makensis not found on PATH or standard NSIS directories; skipped *-setup.exe installer build"
}
