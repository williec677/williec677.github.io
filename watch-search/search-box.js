import { loadPhotos, watchPhoto } from './photos.js';
const placeholder = 'Try Rolex, Submariner or 126610LN';
const recentKey = 'mrtictoctalk:recent-searches:v1';
const fixedURL = path => new URL(path, location.origin);
let modules, catalogue, articleIndex;

export const queryPath = (path, text) => path + (text ? '#q=' + encodeURIComponent(text) : '');

export function initialQuery() {
  const hash = new URLSearchParams(location.hash.slice(1));
  return hash.get('q') ?? new URLSearchParams(location.search).get('q') ?? '';
}

function recent() {
  try {
    const value = JSON.parse(localStorage.getItem(recentKey));
    return Array.isArray(value) ? value.filter(text => typeof text === 'string').slice(0, 5) : [];
  } catch { return []; }
}

function remember(text) {
  if (!text) return;
  try { localStorage.setItem(recentKey, JSON.stringify([text, ...recent().filter(value => value !== text)].slice(0, 5))); }
  catch { /* Private browsing can disable storage. */ }
}

async function json(url) {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Search data could not be loaded');
  return response.json();
}

export function searchModules() {
  modules ??= Promise.all([import('./lookup.js'), import('./collection-actions.js')]).then(([lookup, actions]) => ({ ...lookup, ...actions }));
  return modules;
}

export function searchCatalogue() {
  catalogue ??= Promise.all([searchModules(), import('./catalogue.js').then(module => module.loadCatalogue()),
    json(new URL('./lookup/nicknames.json', import.meta.url)), json(new URL('./lookup/styles.json', import.meta.url))])
    .then(([api, { index, records }, nicknames, styles]) => ({ index, records, styles, lookup: api.createLookup(records, nicknames) }))
    .catch(error => { catalogue = undefined; throw error; });
  return catalogue;
}

function articles() {
  articleIndex ??= Promise.all([searchModules(), json(fixedURL('/search.json'))])
    .then(([api, data]) => api.indexArticles(data.filter(row => row.category !== 'Tool' &&
      typeof row.url === 'string' && /^\/(?!\/)/.test(row.url) && !row.url.includes('\\'))))
    .catch(() => { articleIndex = undefined; return () => []; });
  return articleIndex;
}

export function directoryPath(api, maker, family) {
  if (document.body.hasAttribute('data-watch-directory')) return family ? api.familyPath(maker, family) : api.brandPath(maker);
  return queryPath('/watch-search/', [maker, family].filter(Boolean).join(' '));
}

export const allBrandsPath = () => document.body.hasAttribute('data-watch-directory') ? '/watches/' : '/watch-search/';

// Missing watch request: a public GitHub issue form, prefilled with the search text only. Nothing is sent by this site.
export const MISSING_WATCH_PRIVACY = 'Requesting a missing watch opens a public GitHub issue form. Please include only the brand, model and reference. Do not include serial numbers, prices, photos or other private details.';
export function missingWatchLink(api, text) {
  const query = String(text ?? '').trim().slice(0, 120);
  const title = 'Missing watch request' + (query ? ': ' + query : '');
  const body = 'Brand:\nModel:\nReference: ' + query + '\n\nPlease include only the brand, model and reference. Do not include serial numbers, prices, photos or other private details.';
  const href = 'https://github.com/williec677/williec677.github.io/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body);
  const node = api.link('Request a missing watch', href);
  node.rel = 'noopener noreferrer';
  node.target = '_blank';
  return node;
}

export function searchNotes(api, result, text, brands, { correct, manual, empty = true } = {}) {
  const notes = document.createDocumentFragment();
  if (result.corrections.length && result.watches.length) {
    const label = result.corrections.map(item => item.label).join(' ');
    const original = result.corrections.map(item => item.original).join(' ');
    const sentence = api.correctionMessage(label, original);
    const quoted = "'" + original + "'";
    const at = sentence.lastIndexOf(quoted);
    const note = api.make('p', undefined, 'watch-note');
    note.append(sentence.slice(0, at), api.button(quoted, correct), sentence.slice(at + quoted.length));
    notes.append(note);
  }
  for (const word of result.ignored) notes.append(api.make('p', "No exact match for '" + word + "', so it was left out.", 'watch-note'));
  if (result.related?.length) {
    notes.append(api.make('p', api.nicknameMessage(result.nickname), 'watch-note'));
    for (const record of result.related) {
      notes.append(api.link('Related reference, bezel not confirmed — ' + api.titleOf(record),
        queryPath('/watch-search/', record.reference)));
    }
  } else if (empty && !result.watches.length) {
    const note = api.make('p', result.nickname ? api.nicknameMessage(result.nickname) : api.noMatch(brands), 'watch-note');
    const actions = api.make('div', undefined, 'watch-empty-actions');
    const add = manual ? api.button('Add it yourself', () => manual(text)) : api.link('Add it yourself', '/collector-vault/#manage');
    actions.append(add, api.link('See all brands', allBrandsPath()), missingWatchLink(api, text));
    notes.append(note, actions, api.make('p', MISSING_WATCH_PRIVACY, 'watch-note hint'));
  }
  return notes;
}

