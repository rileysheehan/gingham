// The phone pages' own scripts, run with no browser: dist/setup-page.js and dist/lists-page.js in a vm, against a page of
// stand-in elements (any id the script asks for exists, and remembers what is put in it) and a fetch the test answers.
// Enough to read back the words a script writes; the layout is test/shots.cjs's job. A redraw really takes the old nodes
// out, and the cursor with them, as a browser does, so where the cursor goes next can be checked (MER-2942).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.className = ''; this.style = {setProperty() {}}; this.attrs = {}; this.text = ''; this.hidden = false; this.value = ''; this.placeholder = ''; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  insertBefore(c) { return this.appendChild(c); }
  removeChild(c) { this.children = this.children.filter(x => x !== c); c.parentNode = null; El.drop(c); return c; }
  get firstChild() { return this.children[0] || null; }
  set textContent(v) { const gone = this.children; this.text = String(v); this.children = []; gone.forEach(c => { c.parentNode = null; El.drop(c); }); this.writes = (this.writes || 0) + 1; }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  // A node is on the page when it hangs from the body or is one the page found by its id (the markup's own elements).
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === El.doc.body || !!n.fromMarkup; }
  get nextElementSibling() { const s = this.parentNode ? this.parentNode.children : []; return s[s.indexOf(this) + 1] || null; }
  getClientRects() { for (let n = this; n; n = n.parentNode) if (n.hidden) return []; return [{}]; }
  // Selectors: a tag, [attribute], or tag[attribute], and lists of them; anything else matches nothing.
  matches(selector) { return selector.split(',').some(one => { const m = one.trim().match(/^([a-z]*)(?:\[([\w-]+)\])?$/); return !!m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || m[2] in this.attrs); }); }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector) { return this.children.flatMap(c => (c.matches(selector) ? [c] : []).concat(c.querySelectorAll(selector))); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || new El('div'); }
  focus() { if (El.doc && this.isConnected && this.getClientRects().length) El.doc.activeElement = this; } scrollIntoView() {} addEventListener() {}
  static drop(gone) { const doc = El.doc; for (let n = doc && doc.activeElement; n; n = n.parentNode) if (n === gone) { doc.activeElement = doc.body; return; } }
}
const OFFLINE = Symbol('offline');
function page(script, answers) {
  const ids = {}, intervals = {}, document = {
    title: '', getElementById: id => ids[id] || (ids[id] = Object.assign(new El('div'), {fromMarkup: true})), createElement: tag => new El(tag),
    querySelector: () => null, addEventListener() {}, hidden: false, body: new El('body'),
    querySelectorAll: selector => [...new Set([document.body, ...Object.values(ids).filter(n => !n.parentNode)].flatMap(n => n.querySelectorAll(selector)))]
  };
  document.activeElement = document.body; El.doc = document;
  // An answer is found by its exact path first, then by the start of one. One that is a function is handed the request's
  // body and options: it may answer `{__status, ...}` for another status, or OFFLINE, for no connection at all.
  const respond = (url, options = {}) => {
    const key = url in answers ? url : Object.keys(answers).find(k => url.startsWith(k));
    if (!key) return {status: 404, body: {}};
    let body = typeof answers[key] === 'function' ? answers[key](options.body ? JSON.parse(options.body) : undefined, options) : answers[key], status = 200;
    if (body === OFFLINE) return OFFLINE;
    if (body && body.__status) { status = body.__status; body = {...body}; delete body.__status; }
    return {status, body};
  };
  const fetch = (url, options) => { const r = respond(url, options); return r === OFFLINE ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({status: r.status, json: () => Promise.resolve(r.body)}); };
  // A browser never names a timer 0, and the lists page keeps a check-off's timer as the mark that it is pending.
  const window = {document, fetch, location: {search: '', hash: '', pathname: '/'}, history: {}, navigator: {}, localStorage: {getItem: () => null, setItem() {}},
    setTimeout: () => 1, clearTimeout() {}, setInterval: (fn, ms) => { intervals[ms] = fn; return 0; }, addEventListener() {}, console};
  window.window = window;
  vm.createContext(window);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', script), 'utf8'), window, {filename: 'dist/' + script});
  return {$: id => document.getElementById(id), intervals, settle: () => new Promise(r => setImmediate(r))};
}

