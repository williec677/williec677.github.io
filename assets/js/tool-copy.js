// Format editorial text only. Keep hrefs, form values and catalogue keys intact.
const copy = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
while (copy.nextNode()) {
  const node = copy.currentNode;
  if (!/[-–—]/.test(node.data) ||
      node.parentElement.closest('script, style, textarea, option, code, svg, [contenteditable]')) continue;
  node.data = node.data.replace(/\s*[–—]\s*/g, ' · ').replace(/-/g, ' ');
}
