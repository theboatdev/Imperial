import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { isValidOrderRef } from '@/lib/ngenius';
import { fulfilPayment } from '@/lib/payment-fulfilment';
import { readJsonObject } from '@/lib/request-body';

const SECRET_HEADER = 'x-webhook-secret';

type SecretCheck = 'ok' | 'denied' | 'not_configured';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function checkSecret(request: Request): SecretCheck {
  const secret = process.env.NGENIUS_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return process.env.NODE_ENV === 'production' ? 'not_configured' : 'ok';
  }
  const received = request.headers.get(SECRET_HEADER)?.trim() ?? '';
  return timingSafeEqual(digest(received), digest(secret)) ? 'ok' : 'denied';
}

function findOrderRef(body: Record<string, unknown> | null): string | undefined {
  const order = body?.order as { reference?: unknown } | null | undefined;
  return [body?.orderReference, body?.orderRef, body?.reference, order?.reference].find(
    (candidate): candidate is string =>
      typeof candidate === 'string' && isValidOrderRef(candidate)
  );
}

export async function POST(request: Request) {
  const secretCheck = checkSecret(request);
  if (secretCheck === 'not_configured') {
    console.error('[payment/webhook] NGENIUS_WEBHOOK_SECRET is not configured');
    return NextResponse.json({ error: 'Webhook is not configured' }, { status: 503 });
  }
  if (secretCheck === 'denied') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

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
