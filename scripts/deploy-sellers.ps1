# 판매처 전용 브라우저를 빌드해 C:\Users\<사용자>\SambaSellers 에 넣는다. 켜져 있는 앱은 끄지 않는다(다음에 켤 때 새 판).
# 로그인은 SambaSellers\data 에 있고 이 스크립트는 건드리지 않는다.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$root = Join-Path $env:USERPROFILE 'SambaSellers'
$bin = Join-Path $root 'bin'
Push-Location $repo
try {
  npx electron-vite build --config electron.vite.sellers.config.ts
  if ($LASTEXITCODE -ne 0) { throw 'build failed' }
} finally { Pop-Location }
if (-not (Test-Path (Join-Path $bin 'SambaSellers.exe'))) {
  New-Item -ItemType Directory -Force $bin | Out-Null
  Copy-Item (Join-Path $repo 'node_modules\electron\dist\*') $bin -Recurse -Force
  Rename-Item (Join-Path $bin 'electron.exe') 'SambaSellers.exe'
}
$app = Join-Path $bin 'resources\app'
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item (Join-Path $repo 'out-sellers\*') $app -Recurse -Force
Copy-Item (Join-Path $repo 'resources\icon.ico') $app -Force
'{"name":"samba-sellers","productName":"SambaSellers","version":"1.0.0","main":"main/index.js"}' | Set-Content -Encoding ascii (Join-Path $app 'package.json')
Write-Host "OK $bin\SambaSellers.exe"
