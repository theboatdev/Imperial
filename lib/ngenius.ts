export type NGeniusOrderStatus =
  | 'STARTED'
  | 'AWAIT_3DS'
  | 'PURCHASED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNKNOWN';

export interface NGeniusBillingAddress {
  firstName: string;
  lastName: string;
  address1: string;
  city: string;
  countryCode: string;
}

export interface CreateNGeniusOrderInput {
  amountMinor: number;
  currencyCode: string;
  email: string;
  billingAddress: NGeniusBillingAddress;
  redirectUrl: string;
  cancelUrl: string;
  merchantOrderReference: string;
  language?: string;
}

export interface CreateNGeniusOrderResult {
  orderRef: string;
  paymentUrl: string;
}

export interface NGeniusOrderStatusResult {
  orderRef: string;
  status: NGeniusOrderStatus;
  paid: boolean;
  amountMinor?: number;
  currencyCode?: string;
  merchantOrderReference?: string;
}

function apiKey(): string {
  const key = process.env.NGENIUS_API_KEY?.trim();
  if (!key) {
    throw new Error('NGENIUS_API_KEY is not configured');
  }
  return key;
}

function baseUrl(): string {
  const env = (process.env.NGENIUS_ENV || 'sandbox').toLowerCase();
  if (env === 'production' || env === 'prod' || env === 'live') {
    return (
      process.env.NGENIUS_BASE_URL_PROD ||
      'https://api-gateway.ngenius-payments.com'
    );
  }
  return (
    process.env.NGENIUS_BASE_URL_SANDBOX ||
    'https://api-gateway.sandbox.ngenius-payments.com'
  );
}

function outletRef(): string {
  const ref = process.env.NGENIUS_OUTLET_REF?.trim();
  if (!ref) {
    throw new Error('NGENIUS_OUTLET_REF is not configured');
  }
  return ref;
}

export function isValidOrderRef(ref: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
}

export async function getAccessToken(): Promise<string> {
  const url = `${baseUrl()}/identity/auth/access-token`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${apiKey()}`,
      'Content-Type': 'application/vnd.ni-identity.v1+json',
      Accept: 'application/vnd.ni-identity.v1+json',
    },
    cache: 'no-store',
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `N-Genius auth failed (${response.status}): ${body || response.statusText}`
    );
  }

  const data = (await response.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error('N-Genius auth response missing access_token');
  }
  return data.access_token;
}

export async function createOrder(
  input: CreateNGeniusOrderInput
): Promise<CreateNGeniusOrderResult> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new Error('Invalid order amount');
  }

  const token = await getAccessToken();
  const url = `${baseUrl()}/transactions/outlets/${outletRef()}/orders`;

  const payload = {
    action: 'PURCHASE',
    amount: {
      currencyCode: input.currencyCode,
      value: input.amountMinor,
    },
    emailAddress: input.email,
    billingAddress: input.billingAddress,
    merchantOrderReference: input.merchantOrderReference,
    ...(input.language ? { language: input.language } : {}),
    merchantAttributes: {
      redirectUrl: input.redirectUrl,
      cancelUrl: input.cancelUrl,
      skipConfirmationPage: true,
    },
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/vnd.ni-payment.v2+json',
      Accept: 'application/vnd.ni-payment.v2+json',
    },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `N-Genius create order failed (${response.status}): ${body || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    reference?: string;
    _links?: { payment?: { href?: string } };
  };

  const orderRef = data.reference;
  const paymentUrl = data._links?.payment?.href;

  if (!orderRef || !paymentUrl) {
    throw new Error('N-Genius create order response missing reference or payment URL');
  }

  return { orderRef, paymentUrl };
}

function mapStateToStatus(state: string | undefined): NGeniusOrderStatus {
  const s = (state || '').toUpperCase();
  if (s === 'PURCHASED') return 'PURCHASED';
  if (s === 'CAPTURED' || s === 'PARTIALLY_CAPTURED') return 'CAPTURED';
  if (s === 'FAILED' || s === 'CLOSED') return 'FAILED';
  if (s === 'CANCELLED' || s === 'REVERSED') return 'CANCELLED';
  if (s === 'STARTED') return 'STARTED';
  if (s.includes('3DS')) return 'AWAIT_3DS';
  return 'UNKNOWN';
}

function isPaidStatus(status: NGeniusOrderStatus): boolean {
  return status === 'PURCHASED' || status === 'CAPTURED';
}

export async function getOrderStatus(
  orderRef: string
): Promise<NGeniusOrderStatusResult> {
  if (!isValidOrderRef(orderRef)) {
    throw new Error('Invalid N-Genius order reference');
  }

  const token = await getAccessToken();
  const url = `${baseUrl()}/transactions/outlets/${outletRef()}/orders/${orderRef}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.ni-payment.v2+json',
    },
    cache: 'no-store',
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `N-Genius get order failed (${response.status}): ${body || response.statusText}`
    );
  }

  const data = (await response.json()) as {
    reference?: string;
    merchantOrderReference?: string;
    amount?: { value?: number; currencyCode?: string };
    _embedded?: {
      payment?: Array<{ state?: string }>;
    };
  };

  const statuses = (data._embedded?.payment || []).map((p) => mapStateToStatus(p.state));
  const paidStatus = statuses.find(isPaidStatus);
  const status = paidStatus || statuses[statuses.length - 1] || 'UNKNOWN';

  return {
    orderRef: data.reference || orderRef,
    status,
    paid: Boolean(paidStatus),
    amountMinor: data.amount?.value,
    currencyCode: data.amount?.currencyCode,
    merchantOrderReference: data.merchantOrderReference,
  };
}
