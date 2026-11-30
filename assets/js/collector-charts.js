(() => {
  'use strict';

  const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
  const calendar = new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
  const dateText = value => calendar.format(new Date(value + 'T00:00:00Z'));
  const cash = value => usd.format(value / 100);
  const amountKnown = value => Number.isSafeInteger(value) && value >= 0;

  function element(tag, text, className) {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function svgElement(tag, attributes) {
    const item = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
    return item;
  }

  function picker(labelText, choices, selected) {
    const label = element('label', labelText, 'collector-chart-picker');
    const select = element('select');
    for (const [value, text] of choices) select.add(new Option(text, value));
    select.value = selected;
    label.append(select);
    return label;
  }

  function dataTable(caption, headers, rows) {
    const table = element('table', null, 'collector-chart-table');
    table.createCaption().textContent = caption;
    const head = table.createTHead().insertRow();
    for (const title of headers) {
      const th = element('th', title);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const cells of rows) {
      const row = body.insertRow();
      cells.forEach((content, index) => {
        const cell = row.insertCell();
        cell.dataset.label = headers[index];
        cell.append(content);
      });
    }
    return table;
  }

  const sparse = 'There are not yet enough comparable transactions to establish a meaningful historical trend. Explore the documented results below.';

  function market(container, {retail, auctions}, onInteraction) {
    const groups = new Map();
    const previous = container.querySelector('select')?.value;
    function add(record, isSale) {
      const {brand, reference, price} = record;
      const date = isSale ? record.date : (record.observed || record.verified);
      if (!brand || !reference || !Number.isFinite(price) || price < 0 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return;
      const key = JSON.stringify([brand.trim().toLowerCase(), reference.trim().toUpperCase()]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({record, isSale, date});
    }
    retail.forEach(record => add(record, false));
    auctions.forEach(record => add(record, true));
    container.replaceChildren();
    container.classList.add('collector-chart');
    if (!groups.size) {
      container.append(element('p', sparse));
      return;
    }
    const choices = [...groups].map(([key, group]) => {
      const {brand, model, reference} = group[0].record;
      return [key, [brand, model, reference].filter(Boolean).join(' ')];
    }).sort((a, b) => a[1].localeCompare(b[1]));
    // Prefer a series with individual sales, then the reference with the most observations.
    let initial = choices[0][0];
    let mostSales = -1;
    for (const [key] of choices) {
      const sales = groups.get(key).filter(item => item.isSale).length;
      if (sales > mostSales || (sales === mostSales && groups.get(key).length > groups.get(initial).length)) {
        initial = key;
        mostSales = sales;
      }
    }
    if (groups.has(previous)) initial = previous;
    const label = picker('Watch reference', choices, initial);
    const select = label.querySelector('select');
    const output = element('div');
    output.setAttribute('aria-live', 'polite');
    container.append(label, output);

    function draw() {
      const observations = groups.get(select.value).slice().sort((a,b) => a.date.localeCompare(b.date));
      const sales = observations.filter(item => item.isSale).length;
      const first = observations[0].date;
      const last = observations[observations.length - 1].date;
      const period = first === last ? dateText(first) : dateText(first) + ' to ' + dateText(last);
      const count = observations.length;
      const total = count + (count === 1 ? ' observation' : ' observations');
      const saleCount = sales + (sales === 1 ? ' auction result' : ' auction results');
      output.replaceChildren(element('p', total + ' including ' + saleCount + '. ' + period + '.', 'collector-chart-summary'));
      if (sales < 3) output.append(element('p', sparse));
      if (sales > 0 || first !== last) {
        output.append(scatter(observations));
      }
      const rows = observations.map(({record, date, isSale}) => {
        const link = element('a', isSale ? record.house : record.brand);
        link.href = record.source_url;
        link.dataset.marketSource = record.id;
        link.dataset.recordId = record.id;
        link.dataset.sourceType = isSale ? 'auction_house' : 'manufacturer';
        link.dataset.sourceDomain = new URL(link.href).hostname;
        const type = isSale ? 'Auction result' : (record.historical ? 'Historical official MSRP' : 'Official MSRP');
        return [dateText(date), type, usd.format(record.price), link];
      });
      output.append(dataTable('Documented observations in USD', ['Date', 'Data type', 'Amount', 'Source'], rows));
    }

    select.addEventListener('change', () => {
      draw();
      const observations = groups.get(select.value);
      if (onInteraction) onInteraction(observations[0].record.reference, observations.length);
    });
    draw();
  }

  function scatter(items) {
    const figure = element('figure', null, 'collector-scatter');
    const maximum = items.reduce((max, item) => Math.max(max, item.record.price), 0);
    const minimumTime = Date.parse(items[0].date);
    const maximumTime = Date.parse(items[items.length - 1].date);
    const axis = element('div', null, 'collector-scatter-scale');
    axis.append(element('span', usd.format(maximum)), element('span', '$0'));
    const svg = svgElement('svg', {width:'100%', height:152, 'aria-hidden':'true', focusable:'false'});
    for (const y of [9,76,143]) {
      svg.append(svgElement('line', {x1:'0%', x2:'100%', y1:y, y2:y, class:'collector-chart-line'}));
    }
    for (const item of items) {
      const time = Date.parse(item.date);
      const x = maximumTime === minimumTime ? 50 : 4 + 92 * (time - minimumTime) / (maximumTime - minimumTime);
      const y = 143 - (maximum ? 134 * item.record.price / maximum : 0);
      const dot = item.isSale
        ? svgElement('circle', {cx:x+'%', cy:y, r:5, class:'collector-sale-point'})
        : svgElement('rect', {x:x+'%', y:y-5, width:10, height:10, transform:'translate(-5 0)', class:'collector-retail-point'});
      svg.append(dot);
    }
    const dates = element('div', null, 'collector-scatter-dates');
    dates.append(element('span', dateText(items[0].date)));
    if (minimumTime !== maximumTime) dates.append(element('span', dateText(items[items.length-1].date)));
    figure.append(axis, svg, dates, element('figcaption', 'Squares mark official MSRP observations. Circles mark individual auction results. Overlapping observations are listed separately below.'));
    return figure;
  }

  function bar(value, extent, signed = false) {
    const svg = svgElement('svg', {width:'100%', height:12, 'aria-hidden':'true', focusable:'false', class:'collector-value-bar'});
    const midpoint = signed ? 50 : 0;
    const width = extent ? Math.abs(value / extent) * (signed ? 50 : 100) : 0;
    const x = value < 0 ? midpoint - width : midpoint;
    svg.append(svgElement('rect', {x:x+'%', y:2, width:width+'%', height:8, class:value < 0 ? 'collector-negative' : 'collector-positive'}));
    if (signed) svg.append(svgElement('line', {x1:'50%', x2:'50%', y1:0, y2:12, class:'collector-chart-zero'}));
    return svg;
  }

  const vaultTitles = {
    brand_allocation:'Allocation by brand',
    purchase_vs_estimate:'Purchase cost and personal estimate',
    service_by_year:'Service costs by year',
    gain_by_watch:'Estimated gain or loss by watch'
  };

  function vault(container, watches) {
    const previous = container.querySelector('select')?.value;
    const selection = Object.hasOwn(vaultTitles, previous) ? previous : 'brand_allocation';
    container.classList.add('collector-chart');
    const label = picker('Collection chart', Object.entries(vaultTitles), selection);
    const select = label.querySelector('select');
    const output = element('div');
    output.setAttribute('aria-live', 'polite');
    container.replaceChildren(label, output);

    function draw() {
      const type = select.value;
      output.dataset.chartType = type;
      output.replaceChildren();
      if (!watches.length) {
        output.append(element('p', 'Add a watch to see its place in your collection.'));
        return;
      }
      const spec = vaultSeries(type, watches);
      output.append(element('p', spec.summary, 'collector-chart-summary'));
      if (!spec.rows.length) return;
      let extent = 0;
      for (const [, ...values] of spec.rows) {
        for (const value of values) if (value !== null) extent = Math.max(extent, Math.abs(value));
      }
      const rows = spec.rows.map(([name, ...values]) => [name, ...values.map(value => {
        if (value === null) return 'Not entered';
        const cell = element('div', type === 'brand_allocation' ? String(value) : cash(value), 'collector-chart-amount');
        cell.append(bar(value, extent, type === 'gain_by_watch'));
        return cell;
      })]);
      output.append(dataTable(vaultTitles[type], spec.headers, rows));
    }
    select.addEventListener('change', () => {
      draw();
      container.dispatchEvent(new CustomEvent('vaultchartview', {bubbles:true, detail:{chart_type:select.value}}));
    });
    draw();
  }

  function vaultSeries(type, watches) {
    const title = watch => [watch.brand, watch.model, watch.reference].filter(Boolean).join(' ') || watch.legacyName;
    if (type === 'brand_allocation') {
      const counts = new Map();
      for (const {brand} of watches) {
        const display = brand?.trim() || 'Brand not entered';
        const key = display.toLowerCase();
        if (!counts.has(key)) counts.set(key, [display, 0]);
        counts.get(key)[1]++;
      }
      const rows = [...counts.values()].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
      return {headers:['Brand','Watches'], rows, summary:'Count of watches by the brand entered in your register.'};
    }
    if (type === 'service_by_year') {
      const costs = new Map();
      for (const watch of watches) {
        for (const service of watch.services || []) {
          if (!amountKnown(service.cost) || !/^\d{4}-\d{2}-\d{2}$/.test(service.date)) continue;
          const year = service.date.slice(0, 4);
          costs.set(year, (costs.get(year) || 0) + service.cost);
        }
      }
      const rows = [...costs].sort((a,b) => a[0].localeCompare(b[0]));
      return {headers:['Year','Service cost in USD'], rows, summary:rows.length
        ? 'Annual totals include the costs of dated service entries.'
        : 'Record a dated service expense to see annual totals.'};
    }
    const sorted = watches.slice().sort((a,b) => title(a).localeCompare(title(b)));
    if (type === 'gain_by_watch') {
      const rows = sorted.filter(w => amountKnown(w.purchase) && amountKnown(w.valuation))
        .map(w => [title(w), w.valuation - w.purchase]);
      return {headers:['Watch','Gain or loss in USD'], rows, summary:rows.length
        ? 'Personal estimate less purchase price for each watch with both amounts. Bars to the left of zero show a loss.'
        : 'Enter both a purchase price and a personal estimate for a watch to compare them.'};
    }
    const rows = sorted.filter(w => amountKnown(w.purchase) || amountKnown(w.valuation)).map(w =>
      [title(w), amountKnown(w.purchase) ? w.purchase : null, amountKnown(w.valuation) ? w.valuation : null]);
    return {headers:['Watch','Purchase in USD','Personal estimate in USD'], rows, summary:rows.length
      ? 'Purchase prices and personal estimates share one scale. Missing amounts are labeled separately.'
      : 'Enter a purchase price or a personal estimate for a watch to see its figures here.'};
  }

  window.CollectorCharts = {market, vault};
})();
