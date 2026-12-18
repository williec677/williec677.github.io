(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
  const percent = new Intl.NumberFormat('en-US', {style: 'percent', maximumFractionDigits: 2});
  const calendar = new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeZone: 'UTC'});
  let photoData, photoContext, lastFilter, photoTools;
  const label = w => [w.brand, w.model].filter(Boolean).join(' ');
  const norm = value => (value || '').trim().normalize('NFC').toLocaleLowerCase('en-US');
  const dayText = iso => calendar.format(new Date(iso + 'T00:00:00Z'));
  const cash = cents => usd.format(cents / 100);
  const entered = cents => Number.isSafeInteger(cents) && cents >= 0;
  const amount = cents => entered(cents) ? cash(cents) : 'Not entered';
  const costs = w => w.services.reduce((sum, event) => sum + event.cost, 0);

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function details(labelText) {
    const section = el('details');
    section.append(el('summary', labelText));
    return section;
  }

  function link(text, href) {
    const a = el('a', text);
    a.href = href;
    a.rel = 'noreferrer';
    return a;
  }

  function desktopFigures(rows) {
    const facts = el('dl', null, 'figures');
    for (const [term, value] of rows) {
      const pair = el('div');
      pair.append(el('dt', term), el('dd', value));
      facts.append(pair);
    }
    return facts;
  }

  function summary(watches) {
    const purchased = watches.filter(w => entered(w.purchase));
    const valued = watches.filter(w => entered(w.valuation));
    const matched = valued.filter(w => entered(w.purchase));
    const purchases = purchased.reduce((sum,w) => sum + w.purchase,0);
    const estimates = valued.reduce((sum,w) => sum + w.valuation,0);
    const matchedCost = matched.reduce((sum,w) => sum + w.purchase,0);
    const delta = matched.reduce((sum,w) => sum + w.valuation - w.purchase,0);
    const events = watches.reduce((n,w) => n + w.services.length,0);
    const serviceCosts = watches.reduce((sum,w) => sum + costs(w),0);
    const missing = watches.length - valued.length;
    byId('watch-count').textContent = watches.length;
    byId('purchase-total').textContent = purchased.length ? cash(purchases) : 'Not entered';
    byId('service-total').textContent = events ? cash(serviceCosts) : 'Not entered';
    byId('collection-value').textContent = valued.length ? cash(estimates) : 'Not entered';
    byId('gain-total').textContent = matched.length ? cash(delta) : 'Not available';
    byId('gain-percent').textContent = matchedCost ? percent.format(delta / matchedCost) : 'Not available';
    byId('coverage').textContent = watches.length ?
      'Watches without a personal estimate: ' + missing + '. Watches with both a purchase price and estimate: ' +
      matched.length + ' of ' + watches.length + '.' : '';
  }

  // Compare local calendar dates via UTC midnights so daylight saving cannot shift a reminder by a day.
  function dayNumber() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
  }
  function status(date, today) {
    if (!date) return {key:'unset', text:'No date entered', days:Infinity};
    const days = Date.parse(date + 'T00:00:00Z') / 86400000 - today;
    if (days < 0) return {key:'overdue',text:'Overdue',days};
    if (days <= 30) return {key:'soon',text:days === 0 ? 'Due today' : 'Due within 30 days',days};
    if (days <= 90) return {key:'later',text:'Due within 90 days',days};
    return {key:'future', text:'More than 90 days away',days};
  }

  function care(watches,today) {
    const reminders = [];
    let hasDates = false;
    for (const w of watches) {
      for (const [kind,date] of [['Service',w.nextService], ['Warranty expiration',w.warrantyDate]]) {
        if (!date) continue;
        hasDates = true;
        const due = status(date,today);
        if (due.days <= 90) reminders.push({kind,date,due,name:label(w)});
      }
    }
    reminders.sort((a,b) => a.due.days - b.due.days || a.name.localeCompare(b.name));
    byId('reminders').replaceChildren(...reminders.map(item => el('li',
      item.name + '. ' + item.kind + ': ' + dayText(item.date) + '. ' + item.due.text + '.')));
    const empty = byId('care-empty');
    empty.hidden = reminders.length > 0;
    empty.textContent = hasDates ? 'No service or warranty dates are due within 90 days.' :
      'Add a service or warranty date to see upcoming reminders.';
  }

  function byName(a,b) {
    return label(a).localeCompare(label(b), undefined, {sensitivity:'base'}) || a.id.localeCompare(b.id);
  }

  function matches(rows,watch) {
    if (!watch.brand || !watch.reference) return [];
    return rows.filter(row => norm(row.brand) === norm(watch.brand) && norm(row.reference) === norm(watch.reference));
  }

  function local(base, path) {
    return (base || '').replace(/\/$/, '') + path;
  }

  // Fetch the same approved thumbnails for every visitor, including those with empty collections.
  // Cards use local blob URLs. Displaying a particular saved watch makes no identifying image request.
  // Defer the common catalogue payload until the public register section approaches the viewport.
  const registerVisible = new Promise(resolve => {
    if (!window.IntersectionObserver) { resolve(); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); resolve(); }
    }, {rootMargin: '240px'});
    observer.observe(byId('register'));
  });
  registerVisible.then(async () => {
    photoTools = await import('../../watch-search/photos.js');
    const { loadPhotos, loadPhotoContext, preparePhotos } = photoTools;
    photoData = await loadPhotos();
    preparePhotos(photoData);
    photoContext = await loadPhotoContext();
    if (lastFilter?.[0].some(watch => watch.matched_by !== 'none')) filter(...lastFilter);
  }).catch(() => {});

  function research(retail,auctions,editorial,base) {
    const section = details('Verified research');
    section.firstElementChild.dataset.action = 'research';
    const links = new Map();
    if (!retail.length && !auctions.length && !editorial.length) {
      section.append(el('p','Verified market research for this reference is not yet available. You can continue tracking your own purchase records and personal estimates.'));
    } else {
      section.append(el('p','These public records are separate from your personal estimate.'));
      const rows = el('ul');
      for (const r of retail) {
        const observed = r.historical && r.observed ? ' observed ' + dayText(r.observed) + '.' : '.';
        const item = el('li',r.price_label + ' ' + usd.format(r.price) +
          ' USD' + observed + ' Verified ' + dayText(r.verified) + '. ');
        item.append(link('Manufacturer source',r.source_url));
        rows.append(item);
      }
      for (const a of auctions) {
        const item = el('li',a.house + ', ' + dayText(a.date) + '. Published realized price ' +
          usd.format(a.price) + ' USD. Lot ' + a.lot + '. ' + (a.premium || '') + ' ');
        item.append(link('Auction lot',a.source_url));
        rows.append(item);
      }
      if (rows.children.length) section.append(rows);
      for (const row of [...editorial, ...retail, ...auctions]) {
        if (row.article_url && !links.has(row.article_url)) links.set(row.article_url,row);
      }
      for (const [url,row] of links) {
        const paragraph = el('p');
        paragraph.append(link('Read the Journal coverage of ' + row.brand + ' ' + row.model,local(base,url)));
        section.append(paragraph);
      }
    }
    const more = link('Explore Market Intelligence',local(base,'/market-intelligence/'));
    more.dataset.research = 'watch';
    section.append(more);
    return section;
  }

  function silhouette(size, brand, caption) {
    const frame = el('figure', null, 'watch-photo');
    const image = el('img');
    image.width = image.height = size;
    image.loading = 'lazy';
    image.alt = '';
    image.src = '/assets/img/models/silhouette-sport.svg';
    frame.append(image);
    if (caption && brand) frame.append(el('figcaption', brand));
    return frame;
  }

  // The owner's own photo, kept on this device, replaces the catalogue photo when there is one.
  function ownerPhoto(w, src, options) {
    const frame = el('figure', null, 'watch-photo owner-photo');
    const image = el('img');
    image.width = image.height = options.size || 64;
    image.alt = 'Your photo of the ' + label(w);
    image.src = src;
    frame.append(image);
    if (options.caption) frame.append(el('figcaption', 'Owner photo'));
    return frame;
  }

  function photoActions(w) {
    const has = !!window.VaultOwnerPhotos?.has(w.id);
    const box = el('div', null, 'owner-photo-actions');
    const add = el('button', has ? 'Change my photo' : 'Add my photo');
    add.type = 'button';
    add.dataset.action = 'photo-add';
    box.append(add);
    if (has) {
      const remove = el('button', 'Delete photo');
      remove.type = 'button';
      remove.dataset.action = 'photo-delete';
      box.append(remove);
    }
    return box;
  }

  function watchCard(w,catalog,base,today,suggestion) {
    const retail = matches(catalog.retail,w), auctions = matches(catalog.auctions,w), editorial = matches(catalog.editorial,w);
    const item = el('li',null,'watch-record');
    item.dataset.id = w.id;
    const head = el('div',null,'watch-record-heading');
    const title = el('div');
    title.append(el('h3',label(w)));
    if (w.reference) title.append(el('p','Reference: ' + w.reference));
    const ownSrc = window.VaultOwnerPhotos?.thumb(w.id);
    const photo = options => ownSrc ? ownerPhoto(w, ownSrc, options) : photoTools ? photoTools.watchPhoto(w, {
      size: 64, privateView: true, data: photoData, context: photoContext, ...options
    }) : silhouette(options.size || 64, w.brand, options.badge || options.caption);
    head.append(photo({ badge: true }), title);
    const change = entered(w.purchase) && entered(w.valuation) ? cash(w.valuation - w.purchase) : 'Not available';
    const service = status(w.nextService,today);
    item.append(head, photoActions(w), desktopFigures([
      ['Purchase price',amount(w.purchase)], ['Personal estimate',amount(w.valuation)],
      ['Recorded service costs',w.services.length ? cash(costs(w)) : 'Not entered'],
      ['Estimated gain or loss',change], ['Service reminder',service.text]
    ]));
    if (suggestion) {
      item.suggestedWatch = { record: suggestion, photos: photoData };
      const prompt = el('div', null, 'vault-photo-prompt');
      const identity = [suggestion.maker, suggestion.model || suggestion.collection, suggestion.reference].join(' ');
      const code = suggestion.product_code !== suggestion.reference ? ' (' + suggestion.product_code + ')' : '';
      prompt.append(el('p', 'Is this your watch? ' + identity + code));
      for (const [name, text] of [['match-yes', "Yes, that's mine"], ['match-no', 'No']]) {
        const button = el('button', text);
        button.type = 'button';
        button.dataset.action = name;
        prompt.append(button);
      }
      item.append(prompt);
    }
    const more = details('Watch details');
    more.append(photo({ size: 128, caption: true }));
    const rows = [];
    for (const [name,value] of [['Purchase date',w.purchaseDate],['Date of estimate',w.estimateDate],
      ['Warranty expiration',w.warrantyDate],['Last service',w.lastService],['Next planned service',w.nextService]]) {
      if (value) rows.push([name,dayText(value)]);
    }
    for (const [name,value] of [['Condition',w.condition],['Box and papers',w.boxPapers],['Personal notes',w.notes],
      ['Original watch name',w.legacyName]]) {
      if (value) rows.push([name,value]);
    }
    if (w.legacyExpenses) rows.push(['Earlier undated ownership expenses',cash(w.legacyExpenses)]);
    if (rows.length) more.append(desktopFigures(rows));
    if (w.services.length) {
      more.append(el('h4','Service history'));
      const history = el('ul');
      for (const s of w.services.slice().sort((a,b) => b.date.localeCompare(a.date))) {
        const next = s.nextDate ? ' Next planned service: ' + dayText(s.nextDate) + '.' : '';
        history.append(el('li',dayText(s.date) + '. ' + cash(s.cost) + ' USD. ' + s.description + next));
      }
      more.append(history);
    }
    if (!rows.length && !w.services.length) more.append(el('p','No additional details recorded.'));
    const actions = el('div',null,'desk-actions record-actions');
    for (const [name,text] of [['edit','Edit watch'],['delete','Delete watch']]) {
      const button = el('button',text);
      button.type = 'button';
      button.dataset.action = name;
      actions.append(button);
    }
    const calculator = link('Ownership calculator',local(base,'/tools/ownership-calculator/'));
    calculator.dataset.action = 'calculator';
    actions.append(calculator);
    item.append(more,research(retail,auctions,editorial,base),actions);
    return item;
  }

  const float = document.querySelector('.vault-float');
  let promptObserver;
  function watchPrompts(list) {
    promptObserver?.disconnect();
    promptObserver = undefined;
    const visible = new Set();
    const prompts = list.querySelectorAll('.vault-photo-prompt');
    float.classList.toggle('vault-float-behind-prompt', prompts.length > 0);
    if (!prompts.length || !window.IntersectionObserver) return;
    promptObserver = new IntersectionObserver((entries, observer) => {
      if (observer !== promptObserver) return;
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      float.classList.toggle('vault-float-behind-prompt', visible.size > 0);
    });
    for (const prompt of prompts) promptObserver.observe(prompt);
  }

  function filter(watches,catalog,base) {
    lastFilter = [watches, catalog, base];
    const query = norm(byId('watch-query').value);
    const brand = byId('brand-filter').value;
    const from = byId('purchase-from').value, through = byId('purchase-to').value;
    const min = byId('estimate-min').valueAsNumber, max = byId('estimate-max').valueAsNumber;
    const service = byId('status-filter').value, sort = byId('watch-sort').value;
    const today = dayNumber();
    const found = watches.filter(w => {
      if (query && !norm([w.brand,w.model,w.reference].join(' ')).includes(query)) return false;
      if (brand && norm(w.brand) !== brand) return false;
      if ((from || through) && (!w.purchaseDate || (from && w.purchaseDate < from) || (through && w.purchaseDate > through))) return false;
      if ((!Number.isNaN(min) || !Number.isNaN(max)) && (!entered(w.valuation) || w.valuation < Math.round(min*100) || w.valuation > Math.round(max*100))) return false;
      return !service || status(w.nextService,today).key === service;
    });
    // New watches are appended to storage and can share the same date.
    if (sort === 'recent') found.reverse();
    found.sort((a,b) => {
      if (sort === 'recent') return (b.added_on || '').localeCompare(a.added_on || '');
      if (sort === 'purchaseDate') return b.purchaseDate.localeCompare(a.purchaseDate) || byName(a,b);
      if (sort === 'valuation') return (b.valuation ?? -1) - (a.valuation ?? -1) || byName(a,b);
      return byName(a,b);
    });
    byId('register-empty').hidden = watches.length > 0;
    byId('register-count').textContent = watches.length ? (found.length ?
      'Showing ' + found.length + ' of ' + watches.length + (watches.length === 1 ? ' watch.' : ' watches.') :
      'No watches match these filters. Reset filters to see your collection.') : '';
    let prompts = 0;
    const list = byId('watch-list');
    list.replaceChildren(...found.map(w => {
      const suggestion = prompts < 3 && !w.catalogue_id && !w.matched_by && photoTools?.matchWatch(w, photoContext);
      if (suggestion) prompts++;
      return watchCard(w,catalog,base,today,suggestion);
    }));
    watchPrompts(list);
  }

  function render(watches,catalog,base) {
    summary(watches);
    care(watches,dayNumber());
    const brands = new Map();
    for (const w of watches) if (w.brand) brands.set(norm(w.brand),w.brand);
    const select = byId('brand-filter'), prior = select.value;
    select.replaceChildren(new Option('All brands',''), ...Array.from(brands).sort(([a],[b]) => a.localeCompare(b))
      .map(([value,name]) => new Option(name,value)));
    if (brands.has(prior)) select.value = prior;
    byId('watch-controls').hidden = !watches.length;
    filter(watches,catalog,base);
  }

  window.VaultRegister = Object.freeze({render,filter});
})();
