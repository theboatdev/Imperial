import { NextResponse } from 'next/server';
import { isValidOrderRef } from '@/lib/ngenius';
import { fulfilPayment } from '@/lib/payment-fulfilment';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  const eventName =
    (typeof body.eventName === 'string' && body.eventName) ||
    (typeof body.event === 'string' && body.event) ||
    '';

  const order = body.order as { reference?: unknown } | undefined;
  const candidates = [body.orderReference, body.orderRef, body.reference, order?.reference];
  const orderRef =
    (candidates.find((c) => typeof c === 'string' && isValidOrderRef(c)) as string | undefined) ||
    '';

  if (!orderRef) {
    console.warn('[payment/webhook] No valid order reference', { eventName });
    return NextResponse.json({ received: true, skipped: true, reason: 'no_order_ref' });
  }

  try {
    const result = await fulfilPayment(orderRef);
    if (result.outcome === 'unknown_ref' || result.outcome === 'amount_mismatch') {
      console.warn('[payment/webhook]', result.outcome, orderRef, { eventName });
    }
    return NextResponse.json({ received: true, outcome: result.outcome });
  } catch (error) {
    console.error('[payment/webhook]', orderRef, error);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