test('The setup page says where each list comes from, Todoist too, never "undefined" (polish pass, P-09)', async () => {
  const setup = {household: {name: 'The Ashbys', place: 'Springfield', timezone: 'America/Chicago'}, calendars: [], countdowns: [], frames: [], devices: [],
    lists: [{id: 'l1', name: 'Family', person: false, kind: 'here'}, {id: 'l2', name: 'Grocery', person: false, kind: 'todoist'}, {id: 'l3', name: 'June', person: true, kid: true, color: '#e0823d', kind: 'microsoft'}],
    todoist: {connected: true}, googletasks: {available: false}, microsoft: {available: true, connected: true}, caldav: {connected: false}, homeassistant: {connected: false},
    photos: {connected: false, folder: {}}, pin: {set: false}};
  const p = page('setup-page.js', {'/api/setup': setup});
  await p.settle(); await p.settle();
  const sub = li => li.children.find(c => c.className === 'grow').children.find(c => /^sub/.test(c.className)).textContent;
  assert.deepEqual(p.$('l-list').children.map(sub), ['A household list · kept here', 'A household list · from Todoist', 'A young child’s list · from Microsoft To Do']);
});

test('The lists page shows no zero counts and always has something in the add box (polish pass, P-11)', async () => {
  const tasks = {projects: ['Grocery', 'Garage'], tasks: [{id: 't1', title: 'Limes', project: 'Grocery', section: '', due: ''}, {id: 't2', title: 'Eggs', project: 'Grocery', section: '', due: ''}]};
  const p = page('lists-page.js', {'/api/tasks': tasks, '/api/household': {name: 'The Ashbys'}});
  await p.settle(); await p.settle();
  assert.deepEqual(p.$('tabs').children.map(b => b.textContent), ['Grocery 2', 'Garage']);
  assert.equal(p.$('add-input').placeholder, 'Add to Grocery');
  // The markup's own placeholder covers the page before any list has loaded (offline, or still loading).
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'dist', 'lists.html'), 'utf8'), /id="add-input" placeholder="Add something"/);
});

test('A row on the lists page is a checkbox to a screen reader and a keyboard, and a key checks it off as a tap does', async () => {
  const tasks = {projects: ['Grocery'], tasks: [{id: 't1', title: 'Limes', project: 'Grocery', section: '', due: ''}]};
  const p = page('lists-page.js', {'/api/tasks': tasks, '/api/household': {name: 'The Ashbys'}});
  await p.settle(); await p.settle();
  const row = () => p.$('items').children[0].children[0].children.find(c => c.className === 'grow');
  assert.equal(row().getAttribute('role'), 'checkbox');
  assert.equal(row().getAttribute('aria-checked'), 'false');
  assert.equal(row().tabIndex, 0);
  let prevented = false;
  row().onkeydown({key: ' ', preventDefault() { prevented = true; }});
  assert.ok(prevented, 'the space bar does not scroll the page');
  assert.equal(row().getAttribute('aria-checked'), 'true');
  assert.equal(p.$('items').children[0].children[0].className, 'done');
  row().onkeydown({key: 'Enter', preventDefault() {}});
  assert.equal(row().getAttribute('aria-checked'), 'false', 'a second press undoes it, as a second tap does');
});

// Screen time on a phone (MER-2435): Saturday 14 November, 7:10 PM in Chicago, the real rewards.js on its own clock, the
// PIN made up. What the page shows locked and unlocked, the date it sends, one press as one change, and the refusals.
const {createRewards} = require('../rewards');
const SAT = Date.parse('2026-11-14T19:10:00-06:00');
function household(extra = {}) {
  let t = SAT;
  const r = createRewards({persist: false, now: () => t, zone: () => 'America/Chicago', initial: {people: [{id: 'june', name: 'June', on: true, allowance: 30, days: {'2026-11-14': {allowance: 30, entries: [
    {id: 'e1', at: '2026-11-14T22:05:00.000Z', kind: 'adjust', minutes: -5, by: 'g'}, {id: 'e2', at: '2026-11-14T23:30:00.000Z', kind: 'timer', seconds: 900, from: '2026-11-14T23:15:00.000Z', by: 'g'}]}}}]}});
  const sent = [], token = 'T'.repeat(43), view = out => ({...out, pinSet: true, ...extra});
  const guard = (options, fn) => options.headers['X-Gingham-Manage'] === token ? fn() : {__status: 403, error: 'Locked. Enter the household PIN again.', locked: true};
  const run = fn => { try { return fn(); } catch (e) { return {__status: e.status, error: e.message}; } };
  return {sent, token, move: ms => { t += ms; }, answers: {
    '/api/household': {name: 'The Ashbys', timezone: 'America/Chicago'},
    '/api/rewards': () => view(r.read()),
    '/api/rewards/unlock': body => { sent.push(['unlock', body]); return body.pin === '2580' ? {token, expiresIn: 120} : {__status: 403, error: 'That is not the PIN.'}; },
    '/api/rewards/lock': () => ({ok: true}),
    '/api/rewards/adjust': (body, options) => { sent.push(['adjust', body, options.headers]); return guard(options, () => run(() => view(r.adjust(body.person, body.minutes, body.reason, 'phone', {day: body.day, key: body.key})))); },
    '/api/rewards/remove': (body, options) => { sent.push(['remove', body]); return guard(options, () => run(() => view(r.remove(body.person, body.entry, 'phone', body.day)))); },
    '/api/rewards/restore': (body, options) => { sent.push(['restore', body]); return guard(options, () => run(() => view(r.restore(body.person, body.entry, 'phone', body.day)))); }
  }};
}
const texts = box => box.children.map(c => c.textContent);
const pressed = box => box.children.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
const click = (box, text) => { const b = box.children.find(c => c.textContent === text); assert.ok(b, 'no ' + text); b.onclick(); };
async function unlocked(h) {
  const p = page('screen-page.js', h.answers);
  await p.settle(); await p.settle();
  p.$('pin').value = '2580'; p.$('unlock').onsubmit({preventDefault() {}});
  await p.settle(); await p.settle();
  return p;
}

