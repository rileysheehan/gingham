/* The household's lists on a phone: add from the shop, check off in the aisle. No build, no libraries. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var UNDO_MS = 5000, REFRESH_MS = 30000;
  var data = null, current = null, pending = {};      // pending: task id -> timer, checked off but not yet sent
  var refocus = null;                                  // the row a key just toggled, focused again once it is redrawn
  try { current = localStorage.getItem('lists.current'); } catch (e) {}
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  // The line under the tabs is a live region: a refresh that says the same again writes nothing, so it isn't said again.
  function put(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
  function toast(text) { var t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(function () { t.hidden = true; }, 3200); }
  function tidy(text) { return String(text || '').replace(/(\w)'/g, '$1’').replace(/[ \t]+/g, ' ').replace(/^\s+|\s+$/g, ''); }
  function call(method, path, body) {
    return fetch(path, { method: method, headers: { 'X-Gingham': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; }); });
  }
  function show(which) { ['app', 'empty', 'locked'].forEach(function (id) { $(id).hidden = id !== which; }); }
  // A past date says so, in the wall's words: the phone is where things get checked off, and overdue is what matters there.
  function due(text) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text || ''); if (!m) return '';
    var day = new Date(+m[1], +m[2] - 1, +m[3]), today = new Date(); today.setHours(0, 0, 0, 0);
    return (day < today ? 'Overdue since ' : '') + day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  // A task's assignee is the service's id for a person (Todoist's user id); its name comes with the lists, as on the wall.
  // Without one, nothing is shown rather than the id.
  function assignee(t) { var who = t.assignee && data.people && data.people[t.assignee]; return who ? who.name : ''; }

  function render() {
    var names = data.projects || [];
    if (!names.length) return show('empty');
    if (names.indexOf(current) < 0) current = names[0];
    show('app');
    var open = function (name) { return data.tasks.filter(function (t) { return t.project === name && !pending[t.id]; }).length; };
    var tabs = $('tabs'), active = document.activeElement, focused = active && active.getAttribute('data-list');
    if (!refocus && active) refocus = active.getAttribute('data-task');
    tabs.textContent = '';
    names.forEach(function (name) {
      // A count is work to be done, as on the wall's dock, so an empty list shows none.
      var count = open(name), b = el('button', 'chip', count ? name + ' ' + count : name); b.type = 'button'; b.setAttribute('aria-pressed', String(name === current));
      b.onclick = function () { current = name; try { localStorage.setItem('lists.current', name); } catch (e) {} render(); };
      b.setAttribute('data-list', name); tabs.appendChild(b);
      if (name === focused) b.focus({preventScroll:true});
    });
    $('add-input').disabled = false; $('add-go').disabled = saving;
    $('add-input').placeholder = current ? 'Add to ' + current : 'Add something';
    var problem = data.stale || (data.problems || []).indexOf(current) >= 0;
    put('problem', problem ? 'This list could not be refreshed just now, so it may be out of date.' : '');

    var box = $('items'), tasks = data.tasks.filter(function (t) { return t.project === current; }), sections = [], by = Object.create(null);
    box.textContent = '';
    tasks.forEach(function (t) { var s = t.section || ''; if (!by[s]) { by[s] = []; sections.push(s); } by[s].push(t); });
    if (!tasks.length) { refocus = null; box.appendChild(el('p', 'note', problem ? 'Can’t load this list' : 'Nothing on this list')); return; }
    var again = null;
    sections.forEach(function (s) {
      if (s) box.appendChild(el('h2', 'eyebrow section', s));
      var ul = el('ul', 'rows checks');
      by[s].forEach(function (t) {
        var li = el('li', pending[t.id] ? 'done' : ''), grow = el('div', 'grow');
        li.appendChild(el('span', 'check'));
        grow.appendChild(el('div', 'name', tidy(t.title)));
        var sub = pending[t.id] ? 'Tap again to undo' : [assignee(t), due(t.due)].filter(Boolean).join(' · ');
        if (sub) grow.appendChild(el('div', 'sub', sub));
        li.appendChild(grow);
        // A row is a checkbox to a screen reader and to a keyboard as well as to a thumb: its words are the checkbox, the
        // circle beside them is only the picture of one, and the row stays a list item.
        grow.setAttribute('data-task', t.id); grow.setAttribute('role', 'checkbox'); grow.setAttribute('aria-checked', String(!!pending[t.id])); grow.tabIndex = 0;
        li.firstChild.setAttribute('aria-hidden', 'true');
        li.onclick = function () { toggle(t); };
        grow.onkeydown = function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); refocus = t.id; toggle(t); } };
        ul.appendChild(li);
        if (refocus === t.id) again = grow;
      });
      box.appendChild(ul);
    });
    // Only once it is on the page can the row a key just toggled take the focus back.
    if (again) again.focus();
    refocus = null;
  }

  // A check-off waits a few seconds before it is sent, so a thumb that lands on the wrong row costs nothing.
  function toggle(task) {
    if (pending[task.id]) { clearTimeout(pending[task.id]); delete pending[task.id]; return render(); }
    pending[task.id] = setTimeout(function () {
      call('POST', '/api/tasks/' + encodeURIComponent(task.id) + '/close').then(function (r) {
        delete pending[task.id];
        if (r.status === 200 || r.status === 404) data.tasks = data.tasks.filter(function (t) { return t.id !== task.id; });
        else toast(r.data.error || 'Can’t check that off right now');
        render();
      }, function () { delete pending[task.id]; toast('Can’t reach the server'); render(); });
    }, UNDO_MS);
    render();
  }

  var saving = false;
  function failedLoad() {
    if (!data) {
      show('app'); $('add-input').disabled = $('add-go').disabled = true;
      put('problem', 'Can’t load the lists right now. Trying again soon.');
    } else put('problem', 'No connection. Showing what was here a moment ago.');
  }
  function load() {
    return call('GET', '/api/tasks').then(function (r) {
      if (r.status === 401) return show('locked');
      if (r.status !== 200) return failedLoad();
      data = r.data; render();
    }, failedLoad);
  }

  $('add').onsubmit = function (e) {
    e.preventDefault();
    var input = $('add-input'), value = input.value, title = tidy(value), list = current;
    if (!title || !list || saving) return;
    $('add-go').disabled = saving = true;
    call('POST', '/api/tasks', { list: current, title: title }).then(function (r) {
      $('add-go').disabled = saving = false;
      if (r.status !== 200) return toast(r.data.error || 'Can’t add that right now');
      if (current === list && input.value === value) input.value = '';
      if (current === list && (document.activeElement === input || document.activeElement === document.body)) input.focus();
      toast('Added “' + title + '”'); load();
    }, function () { $('add-go').disabled = saving = false; toast('Can’t reach the server'); });
  };
  // Pressing Add must not take the keyboard away between items.
  $('add-go').onmousedown = function (e) { e.preventDefault(); };

  call('GET', '/api/household').then(function (r) { if (r.status === 200 && r.data.name) { $('household').textContent = r.data.name; document.title = r.data.name + ' · Lists'; } }, function () {});
  // The list, as last seen, where the shop has no signal.
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('/sw.js').catch(function () {}); } catch (e) {} }
  load();
  setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
})();