const shortenQuery = value => value.trim().slice(0, 180);

export function mountSearch(root, options = {}) {
  if (root.searchBox) return root.searchBox;
  const input = root.querySelector('input');
  input.maxLength = 180;
  input.setAttribute('aria-label', options.label ?? placeholder);
  const panel = root.querySelector('.watch-suggestions');
  const list = root.querySelector('[role=listbox]');
  const tools = root.querySelector('[data-search-tools]');
  const live = root.querySelector('[data-search-announcement]') ?? document.getElementById(root.dataset.searchStatus);
  let timer, request = 0, active = -1, choices = [], current, dismissed = false;

  function setActive(index) {
    active = index;
    choices.forEach(({ option }, i) => option.setAttribute('aria-selected', String(i === index)));
    const option = choices[index]?.option;
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function show(open) {
    panel.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    if (open) fitPanel();
    else setActive(-1);
  }

  function close() {
    dismissed = true;
    show(false);
  }

  function submit(text) {
    remember(text);
    close();
    if (options.onSubmit) options.onSubmit(text);
    else location.assign(queryPath('/watch-search/', text));
  }

  async function run({ autocorrect = true, suggest = true } = {}) {
    const id = ++request;
    const text = shortenQuery(input.value);
    const api = await searchModules();
    if (id !== request) return;
    list.replaceChildren();
    tools.replaceChildren();
    choices = [];
    setActive(-1);

    function group(label, rows, render) {
      if (!rows.length) return;
      const section = api.make('div', undefined, 'watch-option-group');
      const heading = api.make('p', label, 'watch-option-heading');
      heading.id = list.id + '-group-' + list.childElementCount;
      if (!label) heading.className = 'visually-hidden';
      section.setAttribute('role', 'group');
      section.setAttribute('aria-labelledby', heading.id);
      section.append(heading);
      for (const row of rows) {
        const { title, action, href, record, badge, detail, photoWatch, data, context, easy } = render(row);
        const wrapper = api.make('div', undefined, 'watch-option-row');
        const activate = () => {
          if (!easy) remember(text);
          if (action) action();
          else if (href) location.assign(href);
        };
        const option = href ? api.link(title, href) : api.button(title, activate);
        option.tabIndex = -1;
        option.id = list.id + '-' + choices.length;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        if (href) option.addEventListener('click', () => remember(text));
        if (photoWatch || record || context) {
          option.classList.add('watch-option-with-photo');
          option.setAttribute('aria-label', [title, detail, badge].filter(Boolean).join('. '));
          const body = api.make('span');
          body.append(api.make('strong', title));
          if (detail) body.append(api.make('small', detail));
          option.replaceChildren(watchPhoto(photoWatch || record || {}, { size: 56, data, context }), body);
        }
        if (badge) option.append(api.make('small', badge, 'watch-nickname'));
        wrapper.append(option);
        if (record && !easy) wrapper.append(api.collectionActions(wrapper, record, { short: true, onSave: watch => { remember(text); options.onSave?.(watch); } }));
        choices.push({ option, activate });
        section.append(wrapper);
      }
      list.append(section);
    }

    if (options.easy && text.length < 2) {
      searchCatalogue().catch(() => {});
      loadPhotos().catch(() => {});
      current = undefined;
      show(false);
      return;
    }
    if (!text) {
      // Start the shared index on focus, even when the visitor hasn't entered a query.
      searchCatalogue().catch(() => {});
      articles();
      current = undefined;
      options.onResult?.(null, '');
      const history = recent();
      group('Recent searches', history, value => ({ title: value, photoWatch: {}, action: () => {
        input.value = value;
        dismissed = false;
        input.focus();
        run();
      } }));
      if (history.length) tools.append(api.button('Clear', () => {
        try { localStorage.removeItem(recentKey); } catch {}
        input.focus();
        run();
      }));
      show(suggest && !dismissed && history.length > 0);
      return;
    }

    try {
      const [data, findArticles, photos] = await Promise.all([
        searchCatalogue(), options.easy ? Promise.resolve(null) : articles(), loadPhotos().catch(() => undefined)
      ]);
      if (id !== request) return;
      const result = data.lookup.query(text, { autocorrect });
      if (options.easy) {
        const rows = options.easy({ data, photos, result, text, close });
        current = { result, text, data, api };
        group('Watch suggestions', rows.slice(0, 6), row => ({ ...row, data: photos, context: data, easy: true }));
        if (live) live.textContent = rows.length === 1 ? '1 suggestion' : rows.length + ' suggestions';
        show(suggest && !dismissed);
        return;
      }
      const articleTerms = result.corrections.length ? result.terms : api.words(text);
      result.articles = findArticles(articleTerms);
      current = { result, text, data, api };
      options.onResult?.(current);
      const refs = result.brandOnly && !options.expandBrands ? [] : result.watches;
      const count = result.brands.length + result.models.length + refs.length + result.articles.length;
      if (live && !options.onResult) live.textContent = count === 1 ? '1 result' : count + ' results';
      if (result.nickname && !result.nickname.available) {
        tools.append(searchNotes(api, result, text, data.index.brands, { manual: options.manual }));
        show(suggest && !dismissed);
        return;
      }
      group('Brands', result.brands.slice(0, 3), ({ maker, count: total }) => ({
        title: maker + ', ' + api.watchCount(total), href: directoryPath(api, maker), photoWatch: { maker }, data: photos, context: data
      }));
      group('Models', result.models.slice(0, 5), ({ maker, family, count: total }) => ({
        title: family + ', ' + api.watchCount(total), href: directoryPath(api, maker, family), photoWatch: { maker, collection: family }, data: photos, context: data
      }));
      const referenceRow = record => ({
        title: api.titleOf(record), record, data: photos, context: data, badge: result.nickname && 'Fan nickname, not an official name.',
        action: options.pick ? () => { close(); options.pick(record); } : undefined,
        href: options.pick ? undefined : document.body.hasAttribute('data-watch-directory')
          ? api.familyPath(record.maker, record.collection) + api.slug(record.reference) + '/#' + record.id
          : queryPath('/watch-search/', record.product_code)
      });
      if (result.groupByBrand) {
        const makers = [...new Set(refs.map(record => record.maker))];
        let limit = 5;
        makers.forEach((maker, index) => {
          const rows = refs.filter(record => record.maker === maker).slice(0, Math.max(0, limit - (makers.length - index - 1)));
          group('References · ' + maker, rows, referenceRow);
          limit -= rows.length;
        });
      } else group('References', refs.slice(0, 5), referenceRow);
      group('Articles', result.articles.slice(0, 3), article => ({ title: article.title, href: article.url, data: photos, context: data }));
      if (count) group('All results', [count], total => ({
        title: 'See all ' + total + ' results', photoWatch: {}, action: () => submit(text)
      }));
      const correct = () => { dismissed = false; input.focus(); run({ autocorrect: false }); };
      tools.append(searchNotes(api, result, text, data.index.brands, { correct, manual: options.manual, empty: !count }));
      show(suggest && !dismissed);
    } catch {
      if (id !== request) return;
      const message = 'Search could not load. Try again.';
      if (live) live.textContent = message;
      tools.append(api.make('p', message));
      show(suggest && !dismissed);
    }
  }

  input.addEventListener('focus', () => {
    dismissed = false;
    run();
  });
  input.addEventListener('input', () => {
    dismissed = false;
    ++request;
    setActive(-1);
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      close();
      if (root.closest('details.header-lookup')) {
        const disclosure = root.closest('details.header-lookup');
        disclosure.open = false;
        disclosure.querySelector('summary').focus();
      }
      return;
    }
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && choices.length) {
      event.preventDefault();
      dismissed = false;
      show(true);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActive(active < 0 && delta < 0 ? choices.length - 1 : (active + delta + choices.length) % choices.length);
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      clearTimeout(timer);
      const text = shortenQuery(input.value);
      if (active >= 0) choices[active]?.activate();
      else if (options.easy) {
        if (current?.text === text && choices.length) choices[0].activate();
        else run().then(() => { if (current?.text === text) choices[0]?.activate(); });
      } else if (options.onSubmit) {
        remember(text);
        close();
        if (current?.text === text) options.onSubmit(text);
        else run({ suggest: false }).then(() => options.onSubmit(text));
      } else submit(text);
    }
  });
  root.addEventListener('focusout', event => {
    if (!root.contains(event.relatedTarget)) close();
  });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target !== input) { input.focus(); close(); }
  });
  document.addEventListener('pointerdown', event => {
    if (!root.contains(event.target)) close();
  });
  const viewport = window.visualViewport;
  const fitPanel = () => {
    const bottom = (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0);
    panel.style.setProperty('--watch-panel-space', Math.max(0, bottom - input.getBoundingClientRect().bottom - 8) + 'px');
  };
  viewport?.addEventListener('resize', fitPanel);
  viewport?.addEventListener('scroll', fitPanel);
  window.addEventListener('scroll', () => { if (!panel.hidden) fitPanel(); }, { passive: true });
  root.searchBox = { input, close, run, current: () => current };
  return root.searchBox;
}

if (typeof document !== 'undefined') {
  for (const root of document.querySelectorAll('[data-watch-search="header"], [data-watch-search="browse"]')) mountSearch(root);
  const header = document.querySelector('.site-header');
  if (header) {
    new ResizeObserver(() => document.documentElement.style.setProperty('--watch-header-height', header.offsetHeight + 'px')).observe(header);
    const disclosure = header.querySelector('.header-lookup');
    disclosure?.addEventListener('toggle', () => {
      if (disclosure.open) disclosure.querySelector('input')?.focus();
    });
    document.addEventListener('pointerdown', event => {
      if (disclosure?.open && !disclosure.contains(event.target)) disclosure.open = false;
    });
  }
}