test('The phone page, locked: the time left, what tomorrow starts with, the record, and the PIN; no way to change anything', async () => {
  const h = household(), p = page('screen-page.js', h.answers);
  await p.settle(); await p.settle();
  assert.deepEqual([p.$('app').hidden, p.$('locked').hidden, p.$('nobody').hidden], [false, true, true]);
  assert.deepEqual([p.$('household').textContent, p.$('who').textContent, p.$('left').textContent, p.$('ahead').textContent], ['The Ashbys', 'June', '10', 'Tomorrow starts with 30 min']);
  assert.equal(p.$('people').hidden, true, 'one person: no chips');
  assert.deepEqual([p.$('pin-card').hidden, p.$('change').hidden, p.$('lock').hidden], [false, true, true]);
  assert.deepEqual(texts(p.$('today-rows')), ['Timer5:15 PM to 5:30 PM−15 min', 'Taken away4:05 PM−5 min'], 'in the household\'s zone, newest first');
  assert.equal(p.$('next-head').hidden, true);
  const html = fs.readFileSync(path.join(__dirname, '..', 'dist', 'screen.html'), 'utf8');
  assert.match(html, /<input id="pin" type="password" inputmode="numeric" autocomplete="off"/);
  assert.match(html, /<input id="minutes" inputmode="numeric"/);
});

test('Unlocked: Today, Sat and Tomorrow, Sun, a minute at a time or typed, and a button that says the whole act', async () => {
  const h = household(), p = await unlocked(h);
  assert.deepEqual(h.sent[0], ['unlock', {pin: '2580'}]);
  assert.equal(p.$('pin').value, '', 'the PIN is cleared from its box');
  assert.deepEqual([p.$('pin-card').hidden, p.$('change').hidden, p.$('lock').hidden], [true, false, false]);
  assert.deepEqual([texts(p.$('sign')), texts(p.$('day')), pressed(p.$('day'))], [['Add', 'Take away'], ['Today, Sat', 'Tomorrow, Sun'], ['Today, Sat']]);
  assert.deepEqual([texts(p.$('presets')), pressed(p.$('presets')), p.$('minutes').value], [['1', '5', '10', '15', '30'], ['1'], '1']);
  assert.deepEqual([p.$('less').disabled, p.$('more').disabled, p.$('go').textContent], [true, false, 'Add 1 min today']);
  assert.equal(p.$('so-far').textContent, 'No changes for tomorrow yet');
  click(p.$('sign'), 'Take away'); click(p.$('day'), 'Tomorrow, Sun');
  p.$('more').onclick(); p.$('more').onclick();
  assert.equal(p.$('go').textContent, 'Take away 3 min from Sunday');
  for (const [typed, shown] of [['4', '4'], ['999', '240'], ['0', '1'], ['abc', '1'], ['4', '4']]) { p.$('minutes').value = typed; p.$('minutes').onchange(); assert.equal(p.$('minutes').value, shown, typed); }
  assert.equal(p.$('go').textContent, 'Take away 4 min from Sunday');
  assert.equal(p.$('reasons').hidden, true, 'a reason goes only with time added');
  click(p.$('sign'), 'Add');
  assert.deepEqual([p.$('reasons').hidden, texts(p.$('reasons'))], [false, ['Chores', 'Reading', 'Helping', 'Other']]);
  assert.equal(h.sent.length, 1, 'choosing writes nothing');
  assert.deepEqual(texts(p.$('today-rows')).map(t => t.slice(-6)), ['Remove', 'Remove'], 'unlocked: each entry can be removed');
});

