function retailKey(brand, reference) {
  const maker = brand?.trim().toLowerCase();
  const ref = reference?.trim().toLowerCase();
  return maker && ref ? JSON.stringify([maker, ref]) : null;
}

export function retailPrices({ retail, available }) {
  const prices = new Map();
  function add(brand, reference, amount) {
    const key = retailKey(brand, reference);
    const cents = Math.round(amount * 100);
    if (key && typeof amount === 'number' && Number.isSafeInteger(cents) && cents >= 0 && !prices.has(key)) {
      prices.set(key, cents);
    }
  }
  // The dedicated retail data lists current prices before historical prices.
  for (const row of retail) add(row.brand, row.reference, row.price);
  for (const row of available) add(row.brand, row.ref, row.list_price);
  return prices;
}

export const retailValue = (watch, prices) => prices.get(retailKey(watch.brand, watch.reference));

export function collectionValue(watches, prices) {
  let missing = 0;
  let total = 0n;
  const values = watches.map(watch => {
    if (watch.estimate != null) {
      total += BigInt(watch.estimate);
      return { cents: watch.estimate, label: 'Personal estimate' };
    }
    const retail = retailValue(watch, prices);
    if (retail != null) {
      total += BigInt(retail);
      return { cents: retail, label: 'Retail price' };
    }
    if (watch.purchase != null) {
      total += BigInt(watch.purchase);
      return { cents: watch.purchase, label: 'Purchase price' };
    }
    missing++;
    return { cents: null, label: 'Add value' };
  });
  return { total: missing === watches.length ? null : total, missing, values };
}

const wholeDollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 0
});

export function formatValue(cents) {
  const value = BigInt(cents);
  const remainder = value % 100n;
  return wholeDollars.format(value / 100n) + (remainder ? '.' + String(remainder).padStart(2, '0') : '');
}
