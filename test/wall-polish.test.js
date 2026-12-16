// Changes that are easy to miss in a still image. Layout itself is checked with test/shots.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {load} = require('./wall-harness');
const {stress} = require('./fixtures');
const now = '2026-09-23T17:40:00';
const tab = (w, name) => w.$('tabs').children.find(b => b.getAttribute('data-view') === name);
const photos = n => ({'/api/photos': {configured: true, photos: Array.from({length:n}, (_, i) =>
  ({url:'/photos/' + i, taken:'2026-0' + (i+1) + '-20'}))}});

test('The aisle count, dock and row agree through a check and an undo, without losing a scrolled list', () => {
  const w = load({now}), body = w.$('list-body');
  tab(w, 'list:Grocery').click();
  const count = () => body.querySelectorAll('.remaining').map(s => Number(s.textContent));
  const first = () => body.querySelector('.item');
  assert.deepEqual(count(), [7, 5, 2, 6, 2, 11]);
  first().focus(); body.scrollTop = 53; first().click();
  assert.equal(count()[0], 6);
  assert.equal(tab(w, 'list:Grocery').querySelector('b').textContent, '32');
  assert.equal(w.document.activeElement, first());
  assert.equal(first().getAttribute('aria-checked'), 'true');
  w.every('loadTasks');
  assert.equal(body.scrollTop, 53);
  w.$('toast-undo').click();
  assert.equal(count()[0], 7);
  tab(w, 'list:June').click();
  assert.equal(body.scrollTop, 0);
  assert.match(body.querySelector('.item-meta').textContent, /^Overdue since Wed, Sep 23 · 4 PM/);
});

test('Repeated Add is one request and a slow answer never erases the next item', () => {
  const sent = [], w = load({now, overrides:{'POST /api/tasks': body => { sent.push(body); return {}; }}});
  tab(w, 'list:Grocery').click(); w.$('list-add').click();
  const input = w.$('add-input');
  input.value = 'Milk'; w.$('add-go').click(); input.onkeydown({key:'Enter', preventDefault() {}});
  input.value = 'Oats'; w.server.flush();
  assert.deepEqual(sent, [{list:'Grocery', title:'Milk'}]);
  assert.equal(input.value, 'Oats');
  w.$('add-go').click(); w.$('close-add').click(); w.$('list-add').click();
  input.value = 'Limes'; w.server.flush();
  assert.equal(input.value, 'Limes');
  assert.equal(w.$('add-note').textContent, '');
});

test('Empty and incomplete answers stay distinguishable, including a partial list or calendar outage', () => {
  const w = load({fixture:'empty', now});
  assert.ok(w.$('strip').classes.includes('clear-week'));
  assert.equal(w.$('strip').querySelectorAll('.day').length, 6);
  assert.ok(w.$('strip').children[0].classes.includes('tomorrow-day'));
  w.$('next').click();
  assert.equal(w.$('strip').querySelector('.tomorrow-day'), null);
  w.server.answers['/api/tasks'] = {...stress.tasks, problems:['Garage']};
  w.server.answers['/api/calendar'] = {...stress.calendar, problems:['Family']};
  w.every('loadTasks'); w.every('loadCalendar');
  tab(w, 'list:Garage').click();
  assert.equal(w.$('list-body').querySelector('.list-empty').textContent, 'Can’t load this list');
  assert.match(w.$('stale-line').textContent, /calendars and lists/);
  const down = load({fixture:'offline', now});
  assert.equal(down.$('sky-fx').children.length, 0);
  assert.equal(down.$('status-weather').textContent, 'Can’t reach the forecast');
});

test('Photo paging follows the last request, even if the first decode finishes late', () => {
  const w = load({now, overrides:photos(2)}), requests = [];
  w.window.Image = class { set src(url) { this.url = url; requests.push(this); } };
  tab(w, 'photos').click(); w.$('photo-next').click();
  assert.equal(requests.length, 2);
  requests[1].onload(); const caption = w.$('photo-when').textContent;
  requests[0].onload();
  assert.equal(w.$('photo-when').textContent, caption);
  assert.equal(w.document.querySelector('.slide.on').src, requests[1].url);
  w.$('photo-prev').click(); w.$('tab-calendar').click(); requests[2].onload();
  assert.equal(w.$('photo-when').textContent, caption);
});

test('A one-photo album has no dead arrows, and a failed first photo can be retried', () => {
  const w = load({now, overrides:photos(1)}), requests = [];
  w.window.Image = class { set src(url) { requests.push(this); } };
  tab(w, 'photos').click();
  assert.ok(w.$('photo-next').hidden && w.$('photo-prev').hidden && w.$('photo-card').disabled);
  requests[0].onerror();
  assert.equal(w.$('photo-error').hidden, false);
  w.$('photo-card').click(); requests[1].onload();
  assert.ok(w.$('photo-error').hidden && w.$('photo-card').disabled);
  assert.equal(w.$('photo-when').textContent, 'January 2026');
});

test('A minute refresh cannot postpone a five-minute slide or lose a selected setting', () => {
  const w = load({now, overrides:{...photos(2), '/api/settings':{rest:'calendar', photoEvery:300}}});
  let starts = 0;
  w.window.setInterval = (_, ms) => { if (ms === 300000) starts++; };
  tab(w, 'photos').click();
  w.every('loadSettings'); w.every('loadSettings');
  assert.equal(starts, 1);
  w.$('settings-button').click();
  const group = w.document.querySelectorAll('[data-setting]').find(b => b.getAttribute('data-setting') === 'photoEvery');
  group.children[3].focus(); w.every('loadSettings');
  assert.equal(w.document.activeElement, group.children[3]);
});

test('A closed PIN pad ignores a late owner code', () => {
  const w = load({now, overrides:{'POST /api/owner-code':{code:'ABC-DEF'}}});
  w.$('settings-button').click(); w.$('manage-button').click();
  for (const key of '1234') w.$('keypad').children[Number(key)-1].click();
  w.$('keypad').lastChild.click();
  w.$('close-manage').click(); w.$('manage-button').click(); w.server.flush();
  assert.equal(w.$('manage-code').textContent, '');
  assert.equal(w.$('keypad').hidden, false);
});