test('Four minutes from Sunday on the phone: one press, Sunday\'s date and the token; what is set, and Undo', async () => {
  const h = household(), p = await unlocked(h);
  click(p.$('sign'), 'Take away'); click(p.$('day'), 'Tomorrow, Sun');
  p.$('minutes').value = '4';
  p.$('go').onclick();
  assert.equal(p.$('go').disabled, true, 'it waits for the answer');
  p.$('go').onclick();
  await p.settle(); await p.settle();
  const adjusts = h.sent.filter(s => s[0] === 'adjust');
  assert.equal(adjusts.length, 1, 'a second tap before the answer sends nothing');
  const [, body, headers] = adjusts[0];
  assert.deepEqual([body.person, body.minutes, body.day, body.reason], ['june', -4, '2026-11-15', null]);
  assert.match(body.key, /^[A-Za-z0-9_-]{8,40}$/);
  assert.equal(headers['X-Gingham-Manage'], h.token);
  assert.equal(p.$('go').disabled, false);
  assert.deepEqual([p.$('toast-text').textContent, p.$('toast-undo').hidden], ['Took 4 min from June’s Sunday', false]);
  assert.deepEqual([p.$('left').textContent, p.$('ahead').textContent], ['10', 'Tomorrow starts with 26 min'], 'today is as it was');
  assert.equal(p.$('so-far').textContent, 'Already set for Sunday: −4 min at 7:10 PM');
  assert.deepEqual([p.$('next-head').hidden, p.$('next-head').textContent, texts(p.$('next-rows'))], [false, 'Sunday', ['Taken awaySet tonight at 7:10 PM−4 minRemove']]);
  p.$('toast-undo').onclick();
  await p.settle(); await p.settle();
  const undone = h.sent[h.sent.length - 1];
  assert.deepEqual([undone[0], undone[1].day], ['remove', '2026-11-15']);
  assert.deepEqual([p.$('ahead').textContent, p.$('so-far').textContent, p.$('next-rows').children[0].className], ['Tomorrow starts with 30 min', 'No changes for tomorrow yet', 'gone']);
});

test('No connection: the press is sent again with the same key, so it counts once; a forgotten token locks the page', async () => {
  const h = household(), p = await unlocked(h);
  const real = h.answers['/api/rewards/adjust'];
  let lost = true;
  h.answers['/api/rewards/adjust'] = (body, options) => { const out = real(body, options); return lost ? OFFLINE : out; };   // it landed, the answer didn't
  click(p.$('sign'), 'Take away');
  p.$('go').onclick();
  await p.settle(); await p.settle();
  assert.equal(p.$('toast-text').textContent, 'No connection. Press again to send it; it won’t count twice.');
  lost = false;
  p.$('go').onclick();
  await p.settle(); await p.settle();
  const [first, again] = h.sent.filter(s => s[0] === 'adjust').map(s => s[1].key);
  assert.equal(first, again, 'the same press');
  assert.equal(p.$('left').textContent, '9', 'one minute, not two');
  p.$('go').onclick();
  await p.settle(); await p.settle();
  assert.notEqual(h.sent.filter(s => s[0] === 'adjust')[2][1].key, first, 'a new press after an answer is a new key');
  assert.equal(p.$('left').textContent, '8');
  h.answers['/api/rewards/adjust'] = () => ({__status: 403, error: 'Locked. Enter the household PIN again.', locked: true});
  p.$('go').onclick();
  await p.settle(); await p.settle();
  assert.deepEqual([p.$('pin-card').hidden, p.$('change').hidden, p.$('toast-text').textContent], [false, true, 'Locked. Enter the household PIN again.']);
});

