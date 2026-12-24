import { collectionActions } from '../../watch-search/collection-actions.js';

const directory = document.querySelector('.watch-browse-page[data-maker]');
const { maker, family } = directory.dataset;

for (const row of directory.querySelectorAll('[data-watch-model]')) {
  const record = {
    ...JSON.parse(row.dataset.variant ?? '{}'),
    id: row.id,
    maker,
    collection: family,
    model: row.dataset.watchModel,
    reference: row.dataset.watchReference ?? directory.dataset.reference
  };
  // Keep empty state markup out of thousands of generated pages.
  if (row.matches('.directory-spec') && !row.querySelector('.market-prices')) {
    const product_code = row.querySelector('h3').textContent.trim();
    import('../../app/prices.mjs').then(({pricePanelNode}) => {
      // Build the panel with DOM APIs so catalogue text never becomes markup.
      row.querySelector('.watch-browse-links').before(
        pricePanelNode(null, 'h4', { maker, product_code }));
    });
  }
  row.append(collectionActions(row, record, { short: row.matches('.directory-row') }));
}
