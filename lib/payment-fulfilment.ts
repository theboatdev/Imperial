import { emirateLabel } from './checkout-types';
import { minorToDecimal } from './money';
import {
  getOrderStatus,
  isSandbox,
  type NGeniusOrderStatus,
  type NGeniusOrderStatusResult,
} from './ngenius';
import {
  claimPayment,
  getPayment,
  markAmountMismatch,
  markFulfilled,
  recordClaimError,
  recordDraft,
  releaseClaim,
  type PaymentRecord,
} from './payment-store';
import {
  completeDraftOrder,
  createDraftOrder,
  findDraftOrderByTag,
  getDraftOrder,
  ShopifyRejectedError,
  type CreateDraftOrderInput,
  type DraftOrder,
  type ShopifyOrder,
} from './shopify-admin';
import { errorMessage } from './utils';

export type FulfilmentResult =
  | { outcome: 'fulfilled'; shopifyOrder: ShopifyOrder }
  | { outcome: 'in_progress' }
  | { outcome: 'not_paid'; status: NGeniusOrderStatus }
  | { outcome: 'unknown_ref' }
  | { outcome: 'amount_mismatch' };

const SANDBOX_TAG = 'TEST-SANDBOX';
const SANDBOX_NOTE = 'TEST PAYMENT (N-Genius sandbox, no money received). Do not ship. ';

function refTag(orderRef: string): string {
  return `ref:${orderRef}`;
}

function buildOrderInput(payment: PaymentRecord): CreateDraftOrderInput {
  const { customer, shipping, lines } = payment;
  const sandbox = isSandbox();
  return {
    lineItems: lines.map((line) => ({
      variantId: line.merchandiseId,
      quantity: line.quantity,
      price: line.unitPrice,
    })),
    email: customer.email,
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
    note:
      (sandbox ? SANDBOX_NOTE : '') +
      `N-Genius ref: ${payment._id} · ${payment.merchantOrderReference}`,
    currencyCode: payment.currencyCode,
    tags: [
      'n-genius',
      'headless-checkout',
      refTag(payment._id),
      ...(sandbox ? [SANDBOX_TAG] : []),
    ],
    shippingLine: {
      title: payment.shippingMinor > 0 ? 'Delivery' : 'Free delivery',
      price: minorToDecimal(payment.shippingMinor),
    },
  };
}

function matchesPayment(status: NGeniusOrderStatusResult, payment: PaymentRecord): boolean {
  return (
    status.amountMinor === payment.totalMinor &&
    status.currencyCode === payment.currencyCode &&
    status.merchantOrderReference === payment.merchantOrderReference
  );
}

async function rejectMismatch(orderRef: string, detail: string): Promise<FulfilmentResult> {
  console.error('[payment] Amount mismatch', orderRef, detail);
  await markAmountMismatch(orderRef, detail);
  return { outcome: 'amount_mismatch' };
}

async function findExistingDraft(payment: PaymentRecord): Promise<DraftOrder | null> {
  try {
    const savedDraft = payment.shopifyDraft && (await getDraftOrder(payment.shopifyDraft.id));
    return savedDraft || (await findDraftOrderByTag(refTag(payment._id)));
  } catch (error) {
    throw new ShopifyRejectedError(errorMessage(error));
  }
}

async function createAndRecordDraft(payment: PaymentRecord): Promise<DraftOrder> {
  const draft = await createDraftOrder(buildOrderInput(payment));
  try {
    await recordDraft(payment._id, { id: draft.id, name: draft.name });
  } catch (error) {
    console.error('[payment] Could not save Shopify draft', payment._id, draft.id, error);
  }
  return draft;
}

async function handleOrderError(orderRef: string, error: unknown): Promise<void> {
  const message = errorMessage(error);
  if (error instanceof ShopifyRejectedError) {
    await releaseClaim(orderRef, message);
  } else {
    await recordClaimError(orderRef, message);
  }
}

async function saveFulfilledOrder(orderRef: string, shopifyOrder: ShopifyOrder): Promise<void> {
  try {
    await markFulfilled(orderRef, shopifyOrder);
  } catch (error) {
    console.error('[payment] Could not save Shopify order', orderRef, shopifyOrder.id, error);
  }
}

async function createShopifyOrder(payment: PaymentRecord): Promise<FulfilmentResult> {
  const orderRef = payment._id;
  try {
    const draft = (await findExistingDraft(payment)) ?? (await createAndRecordDraft(payment));
    const totalMatches =
      draft.totalMinor === payment.totalMinor && draft.currencyCode === payment.currencyCode;

    if (!draft.order && !totalMatches) {
      return await rejectMismatch(
        orderRef,
        `Paid ${payment.totalMinor} ${payment.currencyCode}, ` +
          `Shopify draft ${draft.name} is ${draft.totalMinor} ${draft.currencyCode}`
      );
    }

    const shopifyOrder = draft.order ?? (await completeDraftOrder(draft.id));
    await saveFulfilledOrder(orderRef, shopifyOrder);
    return { outcome: 'fulfilled', shopifyOrder };
  } catch (error) {
    await handleOrderError(orderRef, error);
    throw error;
  }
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
  if (!matchesPayment(status, payment)) {
    return rejectMismatch(
      orderRef,
      `Expected ${payment.totalMinor} ${payment.currencyCode} (${payment.merchantOrderReference}), ` +
        `N-Genius reports ${status.amountMinor} ${status.currencyCode} (${status.merchantOrderReference})`
    );
  }

  const claimed = await claimPayment(orderRef);
  if (claimed) {
    return createShopifyOrder(claimed);
  }

  const latest = await getPayment(orderRef);
  return latest?.status === 'fulfilled' && latest.shopifyOrder
    ? { outcome: 'fulfilled', shopifyOrder: latest.shopifyOrder }
    : { outcome: 'in_progress' };
}
