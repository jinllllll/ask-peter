# One-time set-up for .github/workflows/spend-guard.yml (the monthly hard stop). Creates nothing that costs money:
# a user-assigned managed identity (free; no secret, and no app registration, which some tenants restrict) with a GitHub
# OIDC federated credential that only the "spend-guard" environment of this repository can use, and two
# least-privilege role assignments:
#   - Cost Management Reader on the resource group (read the month's cost)
#   - "Spend guard: site settings" (a custom role, defined in the resource group because custom roles can't name a single
#     resource as assignable) assigned on the static web app only: read it and read/write its app settings
# Then it creates the environment (main branch only) and sets its variables. Run it by hand after review; -DryRun prints
# the plan. Safe to re-run.
#
#   ./deploy/setup-spend-guard.ps1 -Subscription <id> [-Repo jinllllll/ask-peter] [-DryRun]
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
# A fresh identity or role definition can take a minute to replicate. Every az call names the subscription: the\n# CLI's default account may be in another tenant.
function Retry([scriptblock]$do) { for ($i = 1; ; $i++) { $out = & $do 2>&1; if (-not $LASTEXITCODE) { return }; if ($i -ge 6) { throw "gave up after 6 tries: $($out | Select-Object -Last 3)" }; Start-Sleep 20 } }
function Step($what, [scriptblock]$do) { if ($DryRun) { "would: $what" } else { "$what"; & $do } }

$rg = "/subscriptions/$Subscription/resourceGroups/$ResourceGroup"
$site = "$rg/providers/Microsoft.Web/staticSites/$App"
$tenant = az account show --subscription $Subscription --query tenantId -o tsv
$identity = 'id-spend-guard'
Step "create the managed identity $identity (no secret)" {
  $id = az identity create --subscription $Subscription -g $ResourceGroup -n $identity --query '{c:clientId,p:principalId}' -o json | ConvertFrom-Json
  $script:appId = $id.c; $script:principal = $id.p
}
# GitHub's OIDC subject names the owner and repository with their immutable IDs (repo:owner@id/name@id:...), so a
# renamed or re-created repository of the same name can't sign in.
$owner, $name = $Repo.Split('/')
$subject = "repo:$owner@$(gh api "repos/$Repo" --jq .owner.id)/$name@$(gh api "repos/$Repo" --jq .id):environment:$Environment"
Step "trust GitHub OIDC for $subject only" {
  $verb = if (az identity federated-credential list --subscription $Subscription -g $ResourceGroup --identity-name $identity --query "[?name=='github-spend-guard'].name" -o tsv) { 'update' } else { 'create' }
  az identity federated-credential $verb --subscription $Subscription -g $ResourceGroup --identity-name $identity --name github-spend-guard `
    --issuer 'https://token.actions.githubusercontent.com' --subject $subject --audiences 'api://AzureADTokenExchange' --output none
}
Step "Cost Management Reader on $ResourceGroup" {
  Retry { az role assignment create --subscription $Subscription --assignee-object-id $script:principal --assignee-principal-type ServicePrincipal --role 'Cost Management Reader' --scope $rg --output none }
}
Step "custom role 'Spend guard: site settings' (read the site, read and write its app settings), on $App only" {
  $role = @{ Name = 'Spend guard: site settings'; IsCustom = $true; Description = 'Read a static web app and read or write its app settings (the monthly spend hard stop).'
    Actions = @('Microsoft.Web/staticSites/read', 'Microsoft.Web/staticSites/listAppSettings/action', 'Microsoft.Web/staticSites/config/write'); AssignableScopes = @($rg) }
  $f = New-TemporaryFile; $role | ConvertTo-Json | Set-Content $f -Encoding utf8
  if (-not (az role definition list --subscription $Subscription --name 'Spend guard: site settings' --scope $rg --query '[0].id' -o tsv)) { az role definition create --subscription $Subscription --role-definition "@$f" --output none }
  Remove-Item $f
  Retry { az role assignment create --subscription $Subscription --assignee-object-id $script:principal --assignee-principal-type ServicePrincipal --role 'Spend guard: site settings' --scope $site --output none }
}
Step "set the $Environment environment's variables (IDs only, no secret) and MONTHLY_HARD_CAP_USD=$CapUsd" {
  '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' | gh api -X PUT "repos/$Repo/environments/$Environment" --input - --silent
  if (-not (gh api "repos/$Repo/environments/$Environment/deployment-branch-policies" --jq '.branch_policies[] | select(.name == "main") | .name')) {
    gh api -X POST "repos/$Repo/environments/$Environment/deployment-branch-policies" -f name=main -f type=branch --silent
  }
  gh variable set AZURE_CLIENT_ID --env $Environment --repo $Repo --body $script:appId
  gh variable set AZURE_TENANT_ID --env $Environment --repo $Repo --body $tenant
  gh variable set AZURE_SUBSCRIPTION_ID --env $Environment --repo $Repo --body $Subscription
  gh variable set MONTHLY_HARD_CAP_USD --repo $Repo --body $CapUsd
}
