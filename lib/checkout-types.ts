export interface CheckoutRequestItem {
  merchandiseId: string;
  quantity: number;
}

export interface CheckoutCustomer {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

export interface CheckoutShippingAddress {
  address1: string;
  address2?: string;
  city: string;
  emirate: string;
  country?: string;
  zip?: string;
}

export interface CheckoutRequest {
  items: CheckoutRequestItem[];
  customer: CheckoutCustomer;
  shipping: CheckoutShippingAddress;
  locale?: string;
}

export interface PricedLine {
  merchandiseId: string;
  quantity: number;
  productTitle: string;
  variantTitle: string;
  unitPrice: string;
  currencyCode: string;
}

export const EMIRATE_LABELS: Record<string, string> = {
  'abu-dhabi': 'Abu Dhabi',
  dubai: 'Dubai',
  sharjah: 'Sharjah',
  ajman: 'Ajman',
  uaq: 'Umm Al Quwain',
  rak: 'Ras Al Khaimah',
  fujairah: 'Fujairah',
};

export function emirateLabel(emirate: string): string {
  return EMIRATE_LABELS[emirate] || emirate;
}

const FREE_SHIPPING_THRESHOLD = 500;
const FLAT_SHIPPING_COST = 35;

export function shippingCostForSubtotal(subtotal: number): number {
  return subtotal > FREE_SHIPPING_THRESHOLD || subtotal === 0 ? 0 : FLAT_SHIPPING_COST;
}
