import { decimalToMinor } from './money';
import { clearShopifyAdminToken, getShopifyAdminToken } from './shopify-admin-token';
import { errorMessage } from './utils';

export interface DraftOrderLineItem {
  variantId: string;
  quantity: number;
  price: string;
}

export interface DraftOrderAddress {
  firstName: string;
  lastName: string;
  address1: string;
  address2: string;
  city: string;
  province: string;
  country: string;
  zip: string;
  phone: string;
}

export interface CreateDraftOrderInput {
  lineItems: DraftOrderLineItem[];
  email: string;
  shippingAddress: DraftOrderAddress;
  note: string;
  currencyCode: string;
  tags: string[];
  shippingLine: { title: string; price: string };
}

export interface ShopifyOrder {
  id: string;
  name: string;
}

export interface DraftOrder {
  id: string;
  name: string;
  totalMinor: number;
  currencyCode: string;
  order: ShopifyOrder | null;
}

interface DraftOrderNode {
  id: string;
  name: string;
  tags: string[];
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  order: ShopifyOrder | null;
}

interface DraftOrderPayload {
  draftOrder: DraftOrderNode | null;
  userErrors: Array<{ message: string }>;
}

function adminEndpoint(): string {
  const domain = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN;
  const version = process.env.SHOPIFY_API_VERSION || '2024-01';
  if (!domain) {
    throw new Error('NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN is not configured');
  }
  return `https://${domain}/admin/api/${version}/graphql.json`;
}

const DRAFT_ORDER_FIELDS = `
  id
  name
  tags
  totalPriceSet {
    shopMoney {
      amount
      currencyCode
    }
  }
  order {
    id
    name
  }
`;

const DRAFT_ORDER_CREATE = `
  mutation draftOrderCreate($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder {
        ${DRAFT_ORDER_FIELDS}
      }
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_ORDER_COMPLETE = `
  mutation draftOrderComplete($id: ID!) {
    draftOrderComplete(id: $id) {
      draftOrder {
        ${DRAFT_ORDER_FIELDS}
      }
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_ORDER_BY_ID = `
  query draftOrderById($id: ID!) {
    draftOrder(id: $id) {
      ${DRAFT_ORDER_FIELDS}
    }
  }
`;

const DRAFT_ORDERS_BY_TAG = `
  query draftOrdersByTag($query: String!) {
    draftOrders(first: 5, query: $query) {
      nodes {
        ${DRAFT_ORDER_FIELDS}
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
    throw new ShopifyRejectedError(errorMessage(error));
  }
}

async function requireAdminToken(): Promise<string> {
  const token = await adminToken();
  if (!token) {
    throw new ShopifyRejectedError('Shopify admin credentials are not configured');
  }
  return token;
}

async function adminRequest<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const url = adminEndpoint();
  const token = await requireAdminToken();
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
    const freshToken = await requireAdminToken();
    if (freshToken !== token) {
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

function toDraftOrder(node: DraftOrderNode): DraftOrder {
  const money = node.totalPriceSet.shopMoney;
  return {
    id: node.id,
    name: node.name,
    totalMinor: decimalToMinor(money.amount),
    currencyCode: money.currencyCode,
    order: node.order,
  };
}

function userErrorMessage(payload: DraftOrderPayload | null): string {
  return (payload?.userErrors ?? []).map((error) => error.message).join('; ');
}

function developmentPlaceholder(currencyCode: string): DraftOrder {
  const placeholder = { id: `gid://shopify/Order/DEV_${Date.now()}`, name: '#DEV-LOCAL' };
  return { ...placeholder, totalMinor: 0, currencyCode, order: placeholder };
}

export async function getDraftOrder(id: string): Promise<DraftOrder | null> {
  const data = await adminRequest<{ draftOrder: DraftOrderNode | null }>(DRAFT_ORDER_BY_ID, { id });
  return data.draftOrder ? toDraftOrder(data.draftOrder) : null;
}

export async function findDraftOrderByTag(tag: string): Promise<DraftOrder | null> {
  if (!(await adminToken())) return null;

  const data = await adminRequest<{ draftOrders: { nodes: DraftOrderNode[] } }>(
    DRAFT_ORDERS_BY_TAG,
    { query: `tag:'${tag}'` }
  );
  const matches = data.draftOrders.nodes.filter((node) => node.tags.includes(tag));
  const match = matches.find((node) => node.order) ?? matches[0];
  return match ? toDraftOrder(match) : null;
}

export async function createDraftOrder(input: CreateDraftOrderInput): Promise<DraftOrder> {
  if (process.env.NODE_ENV === 'development' && !(await adminToken())) {
    return developmentPlaceholder(input.currencyCode);
  }

  const data = await adminRequest<{ draftOrderCreate: DraftOrderPayload | null }>(
    DRAFT_ORDER_CREATE,
    {
      input: {
        email: input.email,
        note: input.note,
        tags: input.tags,
        lineItems: input.lineItems.map(({ variantId, quantity, price }) => ({
          variantId,
          quantity,
          priceOverride: { amount: price, currencyCode: input.currencyCode },
        })),
        shippingAddress: input.shippingAddress,
        billingAddress: input.shippingAddress,
        shippingLine: input.shippingLine,
        taxExempt: false,
      },
    }
  );

  const userErrors = userErrorMessage(data.draftOrderCreate);
  if (userErrors) {
    throw new ShopifyRejectedError(userErrors);
  }

  const draft = data.draftOrderCreate?.draftOrder;
  if (!draft) {
    throw new Error('Shopify Admin draftOrderCreate returned no draft order');
  }
  return toDraftOrder(draft);
}

export async function completeDraftOrder(id: string): Promise<ShopifyOrder> {
  const data = await adminRequest<{ draftOrderComplete: DraftOrderPayload | null }>(
    DRAFT_ORDER_COMPLETE,
    { id }
  );

  const order =
    data.draftOrderComplete?.draftOrder?.order ?? (await getDraftOrder(id))?.order;
  if (order) return order;

  const userErrors = userErrorMessage(data.draftOrderComplete);
  if (userErrors) {
    throw new ShopifyRejectedError(userErrors);
  }
  throw new Error('Shopify Admin draftOrderComplete returned no order');
}
