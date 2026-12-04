<#
.SYNOPSIS
  Fallback only (deploy/FALLBACK.md): copies the Static Web App's non-credential application settings to the Function
  App by name, adds the keyless endpoints and the fallback-only settings. Values never reach the console or the repo; a
  temp file holds them and is deleted. Keys and connection strings are refused: the Function App uses its managed identity.
#>
param(
  [Parameter(Mandatory)][string]$Subscription,
  [Parameter(Mandatory)][string]$App,
  [Parameter(Mandatory)][string]$TableUrl,      # https://<account>.table.core.windows.net (the rate-limit account)
  [Parameter(Mandatory)][string]$AcsEndpoint,   # https://<resource>.communication.azure.com
  [string]$ResourceGroup = 'rg-ask-peter',
  [string]$StaticWebApp = 'swa-ask-peter',
  [string]$SiteOrigin = 'https://peterjin.dev',
  [ValidateRange(5, 120)][int]$DebugMinutes = 60
)
$ErrorActionPreference = 'Stop'
foreach ($u in $TableUrl, $AcsEndpoint) { if ($u -notmatch '^https://[a-z0-9.-]+/?$') { throw "not an https endpoint: $u" } }
# The settings the API reads today, minus credentials (names only; see FALLBACK.md). ALLOWED_ORIGINS is replaced below.
$names = 'AZURE_OPENAI_DEPLOYMENT', 'AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_JUDGE_DEPLOYMENT', 'CONTACT_FROM', 'CONTACT_TO',
  'MAX_IN_FLIGHT', 'RATE_DAILY_USD_CAP', 'RATE_GLOBAL_PER_DAY', 'RATE_SALT', 'RATE_TABLE', 'RATE_VISITOR_PER_HOUR'
$refused = '(_KEY|_CONNECTION_STRING)$'
if ($names -match $refused) { throw 'a credential is on the copy list' }
$src = (az staticwebapp appsettings list --subscription $Subscription -g $ResourceGroup -n $StaticWebApp -o json | ConvertFrom-Json).properties
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("fa-settings-" + [guid]::NewGuid() + '.json')
try {
  $list = foreach ($n in $names) { if ($src.PSObject.Properties[$n]) { @{ name = $n; value = $src.$n; slotSetting = $false } } }
  $missing = $names | Where-Object { -not $src.PSObject.Properties[$_] }
  if ($missing) { "not set on the Static Web App (skipped): $($missing -join ', ')" }
  $until = (Get-Date).ToUniversalTime().AddMinutes($DebugMinutes).ToString('yyyy-MM-ddTHH:mm:ssZ')
  $list += @(
    @{ name = 'RATE_STORAGE_TABLE_URL'; value = $TableUrl.TrimEnd('/'); slotSetting = $false },
    @{ name = 'ACS_ENDPOINT'; value = $AcsEndpoint.TrimEnd('/'); slotSetting = $false },
    @{ name = 'API_CROSS_ORIGIN'; value = 'true'; slotSetting = $false },
    @{ name = 'ALLOWED_ORIGINS'; value = $SiteOrigin; slotSetting = $false },
    @{ name = 'REQUIRE_CLIENT_IP'; value = 'true'; slotSetting = $false },
    @{ name = 'TRUSTED_PROXY_HOPS'; value = '0'; slotSetting = $false },          # proven in FALLBACK.md step 7
    @{ name = 'DEBUG_VISITOR_HEADERS'; value = $until; slotSetting = $false }       # an expiry; the code refuses > 2 h
  )
  if ($list | Where-Object { $_.name -match $refused }) { throw 'refusing to set a key or connection string' }
  ConvertTo-Json -InputObject @($list) -Depth 3 | Set-Content -Encoding utf8 $tmp
  az functionapp config appsettings set --subscription $Subscription -g $ResourceGroup -n $App --settings "@$tmp" -o none
  if ($LASTEXITCODE) { throw 'setting the app settings failed' }
  "set $($list.Count) settings on $App (names only): $(($list | ForEach-Object { $_.name }) -join ', ')"
  "debug headers expire at $until"
} finally { Remove-Item $tmp -ErrorAction SilentlyContinue; Remove-Variable src, list -ErrorAction SilentlyContinue }