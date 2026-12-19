# Muhiim site starter for Windows.
# Double-click start.bat, or right-click this file and choose "Run with PowerShell".

$port = 8099
$ErrorActionPreference = 'Stop'

function Find-SiteFolder {
  $candidates = @($PSScriptRoot)
  if ($env:USERPROFILE) {
    $candidates += @(
      (Join-Path $env:USERPROFILE 'Desktop'),
      (Join-Path $env:USERPROFILE 'OneDrive\Desktop'),
      (Join-Path $env:USERPROFILE 'Downloads'),
      (Join-Path $env:USERPROFILE 'Documents'),
      'C:\Muhiim'
    )
  }
  foreach ($dir in $candidates) {
    if ($dir -and (Test-Path (Join-Path $dir 'package.json')) -and (Test-Path (Join-Path $dir 'index.html'))) {
      return $dir
    }
  }
  $roots = $candidates | Where-Object { $_ -and (Test-Path $_) }
  $pkg = Get-ChildItem -Path $roots -Filter 'package.json' -Recurse -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch 'node_modules|AppData' -and (Test-Path (Join-Path $_.DirectoryName 'index.html')) } |
    Select-Object -First 1
  if ($pkg) { return $pkg.DirectoryName }
  return $null
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js is not installed. Install it from https://nodejs.org (LTS), then run this again.' -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

$dir = Find-SiteFolder
if (-not $dir) {
  Write-Host 'Site folder not found. Download the ZIP from GitHub and extract it to C:\Muhiim, then run this again.' -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

Set-Location $dir
Write-Host "Site folder: $dir" -ForegroundColor Cyan

if (-not (Test-Path 'node_modules')) {
  Write-Host 'Installing site parts (first start only)...'
  & npm.cmd install
}

$env:PORT = "$port"
Write-Host ''
Write-Host "Website:      http://localhost:$port"
Write-Host "Staff system: http://localhost:$port/staff.html"
Write-Host 'Keep this window open. Press Ctrl+C to stop the site.'
Write-Host ''
try {
  Start-Job { Start-Sleep -Seconds 3; Start-Process 'http://localhost:8099' } | Out-Null
} catch {
  Write-Host 'Open http://localhost:8099 in your browser after the site starts.'
}
& npm.cmd start
