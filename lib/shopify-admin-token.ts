const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

let cached: { token: string; expiresAt: number } | null = null;
let pending: Promise<string> | null = null;

function readCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim();
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new Error('SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET must both be set');
  }
  return { clientId, clientSecret };
}

async function requestToken(clientId: string, clientSecret: string): Promise<string> {
  const domain = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN;
  if (!domain) {
    throw new Error('NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN is not configured');
  }

  const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !data.access_token) {
    const reason = [data.error, data.error_description].filter(Boolean).join(': ');
    throw new Error(
      `Shopify admin token request failed (${response.status}): ${reason || 'no access token returned'}`
    );
  }

  const lifetimeMs = (data.expires_in ?? 0) * 1000;
  cached = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(0, lifetimeMs - REFRESH_MARGIN_MS),
  };
  return data.access_token;
}

export async function getShopifyAdminToken(): Promise<string | null> {
  const credentials = readCredentials();
  if (!credentials) {
    return process.env.SHOPIFY_ADMIN_TOKEN?.trim() || null;
  }

  if (cached && Date.now() < cached.expiresAt) {
    return cached.token;
  }

  pending ??= requestToken(credentials.clientId, credentials.clientSecret).finally(() => {
    pending = null;
  });
  return pending;
}

export function clearShopifyAdminToken(): void {
  cached = null;
}
