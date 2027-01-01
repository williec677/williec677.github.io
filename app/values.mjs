// vault-app-file-version:54
export function collectionValue(watches, prices) {
  let missing = 0;
  let total = 0n;
  const values = watches.map(watch => {
    if (watch.estimate != null) {
      total += BigInt(watch.estimate);
      return { cents: watch.estimate, label: 'Personal estimate' };
    }
    const tracked = prices?.forWatch(watch)?.value;
    if (tracked) {
      total += BigInt(tracked.cents);
      return tracked;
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
