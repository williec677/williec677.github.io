const day = 86400000;
const identity = row => row.source_url.replace(/\/$/, '');
const tier = row => row.price_type === 'msrp' ? 'retail' : row.price_type;
const newest = (a,b) => b.observed_date.localeCompare(a.observed_date);
const cents = row => Math.round(row.price_usd * 100);

function quantile(values, fraction) {
  const index = (values.length - 1) * fraction;
  const left = Math.floor(index);
  return values[left] + (values[Math.ceil(index)] - values[left]) * (index - left);
}

function stats(rows) {
  if (!rows.length) return { kept: [], count: 0 };
  const amounts = rows.map(cents).sort((a,b) => a-b);
  const center = quantile(amounts, .5);
  const mad = quantile(amounts.map(x => Math.abs(x-center)).sort((a,b) => a-b), .5);
  const q1 = quantile(amounts,.25), q3 = quantile(amounts,.75);
  const fence = 1.5 * (q3-q1);
  const kept = rows.filter(row => {
    const x = cents(row);
    if (rows.length < 3) return true;
    if (!mad) return x === center;
    return Math.abs(x-center) <= 3.5 * 1.4826 * mad && x >= q1-fence && x <= q3+fence;
  });
  const prices = kept.map(cents).sort((a,b) => a-b);
  return { kept, count: kept.length, ...(kept.length >= 3 && {
    median: Math.round(quantile(prices,.5)), low: prices[0], high: prices.at(-1)
  }) };
}

// Reconstruct both snapshots from dated evidence. A relisted URL contributes once.
function snapshot(rows, date, failed) {
  const seen = new Set(), groups = new Map();
  const retail = rows.find(r => tier(r) === 'retail' && Date.parse(r.observed_date) <= date);
  for (const row of rows) {
    const age = date - Date.parse(row.observed_date);
    if (age < 0 || seen.has(identity(row))) continue;
    seen.add(identity(row));
    const key = [row.id,tier(row),row.condition,row.buyer_premium].join('|');
    if (!groups.has(key)) groups.set(key, { rows: [], stale: [], sample: row });
    const group = groups.get(key);
    if (failed.includes(row.source_name) || age > 90*day) group.stale.push(row.source_name);
    else if (tier(row) === 'retail' || retail && cents(row) >= cents(retail)*.45) group.rows.push(row);
  }
  return groups;
}

export function summarize(history, failed = [], now = Date.now()) {
  const rows = [...history].sort(newest);
  const prior = snapshot(rows,now-7*day,[]);
  const result = [];
  for (const [key,group] of snapshot(rows,now,failed)) {
    const {kept,...values} = stats(group.rows);
    const previous = stats(prior.get(key)?.rows || []).median;
    const change = previous && values.median ? Math.abs(values.median-previous)/previous : 0;
    const {title,price_usd,...fields} = kept[0] || group.sample;
    result.push({...fields,...values,
      ...(values.count && tier(fields)==='retail' ? {price_usd}:{}),
      ...(change > .10 && {alert: change > .25 ? 'Review required' : 'Weekly swing'}),
      ...(group.stale.length && {stale:[...new Set(group.stale)]}),
      sources: kept.slice(1,3).map(({source_name,source_url,observed_date})=>({source_name,source_url,observed_date}))
    });
  }
  return result;
}
