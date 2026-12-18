# 병무청 새 버전 배포: 빌드 → 서버에 올리기 → 설치된 PC들은 다음 실행 때 스스로 업데이트.
#   .\release.ps1 1.0.1
# 처음 설치용 설치 파일도 같이 올라간다: https://delivision.co.kr/mma/releases/mma-setup.exe
# -Force 는 서버와 같은 버전을 다시 올린다 (아직 아무 PC도 받지 않았을 때만 쓸 것).
# 버전은 x.y.z 이고 서버에 올라간 버전보다 커야 한다. wails.json 의 productVersion 도 이 값으로 바꾼다 (커밋은 따로).
#Requires -Version 7
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

$Server  = 'sosolyht@ssh.delivision.co.kr'
$Remote  = 'mma-server/releases'
$Public  = 'https://delivision.co.kr/mma/releases'
$Keep    = 3   # 서버에 남겨 둘 exe 수

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "버전은 1.0.0 처럼 x.y.z 로: $Version" }

function Test-Newer([string]$a, [string]$b) { # b 가 a 보다 크면 true
    return ([version]$b) -gt ([version]$a)
}

# 1) 서버에 이미 같거나 더 높은 버전이 있으면 멈춘다 (PC들이 받지 않는다).
try {
    $live = Invoke-RestMethod -Uri "$Public/latest.json" -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 10
    if (-not (Test-Newer $live.version $Version) -and -not ($Force -and $live.version -eq $Version)) {
        throw "서버 버전 $($live.version) 보다 높은 버전을 주세요 (지금 $Version)"
    }
    Write-Host "서버 버전 $($live.version) → $Version"
} catch [System.Net.WebException], [Microsoft.PowerShell.Commands.HttpResponseException] {
    Write-Host "서버에 올라간 버전이 없습니다. 첫 배포: $Version"
}

# 2) wails.json 의 productVersion (exe 파일 속성의 버전).
$wailsJson = Join-Path $PSScriptRoot 'wails.json'
$text = [IO.File]::ReadAllText($wailsJson)
$text = [regex]::Replace($text, '("productVersion"\s*:\s*")[^"]*(")', "`${1}$Version`${2}")
[IO.File]::WriteAllText($wailsJson, $text, (New-Object Text.UTF8Encoding($false)))

# 3) 빌드. main.version 이 들어가야 앱이 업데이트를 확인한다 (없으면 dev).
$nsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS'
if (-not (Get-Command makensis -ErrorAction SilentlyContinue)) {
    if (-not (Test-Path (Join-Path $nsis 'makensis.exe'))) { throw "NSIS 가 없습니다: winget install NSIS.NSIS" }
    $env:PATH += ";$nsis"
}
Push-Location $PSScriptRoot
try {
    # 켜 둔 build\bin\병무청.exe 를 건드리지 않게 다른 이름으로 빌드한다 (-clean 금지: 실행 중인 exe 는 지울 수 없다).
    # -nsis 로 설치 파일(build\bin\병무청-amd64-installer.exe)도 만든다. 설치하면 병무청.exe 라는 이름으로 깔린다.
    wails build -nsis -o mma-release.exe -ldflags "-X main.version=$Version"
    if ($LASTEXITCODE -ne 0) { throw "wails build 실패" }
    # wails build 가 템플릿을 값으로 바꿔 써서 매번 변경으로 보인다: 커밋된 템플릿으로 되돌린다
    git checkout -- build/windows/installer/wails_tools.nsh 2>$null
} finally {
    Pop-Location
}
$exe = Join-Path $PSScriptRoot 'build\bin\mma-release.exe'
$setup = Join-Path $PSScriptRoot 'build\bin\병무청-amd64-installer.exe'
foreach ($f in $exe, $setup) { if (-not (Test-Path $f)) { throw "빌드 결과가 없습니다: $f" } }

# 4) 체크섬과 latest.json.
$file = "mma-$Version.exe"
$sha  = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLower()
$tmp  = Join-Path ([IO.Path]::GetTempPath()) "mma-release-$Version"
New-Item -ItemType Directory -Force $tmp | Out-Null
Copy-Item $exe (Join-Path $tmp $file) -Force
Copy-Item $setup (Join-Path $tmp 'mma-setup.exe') -Force
$manifest = Join-Path $tmp 'latest.json'
[IO.File]::WriteAllText($manifest, (@{ version = $Version; file = $file; sha256 = $sha } | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))

# 5) 올리기: exe 먼저, latest.json 은 임시 이름으로 올린 뒤 mv (PC가 반쯤 올라간 파일을 보지 않게).
ssh $Server "mkdir -p $Remote"
if ($LASTEXITCODE -ne 0) { throw "ssh 실패" }
scp (Join-Path $tmp $file) "${Server}:$Remote/$file.part"
if ($LASTEXITCODE -ne 0) { throw "exe 업로드 실패" }
scp (Join-Path $tmp 'mma-setup.exe') "${Server}:$Remote/mma-setup.exe.part"
if ($LASTEXITCODE -ne 0) { throw "설치 파일 업로드 실패" }
scp $manifest "${Server}:$Remote/.latest.json.tmp"
if ($LASTEXITCODE -ne 0) { throw "latest.json 업로드 실패" }
ssh $Server "cd $Remote && mv -f $file.part $file && mv -f mma-setup.exe.part mma-setup.exe && mv -f .latest.json.tmp latest.json && ls -1t mma-[0-9]*.exe | tail -n +$($Keep + 1) | xargs -r rm -f"
if ($LASTEXITCODE -ne 0) { throw "서버에서 파일 옮기기 실패" }
Remove-Item -Recurse -Force $tmp

# 6) 확인.
$check = Invoke-RestMethod -Uri "$Public/latest.json" -TimeoutSec 10
if ($check.version -ne $Version -or $check.sha256 -ne $sha) { throw "서버 latest.json 이 다릅니다: $($check | ConvertTo-Json -Compress)" }
Write-Host "배포 끝: $Version ($file). 설치된 PC들은 다음에 켤 때 업데이트합니다."
Write-Host "처음 설치: $Public/mma-setup.exe"
Write-Host "wails.json 변경은 커밋해 주세요."
