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
  row.append(collectionActions(row, record, { short: row.matches('.directory-row') }));
}
