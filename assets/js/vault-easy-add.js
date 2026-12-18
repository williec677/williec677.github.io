import { button, itemOf, make } from '../../watch-search/collection-actions.js';
import { mountSearch } from '../../watch-search/search-box.js';
import { display, materialOf, normalize, titleOf } from '../../watch-search/lookup.js';
import { watchPhoto } from '../../watch-search/photos.js';
import { dollarsToCents } from '../../watch-search/collection-store.js';

const specsLine = record => {
  const metal = materialOf(record);
  return [record.reference, record.product_code !== record.reference && record.product_code,
    record.case_size_mm && record.case_size_mm + ' mm',
    metal === 'Other' ? display(record.metal) : metal].filter(Boolean).join(' · ');
};

export function easyAdd(root, panel, save, manual) {
  function familyTitle(record) {
    return [record.maker, record.collection].join(' ');
  }

  function named(record) {
    if (record.reference) return titleOf(record);
    if (record.model) return [record.maker, record.model].filter(Boolean).join(' ');
    return familyTitle(record);
  }

  function confirmWatch(record, data, photos) {
    const heading = make('h3', named(record));
    heading.id = 'watch-confirm-title';
    heading.tabIndex = -1;
    const form = make('form', undefined, 'vault-confirm-watch');
    form.setAttribute('aria-labelledby', heading.id);
    const facts = make('dl');
    for (const [label, value] of [
      ['Reference', record.reference], ['Dial', record.dial], ['Bezel', record.bezel],
      ['Bracelet', record.bracelet], ['Size', record.case_size_mm && record.case_size_mm + ' mm'], ['Metal', record.metal]
    ]) {
      if (value) facts.append(make('dt', label), make('dd', display(value)));
    }
    function field(name, type, label) {
      const wrap = make('label', label);
      const input = make('input');
      input.type = type;
      input.name = name;
      wrap.append(input);
      return wrap;
    }
    const amount = field('amount', 'text', 'What did you pay? (USD)');
    amount.lastChild.inputMode = 'decimal';
    const date = field('date', 'date', 'When did you buy it?');
    const add = make('button', 'Add to My Collection', 'button');
    add.type = 'submit';
    const cancel = button('Cancel', () => { panel.replaceChildren(); search.input.focus(); }, 'watch-chip');
    const feedback = make('p');
    feedback.setAttribute('role', 'status');
    const specs = make('details');
    specs.append(make('summary', 'Watch details'), facts);
    form.append(heading, watchPhoto(record, { size: 128, large: true, caption: true, data: photos, context: data }));
    if (facts.childElementCount) form.append(specs);
    form.append(amount, date, add, cancel, feedback);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      add.disabled = true;
      try {
        await save({
          ...itemOf(record, photos), purchase: dollarsToCents(form.elements.amount.value),
          purchase_date: form.elements.date.value
        }, named(record));
        if (form.isConnected) panel.replaceChildren();
      } catch (error) {
        feedback.textContent = error.message;
        add.disabled = false;
      }
    });
    panel.replaceChildren(form);
    heading.focus();
  }

  function openFamily(records, data, photos) {
    const heading = make('h3', familyTitle(records[0]));
    heading.tabIndex = -1;
    const tiles = make('div', undefined, 'watch-grid vault-reference-tiles');
    let visible = 0;
    const more = button('Show more', append, 'watch-chip');
    function append() {
      for (const record of records.slice(visible, visible + 6)) {
        const tile = button('', () => confirmWatch(record, data, photos), 'watch-tile');
        tile.append(watchPhoto(record, { size: 96, data: photos, context: data }),
          make('strong', record.reference), make('span', [display(record.dial), record.case_size_mm && record.case_size_mm + ' mm']
            .filter(Boolean).join(' · ')));
        tiles.append(tile);
      }
      visible += 6;
      more.hidden = visible >= records.length;
    }
    append();
    panel.replaceChildren(heading, tiles, more, button('Back to search', () => {
      panel.replaceChildren();
      search.input.focus();
    }, 'watch-chip'));
    heading.focus();
  }

  function suggestions({ data, photos, result, text, close }) {
    const pick = record => () => { close(); confirmWatch(record, data, photos); };
    if (result.nickname && !result.nickname.available) {
      const { maker, family, references, nickname } = result.nickname;
      const record = { maker, collection: family, model: family, reference: references[0] ?? '' };
      return [{ title: familyTitle(record), detail: [nickname, ...references].join(' · '), photoWatch: record, action: pick(record) }];
    }
    if (!result.watches.length) {
      const maker = data.index.brands.find(brand => normalize(text).startsWith(normalize(brand.name) + ' '))?.name;
      const model = (maker ? text.slice(maker.length).trim() : text).slice(0, 120);
      const record = { maker: maker ?? '', model };
      return [{ title: 'Add ' + text + ' anyway', photoWatch: record, action: async () => {
        close();
        try {
          await save({ source: 'manual', model, brand: record.maker, matched_by: 'none' }, named(record));
        } catch (error) {
          const message = make('p', error.message);
          message.setAttribute('role', 'status');
          panel.replaceChildren(message);
        }
      }}];
    }
    const groups = new Map();
    for (const record of result.watches) {
      const name = familyTitle(record);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(record);
    }
    if (groups.size === 1 && !result.brandOnly) {
      const [records] = groups.values();
      // Keep the first result one tap away. Other versions are an explicit choice.
      const ordered = result.nickname || /\d/.test(text) ? records : [...records].sort((a, b) => a.reference.localeCompare(b.reference));
      const record = ordered[0];
      return [
        { title: named({ ...record, reference: '' }), detail: specsLine(record), photoWatch: record, action: pick(record) },
        ...(records.length > 1 ? [{ title: 'See all versions', photoWatch: { maker: record.maker, collection: record.collection }, action: () => {
          close();
          openFamily(ordered, data, photos);
        } }] : [])
      ];
    }
    const grouped = result.brandOnly ? result.models.map(model => {
      const name = model.maker + ' ' + model.family;
      return [name, groups.get(name)];
    }).filter(([, records]) => records?.length) : [...groups];
    return grouped.map(([title, records]) => ({
      title, photoWatch: { maker: records[0].maker, collection: records[0].collection },
      action: () => { close(); openFamily(records, data, photos); }
    }));
  }

  const search = mountSearch(root, { label: 'Add a watch', easy: suggestions, manual });
  return search;
}
