import { formatValue } from './values.mjs';
import { exactRecord } from '../watch-search/photos.js';

export function matchesVariant(record, row) {
  return record?.maker && record.maker === row.brand &&
    record.case_size_mm > 0 && record.case_size_mm === row.case_size_mm &&
    ['id','product_code','reference','metal','dial','bracelet'].every(key =>
      typeof record[key] === 'string' && record[key].trim() && record[key] === row[key]) &&
    record.bezel === row.bezel;
}

const retail = row => ['retail','msrp'].includes(row.price_type);
export function priceIndex(records, rows) {
  const byId = new Map(records.map(r=>[r.id,r]));
  const summaries = new Map();
  for (const row of rows) {
    if (!matchesVariant(byId.get(row.id),row)) continue;
    if (!summaries.has(row.id)) summaries.set(row.id,{groups:[]});
    const entry = summaries.get(row.id);
    entry.groups.push(row);
    // Vault uses only the official quote. Never substitute a market median.
    if (retail(row) && row.count) entry.value = {
      cents: Math.round(row.price_usd*100), label: row.price_type==='msrp'?'Official MSRP':'Retail', tracked:true
    };
  }
  return {
    forRecord(record) {
      const entry = summaries.get(record?.id);
      return entry && matchesVariant(record,entry.groups[0]) ? entry : null;
    },
    forWatch(watch) {
      const record = byId.get(watch.catalogue_id);
      if (!record || watch.reference !== record.reference || watch.brand !== record.maker ||
          (watch.specs?.metal ?? watch.metal) !== record.metal ||
          (watch.specs?.dial ?? watch.dial) !== record.dial ||
          (watch.specs?.bracelet ?? watch.bracelet) !== record.bracelet ||
          (watch.specs?.size ?? watch.case_size_mm)?.toString().replace(/ mm$/,'') !== String(record.case_size_mm) ||
          !exactRecord(watch,{records:[record]})) return null;
      return summaries.get(record.id) || null;
    }
  };
}
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
});
const time = date => '<time datetime="' + date + '">' + dateFormat.format(new Date(date)) + '</time>';
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function sourceLink(row) {
  const name = escape(row.source_name);
  if (!row.source_url.startsWith('https://')) return name;
  return '<a href="' + escape(row.source_url) + '" target="_blank" rel="noopener noreferrer">' + name + '</a>';
}

function groupMarkup(row) {
  const {count,condition,buyer_premium,alert,stale} = row;
  const badge = count>=10?'High':count>=5?'Medium':'Low';
  const evidence = count ? [row,...row.sources].map(r=>sourceLink(r)+' · '+time(r.observed_date)).join('<br>') : '';
  return '<p>'+condition.replace('_',' ')+' · '+count+(count===1?' comp':' comps')+
    (buyer_premium?' · Buyer premium '+escape(String(buyer_premium)):'')+
    (retail(row) && count?'<br>Official price '+formatValue(Math.round(row.price_usd*100)):'')+
    (count>=3?'<br><strong>Median '+formatValue(row.median)+'</strong><br>Range '+formatValue(row.low)+' to '+
      formatValue(row.high)+'<br><mark>'+badge+' confidence</mark>':'')+
    (alert?'<br>'+escape(String(alert)):'')+(stale?'<br>Stale · '+escape(stale.join(', ')):'')+
    (evidence?'<br>'+evidence:'')+
    (count>3?'<br><a href="/data/market/'+encodeURIComponent(row.id)+'.json">All observations</a>':'')+'</p>';
}

export function pricePanel(summary, heading = 'h2', watch = {}) {
  const groups = summary?.groups || [];
  const item = groups[0] || watch;
  const query = [item.brand || item.maker,item.product_code || item.reference].filter(Boolean).map(x=>'"'+x+'"').join(' ');
  const cards = [['Retail',retail],['Asking',r=>r.price_type==='listing'],['Sold',r=>r.price_type==='sold']];
  return '<section class="market-prices"><'+heading+'>Verified prices · USD</'+heading+'>'+
    (!summary?'<p class="price-empty">No verified prices yet</p>':'')+
    '<div class="tier-grid">'+cards.map(([name,match])=>{
      const rows = groups.filter(match);
      const fallback = query?'<a href="https://www.google.com/search?q='+encodeURIComponent(query+' '+name)+'" rel="noreferrer">Search exact reference</a>':'';
      return '<div class="tier-card"><strong>'+name+'</strong>'+
        (rows.length?rows.map(groupMarkup).join(''):'<p>0 comps</p>')+
        (!rows.length || rows.some(r=>r.count<3)?'No verified comps yet<br>'+fallback:'')+'</div>';
    }).join('')+'</div><a href="/market-intelligence/methodology/">Methodology</a> · '+
    '<a href="https://www.facebook.com/MrTicTocTalk">Report a bad price</a></section>';
}

