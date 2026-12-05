<#
.SYNOPSIS
  Deploys main HEAD to Azure Static Web Apps production. This is the only deploy path.
.DESCRIPTION
  Production never runs ahead of main: the working tree must be clean, on main, and equal to origin/main.
  The site folder comes from deploy/public-files.txt via tools/build_dist.mjs, which fails if anything
  index.html or the ES modules reference was left out. Assets are then versioned by tools/stamp_dist.mjs, and
  tools/resume_pdf.py prints the one-page PDF resume (resume.pdf) from the built site, and tools/og_image.py renders the
  link-preview image (og.png, 1200x630) from it. tools/figures_guard.py then fails the deploy if a figure on the local
  denylist (FIGURES_DENYLIST, never committed) is in the site, the PDF or any file the repo tracks.
  After the upload it checks that the live page serves the new version and that /api/health answers 200 with the
  deployed sha and the locked judge version; if not, it uploads again (up to 2 retries) and then fails loudly.

  Needs node 22, npm, az (signed in), python with Playwright's Chromium (tests/e2e/requirements.txt) and the SWA CLI
  (swa) on PATH, or pass -ToolPath to prepend folders.
.EXAMPLE
  ./deploy/deploy-swa.ps1 -Subscription <subscription-id>
#>
param(
  [string]$Subscription = $env:ASK_PETER_SUBSCRIPTION,
  [string]$ResourceGroup = 'rg-ask-peter',
  [string]$App = 'swa-ask-peter',
  [string]$SiteUrl = 'https://peterjin.dev/',
  [string]$Registry,
  [string[]]$ToolPath = @(),
  [string]$WorkDir = (Join-Path ([IO.Path]::GetTempPath()) 'ask-peter-deploy'),
  # Builds everything from the committed HEAD of any branch, then stops before reading the token or uploading.
  [switch]$DryRun,
  # Fallback (deploy/FALLBACK.md): the API runs on its own Function App at this https origin. The site is built to call
  # it and only the front end is uploaded; the API is published separately with publish-api.ps1.
  [string]$ApiBase
)
$ErrorActionPreference = 'Stop'
if (-not $Subscription -and -not $DryRun) { throw 'pass -Subscription (or set ASK_PETER_SUBSCRIPTION): every az call names its subscription explicitly' }
if ($ToolPath.Count) { $env:PATH = (($ToolPath + $env:PATH) -join [IO.Path]::PathSeparator) }
foreach ($t in 'git', 'node', 'npm', 'python', 'az', 'swa') { if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "$t is not on PATH" } }

