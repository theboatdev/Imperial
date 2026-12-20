export function decimalToMinor(amount: string): number {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid amount "${amount}"`);
  }
  const [whole, frac = ''] = trimmed.split('.');
  const fils = (frac + '00').slice(0, 2);
  const roundUp = Number(frac[2] ?? 0) >= 5;
  return Number(whole) * 100 + Number(fils) + (roundUp ? 1 : 0);
}

export function minorToDecimal(minor: number): string {
  return (minor / 100).toFixed(2);
}