test('The card at the top is a live region: a refresh that changes nothing, and a timer\'s tick inside a minute, write nothing to it', async () => {
  // June's timer has run 2½ minutes of her 10: 7 min 30 s left, so the next few seconds stay on 7.
  const view = {unit: 'min', day: '2026-11-14', tomorrow: '2026-11-15', now: SAT, pinSet: true, people: [{id: 'june', name: 'June', on: true, left: 450,
    timer: {since: SAT - 150000}, entries: [], tomorrow: {total: 30, entries: []}}]};
  const p = page('screen-page.js', {'/api/household': {name: 'The Ashbys', timezone: 'America/Chicago'}, '/api/rewards': () => view});
  await p.settle(); await p.settle();
  const card = ['who', 'left', 'ahead', 'running'], writes = () => card.map(id => p.$(id).writes || 0);
  assert.deepEqual(card.map(id => p.$(id).textContent), ['June', '7', 'Tomorrow starts with 30 min', 'Timer on since 7:07 PM']);
  const before = writes();
  p.intervals[30000](); await p.settle(); await p.settle();
  p.intervals[5000]();
  assert.deepEqual(writes(), before, 'nothing changed, so nothing is said again');
  view.people[0].left = 390;                                 // a minute later: the minute is the one word that changes
  p.intervals[30000](); await p.settle(); await p.settle();
  assert.deepEqual([p.$('left').textContent, writes()], ['6', [before[0], before[1] + 1, before[2], before[3]]]);
});

test('Past midnight, Saturday\'s press is refused and says what today is now; with no PIN, the page says where to set one', async () => {
  const h = household(), p = await unlocked(h);
  h.move(5 * 3600000);                                      // 12:10 AM Sunday on the server; the page still shows Saturday
  click(p.$('sign'), 'Take away');
  p.$('go').onclick();
  await p.settle(); await p.settle(); await p.settle();
  assert.equal(h.sent.filter(s => s[0] === 'adjust')[0][1].day, '2026-11-14');
  assert.equal(p.$('problem').textContent, 'Saturday is over, so nothing changed. Today is now Sunday.');
  assert.deepEqual(texts(p.$('day')), ['Today, Sun', 'Tomorrow, Mon']);
  assert.equal(p.$('left').textContent, '30', 'nothing landed on Sunday');

  const none = page('screen-page.js', household({pinSet: false}).answers);
  await none.settle(); await none.settle();
  assert.deepEqual([none.$('pin-card').hidden, none.$('no-pin').hidden], [true, false]);
});

test('A phone that is not let in says so; nobody on says where to turn it on; and setup links here once someone has it', async () => {
  const out = page('screen-page.js', {'/api/rewards': () => ({__status: 401, error: 'This frame is not set up yet.'})});
  await out.settle(); await out.settle();
  assert.deepEqual([out.$('locked').hidden, out.$('app').hidden], [false, true]);
  const nobody = page('screen-page.js', {'/api/rewards': {unit: 'min', day: '2026-11-14', tomorrow: '2026-11-15', now: SAT, people: [], pinSet: true}});
  await nobody.settle(); await nobody.settle();
  assert.equal(nobody.$('nobody').hidden, false);
  const away = page('screen-page.js', {'/api/rewards': () => OFFLINE});
  await away.settle(); await away.settle();
  assert.equal(away.$('away').hidden, false);

  const setup = {household: {name: 'The Ashbys', place: 'Chicago', timezone: 'America/Chicago'}, calendars: [], countdowns: [], frames: [], devices: [], lists: [],
    todoist: {connected: false}, googletasks: {available: false}, microsoft: {available: false}, caldav: {connected: false}, homeassistant: {connected: false}, photos: {connected: false, folder: {}}, pin: {set: true}};
  for (const [people, hidden] of [[[], true], [[{id: 'june', name: 'June', on: true}], false]]) {
    const s = page('setup-page.js', {'/api/setup': setup, '/api/rewards': {people}});
    s.$('screen').hidden = true;
    for (let i = 0; i < 4; i++) await s.settle();
    assert.equal(s.$('screen').hidden, hidden, JSON.stringify(people));
  }
});

