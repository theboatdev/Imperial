import { NextResponse } from 'next/server';
import { isValidOrderRef } from '@/lib/ngenius';
import { fulfilPayment } from '@/lib/payment-fulfilment';
import { readJsonObject } from '@/lib/request-body';

function findOrderRef(body: Record<string, unknown> | null): string | undefined {
  const order = body?.order as { reference?: unknown } | null | undefined;
  return [body?.orderReference, body?.orderRef, body?.reference, order?.reference].find(
    (candidate): candidate is string =>
      typeof candidate === 'string' && isValidOrderRef(candidate)
  );
}

export async function POST(request: Request) {
  const orderRef = findOrderRef(await readJsonObject(request));

  if (!orderRef) {
    console.warn('[payment/webhook] No valid order reference');
    return NextResponse.json({ received: true, skipped: true, reason: 'no_order_ref' });
  }

  try {
    const result = await fulfilPayment(orderRef);
    return NextResponse.json({ received: true, outcome: result.outcome });
  } catch (error) {
    console.error('[payment/webhook]', orderRef, error);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
