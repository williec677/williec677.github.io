// vault-app-file-version:56
/* One-tap Compare from an owned or Wishlist watch. Opens the existing Watch Compare dialog with that
   watch in the first column and lets the collector pick another watch from the catalogue. */

const byId = id => document.getElementById(id);
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function setupCardCompare({
  loadCatalogue, recordFor, nameOf, caption, specsOf, itemName, priceText, formatValue, showDialog, status
}) {
  const dialog = byId('comparison');
  const root = byId('variants');
  const pick = byId('compare-pick');
  const input = byId('compare-query');
  const note = byId('compare-status');
  const results = byId('compare-results');
  let base, chosen = [], timer;

  // The saved watch keeps its own identity. Catalogue specs are used only when it matches that exact variant.
  function column(watch) {
    const record = recordFor(watch);
    return {
      id: record?.id,
      name: record ? itemName(record) : nameOf(watch),
      reference: record?.reference ?? watch.reference,
      price: record ? priceText(record) : 'No verified price for this variant yet',
      specs: specsOf(record, record ? {} : watch),
      target: watch.target
    };
  }

  function draw() {
    const columns = [column(base), ...chosen.map(record => column(record))];
    root.style.setProperty('--columns', columns.length);
    root.replaceChildren();
    function line(label, values) {
      const group = make('div', undefined, 'compare-row');
      group.append(make('strong', label));
      for (const value of values) group.append(make('span', caption(value) || 'Not listed'));
      root.append(group);
    }
    line('Watch', columns.map(entry => entry.name));
    line('Reference', columns.map(entry => entry.reference));
    line('Verified price · USD', columns.map(entry => entry.price));
    if (columns[0].target !== undefined) {
      line('Wishlist target', [columns[0].target === null ? 'No target set' : formatValue(columns[0].target),
        ...columns.slice(1).map(() => '')]);
    }
    for (const key of Object.keys(columns[0].specs)) {
      const values = columns.map(entry => entry.specs[key]);
      if (values.some(Boolean)) line(key, values);
    }
  }

  function search() {
    const text = input.value.trim();
    results.replaceChildren();
    const catalogue = loadCatalogue.catalogue();
    if (text.length < 2 || !catalogue) { note.textContent = ''; return; }
    const baseId = recordFor(base)?.id;
    const found = catalogue.lookup.query(text).watches
      .filter(record => record.id !== baseId && !chosen.some(entry => entry.id === record.id)).slice(0, 8);
    note.textContent = found.length ? '' : 'No catalogue matches. Try a brand, model or reference.';
    for (const record of found) {
      const item = make('li');
      const control = make('button', [record.maker, record.model || record.collection, record.reference].filter(Boolean).join(' '),
        'secondary');
      control.type = 'button';
      control.addEventListener('click', async () => {
        const catalogueNow = loadCatalogue.catalogue();
        let selected = record;
        if (record.compact && catalogueNow?.hydrate) {
          try { selected = await catalogueNow.hydrate(record); }
          catch { note.textContent = 'Watch details could not be loaded. Try again.'; return; }
        }
        chosen = [...chosen, selected].slice(-2);
        input.value = '';
        results.replaceChildren();
        note.textContent = chosen.length < 2 ? 'Pick another watch to compare up to 3.' : '';
        draw();
      });
      item.append(control);
      results.append(item);
    }
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 120); });
  // The multi-select Compare button uses the same dialog without the picker.
  byId('compare').addEventListener('click', () => { pick.hidden = true; });

  return async function openCardCompare(watch) {
    base = watch;
    chosen = [];
    input.value = '';
    results.replaceChildren();
    note.textContent = 'Loading the catalogue…';
    pick.hidden = false;
    try {
      await loadCatalogue();
      note.textContent = '';
    } catch { note.textContent = 'The catalogue could not be loaded. Try again.'; }
    draw();
    showDialog(dialog);
  };
}
