(function () {
  const menu = document.querySelector('.nav-wrap');
  if (!menu) return;
  const toggle = menu.querySelector('summary');

  menu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    toggle.focus();
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
  });
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) menu.open = false;
  });
})();

(function () {
  var body = document.querySelector(".post-body");
  if (!body) return;
  var headings = body.querySelectorAll("h2");
  if (headings.length < 3) return;
  var nav = document.createElement("nav");
  nav.className = "toc";
  nav.setAttribute("aria-label", "In this article");
  var kicker = document.createElement("p");
  kicker.className = "kicker";
  kicker.textContent = "In this article";
  var list = document.createElement("ol");
  for (var i = 0; i < headings.length; i++) {
    var hx = headings[i];
    if (!hx.id) hx.id = "section-" + (i + 1);
    var li = document.createElement("li");
    var a = document.createElement("a");
    a.href = "#" + hx.id;
    a.textContent = hx.textContent;
    hx.tabIndex = -1;
    li.appendChild(a);
    list.appendChild(li);
  }
  nav.appendChild(kicker);
  nav.appendChild(list);
  body.parentNode.insertBefore(nav, body);
})();

(function () {
  const finder = document.querySelector('.page.find');
  if (!finder) return;
  const collection = finder.querySelector('#vault');
  const launchers = new WeakMap();

  finder.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const action = button.textContent.trim();
    const card = button.closest('.find-card');

    // Capture before the existing handlers render or replace the collection form.
    if (card && (action === 'Add to My Collection' || action === 'Add another')) {
      launchers.set(card, button);
    } else if (button.matches('#by-hand,.vault-add') || action === 'Add it by hand' ||
               (collection.contains(button) && action === 'Edit')) {
      launchers.set(collection, button);
    }

    const form = button.closest('.vault-form');
    if (action !== 'Cancel' || !form) return;
    const scope = card || collection;
    const opener = launchers.get(scope);
    launchers.delete(scope);
    // A Cancel handler may remove the original button and recreate its view.
    requestAnimationFrame(() => {
      if (form.isConnected) return;
      const replacement = opener && [...scope.querySelectorAll('button')]
        .find(candidate => candidate.textContent.trim() === opener.textContent.trim());
      const fallback = card ? finder.querySelector('#query') :
        finder.querySelector(collection.hidden ? '#by-hand' : '#mine');
      const target = [opener, replacement, fallback].find(candidate =>
        candidate?.isConnected && !candidate.disabled && candidate.getClientRects().length);
      target?.focus();
    });
  }, {capture:true});
})();
