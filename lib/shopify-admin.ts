/**
 * Shopify Admin API helpers (server-side only).
 * Used after N-Genius payment confirmation to create a Draft Order.
 */

import { clearShopifyAdminToken, getShopifyAdminToken } from './shopify-admin-token';

export interface DraftOrderLineItem {
  variantId: string;
  quantity: number;
  /** Optional title fallback when variant is unknown */
  title?: string;
  price?: string;
}

export interface DraftOrderAddress {
  firstName: string;
  lastName: string;
  address1: string;
  address2?: string;
  city: string;
  province: string;
  country: string;
  zip?: string;
  phone?: string;
}

export interface CreateDraftOrderInput {
  lineItems: DraftOrderLineItem[];
  email: string;
  phone?: string;
  shippingAddress: DraftOrderAddress;
  billingAddress?: DraftOrderAddress;
  note: string;
  /** ISO currency code from cart (AED, USD, …) — informational; Admin uses shop/variant currency */
  currencyCode?: string;
  tags?: string[];
  shippingLine?: { title: string; price: string };
}

export interface CreateDraftOrderResult {
  id: string;
  name: string;
  invoiceUrl: string | null;
  stub: boolean;
}

function adminEndpoint(): string {
  const domain = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN;
  const version = process.env.SHOPIFY_API_VERSION || '2024-01';
  if (!domain) {
    throw new Error('NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN is not configured');
  }
  return `https://${domain}/admin/api/${version}/graphql.json`;
}

const DRAFT_ORDER_CREATE = `
  mutation draftOrderCreate($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder {
        id
        name
        invoiceUrl
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const DRAFT_ORDERS_BY_TAG = `
  query draftOrdersByTag($query: String!) {
    draftOrders(first: 5, query: $query) {
      nodes {
        id
        name
        tags
      }
    }
  }
`;

const REQUEST_TIMEOUT_MS = 15_000;
const REJECTED_CODES = ['THROTTLED', 'ACCESS_DENIED'];

export class ShopifyRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShopifyRejectedError';
  }
}

async function adminToken(): Promise<string | null> {
  try {
    return await getShopifyAdminToken();
  } catch (error) {
    throw new ShopifyRejectedError(error instanceof Error ? error.message : String(error));
  }
}

async function adminRequest<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>
): Promise<T> {
  const url = adminEndpoint();
  const send = (accessToken: string) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': accessToken,
      },
      body: JSON.stringify({ query, variables }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  let response = await send(token);
  if (response.status === 401) {
    clearShopifyAdminToken();
    const freshToken = await adminToken();
    if (freshToken && freshToken !== token) {
      response = await send(freshToken);
    }
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const message = `Shopify Admin HTTP ${response.status}: ${body || response.statusText}`;
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new ShopifyRejectedError(message);
    }
    throw new Error(message);
  }

  const json = (await response.json()) as {
    data?: T;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
  };

  if (json.errors?.length) {
    const message = json.errors.map((e) => e.message).join('; ');
    if (json.errors.every((e) => REJECTED_CODES.includes(e.extensions?.code || ''))) {
      throw new ShopifyRejectedError(message);
    }
    throw new Error(message);
  }
  if (!json.data) {
    throw new Error('Shopify Admin returned no data');
  }
  return json.data;
}

export async function findDraftOrderByTag(
  tag: string
): Promise<{ id: string; name: string } | null> {
  const token = await adminToken();
  if (!token) return null;

  const data = await adminRequest<{
    draftOrders: { nodes: Array<{ id: string; name: string; tags: string[] }> };
  }>(token, DRAFT_ORDERS_BY_TAG, { query: `tag:'${tag}'` });

  return data.draftOrders.nodes.find((node) => node.tags.includes(tag)) ?? null;
}

/**
 * Create a Shopify Draft Order from paid checkout details.
 */
export async function createDraftOrder(
  input: CreateDraftOrderInput
): Promise<CreateDraftOrderResult> {
  const token = await adminToken();

  if (!token) {
    if (process.env.NODE_ENV !== 'development') {
      throw new ShopifyRejectedError('Shopify admin credentials are not configured');
    }
    console.warn(
      '[shopify-admin] Shopify admin credentials missing — stubbing draftOrderCreate (development only)'
    );
    return {
      id: `gid://shopify/DraftOrder/DEV_${Date.now()}`,
      name: '#DEV-LOCAL',
      invoiceUrl: null,
      stub: true,
    };
  }

  const lineItems = input.lineItems.map((item) => {
    // Prefer variant ID for real inventory linkage
    if (item.variantId?.startsWith('gid://')) {
      return {
        variantId: item.variantId,
        quantity: item.quantity,
      };
    }
    return {
      title: item.title || 'Item',
      originalUnitPrice: item.price || '0.00',
      quantity: item.quantity,
    };
  });

  const shipping = {
    firstName: input.shippingAddress.firstName,
    lastName: input.shippingAddress.lastName,
    address1: input.shippingAddress.address1,
    address2: input.shippingAddress.address2 || '',
    city: input.shippingAddress.city,
    province: input.shippingAddress.province,
    country: input.shippingAddress.country || 'AE',
    zip: input.shippingAddress.zip || '',
    phone: input.shippingAddress.phone || input.phone || '',
  };

  const variables = {
    input: {
      email: input.email,
      note: input.note,
      tags: input.tags || ['n-genius', 'headless-checkout'],
      lineItems,
      shippingAddress: shipping,
      billingAddress: input.billingAddress
        ? {
            firstName: input.billingAddress.firstName,
            lastName: input.billingAddress.lastName,
            address1: input.billingAddress.address1,
            address2: input.billingAddress.address2 || '',
            city: input.billingAddress.city,
            province: input.billingAddress.province,
            country: input.billingAddress.country || 'AE',
            zip: input.billingAddress.zip || '',
            phone: input.billingAddress.phone || input.phone || '',
          }
        : shipping,
      taxExempt: false,
      ...(input.shippingLine ? { shippingLine: input.shippingLine } : {}),
    },
  };

  const json = await adminRequest<{
    draftOrderCreate?: {
      draftOrder?: { id: string; name: string; invoiceUrl?: string | null };
      userErrors?: Array<{ field?: string[]; message: string }>;
    };
  }>(token, DRAFT_ORDER_CREATE, variables);

  const payload = json.draftOrderCreate;
  const userErrors = payload?.userErrors || [];
  if (userErrors.length) {
    throw new ShopifyRejectedError(userErrors.map((e) => e.message).join('; '));
  }

  const draft = payload?.draftOrder;
  if (!draft?.id) {
    throw new Error('Shopify Admin draftOrderCreate returned no draft order');
  }

  return {
    id: draft.id,
    name: draft.name,
    invoiceUrl: draft.invoiceUrl ?? null,
    stub: false,
  };
}
