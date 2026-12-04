import { AzureCliCredential, ChainedTokenCredential, DefaultAzureCredential } from '@azure/identity';

// Keyless auth. Locally, AZURE_SUBSCRIPTION_ID pins the Azure CLI to the account that owns that
// subscription (the machine may have other default accounts). Elsewhere, DefaultAzureCredential.
let cred;
export function credential() {
  if (cred) return cred;
  const fallback = new DefaultAzureCredential({ tenantId: process.env.AZURE_TENANT_ID });
  cred = process.env.AZURE_SUBSCRIPTION_ID
    ? new ChainedTokenCredential(new AzureCliCredential({ subscription: process.env.AZURE_SUBSCRIPTION_ID }), fallback)
    : fallback;
  return cred;
}
