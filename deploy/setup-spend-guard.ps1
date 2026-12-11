# One-time set-up for .github/workflows/spend-guard.yml (the monthly hard stop). Creates nothing that costs money:
# an Entra app registration with no secret, a GitHub OIDC federated credential that only the "spend-guard" environment
# of this repository can use, and two least-privilege role assignments:
#   - Cost Management Reader on the resource group (read the month's cost)
#   - "Spend guard: site settings" (a custom role) on the static web app only: read it and read/write its app settings
# Then it sets the environment's variables. Run it by hand after review; -DryRun prints the plan.
#
#   ./deploy/setup-spend-guard.ps1 -Subscription <id> [-Repo jinllllll/ask-peter] [-DryRun]
#
# The environment must allow only the main branch (Settings > Environments > spend-guard > Deployment branches).
param(
  [Parameter(Mandatory)] [string]$Subscription,
  [string]$ResourceGroup = 'rg-ask-peter',
  [string]$App = 'swa-ask-peter',
  [string]$Repo = 'jinllllll/ask-peter',
  [string]$Environment = 'spend-guard',
  [string]$CapUsd = '60',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
function Step($what, [scriptblock]$do) { if ($DryRun) { "would: $what" } else { "$what"; & $do } }

$rg = "/subscriptions/$Subscription/resourceGroups/$ResourceGroup"
$site = "$rg/providers/Microsoft.Web/staticSites/$App"
$tenant = az account show --subscription $Subscription --query tenantId -o tsv
$appId = az ad app list --display-name 'ask-peter-spend-guard' --query '[0].appId' -o tsv
Step 'create the app registration ask-peter-spend-guard (no secret) and its service principal' {
  if (-not $appId) { $script:appId = az ad app create --display-name 'ask-peter-spend-guard' --query appId -o tsv }
  if (-not (az ad sp list --filter "appId eq '$script:appId'" --query '[0].id' -o tsv)) { az ad sp create --id $script:appId --output none }
}
Step "trust GitHub OIDC for repo:${Repo}:environment:$Environment only" {
  $fc = @{ name = 'github-spend-guard'; issuer = 'https://token.actions.githubusercontent.com'; subject = "repo:${Repo}:environment:$Environment"; audiences = @('api://AzureADTokenExchange') }
  $f = New-TemporaryFile; $fc | ConvertTo-Json | Set-Content $f -Encoding utf8
  if (-not (az ad app federated-credential list --id $script:appId --query "[?name=='github-spend-guard'].name" -o tsv)) { az ad app federated-credential create --id $script:appId --parameters "@$f" --output none }
  Remove-Item $f
}
Step "Cost Management Reader on $ResourceGroup" {
  az role assignment create --assignee $script:appId --role 'Cost Management Reader' --scope $rg --output none
}
Step "custom role 'Spend guard: site settings' (read the site, read and write its app settings), on $App only" {
  $role = @{ Name = 'Spend guard: site settings'; IsCustom = $true; Description = 'Read a static web app and read or write its app settings (the monthly spend hard stop).'
    Actions = @('Microsoft.Web/staticSites/read', 'Microsoft.Web/staticSites/listAppSettings/action', 'Microsoft.Web/staticSites/config/write'); AssignableScopes = @($site) }
  $f = New-TemporaryFile; $role | ConvertTo-Json | Set-Content $f -Encoding utf8
  if (-not (az role definition list --name 'Spend guard: site settings' --scope $site --query '[0].id' -o tsv)) { az role definition create --role-definition "@$f" --output none }
  Remove-Item $f
  az role assignment create --assignee $script:appId --role 'Spend guard: site settings' --scope $site --output none
}
Step "set the $Environment environment's variables (IDs only, no secret) and MONTHLY_HARD_CAP_USD=$CapUsd" {
  gh api -X PUT "repos/$Repo/environments/$Environment" --silent
  gh variable set AZURE_CLIENT_ID --env $Environment --repo $Repo --body $script:appId
  gh variable set AZURE_TENANT_ID --env $Environment --repo $Repo --body $tenant
  gh variable set AZURE_SUBSCRIPTION_ID --env $Environment --repo $Repo --body $Subscription
  gh variable set MONTHLY_HARD_CAP_USD --repo $Repo --body $CapUsd
}