test('An error on a phone page is said aloud, and a refused PIN leaves the cursor in the PIN box (WCAG 4.1.3, MER-2579)', async () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'dist', name), 'utf8');
  for (const name of ['screen.html', 'lists.html', 'photos.html', 'setup.html', 'admin.html']) {
    const lines = read(name).match(/<p class="error"[^>]*>/g);
    assert.ok(lines.length, name);
    for (const line of lines) assert.match(line, / role="status"/, name + ': ' + line);
  }
  assert.match(read('index.html'), /<p id="manage-note" role="status"><\/p>/);
  assert.match(read('screen.html'), /<input id="pin" [^>]* aria-describedby="pin-problem">/);
  // An empty line stays in the page, so the words that arrive in it are announced; it only gives up its margin.
  assert.match(read('setup.css'), /\.error:empty\{margin:0\}/);
  assert.doesNotMatch(read('setup.css'), /\.error:empty\{display:none\}/);
  assert.match(read('setup.css'), /\.screen-page #offline:empty\{margin:0\}/, 'the line at the top keeps its own margins only when it has words');

  const h = household(), p = page('screen-page.js', h.answers), doc = El.doc;
  await p.settle(); await p.settle();
  // Unlock tapped with a wrong PIN: the button is disabled while the frame answers, and the cursor comes back to the PIN.
  doc.activeElement = p.$('unlock-go');
  p.$('pin').value = '1111'; p.$('unlock').onsubmit({preventDefault() {}});
  await p.settle(); await p.settle();
  assert.equal(p.$('pin-problem').textContent, 'That is not the PIN.');
  assert.equal(doc.activeElement, p.$('pin'));
  // Dropped to the page by the disabled button: the same.
  doc.activeElement = doc.body;
  p.$('pin').value = '1111'; p.$('unlock').onsubmit({preventDefault() {}});
  await p.settle(); await p.settle();
  assert.equal(doc.activeElement, p.$('pin'));
  // Moved on while the frame answered: left where it went.
  const elsewhere = p.$('lock'); doc.activeElement = elsewhere;
  p.$('pin').value = '1111'; p.$('unlock').onsubmit({preventDefault() {}});
  await p.settle(); await p.settle();
  assert.equal(doc.activeElement, elsewhere);
  // A PIN that works moves nothing.
  doc.activeElement = p.$('unlock-go');
  p.$('pin').value = '2580'; p.$('unlock').onsubmit({preventDefault() {}});
  await p.settle(); await p.settle();
  assert.equal(p.$('change').hidden, false);
  assert.equal(doc.activeElement, p.$('unlock-go'));
});

test('A refresh that says the same again writes nothing to a live region: no connection on /screen; a stale list and no connection on /lists (MER-2579)', async () => {
  const h = household(), screen = page('screen-page.js', h.answers);
  await screen.settle(); await screen.settle();
  h.answers['/api/rewards'] = () => OFFLINE;
  screen.intervals[30000](); await screen.settle(); await screen.settle();
  const offline = screen.$('offline'), once = offline.writes;
  assert.equal(offline.textContent, 'No connection. Showing what was here a moment ago.');
  screen.intervals[30000](); await screen.settle(); await screen.settle();
  assert.equal(offline.writes, once, 'the same words are not said again');

  let tasks = {projects: ['Grocery'], problems: ['Grocery'], tasks: [{id: 't1', title: 'Limes', project: 'Grocery', section: '', due: ''}]};
  const lists = page('lists-page.js', {'/api/tasks': () => tasks, '/api/household': {name: 'The Ashbys'}}), problem = lists.$('problem');
  await lists.settle(); await lists.settle();
  assert.equal(problem.textContent, 'This list could not be refreshed just now, so it may be out of date.');
  const stale = problem.writes;
  lists.intervals[30000](); await lists.settle(); await lists.settle();
  assert.equal(problem.writes, stale, 'a list still out of date is not said again');
  tasks = OFFLINE;
  lists.intervals[30000](); await lists.settle(); await lists.settle();
  assert.equal(problem.textContent, 'No connection. Showing what was here a moment ago.');
  const gone = problem.writes;
  lists.intervals[30000](); await lists.settle(); await lists.settle();
  assert.equal(problem.writes, gone, 'still no connection, so nothing is said again');
});

