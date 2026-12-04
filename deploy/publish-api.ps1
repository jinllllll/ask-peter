<#
.SYNOPSIS
  Fallback only (deploy/FALLBACK.md): publishes main HEAD's API to a standalone Flex Consumption Function App.
.DESCRIPTION
  Same rules as deploy-swa.ps1: clean tree, on main, equal to origin/main. Packages api/ from git archive HEAD
  (plus data/attacks.json and production-only node_modules) and zip-deploys it. Prints the app's health afterwards.
.EXAMPLE
  ./deploy/publish-api.ps1 -Subscription <subscription-id> -App <function-app-name>
#>
param(
  [Parameter(Mandatory)][string]$Subscription,
  [Parameter(Mandatory)][string]$App,
  [string]$ResourceGroup = 'rg-ask-peter',
  [string]$Registry,
  [string[]]$ToolPath = @(),
  [string]$WorkDir = (Join-Path ([IO.Path]::GetTempPath()) 'ask-peter-api-publish')
)
$ErrorActionPreference = 'Stop'
if ($ToolPath.Count) { $env:PATH = (($ToolPath + $env:PATH) -join [IO.Path]::PathSeparator) }
foreach ($t in 'git', 'npm', 'az', 'tar') { if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "$t is not on PATH" } }

$repo = (git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
if (git -C $repo status --porcelain) { throw 'the repo has uncommitted changes' }
if ((git -C $repo rev-parse --abbrev-ref HEAD) -ne 'main') { throw 'publish main only' }
git -C $repo fetch -q origin main
if ((git -C $repo rev-parse HEAD) -ne (git -C $repo rev-parse origin/main)) { throw 'local main differs from origin/main: pull or push first' }
$head = (git -C $repo rev-parse --short HEAD).Trim()

if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force }
New-Item -ItemType Directory $WorkDir | Out-Null
$tar = Join-Path $WorkDir 'src.tar'
git -C $repo archive --format=tar -o $tar HEAD api data/attacks.json; tar -xf $tar -C $WorkDir; Remove-Item $tar
$api = Join-Path $WorkDir 'api'
Copy-Item (Join-Path $WorkDir 'data/attacks.json') (Join-Path $api 'data/attacks.json')
Remove-Item (Join-Path $api 'local.settings.sample.json') -ErrorAction SilentlyContinue
Push-Location $api
try {
  $npmArgs = @('ci', '--omit=dev', '--no-fund', '--no-audit'); if ($Registry) { $npmArgs += "--registry=$Registry" }
  npm @npmArgs | Out-Null; if ($LASTEXITCODE) { throw 'npm ci failed' }
} finally { Pop-Location }
$zip = Join-Path $WorkDir "api-$head.zip"
Compress-Archive -Path (Join-Path $api '*') -DestinationPath $zip

az functionapp deployment source config-zip --subscription $Subscription -g $ResourceGroup -n $App --src $zip -o none
if ($LASTEXITCODE) { throw 'zip deploy failed' }
$hostName = az functionapp show --subscription $Subscription -g $ResourceGroup -n $App --query defaultHostName -o tsv
$code = try { (Invoke-WebRequest "https://$hostName/api/calibration" -UseBasicParsing -TimeoutSec 60).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
"published $head to https://$hostName (GET /api/calibration: $code)"
