import { getDb } from './mongodb';
import type { CheckoutCustomer, CheckoutShippingAddress, PricedLine } from './checkout-types';
import type { ShopifyOrder } from './shopify-admin';

export type PaymentStatus = 'pending' | 'processing' | 'fulfilled' | 'amount_mismatch';

export interface PaymentRecord {
  _id: string;
  merchantOrderReference: string;
  status: PaymentStatus;
  lines: PricedLine[];
  customer: CheckoutCustomer;
  shipping: CheckoutShippingAddress;
  currencyCode: string;
  subtotalMinor: number;
  shippingMinor: number;
  totalMinor: number;
  locale: string;
  shopifyDraft?: ShopifyOrder;
  shopifyOrder?: ShopifyOrder;
  lastError?: string;
  claimedAt?: Date;
  fulfilledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const STALE_CLAIM_MS = 2 * 60 * 1000;
const MAX_ERROR_LENGTH = 500;

async function collection() {
  const db = await getDb();
  return db.collection<PaymentRecord>('payments');
}

export async function createPendingPayment(
  record: Omit<PaymentRecord, 'status' | 'createdAt' | 'updatedAt'>
): Promise<void> {
  const now = new Date();
  const col = await collection();
  await col.insertOne({ ...record, status: 'pending', createdAt: now, updatedAt: now });
}

export async function getPayment(ref: string): Promise<PaymentRecord | null> {
  const col = await collection();
  return col.findOne({ _id: ref });
}

export async function claimPayment(ref: string): Promise<PaymentRecord | null> {
  const col = await collection();
  const now = new Date();
  return col.findOneAndUpdate(
    {
      _id: ref,
      $or: [
        { status: 'pending' },
        { status: 'processing', claimedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
      ],
    },
    { $set: { status: 'processing', claimedAt: now, updatedAt: now } },
    { returnDocument: 'after' }
  );
}

export async function markFulfilled(ref: string, shopifyOrder: ShopifyOrder): Promise<void> {
  const col = await collection();
  const now = new Date();
  await col.updateOne(
    { _id: ref },
    {
      $set: { status: 'fulfilled', shopifyOrder, fulfilledAt: now, updatedAt: now },
      $unset: { lastError: '', claimedAt: '' },
    }
  );
}

export async function releaseClaim(ref: string, error: string): Promise<void> {
  const col = await collection();
  await col.updateOne(
    { _id: ref, status: 'processing' },
    {
      $set: { status: 'pending', lastError: error.slice(0, MAX_ERROR_LENGTH), updatedAt: new Date() },
      $unset: { claimedAt: '' },
    }
  );
}

export async function recordDraft(ref: string, shopifyDraft: ShopifyOrder): Promise<void> {
  const col = await collection();
  await col.updateOne({ _id: ref }, { $set: { shopifyDraft, updatedAt: new Date() } });
}

export async function recordClaimError(ref: string, error: string): Promise<void> {
  const col = await collection();
  await col.updateOne(
    { _id: ref, status: 'processing' },
    { $set: { lastError: error.slice(0, MAX_ERROR_LENGTH), updatedAt: new Date() } }
  );
}

export async function markAmountMismatch(ref: string, detail: string): Promise<void> {
  const col = await collection();
  await col.updateOne(
    { _id: ref, status: { $ne: 'fulfilled' } },
    {
      $set: {
        status: 'amount_mismatch',
        lastError: detail.slice(0, MAX_ERROR_LENGTH),
        updatedAt: new Date(),
      },
    }
  );
}
