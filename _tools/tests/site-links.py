"""Scan a Jekyll output directory offline, including fragment targets."""
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit, unquote
from lxml import html

root = Path(sys.argv[1])
files = {'/' + f.relative_to(root).as_posix() for f in root.rglob('*') if f.is_file()}
styles = json.loads((root / 'watch-search/lookup/styles.json').read_text())
targets = {}
anchors = {}
images = set()
count = 0
for path in sorted(files):
    if not path.endswith('.html'):
        continue
    doc = html.fromstring((root / path[1:]).read_bytes(), parser=html.HTMLParser(encoding='utf8'))
    anchors[path] = set(doc.xpath('//@id | //a/@name', smart_strings=False))
    refs = [(element.tag, element.get(key).strip())
            for element in doc.xpath('//*[@href or @src]')
            for key in ('href', 'src') if key in element.attrib]
    refs.extend(('img', candidate.split()[0]) for srcset in doc.xpath('//@srcset')
                if not srcset.startswith('data:') for candidate in srcset.split(',') if candidate.strip())
    for tag, ref in refs:
        if ref.startswith(('mailto:', 'data:')):
            continue
        url = urlsplit(urljoin('https://mrtictoctalk.com' + path, ref))
        if url.hostname not in ('mrtictoctalk.com', 'www.mrtictoctalk.com'):
            continue
        dest = unquote(url.path)
        if dest not in files:
            dest = dest.rstrip('/') + '/index.html'
        count += 1
        targets.setdefault((dest, unquote(url.fragment)), path)
        if tag == 'img' and path.startswith('/watches/'):
            images.add(dest)

bad = 0
for (dest, fragment), source in targets.items():
    # Find a Watch interprets these fragments as catalogue filters.
    if dest == '/watch-search/index.html' and fragment.startswith('style='):
        filters = parse_qs(fragment, keep_blank_values=True)
        makers = styles.get(filters['style'][0], {})
        if dest in files and makers and set(filters) <= {'style', 'brand'} and all(
                brand in makers for brand in filters.get('brand', [])):
            continue
    if dest not in files or (fragment and dest in anchors and fragment not in anchors[dest]):
        print(source, '=>', dest, fragment)
        bad += 1
print(len(anchors), 'pages', count, 'references', len(images), 'watch images', bad, 'broken targets')
if len(sys.argv) > 2:
    Path(sys.argv[2]).write_text(json.dumps(sorted(images)))
sys.exit(bool(bad))
