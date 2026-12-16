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
  status: NGeniusOrderStatus;
  paid: boolean;
  amountMinor?: number;
  currencyCode?: string;
  merchantOrderReference?: string;
}

const REQUEST_TIMEOUT_MS = 15_000;
const IDENTITY_MEDIA_TYPE = 'application/vnd.ni-identity.v1+json';
const PAYMENT_MEDIA_TYPE = 'application/vnd.ni-payment.v2+json';
const LIVE_ENVIRONMENTS = ['live', 'production', 'prod'];

function apiKey(): string {
  const key = process.env.NGENIUS_API_KEY?.trim();
  if (!key) {
    throw new Error('NGENIUS_API_KEY is not configured');
  }
  return key;
}

function environment(): 'live' | 'sandbox' {
  const value = process.env.NGENIUS_ENV?.trim().toLowerCase() ?? '';
  if (LIVE_ENVIRONMENTS.includes(value)) {
    return 'live';
  }
  if (value !== 'sandbox') {
    throw new Error('NGENIUS_ENV must be set to "live" or "sandbox"');
  }
  if (process.env.NODE_ENV === 'production' && process.env.NGENIUS_ALLOW_SANDBOX !== 'true') {
    throw new Error('N-Genius sandbox is not allowed in production');
  }
  return 'sandbox';
}

export function isSandbox(): boolean {
  return environment() === 'sandbox';
}

function baseUrl(): string {
  if (environment() === 'live') {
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

function ordersUrl(): string {
  return `${baseUrl()}/transactions/outlets/${outletRef()}/orders`;
}

async function sendRequest<T>(action: string, url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`N-Genius ${action} failed (${response.status}): ${body || response.statusText}`);
  }
  return (await response.json()) as T;
}

async function getAccessToken(): Promise<string> {
  const data = await sendRequest<{ access_token?: string }>(
    'auth',
    `${baseUrl()}/identity/auth/access-token`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${apiKey()}`,
        'Content-Type': IDENTITY_MEDIA_TYPE,
        Accept: IDENTITY_MEDIA_TYPE,
      },
    }
  );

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
  const data = await sendRequest<{
    reference?: string;
    _links?: { payment?: { href?: string } };
  }>('create order', ordersUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': PAYMENT_MEDIA_TYPE,
      Accept: PAYMENT_MEDIA_TYPE,
    },
    body: JSON.stringify({
      action: 'PURCHASE',
      amount: { currencyCode: input.currencyCode, value: input.amountMinor },
      emailAddress: input.email,
      billingAddress: input.billingAddress,
      merchantOrderReference: input.merchantOrderReference,
      language: input.language,
      merchantAttributes: {
        redirectUrl: input.redirectUrl,
        cancelUrl: input.cancelUrl,
        skipConfirmationPage: true,
      },
    }),
  });

  const orderRef = data.reference;
  const paymentUrl = data._links?.payment?.href;
  if (!orderRef || !paymentUrl) {
    throw new Error('N-Genius create order response missing reference or payment URL');
  }
  return { orderRef, paymentUrl };
}

function mapStateToStatus(state: string | undefined): NGeniusOrderStatus {
  const value = (state || '').toUpperCase();
  if (value.includes('3DS')) return 'AWAIT_3DS';

  switch (value) {
    case 'STARTED':
    case 'PURCHASED':
    case 'CAPTURED':
      return value;
    case 'FAILED':
    case 'CLOSED':
      return 'FAILED';
    case 'CANCELLED':
    case 'REVERSED':
      return 'CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

function isPaidStatus(status: NGeniusOrderStatus): boolean {
  return status === 'PURCHASED' || status === 'CAPTURED';
}

export async function getOrderStatus(orderRef: string): Promise<NGeniusOrderStatusResult> {
  if (!isValidOrderRef(orderRef)) {
    throw new Error('Invalid N-Genius order reference');
  }

  const token = await getAccessToken();
  const data = await sendRequest<{
    merchantOrderReference?: string;
    amount?: { value?: number; currencyCode?: string };
    _embedded?: { payment?: Array<{ state?: string }> };
  }>('get order', `${ordersUrl()}/${orderRef}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: PAYMENT_MEDIA_TYPE,
    },
  });

  const statuses = (data._embedded?.payment ?? []).map((payment) => mapStateToStatus(payment.state));
  const paidStatus = statuses.find(isPaidStatus);

  return {
    status: paidStatus ?? statuses.at(-1) ?? 'UNKNOWN',
    paid: paidStatus !== undefined,
    amountMinor: data.amount?.value,
    currencyCode: data.amount?.currencyCode,
    merchantOrderReference: data.merchantOrderReference,
  };
}