test('After an action the cursor is back on its button, once the button is back on (WCAG 2.4.3, MER-2909)', async () => {
  // /screen: Go refused, a 500 and no connection. The disabled button had dropped the cursor to the page.
  const h = household(), p = await unlocked(h), doc = El.doc, go = p.$('go');
  for (const answer of [{__status: 400, error: 'That is too many minutes.'}, {__status: 500}, OFFLINE]) {
    h.answers['/api/rewards/adjust'] = () => answer;
    doc.activeElement = doc.body;
    go.onclick(); await p.settle(); await p.settle();
    assert.equal(go.disabled, false);
    assert.equal(doc.activeElement, go, JSON.stringify(answer));
  }
  // A change that went through: the same.
  h.answers['/api/rewards/adjust'] = () => ({...h.answers['/api/rewards'](), changed: {}});
  doc.activeElement = go; go.onclick(); await p.settle(); await p.settle();
  assert.equal(doc.activeElement, go);
  // Moved on while the frame answered: left where it went.
  h.answers['/api/rewards/adjust'] = () => OFFLINE;
  const elsewhere = p.$('lock'); doc.activeElement = elsewhere;
  go.onclick(); await p.settle(); await p.settle();
  assert.equal(doc.activeElement, elsewhere);

  // /setup: a refused PIN and no connection, and a refused claim on the locked page.
  const setup = {household: {name: 'The Ashbys', place: 'Springfield', timezone: 'America/Chicago'}, calendars: [], countdowns: [], frames: [], devices: [], lists: [], todoist: {connected: false}, googletasks: {available: false}, microsoft: {available: false}, caldav: {connected: false}, homeassistant: {connected: false}, photos: {connected: false, folder: {}}, pin: {set: false}};
  let pin = {__status: 400, error: 'A PIN is four to eight digits.'};
  const s = page('setup-page.js', {'/api/setup': setup, '/api/setup/pin': () => pin, '/api/rewards': {people: []}});
  await s.settle(); await s.settle();
  for (const answer of [pin, OFFLINE]) {
    pin = answer; El.doc.activeElement = El.doc.body;
    s.$('pin-save').onclick(); await s.settle(); await s.settle();
    assert.equal(s.$('pin-save').disabled, false);
    assert.equal(El.doc.activeElement, s.$('pin-save'));
  }
  const locked = page('setup-page.js', {'/api/setup': {__status: 403}, '/api/setup/claim': {__status: 400, error: 'That code has run out.'}});
  await locked.settle(); await locked.settle();
  locked.$('claim-go').onclick(); await locked.settle(); await locked.settle();
  assert.equal(El.doc.activeElement, locked.$('claim-go'));

  // /admin: a refused new household.
  const a = page('admin-page.js', {'/api/admin': {households: []}, '/api/admin/household-add': {__status: 400, error: 'A household needs a name.'}});
  await a.settle(); await a.settle();
  a.$('n-add').onclick(); await a.settle(); await a.settle();
  assert.equal(a.$('n-add').disabled, false);
  assert.equal(El.doc.activeElement, a.$('n-add'));
});