// Safe DOM rendering of the same price panel, for pages that show it at runtime.
// Every value is written with textContent or as an attribute, so imported or third-party
// text can never become markup. Only absolute https:// links become anchors.
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
};
function safeHttps(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  try { return new URL(url).protocol === 'https:' ? url : null; } catch { return null; }
}
function anchor(label, href, attributes = {}) {
  const link = element('a', label);
  link.setAttribute('href', href);
  for (const [name, value] of Object.entries(attributes)) link.setAttribute(name, value);
  return link;
}
function appendSource(parent, row) {
  const name = String(row.source_name ?? '');
  const href = safeHttps(row.source_url);
  parent.append(href ? anchor(name, href, { target: '_blank', rel: 'noopener noreferrer' }) : document.createTextNode(name));
  parent.append(' · ');
  const stamp = element('time', dateFormat.format(new Date(row.observed_date)));
  stamp.setAttribute('datetime', String(row.observed_date ?? ''));
  parent.append(stamp);
}
function groupNode(row) {
  const { count, condition, buyer_premium, alert, stale } = row;
  const badge = count >= 10 ? 'High' : count >= 5 ? 'Medium' : 'Low';
  const p = element('p');
  const br = () => p.append(element('br'));
  p.append(String(condition).replace('_', ' ') + ' · ' + count + (count === 1 ? ' comp' : ' comps') +
    (buyer_premium ? ' · Buyer premium ' + buyer_premium : ''));
  if (retail(row) && count) { br(); p.append('Official price ' + formatValue(Math.round(row.price_usd * 100))); }
  if (count >= 3) {
    br(); p.append(element('strong', 'Median ' + formatValue(row.median)));
    br(); p.append('Range ' + formatValue(row.low) + ' to ' + formatValue(row.high));
    br(); p.append(element('mark', badge + ' confidence'));
  }
  if (alert) { br(); p.append(String(alert)); }
  if (stale) { br(); p.append('Stale · ' + stale.join(', ')); }
  if (count) {
    [row, ...(row.sources ?? [])].forEach(source => { br(); appendSource(p, source); });
  }
  if (count > 3) { br(); p.append(anchor('All observations', '/data/market/' + encodeURIComponent(row.id) + '.json')); }
  return p;
}

export function pricePanelNode(summary, heading = 'h2', watch = {}) {
  const groups = summary?.groups || [];
  const item = groups[0] || watch;
  const query = [item.brand || item.maker, item.product_code || item.reference].filter(Boolean).map(x => '"' + x + '"').join(' ');
  const cards = [['Retail', retail], ['Asking', r => r.price_type === 'listing'], ['Sold', r => r.price_type === 'sold']];
  const section = element('section', undefined, 'market-prices');
  section.append(element(/^h[1-6]$/.test(heading) ? heading : 'h2', 'Verified prices · USD'));
  if (!summary) section.append(element('p', 'No verified prices yet', 'price-empty'));
  const grid = element('div', undefined, 'tier-grid');
  for (const [name, match] of cards) {
    const rows = groups.filter(match);
    const card = element('div', undefined, 'tier-card');
    card.append(element('strong', name));
    if (rows.length) card.append(...rows.map(groupNode));
    else card.append(element('p', '0 comps'));
    if (!rows.length || rows.some(r => r.count < 3)) {
      card.append('No verified comps yet', element('br'));
      if (query) card.append(anchor('Search exact reference',
        'https://www.google.com/search?q=' + encodeURIComponent(query + ' ' + name), { rel: 'noreferrer' }));
    }
    grid.append(card);
  }
  section.append(grid, anchor('Methodology', '/market-intelligence/methodology/'), ' · ',
    anchor('Report a bad price', 'https://www.facebook.com/MrTicTocTalk'));
  return section;
}

export function targetHits(summary, target) {
  if (!summary || !Number.isSafeInteger(target)) return [];
  const tiers = [['msrp', 'Official Retail (MSRP)'], ['retail', 'Official Retail'],
    ['listing', 'Dealer Asking'], ['sold', 'Completed Sold']];
  const groups = Array.isArray(summary.groups) ? summary.groups : [];
  const valid = value => Number.isSafeInteger(value) && value > 0;
  return tiers.flatMap(([type, label]) => groups
    .filter(row => row.price_type === type && row.count > 0 && !row.stale)
    .flatMap(row => {
      // Official quotes use the brand price. Market tiers use a median only once it is shown (3 or more comps).
      const amount = retail(row) ? Math.round(row.price_usd * 100) : row.count >= 3 ? row.median : null;
      if (!valid(amount) || amount > target) return [];
      const condition = row.condition ? ' · ' + row.condition.replace('_', ' ') : '';
      return [label + condition + ' · ' + formatValue(amount) + ' · ' + row.observed_date];
    }));
}
