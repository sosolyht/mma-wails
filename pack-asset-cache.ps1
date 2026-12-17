# 로컬 정적 캐시를 묶어 서버에 올린다. 새 PC/빈 캐시는 워밍 시작 때 이 시드를 받는다.
#   .\pack-asset-cache.ps1
#Requires -Version 7
$ErrorActionPreference = 'Stop'

$Server = 'sosolyht@ssh.delivision.co.kr'
$Remote = 'mma-server/releases'
$Public = 'https://delivision.co.kr/mma/releases'
$Src = Join-Path $env:APPDATA 'mma\asset-cache'
if (-not (Test-Path $Src)) { throw "캐시 폴더 없음: $Src (봇을 한두 번 돌린 뒤 다시)" }

$bins = @(Get-ChildItem -Path $Src -Filter '*.bin' -ErrorAction SilentlyContinue)
if ($bins.Count -lt 5) { throw "캐시 파일이 너무 적음 ($($bins.Count)). 워밍을 더 돌린 뒤 올리세요." }

$tmp = Join-Path $env:TEMP "mma-asset-cache-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
New-Item -ItemType Directory -Force $tmp | Out-Null
$tgz = Join-Path $tmp 'asset-cache.tgz'
Push-Location $Src
try {
    # bin+json 만 (part 제외)
    tar -czf $tgz --exclude='*.part' .
    if ($LASTEXITCODE -ne 0) { throw 'tar 실패' }
} finally {
    Pop-Location
}

$size = (Get-Item $tgz).Length
Write-Host ("올리는 중: {0:N1} MB, 파일 {1}개" -f ($size / 1MB), $bins.Count)
ssh $Server "mkdir -p $Remote"
if ($LASTEXITCODE -ne 0) { throw 'ssh 실패' }
scp $tgz "${Server}:$Remote/asset-cache.tgz.part"
if ($LASTEXITCODE -ne 0) { throw 'scp 실패' }
ssh $Server "mv -f $Remote/asset-cache.tgz.part $Remote/asset-cache.tgz"
if ($LASTEXITCODE -ne 0) { throw '원격 mv 실패' }
Remove-Item -Recurse -Force $tmp
Write-Host "배포 끝: $Public/asset-cache.tgz"
Write-Host "빈 캐시 PC는 다음 워밍 시작 때 시드를 받습니다."
