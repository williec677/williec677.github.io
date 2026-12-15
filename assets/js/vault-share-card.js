/* Draws the "My Vault" share card (1080 x 1350, Instagram portrait) on a canvas. Values stay off unless asked for. */
const charcoal = '#171C20';
const gold = '#C5AD84';
const ivory = '#F4EEE3';
const serif = 'Georgia, "Times New Roman", serif';
const sans = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unnamed watch';

// Wraps a name into at most two lines that fit max, measured with fits(text). Extra words end in an ellipsis.
export function cardLines(text, max, fits = line => line.length <= max) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [''];
  let cut = false;
  for (const word of words) {
    const last = lines.length - 1;
    const next = lines[last] ? lines[last] + ' ' + word : word;
    if (fits(next) || !lines[last]) lines[last] = next;
    else if (lines.length < 2) lines.push(word);
    else { cut = true; break; }
  }
  return lines.map((line, i) => {
    let result = line;
    const trimmed = cut && i === lines.length - 1;
    while (result.length > 1 && !fits(trimmed || result !== line ? result + '\u2026' : result)) result = result.slice(0, -1).trimEnd();
    return result === line && !trimmed ? result : result + '\u2026';
  });
}

// Placeholder tile: a gold line watch on cream with the brand in small caps.
function drawPlaceholder(ctx, watch, x, y, tile) {
  const cx = x + tile / 2;
  const cy = y + tile * 0.44;
  const r = tile * 0.2;
  ctx.save();
  ctx.strokeStyle = '#A8905F';
  ctx.lineWidth = Math.max(3, tile * 0.018);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const strapTop = cy - r * 2.1, strapBottom = cy + r * 2.1;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.55, cy - r); ctx.lineTo(cx - r * 0.45, strapTop); ctx.lineTo(cx + r * 0.45, strapTop); ctx.lineTo(cx + r * 0.55, cy - r);
  ctx.moveTo(cx - r * 0.55, cy + r); ctx.lineTo(cx - r * 0.45, strapBottom); ctx.lineTo(cx + r * 0.45, strapBottom); ctx.lineTo(cx + r * 0.55, cy + r);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = Math.max(2, tile * 0.009);
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.75, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = Math.max(2.5, tile * 0.012);
  ctx.beginPath(); ctx.moveTo(cx, cy - r * 0.5); ctx.lineTo(cx, cy); ctx.lineTo(cx + r * 0.34, cy + r * 0.18); ctx.stroke();
  ctx.strokeRect(cx + r * 1.0, cy - r * 0.15, r * 0.16, r * 0.3);
  const brand = (watch.brand || '').trim();
  if (brand) {
    ctx.fillStyle = '#8a7448';
    ctx.textAlign = 'center';
    const size = Math.round(tile * 0.085);
    const baseY = y + tile - tile * 0.08;
    // Small caps: capitals at full size, other letters as smaller capitals.
    const chars = [...brand].map(ch => ({ ch: ch.toUpperCase(), small: ch !== ch.toUpperCase() }));
    const widths = chars.map(({ ch, small }) => { ctx.font = '600 ' + (small ? size * 0.78 : size) + 'px ' + sans; return ctx.measureText(ch).width + size * 0.08; });
    let at = cx - widths.reduce((a, b) => a + b, 0) / 2;
    ctx.textAlign = 'left';
    chars.forEach(({ ch, small }, i) => {
      ctx.font = '600 ' + (small ? size * 0.78 : size) + 'px ' + sans;
      ctx.fillText(ch, at, baseY);
      at += widths[i];
    });
    ctx.textAlign = 'center';
  }
  ctx.restore();
}

// Owner photos fill the whole tile, centered and cropped, never stretched.
function drawCover(ctx, image, x, y, tile) {
  const scale = Math.max(tile / image.width, tile / image.height);
  const w = image.width * scale, h = image.height * scale;
  ctx.drawImage(image, x + (tile - w) / 2, y + (tile - h) / 2, w, h);
}

