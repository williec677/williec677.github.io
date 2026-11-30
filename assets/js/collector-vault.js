(() => {
  'use strict';
  const vault = document.querySelector('#vault');
  const byId = id => document.getElementById(id);
  const form = byId('watch-entry');
  const service = byId('service-entry');
  const catalog = JSON.parse(byId('vault-catalog').textContent);
  const db = VaultStore.open(vault.dataset.store);
  const track = (name, values) => window.collectorEvent?.(name, values);
  const status = message => { byId('vault-status').textContent = message; };
  const textFields = ['brand','model','reference','purchaseDate','estimateDate','condition','boxPapers','warrantyDate','lastService','nextService','notes'];
  const moneyFields = ['purchase','valuation'];
  const controls = byId('watch-controls');
  let snapshot, editing, editRevision, busy = false;
  const label = watch => [watch.brand, watch.model].filter(Boolean).join(' ');

  function render() {
    VaultRegister.render(snapshot.watches, catalog, vault.dataset.base);
    CollectorCharts.vault(byId('vault-charts'), snapshot.watches);
    const select = service.elements.watchId;
    const previous = select.value;
    select.replaceChildren(...snapshot.watches.map(w => new Option(label(w), w.id)));
    if (snapshot.watches.some(w => w.id === previous)) select.value = previous;
    service.hidden = !select.length;
    form.hidden = false;
    byId('backup-controls').hidden = false;
  }

  function reload() {
    try {
      snapshot = db.load();
      render();
    } catch (error) {
      status(error.message);
      form.hidden = service.hidden = byId('backup-controls').hidden = true;
    }
  }
  function reset() {
    editing = null;
    editRevision = null;
    form.reset();
    byId('entry-title').textContent = 'Add a watch';
  }
  function fail(error) {
    status(error.message || 'This action could not be completed.');
    byId('vault-status').focus();
  }
  // Preserve form edits and the revision at which an edit started until the write succeeds.
  async function commit(change, message, event, params, complete) {
    if (busy) return;
    busy = true;
    try {
      snapshot = await change();
      complete?.();
      render();
      status(snapshot.warning || message);
      if (event) track(event, params);
    } catch (error) {
      reload();
      fail(error);
    } finally { busy = false; }
  }
  function cents(field) {
    return field.value === '' ? null : Math.round(field.valueAsNumber * 100);
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const watch = {...editing};
    for (const key of textFields) watch[key] = form.elements[key].value.trim();
    for (const key of moneyFields) watch[key] = cents(form.elements[key]);
    const revision = editing ? editRevision : snapshot.revision;
    commit(() => db.save(watch, revision), 'Watch saved in this browser.', editing ? 'vault_watch_edit' : 'vault_watch_add',
      {feature_location: 'watch_form'}, reset);
  });
  byId('cancel-edit').addEventListener('click', () => { reset(); form.elements.brand.focus(); });
  vault.addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (!action || !snapshot) return;
    const watch = snapshot.watches.find(w => w.id === action.closest('[data-id]')?.dataset.id);
    if (!watch) return;
    switch (action.dataset.action) {
      case 'edit':
        editing = watch;
        editRevision = snapshot.revision;
        for (const key of textFields) form.elements[key].value = watch[key] || '';
        for (const key of moneyFields) form.elements[key].value = watch[key] == null ? '' : (watch[key] / 100).toFixed(2);
        byId('entry-title').textContent = 'Edit watch';
        form.elements.brand.focus();
        break;
      case 'delete':
        if (confirm('Delete this watch and its service records from this browser?')) {
          commit(() => db.remove(watch.id, snapshot.revision), 'Watch removed.', 'vault_watch_delete',
            {feature_location:'watch_register'}, () => { if (editing?.id === watch.id) reset(); });
        }
        break;
      case 'research':
        track('vault_market_research_click', {placement:'watch_details'});
        break;
      case 'calculator':
        try {
          const expenses = watch.services.reduce((n,s) => n + s.cost, watch.legacyExpenses || 0);
          sessionStorage.setItem('mtt:calculator:' + new URL(action.href).pathname,
            JSON.stringify({purchase: watch.purchase, once: expenses}));
        } catch { /* The fixed calculator URL also works without session storage. */ }
        track('ownership_calculator_click', {source_page:'collector_vault',placement:'watch_details'});
        break;
    }
  });
  document.querySelector('[href="#manage"]').addEventListener('click', () => { reset(); });
  service.addEventListener('submit', event => {
    event.preventDefault();
    const fields = service.elements;
    const watch = snapshot.watches.find(w => w.id === fields.watchId.value);
    if (!watch) return;
    if (!watch.brand && watch.legacyName) {
      status('Edit the earlier watch to add its brand before recording service.');
      return;
    }
    const entry = {date:fields.date.value, cost:cents(fields.cost), description:fields.description.value.trim(), nextDate:fields.nextDate.value};
    const changed = {...watch, services:[...watch.services, entry]};
    if (!changed.lastService || entry.date >= changed.lastService) {
      changed.lastService = entry.date;
      if (entry.nextDate) changed.nextService = entry.nextDate;
    }
    commit(() => db.save(changed, snapshot.revision), 'Service recorded.', 'vault_service_add',
      {feature_location:'service_form'}, () => service.reset());
  });
  controls.addEventListener('input', () => VaultRegister.filter(snapshot.watches, catalog, vault.dataset.base));
  byId('reset-filters').addEventListener('click', () => {
    controls.querySelectorAll('input').forEach(el => { el.value = ''; });
    controls.querySelectorAll('select').forEach(el => { el.selectedIndex = 0; });
    VaultRegister.filter(snapshot.watches, catalog, vault.dataset.base);
  });
  function download(format) {
    try {
      const records = db.load().watches;
      const content = format === 'json' ? VaultStore.toJSON(records) : VaultStore.toCSV(records);
      const data = new Blob([content], {type:format === 'json' ? 'application/json' : 'text/csv;charset=utf-8'});
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'MrTicTocTalk-Vault.' + format;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      status('Your export is ready to download.');
      track('vault_export', {export_format:format});
    } catch (error) { fail(error); }
  }
  byId('export-json').addEventListener('click', () => download('json'));
  byId('export-csv').addEventListener('click', () => download('csv'));
  byId('import-apply').addEventListener('click', async () => {
    const file = byId('import-file').files[0];
    if (!file) { status('Choose a JSON backup first.'); return; }
    const revision = snapshot.revision;
    try {
      if (file.size > VaultStore.maxImportBytes) throw Error('Choose a JSON backup of 16 MiB or less.');
      const records = VaultStore.parseBackup(await file.text());
      const mode = byId('import-mode').value;
      if (mode === 'replace' && !confirm('Replace all watches in this browser with this backup?')) return;
      await commit(() => db.import(records, mode, revision), 'Backup imported.', 'vault_import', {import_status:mode},
        () => { reset(); byId('import-file').value = ''; });
    } catch (error) { fail(error); }
  });
  byId('clear-vault').addEventListener('click', () => {
    if (confirm('Clear all watches and service records from this browser? Export a JSON backup first to keep a copy.')) {
      commit(() => db.clear(snapshot.revision), 'Vault cleared.', null, null, reset);
    }
  });
  window.addEventListener('storage', event => {
    if (!db.ownsKey(event.key)) return;
    reload();
    status('The collection changed in another tab. Reopen any active edit before saving.');
  });
  byId('vault-charts').addEventListener('vaultchartview', e => track('vault_chart_view', {chart_type:e.detail.chart_type}));
  reload();
  if (snapshot) track('collector_vault_view', {page_type:'collector_vault'});
})();
