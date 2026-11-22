import { NextResponse } from 'next/server';
import { createOrder } from '@/lib/ngenius';
import { routing } from '@/i18n/routing';
import { getSiteOrigin } from '@/lib/site-url';
import { CheckoutPricingError, priceCheckout } from '@/lib/checkout-pricing';
import { createPendingPayment } from '@/lib/payment-store';
import { readJsonObject } from '@/lib/request-body';
import { validateEmail } from '@/lib/utils';
import type { CheckoutCustomer, CheckoutShippingAddress } from '@/lib/checkout-types';

function cleanText(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function validateContact(body: Record<string, unknown>):
  | { customer: CheckoutCustomer; shipping: CheckoutShippingAddress }
  | { error: string } {
  const c = (body.customer || {}) as Record<string, unknown>;
  const s = (body.shipping || {}) as Record<string, unknown>;

  const customer: CheckoutCustomer = {
    firstName: cleanText(c.firstName, 80),
    lastName: cleanText(c.lastName, 80),
    email: cleanText(c.email, 254).toLowerCase(),
    phone: cleanText(c.phone, 40),
  };
  if (!customer.firstName || !customer.lastName || !customer.email || !customer.phone) {
    return { error: 'Contact details are required' };
  }
  if (!validateEmail(customer.email)) {
    return { error: 'Invalid email address' };
  }

  const shipping: CheckoutShippingAddress = {
    address1: cleanText(s.address1),
    address2: cleanText(s.address2),
    city: cleanText(s.city, 80),
    emirate: cleanText(s.emirate, 40),
    country: 'AE',
    zip: cleanText(s.zip, 20),
  };
  if (!shipping.address1 || !shipping.city || !shipping.emirate) {
    return { error: 'Delivery address is incomplete' };
  }

  return { customer, shipping };
}

function createMerchantReference(): string {
  const timestamp = Date.now().toString(36);
  const suffix = crypto.randomUUID().slice(0, 4);
  return `IMP-${timestamp}-${suffix}`.toUpperCase();
}

function resolveLocale(value: unknown): string {
  const locale = cleanText(value);
  return (routing.locales as readonly string[]).includes(locale) ? locale : routing.defaultLocale;
}

export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (!body) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const contact = validateContact(body);
  if ('error' in contact) {
    return NextResponse.json({ error: contact.error }, { status: 400 });
  }

  const locale = resolveLocale(body.locale);

  try {
    const totals = await priceCheckout(body.items);

    const origin = getSiteOrigin(request.url);
    const merchantOrderReference = createMerchantReference();

    const order = await createOrder({
      amountMinor: totals.totalMinor,
      currencyCode: totals.currencyCode,
      email: contact.customer.email,
      billingAddress: {
        firstName: contact.customer.firstName,
        lastName: contact.customer.lastName,
        address1: contact.shipping.address1,
        city: contact.shipping.city,
        countryCode: 'AE',
      },
      redirectUrl: `${origin}/${locale}/checkout/success`,
      cancelUrl: `${origin}/${locale}/checkout/cancel`,
      merchantOrderReference,
      language: locale === 'ar' ? 'ar' : 'en',
    });

    await createPendingPayment({
      _id: order.orderRef,
      merchantOrderReference,
      lines: totals.lines,
      customer: contact.customer,
      shipping: contact.shipping,
      currencyCode: totals.currencyCode,
      subtotalMinor: totals.subtotalMinor,
      shippingMinor: totals.shippingMinor,
      totalMinor: totals.totalMinor,
      locale,
    });

    return NextResponse.json({
      paymentUrl: order.paymentUrl,
      orderRef: order.orderRef,
    });
  } catch (error) {
    if (error instanceof CheckoutPricingError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[payment/create-order]', error);
    return NextResponse.json(
      { error: 'We could not start the payment. Please try again.' },
      { status: 500 }
    );
  }
}