function rounded(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Sizes: post is the Instagram portrait. story is the 9:16 Story, with its text kept clear of the top and bottom Story overlays.
export const CARD_SIZES = { post: { width: 1080, height: 1350 }, story: { width: 1080, height: 1920 } };

// options: size ('post' or 'story'), watches, photos (Map of watch id to a loaded image), logo (loaded image), credits (array),
// value (text or ''), stat (text or ''). Serials and per watch prices are never drawn.
export function drawShareCard(canvas, { size = 'post', watches, photos = new Map(), owners = new Set(), logo = null, credits = [], value = '', stat = '' }) {
  const story = size === 'story';
  const W = CARD_SIZES[story ? 'story' : 'post'].width;
  const H = CARD_SIZES[story ? 'story' : 'post'].height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = charcoal;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = gold;
  ctx.lineWidth = 3;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const top = story ? 230 : 56;
  if (logo) ctx.drawImage(logo, W / 2 - 55, top, 110, 110);
  ctx.fillStyle = gold;
  ctx.font = '600 30px ' + sans;
  ctx.fillText('MY VAULT', W / 2, top + 150);
  ctx.fillStyle = ivory;
  ctx.font = '64px ' + serif;
  ctx.fillText(watches.length === 1 ? '1 Watch' : watches.length + ' Watches', W / 2, top + 224);
  const shown = watches.slice(0, 6);
  const columns = shown.length <= 2 ? shown.length || 1 : shown.length === 4 ? 2 : 3;
  const rows = Math.ceil(shown.length / columns) || 1;
  const tile = story ? (columns === 3 ? 290 : rows > 1 ? 340 : 380) : (rows > 1 ? 250 : 300);
  const gapX = 40;
  const rowHeight = tile + 112;
  // The Story has room to spare, so a single row sits a little lower, in the middle of the safe area.
  const gridTop = story ? top + 270 + (rows === 1 ? 120 : 0) : 320;
  shown.forEach((watch, index) => {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, shown.length - row * columns);
    const rowWidth = inRow * tile + (inRow - 1) * gapX;
    const x = (W - rowWidth) / 2 + (index % columns) * (tile + gapX);
    const y = gridTop + row * rowHeight;
    ctx.save();
    rounded(ctx, x, y, tile, tile, 22);
    ctx.fillStyle = ivory;
    ctx.fill();
    ctx.clip();
    const image = photos.get(watch.id);
    if (image && owners.has(watch.id)) drawCover(ctx, image, x, y, tile);
    else if (image) ctx.drawImage(image, x + 12, y + 12, tile - 24, tile - 24);
    else drawPlaceholder(ctx, watch, x, y, tile);
    ctx.restore();
    ctx.fillStyle = ivory;
    ctx.font = '600 26px ' + sans;
    cardLines(nameOf(watch), 20, line => ctx.measureText(line).width <= tile + 24).forEach((line, i) => ctx.fillText(line, x + tile / 2, y + tile + 38 + i * 32));
  });
  let y = gridTop + rows * rowHeight + 30;
  ctx.fillStyle = gold;
  if (watches.length > shown.length) {
    ctx.font = '30px ' + sans;
    ctx.fillText('+ ' + (watches.length - shown.length) + ' more in the vault', W / 2, y);
    y += 48;
  }
  if (value) {
    ctx.font = '600 34px ' + sans;
    ctx.fillText(value, W / 2, y);
    y += 46;
  }
  if (stat) {
    ctx.fillStyle = ivory;
    ctx.font = '30px ' + sans;
    ctx.fillText(stat, W / 2, y);
  }
  // Closing lines. In the Story they stay above the bottom 250 pixels that Instagram covers with its reply bar.
  const base = story ? H - 300 : H - 140;
  ctx.fillStyle = gold;
  ctx.font = 'italic 34px ' + serif;
  ctx.fillText('Talking Time. One Watch at a Time.', W / 2, base);
  ctx.fillStyle = ivory;
  ctx.font = '26px ' + sans;
  ctx.fillText('Build yours free at mrtictoctalk.com/collector-vault', W / 2, base + 44);
  if (credits.length) {
    ctx.fillStyle = '#9a968d';
    ctx.font = '18px ' + sans;
    ctx.fillText('Images: ' + credits.join(', '), W / 2, base + 78);
  }
  // Watermark sits in the frame margin, clear of every watch and every line of text.
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = gold;
  ctx.font = '600 22px ' + sans;
  ctx.textAlign = 'right';
  ctx.fillText('@mrtictoctalk', W - 44, base + (story ? 78 : 100));
  ctx.translate(18, H / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.globalAlpha = 0.5;
  ctx.font = '600 16px ' + sans;
  ctx.fillText('MRTICTOCTALK   @mrtictoctalk', 0, 6);
  ctx.restore();
  return canvas;
}
