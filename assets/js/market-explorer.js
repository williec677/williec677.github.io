(() => {
  'use strict';
  const form = document.getElementById('market-controls');
  if (!form) return;
  const data = JSON.parse(document.getElementById('market-data').textContent);
  const announce = (name, fields) => window.collectorEvent?.(name, fields);
  const normalize = value => String(value ?? '').toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const compact = value => value.replace(/ /g, '');
  const includesPhrase = (text, phrase) => Boolean(phrase) && ` ${text} `.includes(` ${phrase} `);
  const articles = JSON.parse(document.getElementById('market-articles').textContent);
  const aliases = data.aliases.map(alias => ({
    ...alias, brand: normalize(alias.brand), model: normalize(alias.model)
  }));

  function indexRecord(record, article) {
    const parts = [
      [record.brand, 4], [record.model, 8], [record.reference, 12],
      [article?.title, 7], ...(article?.tags || []).map(tag => [tag, 5])
    ].map(([part, weight]) => [normalize(part), weight]).filter(([part]) => part);
    const text = parts.map(([part]) => part).join(' ');
    return {
      parts, text, reference: compact(normalize(record.reference)),
      families: aliases.filter(alias => includesPhrase(text, alias.brand) && includesPhrase(text, alias.model))
    };
  }

  function oneTypo(term, word) {
    if (!/^[a-z]{5,}$/.test(term) || !/^[a-z]+$/.test(word) || Math.abs(term.length - word.length) > 1) return false;
    if (term.length === word.length) {
      const first = [...term].findIndex((letter, index) => letter !== word[index]);
      if (first < 0) return false;
      if (term.slice(first + 1) === word.slice(first + 1)) return true;
      return term[first] === word[first + 1] && term[first + 1] === word[first] &&
        term.slice(first + 2) === word.slice(first + 2);
    }
    const [short, long] = term.length < word.length ? [term, word] : [word, term];
    const first = [...short].findIndex((letter, index) => letter !== long[index]);
    return first < 0 || short.slice(first) === long.slice(first + 1);
  }

  function score(index, query, aliasHits) {
    const matchedAliases = aliasHits.filter(({family, term}) =>
      index.families.includes(family) || includesPhrase(index.text, term));
    // A recognized nickname is a watch family search. Brand words still rank the
    // matches, without bringing in every other watch made by that brand.
    if (aliasHits.length && !matchedAliases.length) return 0;
    let total = matchedAliases.reduce((total, {family}) => total + (index.families.includes(family) ? 42 : 30), 0);
    const reference = index.reference;
    const condensed = compact(query);
    if (reference && condensed.includes(reference)) total += 48;
    if (condensed.length > 3 && index.parts.some(([part]) => compact(part).includes(condensed))) total += 18;
    for (const term of new Set(query.split(' '))) {
      let best = 0;
      for (const [part, weight] of index.parts) {
        if (includesPhrase(part, term)) best = Math.max(best, weight);
        else if (part.split(' ').some(word => oneTypo(term, word))) best = Math.max(best, weight / 2);
      }
      total += best;
    }
    if (total && query.includes(' ') && includesPhrase(index.text, query)) total += 18;
    return total;
  }

  const byId = id => document.getElementById(id);
  const brand = byId('market-brand');
  const search = byId('market-search');
  const clear = byId('market-clear');
  const count = byId('market-count');
  const empty = byId('market-empty');
  const suggestions = byId('market-suggestions');
  const aliasNote = byId('market-alias-note');
  const priceSection = byId('market-prices');
  const articleSection = byId('market-articles-section');
  const priceResults = byId('market-price-results');
  const articleResults = byId('market-article-results');
  const articleCard = byId('market-article-card');
  const sortText = new Intl.Collator('en', {sensitivity: 'base', numeric: true});
  const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0});
  const catalog = new Map(data.retail.map(row => [row.id, {...row, type: 'retail'}]));
  for (const row of data.auctions) catalog.set(row.id, {...row, type: 'auction'});
  for (const row of data.editorial) catalog.set(row.id, {...row, type: 'editorial'});

  const prices = [...priceResults.children].map(node => {
    const record = catalog.get(node.dataset.recordId);
    node.querySelector('[data-usd]').textContent = usd.format(record.price);
    return {node, record, index: indexRecord(record)};
  });
  const editorialByUrl = new Map(data.editorial.map(row => [row.article_url, row]));
  const indexedArticles = articles.map(article => {
    const record = editorialByUrl.get(article.url);
    return {article, record, index: indexRecord(record || {}, article)};
  });

  function showArticle(item) {
    if (item.node) return item.node;
    const {article, record} = item;
    const node = articleCard.content.firstElementChild.cloneNode(true);
    const link = node.querySelector('a');
    link.href = article.url;
    node.dataset.articleUrl = article.url;
    node.querySelector('h4').textContent = article.title;
    node.querySelector('img').src = article.image;
    const credit = node.querySelector('.market-article-credit');
    if (article.credit) credit.textContent = 'Image: ' + article.credit;
    else credit.hidden = true;
    if (record) {
      link.dataset.marketSource = record.id;
      link.dataset.sourceType = 'journal';
    }
    item.node = node;
    return node;
  }

  function inBrand(item) {
    if (!brand.value) return true;
    if (!item.article) return item.record.brand === brand.value;
    return item.record?.brand === brand.value || includesPhrase(item.index.text, normalize(brand.value));
  }

  function findMatches(items, query, hits) {
    return items.filter(inBrand).map(item => ({item, rank: query ? score(item.index, query, hits) : 1}))
      .filter(result => result.rank > 0).sort((a,b) => b.rank - a.rank)
      .map(result => result.item);
  }

  function suggest(query) {
    const compactQuery = compact(query);
    const pairs = new Set([...compactQuery].slice(1).map((letter, i) => compactQuery[i] + letter));
    const matchesBrand = prices.filter(inBrand);
    const available = matchesBrand.length >= 3 ? matchesBrand : prices;
    const similarity = item => [...pairs].filter(pair => compact(item.index.text).includes(pair)).length;
    const nearest = [...available].sort((a, b) => similarity(b) - similarity(a)).slice(0, 3);
    suggestions.replaceChildren(...nearest.map(({record}) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = record.brand + ' ' + record.reference;
      button.addEventListener('click', () => {
        brand.value = record.brand;
        search.value = record.reference;
        runSearch();
        search.focus();
      });
      item.append(button);
      return item;
    }));
  }

  function render() {
    const query = normalize(search.value);
    const aliasHits = aliases.flatMap(family => family.terms.filter(term => includesPhrase(query, term))
      .map(term => ({family, term})));
    const matchingPrices = findMatches(prices, query, aliasHits);
    if (!query) matchingPrices.sort((a, b) =>
      sortText.compare(a.record.brand, b.record.brand) || sortText.compare(a.record.model, b.record.model));
    const candidates = query || brand.value ? indexedArticles : indexedArticles.filter(item => item.record);
    const matchingArticles = findMatches(candidates, query, aliasHits);
    const visiblePrices = new Set(matchingPrices);
    for (const item of prices) item.node.hidden = !visiblePrices.has(item);
    for (const item of matchingPrices) priceResults.append(item.node);
    articleResults.replaceChildren(...matchingArticles.map(showArticle));
    priceSection.hidden = !matchingPrices.length;
    articleSection.hidden = !matchingArticles.length;
    const pricesFound = matchingPrices.length;
    const articlesFound = matchingArticles.length;
    count.textContent = `We found ${pricesFound} ${pricesFound === 1 ? 'price' : 'prices'} and ${articlesFound} ${articlesFound === 1 ? 'article' : 'articles'}.`;
    const notes = aliasHits.map(({family, term}) => family.notes?.[term]).filter(Boolean);
    aliasNote.textContent = notes.join(' ');
    aliasNote.hidden = !notes.length || !pricesFound;
    empty.hidden = pricesFound + articlesFound > 0;
    if (!empty.hidden) suggest(query);
    return pricesFound + articlesFound;
  }

  function runSearch() {
    const results_count = render();
    announce('market_search', {search_category: 'market_directory', results_count});
    if (brand.value) announce('market_filter', {filter_type: 'brand', filter_value: brand.value, results_count});
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    runSearch();
  });
  clear.addEventListener('click', () => {
    form.reset();
    const results_count = render();
    announce('market_filter', {filter_type: 'reset', filter_value: 'all', results_count});
    brand.focus();
  });

  byId('main').addEventListener('click', event => {
    const link = event.target.closest('a[data-market-source]');
    if (!link || !catalog.has(link.dataset.marketSource)) return;
    const row = catalog.get(link.dataset.marketSource);
    if (link.closest('#research')) {
      announce('market_record_view', {record_id: row.id, brand: row.brand, reference: row.reference || 'unspecified', data_type: row.type});
    }
    announce('market_source_click', {record_id: row.id, source_type: link.dataset.sourceType, source_domain: link.hostname});
  });

  render();
  form.hidden = false;
  byId('market-result-bar').hidden = false;
  const history = window.CollectorCharts.market(byId('market-history'), data, (reference, observationCount) => {
    announce('market_chart_interaction', {reference, observation_count: observationCount});
  });
  byId('market-history-section').hidden = !history;
  byId('market-history-sparse').hidden = history;
  announce('market_intelligence_view', {page_type: 'market_intelligence'});
})();
