/* Lays out the insurance record. Pure: watches, serials and JPEG photos in, PDF bytes out. */
import { createPdf, wrap } from './vault-pdf.js';

const margin = 48;
const width = 612 - margin * 2;
const bottom = 792 - 60;
const gold = [0.45, 0.36, 0.21];
const grey = [0.33, 0.35, 0.33];
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = cents => Number.isSafeInteger(cents) && cents >= 0 ? usd.format(cents / 100) : 'Not entered';
const longDate = day => day ? new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(day + 'T00:00:00Z')) : 'Not entered';
const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unnamed watch';

export function insuranceRows(watch, serial = '') {
  return [
    ['Reference number', watch.reference || 'Not entered'],
    ['Serial number', serial || 'Not entered'],
    ['Purchase date', longDate(watch.purchaseDate)],
    ['Purchase price', money(watch.purchase)],
    ['Current value', Number.isSafeInteger(watch.valuation) ? money(watch.valuation) + ' (owner estimate' + (watch.estimateDate ? ', ' + longDate(watch.estimateDate) : '') + ')' : 'Not entered'],
    ['Condition', watch.condition || 'Not entered'],
    ['Box and papers', watch.boxPapers || 'Not entered'],
    ['Warranty until', longDate(watch.warrantyDate)],
    ['Last service', longDate(watch.lastService)]
  ];
}

export function insurancePdf(watches, { serials = {}, photos = new Map(), today, owner = '' } = {}) {
  const doc = createPdf();
  let page, y;
  const newPage = () => { page = doc.addPage(); y = margin; };
  const room = needed => { if (y + needed > bottom) newPage(); };
  const write = (value, options = {}) => {
    const size = options.size ?? 11;
    const lines = wrap(value, size, options.width ?? width, options.bold);
    for (const line of lines) {
      room(size + 4);
      doc.text(page, options.x ?? margin, y + size, line, options);
      y += size + 4;
    }
  };
  newPage();
  const valued = watches.filter(w => Number.isSafeInteger(w.valuation));
  const paid = watches.filter(w => Number.isSafeInteger(w.purchase));
  doc.text(page, margin, y + 10, 'MRTICTOCTALK COLLECTOR VAULT', { size: 9, bold: true, color: gold });
  y += 18;
  write('Watch Collection Insurance Record', { size: 22, bold: true });
  write('Prepared ' + longDate(today), { size: 11, color: grey });
  y += 10;
  for (const label of ['Owner name', 'Policy number', 'Insurer']) {
    room(26);
    doc.text(page, margin, y + 11, label + ':', { size: 11, bold: true });
    if (label === 'Owner name' && owner) doc.text(page, margin + 110, y + 11, owner, { size: 11 });
    doc.line(page, margin + 105, y + 14, margin + width, y + 14);
    y += 26;
  }
  y += 6;
  write('Summary', { size: 14, bold: true, color: gold });
  write('Watches listed: ' + watches.length);
  write('Total purchase price: ' + (paid.length ? money(paid.reduce((n, w) => n + w.purchase, 0)) : 'Not entered') +
    (paid.length && paid.length < watches.length ? ' (' + paid.length + ' of ' + watches.length + ' watches)' : ''));
  write('Total current value: ' + (valued.length ? money(valued.reduce((n, w) => n + w.valuation, 0)) : 'Not entered') +
    (valued.length && valued.length < watches.length ? ' (' + valued.length + ' of ' + watches.length + ' watches)' : ''));
  y += 8;
  write('Schedule of watches', { size: 14, bold: true, color: gold });
  watches.forEach((watch, index) => {
    room(18);
    doc.text(page, margin, y + 11, (index + 1) + '. ' + nameOf(watch).slice(0, 60), { size: 11 });
    const value = Number.isSafeInteger(watch.valuation) ? money(watch.valuation) : money(watch.purchase);
    doc.text(page, margin + width - 110, y + 11, value, { size: 11 });
    y += 16;
  });
  y += 6;
  write('Current values are the owner\'s own estimates unless an appraisal is attached. Photos marked reference photo show the model, not this exact watch. Photos marked owner photo were taken by the owner.', { size: 9, color: grey });

  watches.forEach((watch, index) => {
    const photo = photos.get(watch.id);
    const services = watch.services || [];
    newPage();
    doc.text(page, margin, y + 10, 'WATCH ' + (index + 1) + ' OF ' + watches.length, { size: 9, bold: true, color: gold });
    y += 18;
    write(nameOf(watch), { size: 18, bold: true });
    y += 6;
    const top = y;
    let textX = margin;
    if (photo) {
      const handle = doc.addJpeg(photo.bytes, photo.width, photo.height);
      doc.rect(page, margin, y, 160, 160, { stroke: [0.8, 0.77, 0.7] });
      doc.drawImage(page, handle, margin + 4, y + 4, 152, 152);
      doc.text(page, margin, y + 172, photo.owner ? 'Owner photo' : 'Reference photo. Image: ' + photo.credit, { size: 7, color: grey });
      textX = margin + 176;
    }
    const valueX = textX + 112;
    for (const [term, value] of insuranceRows(watch, serials[watch.id])) {
      const lines = wrap(value, 10.5, margin + width - valueX);
      doc.text(page, textX, y + 11, term, { size: 10.5, bold: true });
      lines.forEach((line, i) => doc.text(page, valueX, y + 11 + i * 14, line, { size: 10.5 }));
      y += Math.max(1, lines.length) * 14 + 4;
    }
    y = Math.max(y, photo ? top + 184 : y) + 8;
    write('Receipts and records', { size: 13, bold: true, color: gold });
    if (services.length) {
      for (const event of services) write('\u2022 ' + longDate(event.date) + '   ' + money(event.cost) + '   ' + event.description, { size: 10.5 });
    } else write('No service receipts recorded yet.', { size: 10.5, color: grey });
    if (watch.legacyExpenses) write('Earlier ownership costs: ' + money(watch.legacyExpenses), { size: 10.5 });
    y += 6;
    write('Attach copies of:', { size: 10.5, bold: true });
    const attach = ['Purchase receipt or invoice', 'Warranty card or papers', ...(services.length ? ['Service invoices (' + services.length + ')'] : []), 'Recent appraisal, if you have one'];
    for (const item of attach) write('[  ]  ' + item, { size: 10.5 });
    if (watch.notes) {
      y += 6;
      write('Notes', { size: 13, bold: true, color: gold });
      write(watch.notes, { size: 10.5 });
    }
  });
  doc.pages.forEach((sheet, i) => {
    doc.text(sheet, margin, 792 - 32, 'MrTicTocTalk Collector\'s Vault   mrtictoctalk.com/collector-vault', { size: 8, color: grey });
    doc.text(sheet, 612 - margin - 60, 792 - 32, 'Page ' + (i + 1) + ' of ' + doc.pages.length, { size: 8, color: grey });
  });
  return doc.build({ title: 'Watch Collection Insurance Record' });
}
