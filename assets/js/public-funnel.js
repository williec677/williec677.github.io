(function () {
  'use strict';
  var host = location.hostname.replace(/^www\./, '');
  if (host !== 'mrtictoctalk.com') return;
  var path = location.pathname || '/';
  if (path === '/app' || path.indexOf('/app/') === 0) return;
  if (document.body && document.body.hasAttribute('data-private-tool')) return;

  function send(name, params) {
    if (typeof window.gtag !== 'function') return;
    params = params || {};
    params.transport_type = 'beacon';
    window.gtag('event', name, params);
  }

  function placementOf(el) {
    if (el.dataset && el.dataset.placement) return el.dataset.placement;
    if (el.closest('.site-header, nav')) return 'navigation';
    if (el.closest('footer, .site-footer')) return 'footer';
    if (el.closest('.cover, .desk-hero, .desk')) return 'hero';
    if (path.indexOf('/links') === 0) return 'links_page';
    if (el.closest('article')) return 'article';
    return 'article';
  }

  function destinationOf(url) {
    var p = url.pathname;
    if (p === '/app' || p === '/app/' || p.indexOf('/app/') === 0) return '/app/';
    if (p === '/collector-vault' || p === '/collector-vault/' || p.indexOf('/collector-vault/') === 0) return '/collector-vault/';
    return '';
  }

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    var linkHost = url.hostname.replace(/^www\./, '');
    if (linkHost === 'mrtictoctalk.com') {
      var dest = destinationOf(url);
      if (dest) {
        send('vault_cta_click', {
          source_page: path,
          placement: placementOf(a),
          destination: dest
        });
      }
    }
    if (linkHost === 'youtube.com' || linkHost === 'm.youtube.com' || linkHost === 'youtu.be') {
      send('outbound_youtube_click', { source_page: path, placement: placementOf(a) });
    }
    if (path.indexOf('/strap-finder') === 0 && linkHost !== 'mrtictoctalk.com' && (url.protocol === 'http:' || url.protocol === 'https:')) {
      var slug = path.replace(/^\/strap-finder\/?/, '').replace(/\/$/, '').replace(/\.html$/, '') || 'index';
      send('strap_finder_use', { source_page: path, action: 'outbound_strap_click', model_slug: slug });
    }
  }, true);

  if (path.indexOf('/strap-finder') === 0) {
    var model = path.replace(/^\/strap-finder\/?/, '').replace(/\/$/, '').replace(/\.html$/, '') || 'index';
    send('strap_finder_use', { source_page: path, action: 'view', model_slug: model });
  }
  if (path.indexOf('/market-intelligence') === 0) {
    send('market_intelligence_use', { source_page: path, action: 'view' });
  }
  if (path.indexOf('/watch-search') === 0) {
    send('watch_search_use', { source_page: '/watch-search/', action: 'view' });
  }

  document.addEventListener('ckjs:submission:complete', function (e) {
    var form = e.target;
    if (!form || !form.matches || !form.matches('form[data-sv-form="10249343"]')) return;
    if (e.detail && e.detail.uid && e.detail.uid !== 'ec0751750b') return;
    var placement = path.indexOf('/newsletter') === 0 ? 'newsletter' : 'footer';
    if (form.closest && form.closest('.newsletter-section, #weekly-watch-report')) placement = path === '/' ? 'footer' : placement;
    send('newsletter_signup', { source_page: path, placement: placement, form_id: '10249343' });
  });
})();
