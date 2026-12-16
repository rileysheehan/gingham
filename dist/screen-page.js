/* Screen time on a phone (MER-2435): what is left today and what tomorrow starts with, and, with the household PIN, time
   added or taken away, a minute at a time, today or tomorrow. The same server, PIN and rules as the wall's screen time
   (DESIGN.md → Screen time): the PIN's token is kept in a variable here and nowhere else, and every change says the date
   this page showed. No build, no libraries. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var REFRESH_MS = 30000, UNDO_MS = 15000, IDLE_MS = 120000, MAX = 240, PRESETS = [1, 5, 10, 15, 30], MINUS = '−';
  var REASONS = [['chores', 'Chores'], ['reading', 'Reading'], ['helping', 'Helping'], ['other', 'Other']];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var data = null, at = 0, zone = '', current = null;
  var token = null, used = 0;           // the manage token while unlocked, and when it was last used
  var choice = { sign: 1, day: 'today', minutes: 1, reason: null };
  var busy = false;                     // a change is on its way: Go waits for its answer
  var pressed = null;                   // {sig, key}: a press whose answer never came, so pressing again resends it
  var undo = null, overDay = '';
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function call(method, path, body, manage) {
    var headers = { 'X-Gingham': '1', 'Content-Type': 'application/json' };
    if (manage) headers['X-Gingham-Manage'] = manage;
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d || {} }; }); });
  }
  // The card at the top and the line under it are live regions, so their words are written only when they change: a
  // refresh or a tick that changes nothing says nothing to a screen reader.
  function put(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
  function show(which) { ['app', 'nobody', 'locked', 'away'].forEach(function (id) { $(id).hidden = id !== which; }); }
  function toast(text, undoFn) {
    $('toast-text').textContent = text; $('toast-undo').hidden = !undoFn; $('toast').hidden = false; undo = undoFn || null;
    clearTimeout(toast.timer); toast.timer = setTimeout(function () { $('toast').hidden = true; undo = null; }, undoFn ? UNDO_MS : 3200);
  }
  $('toast-undo').onclick = function () { var u = undo; undo = null; $('toast').hidden = true; if (u) u(); };

  // Dates are the server's ('2026-11-15'), and times are said in the household's zone, wherever this phone is.
  function weekday(date) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || ''); return m ? DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).getUTCDay()] : ''; }
  function inZone(options) { if (zone) options.timeZone = zone; return options; }
  function time(ms) {
    try { return new Date(ms).toLocaleTimeString('en-US', inZone({ hour: 'numeric', minute: '2-digit' })); }
    catch (e) { zone = ''; return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  }
  function houseHour(ms) { try { return +new Intl.DateTimeFormat('en-US', inZone({ hour: 'numeric', hourCycle: 'h23' })).format(new Date(ms)); } catch (e) { return new Date(ms).getHours(); } }
  function houseDay(ms) { try { return new Intl.DateTimeFormat('en-CA', inZone({ year: 'numeric', month: '2-digit', day: '2-digit' })).format(new Date(ms)); } catch (e) { return ''; } }
  function mins(n) { return n + ' min'; }
  function signed(n) { return (n > 0 ? '+' : n < 0 ? MINUS : '') + mins(Math.abs(n)); }
  function label(e) { return e.kind === 'timer' ? 'Timer' : e.kind === 'earn' ? 'Earned for ' + e.reason : e.minutes > 0 ? 'Added' : 'Taken away'; }
  function amount(e) { return e.kind === 'timer' ? (e.seconds < 30 ? 'under a minute' : MINUS + mins(Math.round(e.seconds / 60))) : signed(e.minutes); }
  // Under each change: when it was set, and for tomorrow's, that it was set today; a change set last night for today says so.
  function sub(e, day) {
    if (e.removed) return 'Removed ' + time(e.removed);
    if (day !== data.day) return 'Set ' + (houseHour(e.at) >= 17 ? 'tonight' : 'today') + ' at ' + time(e.at);
    if (e.kind === 'timer') return time(e.from) + ' to ' + time(e.at);
    var set = houseDay(e.at);
    return set && set < data.day ? 'Set ' + weekday(set) + ' at ' + time(e.at) : time(e.at);
  }
  function people() { return data.people.filter(function (p) { return p.on; }); }
  function person() { var on = people(); return on.filter(function (p) { return p.id === current; })[0] || on[0]; }
  // What is left while a timer runs, counted on from the server's answer and never past zero.
  function leftNow(p) { return p.timer ? p.left - Math.min(Math.max(0, p.left), Math.floor((Date.now() - at) / 1000)) : p.left; }
  function actText(sign, n, day) { return (sign > 0 ? 'Add ' : 'Take away ') + mins(n) + (day === 'today' ? ' today' : (sign > 0 ? ' to ' : ' from ') + weekday(data.tomorrow)); }

  // A row of choices, made once and then only marked, so a button keeps its focus when it is pressed by keyboard.
  function choices(box, cls, list, now, pick) {
    var keys = JSON.stringify(list);
    if (box.keys !== keys) {
      box.keys = keys; box.textContent = '';
      list.forEach(function (c) { var b = el('button', cls, c[1]); b.type = 'button'; b.value = String(c[0]); b.onclick = function () { pick(c[0]); render(); }; box.appendChild(b); });
    }
    [].forEach.call(box.children, mark);
    function mark(b, i) { b.setAttribute('aria-pressed', String(list[i][0] === now)); b.disabled = busy; }
  }

  function render() {
    var on = people();
    if (!on.length) return show('nobody');
    show('app');
    var p = person(); current = p.id;
    var chips = $('people'); chips.hidden = on.length < 2;
    choices(chips, 'chip', on.map(function (x) { return [x.id, x.name]; }), p.id, function (id) { current = id; pressed = null; });
    put('who', p.name);
    put('left', String(Math.floor(Math.max(0, leftNow(p)) / 60)));
    put('ahead', 'Tomorrow starts with ' + mins(Math.max(0, p.tomorrow.total)));
    put('running', p.timer ? 'Timer on since ' + time(p.timer.since) : '');
    $('pin-card').hidden = !!token || !data.pinSet;
    $('no-pin').hidden = !!token || !!data.pinSet;
    $('change').hidden = !token; $('lock').hidden = !token;
    if (token) drawChange(p);
    drawRecord(p);
  }
  function drawChange(p) {
    var tomorrow = weekday(data.tomorrow);
    choices($('sign'), '', [[1, 'Add'], [-1, 'Take away']], choice.sign, function (v) { choice.sign = v; if (v < 0) choice.reason = null; });
    choices($('day'), '', [['today', 'Today, ' + weekday(data.day).slice(0, 3)], ['tomorrow', 'Tomorrow, ' + tomorrow.slice(0, 3)]], choice.day, function (v) { choice.day = v; });
    if (document.activeElement !== $('minutes')) $('minutes').value = String(choice.minutes);
    $('less').disabled = busy || choice.minutes <= 1; $('more').disabled = busy || choice.minutes >= MAX;
    choices($('presets'), 'chip', PRESETS.map(function (n) { return [n, String(n)]; }), choice.minutes, function (v) { choice.minutes = v; });
    $('reasons').hidden = choice.sign < 0;
    choices($('reasons'), 'chip', REASONS, choice.reason, function (v) { choice.reason = choice.reason === v ? null : v; });
    $('go').textContent = actText(choice.sign, choice.minutes, choice.day); $('go').disabled = busy;
    var set = p.tomorrow.entries.filter(function (e) { return !e.removed; });
    $('so-far').textContent = set.length ? 'Already set for ' + tomorrow + ': ' + set.map(function (e) { return signed(e.minutes) + ' at ' + time(e.at); }).join(', ') : 'No changes for tomorrow yet';
  }
  function drawRecord(p) {
    var next = p.tomorrow.entries;
    $('next-head').hidden = !next.length; $('next-head').textContent = weekday(data.tomorrow);
    rows($('next-rows'), p, next, data.tomorrow, null);
    rows($('today-rows'), p, p.entries, data.day, p.timer);
  }
  function rows(ul, p, list, day, timer) {
    ul.textContent = '';
    if (timer) ul.appendChild(row('Timer', 'Running since ' + time(timer.since), 'running', ''));
    list.forEach(function (e) {
      var li = row(label(e), sub(e, day), amount(e), e.removed ? 'gone' : '');
      if (token) {
        var b = el('button', 'small', e.removed ? 'Put back' : 'Remove'); b.type = 'button'; b.disabled = busy;
        b.onclick = function () { if (e.removed) restore(p, e, day); else remove(p, e, day); };
        li.appendChild(b);
      }
      ul.appendChild(li);
    });
  }
  function row(name, under, amt, cls) {
    var li = el('li', cls), grow = el('div', 'grow');
    grow.appendChild(el('div', 'name', name)); grow.appendChild(el('div', 'sub', under));
    li.appendChild(grow); li.appendChild(el('span', 'amt', amt));
    return li;
  }

  function apply(d) {
    data = d; at = Date.now(); put('offline', '');
    render();
    // A press refused because its day was over: say what today is now.
    if (overDay && data.day !== overDay) { $('problem').textContent += ' Today is now ' + weekday(data.day) + '.'; overDay = ''; }
  }
  function load() {
    return call('GET', '/api/rewards').then(function (r) {
      if (r.status === 401) return show('locked');
      if (r.status !== 200 || !r.data.people) { if (data) put('offline', 'Can’t load screen time right now. Showing what was here a moment ago.'); else show('away'); return; }
      apply(r.data);
    }, function () { if (data) put('offline', 'No connection. Showing what was here a moment ago.'); else show('away'); });
  }

  // The PIN, once, for a token; the PIN itself is cleared from the box at once and kept nowhere.
  $('unlock').onsubmit = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var pin = $('pin').value; $('pin-problem').textContent = '';
    if (pin.length < 4) { $('pin-problem').textContent = 'A PIN is at least four digits.'; return; }
    $('unlock-go').disabled = true;
    call('POST', '/api/rewards/unlock', { pin: pin }).then(function (r) {
      $('unlock-go').disabled = false; $('pin').value = '';
      if (r.status !== 200 || !r.data.token) { $('pin-problem').textContent = r.data.error || 'That didn’t work. Try again.'; backToPin(); return; }
      token = r.data.token; used = Date.now(); choice.day = 'today'; choice.minutes = 1; pressed = null;
      if (data) render();
    }, function () { $('unlock-go').disabled = false; $('pin').value = ''; toast('Can’t reach the server'); backToPin(); });
  };
  // A refused PIN leaves the cursor in the PIN box, to try again: the disabled button had dropped it to the page.
  // Only from nowhere or the button, so a reader who moved on while the frame answered stays where they went.
  function backToPin() {
    var at = document.activeElement;
    if (!at || at === document.body || at === $('unlock-go')) $('pin').focus();
  }
  function lock(note) {
    if (token) call('POST', '/api/rewards/lock', {}, token).catch(function () {});
    token = null; pressed = null;
    if (note) toast(note);
    if (data) render();
  }
  $('lock').onclick = function () { lock(); };

  function minutesTyped() { var n = parseInt($('minutes').value, 10); return isNaN(n) ? choice.minutes : Math.max(1, Math.min(MAX, n)); }
  $('minutes').onchange = function () { choice.minutes = minutesTyped(); render(); };
  $('less').onclick = function () { choice.minutes = Math.max(1, minutesTyped() - 1); render(); };
  $('more').onclick = function () { choice.minutes = Math.min(MAX, minutesTyped() + 1); render(); };

  // A guarded change, with the token; a token the server has forgotten (two quiet minutes, or a restart) locks the page.
  function change(action, body, done) {
    return call('POST', '/api/rewards/' + action, body, token).then(function (r) {
      if (r.status === 200) { used = Date.now(); apply(r.data); if (done) done(r.data); return r; }
      if (r.status === 403 && r.data.locked) { lock('Locked. Enter the household PIN again.'); return r; }
      toast(r.data.error || 'That didn’t work. Nothing changed.');
      if (r.status === 409) load();
      return r;
    }, function () { toast('Can’t reach the server'); return { status: 0, data: {} }; });
  }
  function remove(p, e, day) {
    change('remove', { person: p.id, entry: e.id, day: day }, function () { toast('Removed ' + label(e).toLowerCase() + ', ' + amount(e), function () { change('restore', { person: p.id, entry: e.id, day: day }); }); });
  }
  function restore(p, e, day) { change('restore', { person: p.id, entry: e.id, day: day }, function () { toast('Put back ' + amount(e)); }); }

  // One press, one change: a key made when Go is pressed, and the same key if the same press is sent again because its
  // answer never came, so the server adds it once.
  function pressKey(sig) {
    if (pressed && pressed.sig === sig) return pressed.key;
    var key = 'p', c = window.crypto, parts = [], i;
    if (c && c.getRandomValues) { var a = new Uint32Array(4); c.getRandomValues(a); for (i = 0; i < 4; i++) parts.push(a[i]); }
    else for (i = 0; i < 4; i++) parts.push(Math.floor(Math.random() * 4294967296));
    parts.forEach(function (n) { key += ('0000000' + n.toString(36)).slice(-7); });
    pressed = { sig: sig, key: key };
    return key;
  }
  $('go').onclick = function () {
    if (busy || !token || !data) return;
    choice.minutes = minutesTyped();
    var p = person(), date = choice.day === 'tomorrow' ? data.tomorrow : data.day, ahead = date !== data.day;
    var minutes = choice.sign * choice.minutes, reason = choice.sign > 0 ? choice.reason : null, shown = data.day;
    var key = pressKey(JSON.stringify([p.id, minutes, reason, date]));
    busy = true; $('problem').textContent = ''; render();
    call('POST', '/api/rewards/adjust', { person: p.id, minutes: minutes, reason: reason, day: date, key: key }, token).then(function (r) {
      busy = false;
      if (r.status === 200 || (r.status >= 400 && r.status < 500)) pressed = null;
      if (r.status === 200) {
        used = Date.now(); choice.reason = null; apply(r.data);
        var made = r.data.changed || {}, whose = p.name + '’s ' + (ahead ? weekday(date) : 'day') + (reason ? ' for ' + reason : '');
        toast((minutes > 0 ? 'Added ' + mins(minutes) + ' to ' : 'Took ' + mins(-minutes) + ' from ') + whose,
          made.entry && function () { change('remove', { person: p.id, entry: made.entry, day: made.day }); });
        backToGo();
        return;
      }
      if (r.status === 403 && r.data.locked) return lock('Locked. Enter the household PIN again.');
      $('problem').textContent = r.data.error || 'That didn’t work. Nothing changed.';
      if (r.status === 409) { overDay = shown; load(); }
      render(); backToGo();
    }, function () { busy = false; render(); backToGo(); toast('No connection. Press again to send it; it won’t count twice.'); });
  };
  // Go is off while a press is on its way, which drops the cursor to the page; once it is back on, so is the cursor
  // (WCAG 2.4.3). The same guard as backToPin: a reader who moved on while the frame answered stays where they went.
  function backToGo() {
    var at = document.activeElement;
    if (!at || at === document.body || at === $('go')) $('go').focus();
  }

  // Once every few seconds: the minutes of a running timer, and the lock the server keeps after two quiet minutes.
  function tick() {
    if (token && Date.now() - used > IDLE_MS) { token = null; pressed = null; if (data) render(); toast('Locked after two quiet minutes'); return; }
    var p = data && people().length ? person() : null;
    if (p && p.timer) put('left', String(Math.floor(Math.max(0, leftNow(p)) / 60)));
  }

  call('GET', '/api/household').then(function (r) {
    if (r.status !== 200) return;
    if (r.data.name) { $('household').textContent = r.data.name; document.title = r.data.name + ' · Screen time'; }
    if (r.data.timezone) { zone = r.data.timezone; if (data) render(); }
  }, function () {});
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('/sw.js').catch(function () {}); } catch (e) {} }
  load();
  setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
  setInterval(tick, 5000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
})();
