#requires -Version 5.1
<#
.SYNOPSIS
    打包本扩展，生成可直接「加载已解压的扩展程序」或上传应用商店的 zip。

.DESCRIPTION
    默认只打包运行所需文件；加 -Full 额外包含 README/LICENSE/PRIVACY/docs 等源码文档。
    使用 .NET ZipArchive 以保证条目名为正斜杠（符合 zip 规范与商店要求）。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/package.ps1
    powershell -ExecutionPolicy Bypass -File scripts/package.ps1 -Full
#>
param(
    [switch]$Full
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

Add-Type -AssemblyName System.IO.Compression

$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
$slug = 'yinchao-mp3-downloader'
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null

# (源文件, zip 内条目名)
$items = New-Object System.Collections.ArrayList
foreach ($f in @('manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.css', 'popup.js')) {
    [void]$items.Add(@($f, $f))
}
foreach ($ico in Get-ChildItem (Join-Path $root 'icons') -File) {
    [void]$items.Add(@("icons/$($ico.Name)", "icons/$($ico.Name)"))
}
if ($Full) {
    foreach ($f in @('README.md', 'LICENSE', 'PRIVACY.md', 'CHANGELOG.md', 'store-listing.md')) {
        if (Test-Path (Join-Path $root $f)) { [void]$items.Add(@($f, $f)) }
    }
    foreach ($d in Get-ChildItem (Join-Path $root 'docs') -File) {
        [void]$items.Add(@("docs/$($d.Name)", "docs/$($d.Name)"))
    }
}

$zipPath = Join-Path $dist ("{0}-v{1}{2}.zip" -f $slug, $version, $(if ($Full) { '-full' } else { '' }))
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

$fs = [System.IO.File]::Create($zipPath)
try {
    $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($it in $items) {
            $src = Join-Path $root ($it[0] -replace '/', '\')
            if (-not (Test-Path $src)) { throw "缺少文件: $($it[0])" }
            $entry = $zip.CreateEntry($it[1], [System.IO.Compression.CompressionLevel]::Optimal)
            $bytes = [System.IO.File]::ReadAllBytes($src)
            $s = $entry.Open()
            $s.Write($bytes, 0, $bytes.Length)
            $s.Close()
        }
    } finally {
        $zip.Dispose()
    }
} finally {
    $fs.Close()
}

$sha = (Get-FileHash $zipPath -Algorithm SHA256).Hash
Write-Host ''
Write-Host '  Packaging done.' -ForegroundColor Green
Write-Host "  File:   $zipPath"
Write-Host "  Size:   $((Get-Item $zipPath).Length) bytes"
Write-Host "  Version:$version"
Write-Host "  SHA256: $sha"
Write-Host ''
Write-Host '  Load: chrome://extensions -> Developer mode -> Load unpacked -> select repo root' -ForegroundColor DarkGray
