import { NextResponse } from 'next/server';
import { isValidOrderRef } from '@/lib/ngenius';
import { fulfilPayment } from '@/lib/payment-fulfilment';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { orderRef?: unknown };
  const orderRef = typeof body.orderRef === 'string' ? body.orderRef.trim() : '';

  if (!orderRef || !isValidOrderRef(orderRef)) {
    return NextResponse.json({ ok: false, error: 'Invalid order reference' }, { status: 400 });
  }

  try {
    const result = await fulfilPayment(orderRef);

    switch (result.outcome) {
      case 'fulfilled':
        return NextResponse.json({
          ok: true,
          paid: true,
          orderName: result.shopifyOrder.name,
        });
      case 'in_progress':
        return NextResponse.json({ ok: true, paid: true, orderName: null });
      case 'not_paid':
        return NextResponse.json(
          { ok: false, paid: false, status: result.status, error: 'Payment not confirmed' },
          { status: 402 }
        );
      case 'unknown_ref':
        return NextResponse.json({ ok: false, error: 'Order not found' }, { status: 404 });
      case 'amount_mismatch':
        return NextResponse.json(
          {
            ok: false,
            paid: true,
            error: 'We received your payment but need to review your order. Our team will contact you.',
          },
          { status: 409 }
        );
    }
  } catch (error) {
    console.error('[payment/verify-order]', orderRef, error);
    return NextResponse.json(
      { ok: false, error: 'We could not confirm your order yet. Please refresh in a moment.' },
      { status: 500 }
    );
  }
}
