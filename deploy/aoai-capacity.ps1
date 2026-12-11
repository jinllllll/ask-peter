# Sets the Azure OpenAI deployments' rate limits (tokens per minute; GlobalStandard is pay per token, so capacity costs
# nothing standing and only caps how fast money can be spent). Run it after review, by hand; it changes nothing
# without -Apply. Each deployment is read, its capacity changed and written back whole, so its model, version and
# content filter stay as they are.
#
#   ./deploy/aoai-capacity.ps1 -Subscription <id> -Account <aoai-account>            # show current vs target
#   ./deploy/aoai-capacity.ps1 -Subscription <id> -Account <aoai-account> -Apply     # set the targets
#
# Targets (1 unit = 1K tokens a minute and 1 request a minute) and the most each could bill in an hour at that rate:
#   site agent  gpt-4.1-mini            20   ($0.48/h all input, $1.92/h all output)  unchanged: about 1-2 live runs a minute
#   site judge  gpt-5-mini              10   ($0.15/h, $1.20/h)                       unchanged: one judge call reserves ~6.5K
#   eval agent  gpt-41-mini-eval        30   ($0.72/h, $2.88/h)                       was 150
#   eval judge  gpt-5-mini-eval         30   ($0.45/h, $3.60/h)                       was 150
#   embeddings  text-embedding-3-small  20   ($0.02/h)                                was 100 (tools only)
# The site's own daily cap bounds its two deployments far below that; the monthly dev cap bounds the rest.
param(
  [Parameter(Mandatory)] [string]$Subscription,
  [Parameter(Mandatory)] [string]$Account,
  [string]$ResourceGroup = 'rg-ask-peter',
  [switch]$Apply
)
$ErrorActionPreference = 'Stop'
$targets = [ordered]@{ 'gpt-4.1-mini' = 20; 'gpt-5-mini' = 10; 'gpt-41-mini-eval' = 30; 'gpt-5-mini-eval' = 30; 'text-embedding-3-small' = 20 }
$base = "https://management.azure.com/subscriptions/$Subscription/resourceGroups/$ResourceGroup/providers/Microsoft.CognitiveServices/accounts/$Account/deployments"
$api = 'api-version=2024-10-01'
foreach ($name in $targets.Keys) {
  $d = az rest --method get --url "$base/$name`?$api" | ConvertFrom-Json
  if ($LASTEXITCODE) { throw "couldn't read deployment $name" }
  $now = [int]$d.sku.capacity; $want = $targets[$name]
  "{0,-24} {1,4} -> {2,4}  {3}" -f $name, $now, $want, $(if ($now -eq $want) { 'ok' } elseif ($Apply) { 'setting' } else { 'would set' })
  if (-not $Apply -or $now -eq $want) { continue }
  $body = @{ sku = @{ name = $d.sku.name; capacity = $want }; properties = @{ model = $d.properties.model } }
  if ($d.properties.raiPolicyName) { $body.properties.raiPolicyName = $d.properties.raiPolicyName }
  if ($d.properties.versionUpgradeOption) { $body.properties.versionUpgradeOption = $d.properties.versionUpgradeOption }
  $f = New-TemporaryFile
  try {
    $body | ConvertTo-Json -Depth 6 | Set-Content $f -Encoding utf8
    az rest --method put --url "$base/$name`?$api" --body "@$f" --output none
    if ($LASTEXITCODE) { throw "couldn't set $name" }
  } finally { Remove-Item $f -ErrorAction SilentlyContinue }
  $after = [int](az rest --method get --url "$base/$name`?$api" --query sku.capacity -o tsv)
  if ($after -ne $want) { throw "$name is at $after, not $want" }
}
