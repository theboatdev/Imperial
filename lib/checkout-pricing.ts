import { shopifyFetch } from './shopify';
import {
  shippingCostForSubtotal,
  type CheckoutRequestItem,
  type PricedLine,
} from './checkout-types';

const CHECKOUT_CURRENCY = 'AED';

const MAX_LINES = 50;
const MAX_QUANTITY_PER_LINE = 999;

const VARIANTS_QUERY = `
  query CheckoutVariants($ids: [ID!]!) @inContext(country: AE) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        title
        availableForSale
        price {
          amount
          currencyCode
        }
        product {
          title
        }
      }
    }
  }
`;

interface VariantNode {
  id: string;
  title: string;
  availableForSale: boolean;
  price: { amount: string; currencyCode: string };
  product: { title: string };
}

export interface CheckoutTotals {
  lines: PricedLine[];
  currencyCode: string;
  subtotalMinor: number;
  shippingMinor: number;
  totalMinor: number;
}

export class CheckoutPricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckoutPricingError';
  }
}

function decimalToMinor(amount: string): number {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new CheckoutPricingError(`Invalid price "${amount}"`);
  }
  const [whole, frac = ''] = trimmed.split('.');
  const fils = (frac + '00').slice(0, 2);
  const rest = frac.slice(2);
  let minor = parseInt(whole, 10) * 100 + parseInt(fils, 10);
  if (rest && parseInt(rest[0], 10) >= 5) minor += 1;
  return minor;
}

function minorToDecimal(minor: number): string {
  return (minor / 100).toFixed(2);
}

function normaliseItems(items: unknown): CheckoutRequestItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new CheckoutPricingError('Cart is empty');
  }

  const merged = new Map<string, number>();
  for (const raw of items) {
    const item = raw as Partial<CheckoutRequestItem> | null;
    const id = typeof item?.merchandiseId === 'string' ? item.merchandiseId.trim() : '';
    const qty = item?.quantity;
    if (!id.startsWith('gid://shopify/ProductVariant/')) {
      throw new CheckoutPricingError('Invalid cart line item');
    }
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) {
      throw new CheckoutPricingError('Invalid cart quantity');
    }
    merged.set(id, (merged.get(id) || 0) + qty);
  }

  if (merged.size > MAX_LINES) {
    throw new CheckoutPricingError('Too many items in cart');
  }
  for (const qty of merged.values()) {
    if (qty > MAX_QUANTITY_PER_LINE) {
      throw new CheckoutPricingError('Quantity too large — please send a bulk enquiry');
    }
  }

  return [...merged.entries()].map(([merchandiseId, quantity]) => ({ merchandiseId, quantity }));
}

export async function priceCheckout(rawItems: unknown): Promise<CheckoutTotals> {
  const items = normaliseItems(rawItems);

  const data = await shopifyFetch<{ nodes: Array<VariantNode | null> }>({
    query: VARIANTS_QUERY,
    variables: { ids: items.map((i) => i.merchandiseId) },
    cache: 'no-store',
  });

  const byId = new Map<string, VariantNode>();
  for (const node of data.nodes || []) {
    if (node?.id) byId.set(node.id, node);
  }

  const lines: PricedLine[] = [];
  let subtotalMinor = 0;

  for (const item of items) {
    const variant = byId.get(item.merchandiseId);
    if (!variant) {
      throw new CheckoutPricingError('An item in your cart is no longer available');
    }
    if (!variant.availableForSale) {
      throw new CheckoutPricingError(`"${variant.product.title}" is out of stock`);
    }
    if (variant.price.currencyCode !== CHECKOUT_CURRENCY) {
      throw new CheckoutPricingError('Unexpected currency for an item in your cart');
    }

    const unitMinor = decimalToMinor(variant.price.amount);
    if (unitMinor === 0 || unitMinor === 100) {
      throw new CheckoutPricingError(
        `"${variant.product.title}" is price on request — please send an enquiry`
      );
    }

    subtotalMinor += unitMinor * item.quantity;
    lines.push({
      merchandiseId: variant.id,
      quantity: item.quantity,
      productTitle: variant.product.title,
      variantTitle: variant.title,
      unitPrice: minorToDecimal(unitMinor),
      currencyCode: variant.price.currencyCode,
    });
  }

  const shippingMinor = shippingCostForSubtotal(subtotalMinor / 100) * 100;
  const totalMinor = subtotalMinor + shippingMinor;

  if (totalMinor <= 0) {
    throw new CheckoutPricingError('Order total must be greater than zero');
  }

  return {
    lines,
    currencyCode: CHECKOUT_CURRENCY,
    subtotalMinor,
    shippingMinor,
    totalMinor,
  };
}
