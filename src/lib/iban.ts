export function parseIban(text: string) {
  const iban = text.toUpperCase().replace(/\s/g, '');
  if (!/^GE\d{2}[A-Z]{2}\d{16}$/.test(iban)) return null;
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return BigInt(digits) % 97n === 1n ? iban : null;
}
