import { getOrderStatus, type NGeniusOrderStatus } from './ngenius';
import { createDraftOrder, findDraftOrderByTag, ShopifyRejectedError } from './shopify-admin';
import { emirateLabel } from './checkout-types';
import {
  claimPayment,
  getPayment,
  markAmountMismatch,
  markFulfilled,
  recordClaimError,
  releaseClaim,
  type PaymentRecord,
  type ShopifyOrderRef,
} from './payment-store';

export type FulfilmentResult =
  | { outcome: 'fulfilled'; shopifyOrder: ShopifyOrderRef }
  | { outcome: 'in_progress' }
  | { outcome: 'not_paid'; status: NGeniusOrderStatus }
  | { outcome: 'unknown_ref' }
  | { outcome: 'amount_mismatch' };

function refTag(orderRef: string): string {
  return `ref:${orderRef}`;
}

function buildOrderInput(payment: PaymentRecord) {
  const { customer, shipping, lines } = payment;
  return {
    lineItems: lines.map((line) => ({
      variantId: line.merchandiseId,
      quantity: line.quantity,
      title: line.productTitle,
      price: line.unitPrice,
    })),
    email: customer.email,
    phone: customer.phone,
    shippingAddress: {
      firstName: customer.firstName,
      lastName: customer.lastName,
      address1: shipping.address1,
      address2: shipping.address2 || '',
      city: shipping.city,
      province: emirateLabel(shipping.emirate),
      country: shipping.country || 'AE',
      zip: shipping.zip || '',
      phone: customer.phone,
    },
    note: `N-Genius ref: ${payment._id} · ${payment.merchantOrderReference}`,
    currencyCode: payment.currencyCode,
    tags: ['n-genius', 'headless-checkout', refTag(payment._id)],
    shippingLine: {
      title: payment.shippingMinor > 0 ? 'Delivery' : 'Free delivery',
      price: (payment.shippingMinor / 100).toFixed(2),
    },
  };
}

export async function fulfilPayment(orderRef: string): Promise<FulfilmentResult> {
  const payment = await getPayment(orderRef);
  if (!payment) {
    return { outcome: 'unknown_ref' };
  }

  if (payment.status === 'fulfilled' && payment.shopifyOrder) {
    return { outcome: 'fulfilled', shopifyOrder: payment.shopifyOrder };
  }
  if (payment.status === 'amount_mismatch') {
    return { outcome: 'amount_mismatch' };
  }

  const status = await getOrderStatus(orderRef);
  if (!status.paid) {
    return { outcome: 'not_paid', status: status.status };
  }

  const amountMatches =
    status.amountMinor === payment.totalMinor &&
    status.currencyCode === payment.currencyCode &&
    status.merchantOrderReference === payment.merchantOrderReference;

  if (!amountMatches) {
    const detail =
      `Expected ${payment.totalMinor} ${payment.currencyCode} (${payment.merchantOrderReference}), ` +
      `N-Genius reports ${status.amountMinor} ${status.currencyCode} (${status.merchantOrderReference})`;
    console.error('[payment] Amount mismatch — order NOT created', orderRef, detail);
    await markAmountMismatch(orderRef, detail);
    return { outcome: 'amount_mismatch' };
  }

  const claimed = await claimPayment(orderRef);
  if (!claimed) {
    const latest = await getPayment(orderRef);
    if (latest?.status === 'fulfilled' && latest.shopifyOrder) {
      return { outcome: 'fulfilled', shopifyOrder: latest.shopifyOrder };
    }
    return { outcome: 'in_progress' };
  }

  let shopifyOrder: ShopifyOrderRef;
  try {
    let existing: ShopifyOrderRef | null;
    try {
      existing = await findDraftOrderByTag(refTag(orderRef));
    } catch (error) {
      throw new ShopifyRejectedError(error instanceof Error ? error.message : String(error));
    }
    const order = existing ?? (await createDraftOrder(buildOrderInput(claimed)));
    shopifyOrder = { id: order.id, name: order.name };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[payment] Shopify order creation failed', orderRef, message);
    if (error instanceof ShopifyRejectedError) {
      await releaseClaim(orderRef, message);
    } else {
      await recordClaimError(orderRef, message);
    }
    throw error;
  }

  try {
    await markFulfilled(orderRef, shopifyOrder);
  } catch (error) {
    console.error(
      '[payment] Shopify order created but MongoDB update failed — will be matched by tag on retry',
      orderRef,
      shopifyOrder,
      error
    );
  }
  return { outcome: 'fulfilled', shopifyOrder };
}
