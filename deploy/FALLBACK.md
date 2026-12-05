# Fallback: the API on its own Function App

Use this only if Static Web Apps' managed Functions can't be deployed. In December 2026, every deploy failed with
"Failed to deploy the Azure Functions", the same failure as Azure/static-web-apps issues #1819 and #1820.

**Not set up.** Nothing below has been created. Creating these resources needs the owner's approval.

## Shape

- The **site** stays on Static Web Apps Free, and only the front end is deployed (`deploy-swa.ps1 -ApiBase`).
  - The build sets `<meta name="api-base">` to the Function App's https origin.
  - It adds that origin, and only that origin, to the CSP `connect-src`.
- The **API** is the same `api/` folder on a standalone **Flex Consumption** Function App (`publish-api.ps1`). It runs
  Node 22 and Functions v4 with HTTP streaming, the same code as today.
- **No copied credentials.** The Function App signs in with its own system-assigned managed identity to Azure OpenAI,
  the rate-limit and label tables, Communication Services Email and its own host storage. Each role assignment is
  scoped to the one resource it needs. Keys and connection strings are not copied, so retiring the Function App
  revokes its access.
- **Cross-origin rules:**
  - The Function App's CORS allowlist is `https://peterjin.dev` only. `www` redirects to the apex before any API call.
  - With `API_CROSS_ORIGIN=true`, every API route requires an `Origin` header in `ALLOWED_ORIGINS`. That covers the
    JSON POSTs and the contact form's start-token GET.
  - The JSON-only rule still applies, and no cookies are used.
- **Visitor IP:**
  - `CLIENT_IP_HEADER` (default `x-forwarded-for`) and `TRUSTED_PROXY_HOPS` say where the client address is.
  - `x-azure-clientip` is ignored in cross-origin mode: only the Static Web Apps edge guarantees who set it.
  - With `REQUIRE_CLIENT_IP=true`, a request without an address gets a 503 instead of sharing an "unknown" bucket.
  - Step 7 proves a forged `X-Forwarded-For` can't change a visitor's bucket before go-live.
- **Debug headers expire in code.** `DEBUG_VISITOR_HEADERS` is an expiry time, not a switch. The `X-Debug-*` headers
  are on only until that time, and a time more than 2 hours ahead is refused. A forgotten setting turns itself off.
- **Cost:** Flex Consumption bills only while functions run. At about 150 questions a day, that's within the
  monthly free grant. The storage account costs cents.
  - Application Insights is turned off at creation (`--disable-app-insights`), since today's API has none.
  - The daily spend cap and rate limits are enforced by the app, as now.

## Settings (names only)

Copied from the Static Web App by `fallback-settings.ps1`, which never prints values:

`AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_JUDGE_DEPLOYMENT`, `CONTACT_FROM`, `CONTACT_TO`,
`MAX_IN_FLIGHT`, `RATE_DAILY_USD_CAP`, `RATE_GLOBAL_PER_DAY`, `RATE_SALT`, `RATE_TABLE`, `RATE_VISITOR_PER_HOUR`.

`RATE_SALT` is the only secret copied. It's the app's own hashing salt, not a credential to anything, and it's shared so
visitor counts carry over.

**Never copied:** `AZURE_OPENAI_API_KEY`, `RATE_STORAGE_CONNECTION_STRING`, `ACS_CONNECTION_STRING`. The script refuses
to set them. Their keyless replacements are endpoints, not secrets:

- `RATE_STORAGE_TABLE_URL`: `https://<account>.table.core.windows.net` of the existing rate-limit storage account.
- `ACS_ENDPOINT`: `https://<resource>.communication.azure.com` of the existing Communication Services resource.
- Azure OpenAI is keyless whenever `AZURE_OPENAI_API_KEY` is absent.

Set only on the Function App: `API_CROSS_ORIGIN=true`, `ALLOWED_ORIGINS=https://peterjin.dev`, `REQUIRE_CLIENT_IP=true`,
`TRUSTED_PROXY_HOPS=0` (until step 7 confirms it) and `DEBUG_VISITOR_HEADERS=<UTC time 1 hour ahead>`.

## Commands

PowerShell. `$S` is the subscription id. Every `az` call names it explicitly.

```powershell
$S = '<subscription-id>'; $RG = 'rg-ask-peter'; $LOC = 'eastus'
$SA = '<storage-name>'      # the Function App's own host storage: 3-24 lowercase letters/digits, globally unique
$APP = '<function-app-name>' # globally unique; becomes https://<name>.azurewebsites.net
$OPENAI = '<openai-account-resource-id>'      # existing resources: full resource ids
$RATE_SA = '<rate-limit-storage-account-resource-id>'
$ACS = '<communication-services-resource-id>'

# 1. Confirm the region offers Flex Consumption.
az functionapp list-flexconsumption-locations --subscription $S --query "[?name=='$LOC']" -o table

# 2. The Function App's own storage account: private, no shared-key access.
az storage account create --subscription $S -g $RG -n $SA -l $LOC --sku Standard_LRS `
  --allow-blob-public-access false --min-tls-version TLS1_2 --allow-shared-key-access false

# 3. The Function App: Flex Consumption, Node 22, a system-assigned identity, identity-based deployment storage,
#    no Application Insights, capped scale-out.
az functionapp create --subscription $S -g $RG -n $APP --storage-account $SA --flexconsumption-location $LOC `
  --runtime node --runtime-version 22 --disable-app-insights `
  --assign-identity '[system]' --deployment-storage-auth-type SystemAssignedIdentity