$repo = (git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
if (git -C $repo status --porcelain) { throw 'the repo has uncommitted changes' }
if (-not $DryRun) {
  if ((git -C $repo rev-parse --abbrev-ref HEAD) -ne 'main') { throw 'deploy main only: production never runs ahead of main' }
  git -C $repo fetch -q origin main
  if ((git -C $repo rev-parse HEAD) -ne (git -C $repo rev-parse origin/main)) { throw 'local main differs from origin/main: pull or push first' }
}
$head = (git -C $repo rev-parse --short HEAD).Trim()

if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
$src = Join-Path $WorkDir 'src'; $dist = Join-Path $WorkDir 'dist'; $api = Join-Path $WorkDir 'api'
New-Item -ItemType Directory $src | Out-Null
$tar = Join-Path $WorkDir 'src.tar'
git -C $repo archive --format=tar -o $tar HEAD; tar -xf $tar -C $src; Remove-Item $tar

$buildArgs = @((Join-Path $src 'tools/build_dist.mjs'), $dist, '--src', $src); if ($ApiBase) { $buildArgs += @('--api-base', $ApiBase) }
node @buildArgs; if ($LASTEXITCODE) { throw 'building the site folder failed' }
node (Join-Path $src 'tools/stamp_dist.mjs') $dist $head; if ($LASTEXITCODE) { throw 'asset stamping failed' }
python (Join-Path $src 'tools/resume_pdf.py') $dist; if ($LASTEXITCODE) { throw 'printing the PDF resume failed' }
python (Join-Path $src 'tools/og_image.py') $dist; if ($LASTEXITCODE) { throw 'rendering the link-preview image failed' }
node (Join-Path $src 'tools/build_dist.mjs') --verify $dist --src $src; if ($LASTEXITCODE) { throw 'the site folder is incomplete' }
# Figures the owner asked to keep off the site: a local list (FIGURES_DENYLIST), never committed; the deploy requires it.
python (Join-Path $src 'tools/figures_guard.py') $dist --tracked $repo --require; if ($LASTEXITCODE) { throw 'a figure on the local denylist is in the site, the PDF or a tracked file' }

Move-Item (Join-Path $src 'api') $api
Copy-Item (Join-Path $src 'data/attacks.json') (Join-Path $api 'data/attacks.json')
# /api/health reports this sha; the post-deploy check requires it, and the judge version the lock pins.
[IO.File]::WriteAllText((Join-Path $api 'build.json'), ('{"sha":"' + $head + '"}'))
$lockVersion = (Get-Content (Join-Path $api 'judge/judge.lock.json') -Raw | ConvertFrom-Json).version
Remove-Item (Join-Path $api 'local.settings.sample.json') -ErrorAction SilentlyContinue
Remove-Item $src -Recurse -Force
Push-Location $api
try {
  $npmArgs = @('ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit')   # no install scripts run at deploy; if ($Registry) { $npmArgs += "--registry=$Registry" }
  npm @npmArgs | Out-Null; if ($LASTEXITCODE) { throw 'npm ci failed' }
} finally { Pop-Location }
if ($DryRun) { "dry run: built $head (judge $lockVersion) in $WorkDir (site: $dist, api: $api); nothing uploaded"; return }

$env:SWA_CLI_DEPLOYMENT_TOKEN = az staticwebapp secrets list --subscription $Subscription -g $ResourceGroup -n $App --query properties.apiKey -o tsv
if ($LASTEXITCODE -or -not $env:SWA_CLI_DEPLOYMENT_TOKEN) { throw 'could not read the deployment token' }

# Healthy = the live page serves /v/<sha>/ and /api/health answers 200 with this sha and the locked judge version.
$healthUrl = "$($SiteUrl.TrimEnd('/'))/api/health"
function Test-Live {
  for ($i = 0; $i -lt 12; $i++) {
    try { $html = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Headers @{ 'Cache-Control' = 'no-cache' } "$SiteUrl`?deploycheck=$head").Content } catch { $html = '' }
    if ($html -match "/v/$head/") { return $null }
    Start-Sleep 10
  }
  "$SiteUrl doesn't serve /v/$head/"
}
function Test-Health {
  $deadline = (Get-Date).AddSeconds(90); $last = 'no answer'
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Headers @{ 'Cache-Control' = 'no-cache' } "$healthUrl`?deploycheck=$head"
      $h = $r.Content | ConvertFrom-Json
      if ($h.sha -eq $head -and $h.judge_version -eq $lockVersion -and $h.table_ok -eq $true) { return $null }
      $last = "HTTP $([int]$r.StatusCode), sha $($h.sha), judge $($h.judge_version), table_ok $($h.table_ok)"
    } catch {
      $code = $_.Exception.Response.StatusCode
      $last = if ($code) { "HTTP $([int]$code)" } else { $_.Exception.Message }
    }
    Start-Sleep 10
  }
  "$healthUrl is not healthy for $head (judge $lockVersion): $last"
}

$attempts = 3   # the first upload plus up to 2 retries
$problem = $null
try {
  for ($n = 1; $n -le $attempts; $n++) {
    Push-Location $WorkDir
    try {
      $swaArgs = if ($ApiBase) { @('deploy', './dist', '--env', 'production', '--no-use-keychain') }
                 else { @('deploy', './dist', '--api-location', './api', '--env', 'production', '--api-language', 'node', '--api-version', '22', '--no-use-keychain') }
      swa @swaArgs 2>&1 | Select-String 'deployed|error|fail'
      $problem = if ($LASTEXITCODE) { 'swa deploy failed' } else { $null }
    } finally { Pop-Location }
    if (-not $problem) { $problem = Test-Live }
    if (-not $problem) { $problem = Test-Health }
    if (-not $problem) { "deployed commit $head, live at $SiteUrl, /api/health OK (judge $lockVersion)"; return }
    Write-Warning "deploy attempt $n of $attempts failed: $problem"
    if ($n -lt $attempts) { Start-Sleep 30 }
  }
} finally { Remove-Item Env:SWA_CLI_DEPLOYMENT_TOKEN -ErrorAction SilentlyContinue }
throw "DEPLOY FAILED: $attempts uploads of $head and production is still not healthy. Last problem: $problem"