test('A change that redraws or folds its button sends the cursor to the button drawn in its place, the summary, or the next row (WCAG 2.4.3, MER-2942)', async () => {
  const calendar = {id: 'c-1', name: 'Family', color: '#3d7fd9', kind: 'link', connected: true, private: 'busy', shown: true};
  const countdown = (id, name) => ({id, name, date: '2027-03-01', yearly: false, word: 'sleeps', passed: false});
  let now = {household: {name: 'The Ashbys', place: 'Springfield', timezone: 'America/Chicago'}, calendars: [calendar], countdowns: [countdown('d-1', 'Trip'), countdown('d-2', 'Recital')],
    frames: [], devices: [], lists: [], todoist: {connected: false}, googletasks: {available: false}, microsoft: {available: false}, caldav: {connected: false}, homeassistant: {connected: false}, photos: {connected: false, folder: {}}, pin: {set: false}};
  const change = part => { now = {...now, ...part}; return {setup: now}; };
  let refuse = false;
  const p = page('setup-page.js', {'/api/setup': () => now, '/api/rewards': {people: []},
    '/api/setup/calendar-edit': body => refuse ? {__status: 500, error: 'No.'} : change({calendars: now.calendars.map(c => c.id !== body.id ? c : 'shown' in body ? {...c, shown: body.shown} : {...c, private: body.private})}),
    '/api/setup/countdown-remove': body => change({countdowns: now.countdowns.filter(c => c.id !== body.id)}),
    '/api/setup/countdown-add': body => change({countdowns: [...now.countdowns, countdown('d-3', body.name)]})});
  // The markup around the lists: each in its section, before a folded form whose summary opens it.
  const doc = El.doc, make = (tag, ...kids) => { const n = doc.createElement(tag); kids.forEach(k => n.appendChild(k)); return n; };
  const cdNew = Object.assign(p.$('cd-new'), {tagName: 'DETAILS'}), more = make('summary');
  cdNew.appendChild(more); cdNew.appendChild(p.$('cd-add'));
  doc.body.appendChild(make('section', p.$('c-list'), make('details', make('summary'))));
  doc.body.appendChild(make('section', p.$('cd-list'), cdNew));
  await p.settle(); await p.settle();
  const chip = text => p.$('c-list').querySelectorAll('button').find(b => b.textContent === text);
  const press = async b => { b.focus(); assert.equal(doc.activeElement, b); b.onclick(); await p.settle(); await p.settle(); };

  // A chip is drawn afresh with its calendar: the cursor is on the new one, pressed.
  const hidden = chip('Hidden'); await press(hidden);
  assert.equal(hidden.isConnected, false, 'the old chip is gone');
  assert.equal(doc.activeElement, chip('Hidden'));
  assert.equal(chip('Hidden').getAttribute('aria-pressed'), 'true');
  await press(chip('Leave out'));
  assert.equal(doc.activeElement, chip('Leave out'));
  // Refused, nothing is redrawn and the cursor stays on the chip; moved on meanwhile, it stays where it went.
  refuse = true; const shown = chip('Shown'); await press(shown);
  assert.equal(doc.activeElement, shown);
  refuse = false; const away = chip('Show in full'); away.onclick(); p.$('h-save').focus(); await p.settle(); await p.settle();
  assert.equal(doc.activeElement, p.$('h-save'));

  // Remove, then Really remove?: the cursor goes to the row that took its place, and after the last row, the form's summary.
  const removeIn = i => p.$('cd-list').children[i].querySelector('button');
  removeIn(0).onclick(); await press(removeIn(0));
  assert.equal(p.$('cd-list').children.length, 1);
  assert.equal(doc.activeElement, removeIn(0), 'Recital’s Remove');
  removeIn(0).onclick(); await press(removeIn(0));
  assert.equal(doc.activeElement, more);

  // Add countdown folds its form: the cursor goes to the summary, the one thing there still to press.
  cdNew.open = true; p.$('cd-name').value = 'Zoo'; p.$('cd-date').value = '2027-05-01';
  await press(p.$('cd-add'));
  assert.equal(cdNew.open, false);
  assert.equal(doc.activeElement, more);

  // /admin: New link is drawn afresh with its household, and what it made is a link to send: the cursor goes to Copy link.
  const households = [{id: 'ashby', name: 'The Ashbys', frames: 1, owners: 1}, {id: 'garcia', name: 'The Garcias', frames: 0, owners: 0}];
  const a = page('admin-page.js', {'/api/admin': {households}, '/api/admin/owner-link': {households, made: {name: 'The Garcias', link: 'https://example.test/s/x'}}});
  await a.settle(); await a.settle();
  const old = a.$('list').children[1].querySelectorAll('button').find(b => b.textContent === 'New link');
  old.focus(); old.onclick(); await a.settle(); await a.settle();
  assert.equal(old.isConnected, false);
  assert.equal(a.$('made').hidden, false);
  assert.equal(El.doc.activeElement, a.$('made-copy'));
});

test('Dark error lines are the lighter red, Lc 62 or more on the card and the page (APCA, MER-2909)', () => {
  const tokens = fs.readFileSync(path.join(__dirname, '..', 'dist', 'tokens.css'), 'utf8');
  const value = name => tokens.match(new RegExp(name + ':(#[0-9a-f]{6})'))[1];
  const y = hex => { const n = parseInt(hex.slice(1), 16), c = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => Math.pow(v / 255, 2.4)), l = .2126729 * c[0] + .7151522 * c[1] + .072175 * c[2]; return l > .022 ? l : l + Math.pow(.022 - l, 1.414); };
  // APCA-W3 0.0.98G, light text on a dark background (a negative Lc).
  const lc = (text, bg) => -((Math.pow(y(bg), .65) - Math.pow(y(text), .62)) * 1.14 + .027) * 100;
  assert.equal((tokens.match(/--bad:var\(--red-200\)/g) || []).length, 2, 'both dark blocks');
  assert.match(tokens, /--bad:var\(--red-600\)/, 'light is unchanged');
  for (const bg of ['--slate-800', '--slate-900']) assert.ok(lc(value('--red-200'), value(bg)) >= 62, bg);
});

test('Lists opens with a retry message when the first request fails and enables Add on recovery', async () => {
  let tasks = OFFLINE;
  const p = page('lists-page.js', {'/api/tasks': () => tasks, '/api/household': {name:'Household'}});
  await p.settle(); await p.settle();
  assert.equal(p.$('app').hidden, false);
  assert.equal(p.$('add-go').disabled, true);
  assert.match(p.$('problem').textContent, /Trying again/);
  tasks = {projects:['Family'], tasks:[]};
  p.intervals[30000](); await p.settle(); await p.settle();
  assert.equal(p.$('add-go').disabled, false);
  assert.equal(p.$('problem').textContent, '');
});