az functionapp scale config set --subscription $S -g $RG -n $APP --maximum-instance-count 2
$MI = az functionapp identity show --subscription $S -g $RG -n $APP --query principalId -o tsv

# 4. Role assignments, each scoped to one resource.
$SA_ID = az storage account show --subscription $S -g $RG -n $SA --query id -o tsv
az role assignment create --subscription $S --assignee-object-id $MI --assignee-principal-type ServicePrincipal `
  --role 'Storage Blob Data Owner' --scope $SA_ID                 # host storage (AzureWebJobsStorage, deployment package)
az role assignment create --subscription $S --assignee-object-id $MI --assignee-principal-type ServicePrincipal `
  --role 'Cognitive Services OpenAI User' --scope $OPENAI         # chat completions only, no keys or management
az role assignment create --subscription $S --assignee-object-id $MI --assignee-principal-type ServicePrincipal `
  --role 'Storage Table Data Contributor' --scope $RATE_SA        # rate-limit and label tables
# Communication Services Email accepts Contributor or a custom role with exactly these two actions; use the custom one.
@{ Name = 'ACS Email Sender (ask-peter)'; IsCustom = $true; Description = 'Send email through one ACS resource.'
   Actions = @('Microsoft.Communication/CommunicationServices/Read', 'Microsoft.Communication/CommunicationServices/Write')
   AssignableScopes = @($ACS) } | ConvertTo-Json | Set-Content -Encoding utf8 acs-role.json
az role definition create --subscription $S --role-definition '@acs-role.json'; Remove-Item acs-role.json
az role assignment create --subscription $S --assignee-object-id $MI --assignee-principal-type ServicePrincipal `
  --role 'ACS Email Sender (ask-peter)' --scope $ACS
#    Host storage by identity instead of the connection string the create step wrote:
az functionapp config appsettings set --subscription $S -g $RG -n $APP --settings "AzureWebJobsStorage__accountName=$SA" -o none
az functionapp config appsettings delete --subscription $S -g $RG -n $APP --setting-names AzureWebJobsStorage -o none

# 5. HTTPS only, and the site's origin as the only CORS origin.
az functionapp update --subscription $S -g $RG -n $APP --set httpsOnly=true
az functionapp cors add --subscription $S -g $RG -n $APP --allowed-origins https://peterjin.dev

# 6. Settings (values copied without printing; credentials refused), then the code from main.
./deploy/fallback-settings.ps1 -Subscription $S -App $APP `
  -TableUrl "https://$(Split-Path $RATE_SA -Leaf).table.core.windows.net" `
  -AcsEndpoint "https://$(az communication show --ids $ACS --query hostName -o tsv)"
./deploy/publish-api.ps1 -Subscription $S -App $APP

# 7. Prove the visitor key before pointing the site at it. While DEBUG_VISITOR_HEADERS hasn't expired, a rejected
#    (empty) question returns X-Debug-Visitor-Bucket: the salted bucket for this caller. It costs nothing and counts
#    nothing. Send it plain, then with a forged X-Forwarded-For and a forged x-azure-clientip: the bucket must not
#    change. If it changes, the client address is further left: set TRUSTED_PROXY_HOPS to the number of entries after
#    it, or CLIENT_IP_HEADER to the header that carries it, and repeat. Don't go on until the buckets match.
$h = "$(az functionapp show --subscription $S -g $RG -n $APP --query defaultHostName -o tsv)"
function Bucket([string[]]$extra) {
  $a = @('-s', '-D', '-', '-o', 'NUL', '-X', 'POST', "https://$h/api/ask", '-H', 'Origin: https://peterjin.dev',
    '-H', 'Content-Type: application/json', '--data', '{"question":""}') + $extra
  ((curl.exe @a) -match '^X-Debug-Visitor-Bucket:' | Select-Object -First 1) -replace '^[^:]+:\s*', ''
}
$plain = Bucket @()
$forged = Bucket @('-H', 'X-Forwarded-For: 203.0.113.7', '-H', 'x-azure-clientip: 203.0.113.8')
"plain=$plain forged=$forged"
if (-not $plain -or $plain -eq 'none' -or $plain -ne $forged) { throw 'the visitor bucket is missing or moved with a forged header: stop' }

# 8. Turn the debug headers off now rather than waiting for the expiry.
az functionapp config appsettings delete --subscription $S -g $RG -n $APP --setting-names DEBUG_VISITOR_HEADERS -o none

# 9. Point the site at the API: build with the API's origin and upload the front end only.
./deploy/deploy-swa.ps1 -Subscription $S -ApiBase "https://$h"
```

## Checks after the switch

- `curl -I https://<function-host>/api/calibration -H "Origin: https://peterjin.dev"` returns 200 with
  `Access-Control-Allow-Origin: https://peterjin.dev`.
- The same request with `Origin: https://example.com` gets no CORS header, and a POST from it gets 403.
- `az functionapp config appsettings list` shows no `*_KEY` or `*_CONNECTION_STRING` setting.
- The e2e suites pass against `BASE=https://peterjin.dev/`, plus one live question and one private feedback message
  end to end (that exercises OpenAI, the tables and ACS through the identity).
- The CSP in the response headers lists the Function App's origin in `connect-src` and nothing else new.

## Going back

When Static Web Apps managed Functions deploy again, run `./deploy/deploy-swa.ps1 -Subscription $S` without
`-ApiBase`. The site then calls `/api` on its own origin again. Leave the Function App in place until a week of normal
traffic has passed. Removing it, its role assignments and the custom role is a separate, approved step.