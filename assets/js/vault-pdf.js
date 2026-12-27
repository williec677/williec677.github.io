/* A small PDF writer for the Vault insurance record. Helvetica text and JPEG photos, US Letter pages. */
export const PAGE_WIDTH = 612;
export const PAGE_HEIGHT = 792;
const swaps = { '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2013': ' ', '\u2014': ' ', '\u2026': '...', '\u00A0': ' ', '\u2022': '\u0095', '\u00B7': '\u00B7' };

// PDF strings use WinAnsi. Characters outside it become a question mark.
export function pdfText(value) {
  let out = '';
  for (const char of String(value ?? '').normalize('NFC')) {
    const swapped = swaps[char] ?? char;
    const code = swapped.charCodeAt(0);
    const safe = swapped.length === 1 && ((code >= 32 && code <= 126) || (code >= 160 && code <= 255) || code === 0x95) ? swapped : '?';
    out += safe === '\\' || safe === '(' || safe === ')' ? '\\' + safe : safe;
  }
  return out;
}

// Helvetica is about half an em wide on average. Bold runs a little wider. This keeps wrapped lines inside the margin.
export const textWidth = (value, size, bold = false) => String(value ?? '').length * size * (bold ? 0.58 : 0.53);

export function wrap(value, size, width, bold = false) {
  const lines = [];
  for (const paragraph of String(value ?? '').split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word;
      if (line && textWidth(next, size, bold) > width) { lines.push(line); line = word; }
      else line = next;
      while (textWidth(line, size, bold) > width && line.length > 1) {
        const fit = Math.max(1, Math.floor(width / (size * (bold ? 0.58 : 0.53))));
        lines.push(line.slice(0, fit));
        line = line.slice(fit);
      }
    }
    lines.push(line);
  }
  return lines;
}

const latin1 = text => Uint8Array.from(text, char => char.charCodeAt(0) & 255);
const number = value => Number(value.toFixed(2)).toString();

export function createPdf() {
  const pages = [];
  const images = [];
  const doc = {
    pages,
    addPage() {
      const page = { ops: [] };
      pages.push(page);
      return page;
    },
    // y is measured from the top of the page.
    text(page, x, y, value, { size = 11, bold = false, color = [0, 0, 0] } = {}) {
      page.ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + number(size) + ' Tf ' + color.map(number).join(' ') + ' rg ' +
        number(x) + ' ' + number(PAGE_HEIGHT - y) + ' Td (' + pdfText(value) + ') Tj ET');
    },
    rect(page, x, y, width, height, { fill = null, stroke = null, line = 1 } = {}) {
      const parts = [];
      if (fill) parts.push(fill.map(number).join(' ') + ' rg');
      if (stroke) parts.push(stroke.map(number).join(' ') + ' RG ' + number(line) + ' w');
      parts.push([x, PAGE_HEIGHT - y - height, width, height].map(number).join(' ') + ' re ' + (fill && stroke ? 'B' : fill ? 'f' : 'S'));
      page.ops.push(parts.join(' '));
    },
    line(page, x1, y1, x2, y2, { color = [0.75, 0.72, 0.66], width = 0.75 } = {}) {
      page.ops.push(color.map(number).join(' ') + ' RG ' + number(width) + ' w ' + number(x1) + ' ' + number(PAGE_HEIGHT - y1) +
        ' m ' + number(x2) + ' ' + number(PAGE_HEIGHT - y2) + ' l S');
    },
    // bytes must be a baseline JPEG in RGB. Returns a handle for drawImage.
    addJpeg(bytes, width, height) {
      if (!(bytes instanceof Uint8Array) || bytes[0] !== 0xFF || bytes[1] !== 0xD8) throw Error('Only JPEG photos can go in the PDF.');
      images.push({ bytes, width, height });
      return images.length - 1;
    },
    drawImage(page, handle, x, y, width, height) {
      page.ops.push('q ' + [width, 0, 0, height, x, PAGE_HEIGHT - y - height].map(number).join(' ') + ' cm /Im' + handle + ' Do Q');
    },
    build(info = {}) {
      if (!pages.length) doc.addPage();
      const parts = [];
      const offsets = [];
      let length = 0;
      const push = chunk => { const bytes = typeof chunk === 'string' ? latin1(chunk) : chunk; parts.push(bytes); length += bytes.length; };
      const object = (id, body, stream) => {
        offsets[id] = length;
        push(id + ' 0 obj\n' + body);
        if (stream) { push('\nstream\n'); push(stream); push('\nendstream'); }
        push('\nendobj\n');
      };
      // Object numbers: 1 catalog, 2 pages, 3 and 4 fonts, 5 info, then images, then page and content pairs.
      const firstImage = 6;
      const firstPage = firstImage + images.length;
      push('%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n');
      object(1, '<< /Type /Catalog /Pages 2 0 R >>');
      object(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, i) => (firstPage + i * 2) + ' 0 R').join(' ') + '] >>');
      object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
      object(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
      object(5, '<< /Title (' + pdfText(info.title || 'Watch collection record') + ') /Producer (MrTicTocTalk Collector\'s Vault) >>');
      images.forEach((image, i) => object(firstImage + i, '<< /Type /XObject /Subtype /Image /Width ' + image.width + ' /Height ' + image.height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + image.bytes.length + ' >>', image.bytes));
      const xobjects = images.length ? ' /XObject << ' + images.map((_, i) => '/Im' + i + ' ' + (firstImage + i) + ' 0 R').join(' ') + ' >>' : '';
      pages.forEach((page, i) => {
        const id = firstPage + i * 2;
        const content = latin1(page.ops.join('\n'));
        object(id, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_WIDTH + ' ' + PAGE_HEIGHT + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' +
          xobjects + ' >> /Contents ' + (id + 1) + ' 0 R >>');
        object(id + 1, '<< /Length ' + content.length + ' >>', content);
      });
      const count = firstPage + pages.length * 2;
      const xref = length;
      let table = 'xref\n0 ' + count + '\n0000000000 65535 f \n';
      for (let id = 1; id < count; id++) table += String(offsets[id]).padStart(10, '0') + ' 00000 n \n';
      push(table + 'trailer\n<< /Size ' + count + ' /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
      const out = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { out.set(part, at); at += part.length; }
      return out;
    }
  };
  return doc;
}
