(() => {
  'use strict';
  const privatePage = document.body.hasAttribute('data-private-tool');
  const isVault = document.body.classList.contains('page-vault');
  const page = isVault ? 'collector_vault' : 'market_intelligence';
  const confirmed = new WeakSet();
  let frame, ready = false;
  const queue = [];
  // The private pages accept only categorical, hardcoded values. The analytics SDK
  // never runs in the document that holds watch records or calculator amounts.
  const enums = {
    page_type:['collector_vault'], feature_location:['watch_form','watch_register','service_form'],
    chart_type:['brand_allocation','purchase_vs_estimate','service_by_year','gain_by_watch'],
    export_format:['csv','json'], import_status:['merge','replace'],
    source_page:['collector_vault','watch_search'], placement:['hero','ownership','watch_details','research','newsletter','navigation','watch','article','footer','links_page'],
    form_id:['10249343'], destination:['/app/','/collector-vault/'], action:['view']
  };
  const privateKeys = {
    collector_vault_view:['page_type'], vault_watch_add:['feature_location'], vault_watch_edit:['feature_location'],
    vault_watch_delete:['feature_location'], vault_service_add:['feature_location'], vault_chart_view:['chart_type'],
    vault_export:['export_format'], vault_import:['import_status'], vault_market_research_click:['placement'],
    ownership_calculator_click:['source_page','placement'], newsletter_signup:['source_page','form_id','placement'],
    vault_cta_click:['source_page','placement','destination'],
    watch_search_use:['source_page','action'],
    // Aggregate counts only. These carry no watch details and no user identifiers.
    wrist_check_logged:[], share_card_created:[], insurance_pdf_created:[]
  };
  // Visitors can switch Vault counts off. The choice stays in this browser and also stops the page view count on the next visit.
  const optOutKey = 'mrtictoctalk:vault-analytics-optout';
  const optedOut = () => { try { return localStorage.getItem(optOutKey) === '1'; } catch { return false; } };
  window.collectorAnalytics = {
    optedOut,
    setOptOut(off) {
      try { if (off) localStorage.setItem(optOutKey, '1'); else localStorage.removeItem(optOutKey); } catch { /* Keep the current choice. */ }
      if (off && frame) { frame.remove(); frame = undefined; ready = false; queue.length = 0; }
    }
  };
  function send(message) { frame.contentWindow.postMessage(message, '*'); }
  window.collectorEvent = (name, params) => {
    if (!privatePage) {
      if (typeof window.gtag === 'function' && location.hostname.replace(/^www\./,'') === 'mrtictoctalk.com') window.gtag('event', name, params);
      return;
    }
    if (!frame || !privateKeys[name] || optedOut()) return;
    const safe = {};
    for (const key of privateKeys[name]) {
      if (!enums[key].includes(params[key])) return;
      safe[key] = params[key];
    }
    const message = {channel:'mtt:usage', name, params:safe};
    if (ready) send(message);
    else if (queue.length < 50) queue.push(message);
  };
  function signup(form) {
    if (confirmed.has(form)) return;
    confirmed.add(form);
    window.collectorEvent('newsletter_signup', {source_page:page, form_id:'10249343', placement:'newsletter'});
  }
  let kit;
  const disclosure = document.getElementById('vault-newsletter-disclosure');
  disclosure?.addEventListener('toggle', () => {
    if (!disclosure.open || kit) return;
    const template = disclosure.querySelector('template');
    kit = template.content.firstElementChild.cloneNode(true);
    disclosure.append(kit);
  });
  window.addEventListener('message', e => {
    if (e.origin !== 'null') return;
    if (frame && e.source === frame.contentWindow && e.data === 'mtt:metrics:ready') {
      ready = true;
      queue.splice(0).forEach(send);
    }
    if (!kit || e.source !== kit.contentWindow) return;
    if (e.data === 'mtt:kit:accepted') signup(kit);
    if (Number.isFinite(e.data?.kitHeight) && e.data.kitHeight > 0) {
      kit.style.height = Math.min(2200, Math.max(180, e.data.kitHeight + 8)) + 'px';
    }
  });
  const template = document.getElementById('metrics-document');
  if (template && location.hostname.replace(/^www\./,'') === 'mrtictoctalk.com' && !optedOut()) {
    frame = template.content.firstElementChild.cloneNode(true);
    document.body.append(frame);
  }
  if (privatePage && location.pathname.indexOf('/watch-search') === 0) {
    window.collectorEvent('watch_search_use', {source_page:'watch_search', action:'view'});
  }
  document.addEventListener('ckjs:submission:complete', e => {
    if (!privatePage && e.target.matches?.('form[data-sv-form="10249343"]') && e.detail?.uid === 'ec0751750b') signup(e.target);
  });
  document.addEventListener('click', e => {
    const el = e.target.closest?.('a');
    if (!el) return;
    const kind = el.dataset.collectorLink;
    if (kind === 'collector_vault' || kind === 'ownership_calculator') {
      window.collectorEvent(kind + '_click', {source_page:page, placement:el.dataset.placement});
    } else if (isVault && el.dataset.research) {
      window.collectorEvent('vault_market_research_click', {placement:el.dataset.research});
    }
    if (privatePage && location.pathname.indexOf('/app') !== 0) {
      let dest = '';
      try {
        const url = new URL(el.href, location.href);
        const p = url.pathname;
        if (url.hostname.replace(/^www\./, '') === 'mrtictoctalk.com' || url.origin === location.origin) {
          if (p === '/app' || p === '/app/' || p.indexOf('/app/') === 0) dest = '/app/';
          else if (p === '/collector-vault' || p === '/collector-vault/') dest = '/collector-vault/';
        }
      } catch { dest = ''; }
      if (dest) {
        const placement = el.closest('.desk-hero') ? 'hero' : el.closest('nav, .site-header') ? 'navigation' : el.closest('footer') ? 'footer' : 'article';
        window.collectorEvent('vault_cta_click', {source_page: isVault ? 'collector_vault' : 'watch_search', placement, destination: dest});
      }
    }
  });
})();
