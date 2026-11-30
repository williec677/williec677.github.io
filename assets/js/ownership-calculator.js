(() => {
  const form = document.getElementById('ownership-inputs');
  // Consume a Vault handoff once, confined to this tab and the current site base.
  try {
    const key = 'mtt:calculator:' + location.pathname;
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (raw) {
      const values = JSON.parse(raw);
      for (const field of ['purchase', 'once']) {
        if (Number.isSafeInteger(values[field]) && values[field] >= 0) {
          form.elements[field].value = (values[field] / 100).toFixed(2);
        }
      }
    }
  } catch { /* Opening a blank calculator works without storage. */ }
  const money = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
  const empty = document.getElementById('estimate-empty');
  const results = document.getElementById('estimate-values');
  function cents(name) {
    return Math.round((form.elements[name].valueAsNumber || 0) * 100);
  }
  form.addEventListener('input', () => {
    results.hidden = true;
    empty.hidden = false;
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const years = form.elements.years.valueAsNumber;
    const gross = cents('purchase') + cents('once') + Math.round(cents('annual') * years);
    const resale = cents('resale');
    const net = gross - resale;
    document.getElementById('net-cost').textContent = money.format(net / 100);
    document.getElementById('gross-cost').textContent = money.format(gross / 100);
    document.getElementById('resale-result').textContent = money.format(resale / 100);
    document.getElementById('per-year').textContent = money.format(net / 100 / years);
    document.getElementById('estimate-gain').hidden = net >= 0;
    empty.hidden = true;
    results.hidden = false;
    const heading = document.getElementById('estimate-title');
    heading.focus({preventScroll: true});
    if (heading.getBoundingClientRect().bottom > window.innerHeight) {
      heading.scrollIntoView({block: 'start'});
    }
  });
  document.getElementById('calculator').hidden = false;
})();
