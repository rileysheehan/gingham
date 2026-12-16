// Screen time on the wall's own page (wall-harness.js), answered by the real rewards.js on the fixtures' clock: off until
// someone has it, the ring and its words, a running timer holding the wall, the PIN pad, and the token kept out of storage.
// The device is in London while the household is in Austin, as a Frameo resets itself to.
process.env.TZ = 'Europe/London';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures');
const {createRewards} = require('../rewards');
const {load} = require('./wall-harness');

// What GET /api/rewards answers for a fixture: the real module, in memory, at the fixture's own instant.
function rewardsOf(name, extra = {}) {
  const r = fixtures[name].rewards;
  return {...createRewards({persist: false, initial: r.data, now: () => Date.parse(r.clock || '2026-09-23T17:40:00-05:00'), zone: () => 'America/Chicago'}).read(), pinSet: true, ...extra};
}
const tab = w => w.$('tabs').children.find(b => b.textContent === 'Screen time');
const open = w => { tab(w).click(); w.server.flush(); };
const ring = w => w.$('screen-card').querySelector('.ring-text').textContent;

test('Screen time is nowhere until someone has it, and then a tab with no count', () => {
  let w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': {unit: 'min', day: '2026-09-23', now: Date.now(), people: [], pinSet: false}}});
  assert.equal(tab(w), undefined, 'off: no tab');
  assert.equal(w.$('screen-who').textContent, 'Nobody yet');
  w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen')}});
  assert.ok(tab(w));
  assert.equal(tab(w).querySelector('b'), null, 'minutes left are not work to be done');
  assert.equal(w.$('screen-who').textContent, 'June');
});

test('A Screen time tab the dock shortens keeps its name', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen')}});
  assert.ok(tab(w).classes.includes('short'), 'the screen fixture is short of room');
  assert.equal(tab(w).getAttribute('aria-label'), 'Screen time', 'its label is hidden, so the button carries the name');
});

test('The ring says what is left in Bricolage and in words, beside the day and its record', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen')}});
  open(w);
  assert.equal(w.$('view-screen').hidden, false);
  assert.equal(ring(w), '30min left');
  assert.equal(w.$('screen-card').querySelector('.ring').getAttribute('aria-label'), '30 minutes left of 40 today');
  assert.deepEqual(w.$('screen-card').querySelectorAll('.screen-sum div').map(d => d.textContent), ['Daily30 min', 'Earned+15 min', 'Added or taken−5 min', 'Used10 min']);
  assert.deepEqual(w.$('screen-card').querySelectorAll('.screen-row').map(r => r.textContent),
    ['4:10 PMTimer−10 min', '4 PMTaken away−5 min', '3:30 PMEarned for reading+5 min', '3 PMEarned for chores+10 min']);
  assert.equal(w.$('screen-card').querySelector('.screen-go').textContent, 'Start');
  assert.equal(w.$('screen-note').textContent, 'Counts only while the timer is on');
});

test('A day with no time left says so, and Start waits for a grown-up', () => {
  const used = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen-none')}});
  open(used);
  assert.equal(ring(used), '0min left');
  assert.equal(used.$('screen-card').querySelector('.screen-line').textContent, 'No time left today');
  const start = used.$('screen-card').querySelector('.screen-go');
  assert.deepEqual([start.textContent, start.disabled, used.$('screen-card').querySelector('.screen-hint').textContent], ['Start', true, 'A grown-up can add time']);
});

test('A running timer counts down on the frame and holds the wall instead of resting', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen-running'), '/api/settings': {rest: 'calendar', restAfter: 2}}});
  open(w);
  assert.equal(ring(w), '15:00left');
  w.$('tab-calendar').click();
  assert.equal(w.$('view-screen').hidden, true);
  w.advance(6 * 60000);
  w.every('');
  assert.equal(w.$('view-screen').hidden, false, 'quiet, the wall goes back to the timer, not to the week');
  assert.equal(ring(w), '9:00left', 'counted from the server\'s answer, not the frame\'s clock');
});

test('The PIN unlocks the grown-up’s controls; the token stays in the page and goes only in its header', () => {
  const token = 'T'.repeat(43), sent = [];
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen'), 'POST /api/rewards/unlock': {token, expiresIn: 120}, 'POST /api/rewards/adjust': () => rewardsOf('screen')}});
  const XHR = w.server.XMLHttpRequest.prototype, setHeader = XHR.setRequestHeader;
  XHR.setRequestHeader = function (name, value) { sent.push([this.url, name, value]); return setHeader.call(this, name, value); };
  open(w);
  assert.equal(w.$('screen-card').querySelectorAll('.screen-row .quiet').length, 0, 'locked: nothing to remove');
  w.$('screen-manage').click();
  assert.equal(w.$('manage-eyebrow').textContent, 'Screen time');
  const key = k => w.$('keypad').children.find(b => b.textContent === k);
  for (const d of '2580') key(d).click();
  key('OK').click(); w.server.flush();
  assert.equal(w.$('manage-dialog').hidden, true);
  assert.equal(w.$('screen-manage').textContent, 'Lock');
  assert.ok(w.$('screen-card').querySelector('.screen-manage-panel'));
  const plus = () => w.$('screen-card').querySelectorAll('.screen-minutes .step')[1];
  plus().focus(); plus().click();
  assert.equal(w.document.activeElement, plus(), 'the next press still adds a minute');
  assert.equal(w.$('screen-card').querySelectorAll('.screen-row .quiet').length, 4, 'every entry can be removed');
  w.$('screen-card').querySelector('.screen-manage-panel .screen-go').click(); w.server.flush();
  assert.ok(sent.some(([url, name, value]) => url === '/api/rewards/adjust' && name === 'X-Gingham-Manage' && value === token));
  assert.ok(!sent.some(([url]) => url.includes(token)), 'never in an address');
  assert.ok(!JSON.stringify(w.window.localStorage).includes(token) && !w.document.cookie, 'never in storage');
  w.$('tab-calendar').click();
  assert.ok(sent.some(([url, name]) => url === '/api/rewards/lock' && name === 'X-Gingham-Manage'), 'leaving locks it');
  open(w);
  assert.equal(w.$('screen-manage').textContent, 'Manage');
});

test('With no household PIN, the wall says where to set one and offers no keypad', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen', {pinSet: false})}});
  open(w);
  w.$('screen-manage').click();
  assert.equal(w.$('manage-title').textContent, 'No household PIN yet');
  assert.equal(w.$('manage-note').textContent, 'Set a household PIN on the setup page to manage screen time here.');
  assert.equal(w.$('keypad').hidden, true);
});

test('Out of reach, it shows the balance it had, says from when, and turns its controls off', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen')}});
  open(w);
  w.server.answers['/api/rewards'] = undefined;
  w.every('loadRewards');
  assert.equal(w.$('screen-note').textContent, 'Can’t reach the frame’s server. Showing the balance from 5:40 PM.');
  assert.equal(ring(w), '30min left');
  assert.equal(w.$('screen-card').querySelector('.screen-go').disabled, true);
});

// The seconds on the ring (MER-2089). The frame's clock is fixed and moved by the test, and so is the server's: a rewards
// module answering as server.js does, so a stop, a start and an undo are the real ones.
const CLOCK = '2026-09-23T17:40:00-05:00';
function serverFor(name) {
  let t = Date.parse(CLOCK);
  const r = createRewards({persist: false, initial: fixtures[name].rewards.data, now: () => t, zone: () => 'America/Chicago'});
  const answer = out => ({...out, pinSet: true});
  let stopped = null;
  return {move: ms => { t += ms; }, answers: {
    '/api/rewards': () => answer(r.read()),
    'POST /api/rewards/start': () => answer(r.start('june', 'test')), 'POST /api/rewards/stop': () => { const out = r.stop('june', 'test'); stopped = out.changed.entry; return answer(out); },
    'POST /api/rewards/resume': () => answer(r.resume('june', stopped))
  }};
}
const card = (w, sel) => w.$('screen-card').querySelector(sel);
const label = w => card(w, '.ring').getAttribute('aria-label');
// The clock's once-a-second timer, a second later on both clocks.
const second = (w, srv, n = 1) => { for (let i = 0; i < n; i++) { w.advance(1000); if (srv) srv.move(1000); w.every(''); } };

test('A running timer reads in minutes and seconds, from 1:04:37 down to 0:42, sized by its length', () => {
  for (const [fixture, text, size] of [['screen-s3000', '30:00', 'n5'], ['screen-s2437', '24:37', 'n5'], ['screen-s0042', '0:42', 'n4'], ['screen-s10437', '1:04:37', 'n7']]) {
    const w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: {'/api/rewards': rewardsOf(fixture)}});
    open(w);
    assert.equal(ring(w), text + 'left', fixture);
    assert.equal(card(w, '.ring-number').className, 'ring-number ' + size, fixture);
  }
  const w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: {'/api/rewards': rewardsOf('screen-s2437')}});
  open(w);
  assert.equal(label(w), '24 minutes left of 40 today', 'the label is the minute, never the second');
});

// Time's up (MER-2089): the server stops the timer at zero, and the page says so, once, with a chime when it can play one.
// Web Audio is a stand-in that records each tone it is asked to play: six tones are one chime.
function audioStub({state = 'running', resume} = {}) {
  const tones = [];
  class Context {
    constructor() { this.state = state; this.currentTime = 0; this.destination = {}; Context.made++; }
    resume() { return resume ? resume(this) : Promise.resolve(); }
    createOscillator() { const o = {type: '', frequency: {value: 0}, connect() {}, start(at) { tones.push([o.frequency.value, at]); }, stop() {}}; return o; }
    createGain() { return {gain: {setValueAtTime() {}, exponentialRampToValueAtTime() {}}, connect() {}}; }
  }
  Context.made = 0; Context.tones = tones; Context.chimes = () => tones.length / 6;
  return Context;
}
const toastText = w => w.$('toast').hidden ? '' : w.$('toast-text').textContent;
const settle = () => new Promise(resolve => setImmediate(resolve));

test('At zero the timer is stopped: time’s up, when it stopped, nothing counted past it, and Start waits for a grown-up', () => {
  const w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen-over')}});
  open(w);
  assert.equal(ring(w), 'Time’s up');
  assert.equal(label(w), 'Time’s up. No time left of 40 today');
  assert.equal(card(w, '.screen-line').textContent, 'Timer stopped at 5:30 PM', 'where the time ran out, not when someone looked');
  const start = card(w, '.screen-go');
  assert.deepEqual([start.textContent, start.disabled, card(w, '.screen-hint').textContent], ['Start', true, 'A grown-up can add time']);
  assert.equal(card(w, '.ring-arc').getAttribute('visibility'), 'hidden', 'the ring is empty, with no dot of a round end');
  assert.deepEqual(w.$('screen-card').querySelectorAll('.screen-sum div').map(d => d.textContent).slice(-1), ['Used40 min'], 'used is the day, not a minute more');
  assert.ok(!/over/.test(w.$('screen-card').textContent), 'no overtime anywhere');
  assert.equal(toastText(w), '', 'ten minutes ago: no chime and no toast');
});

// Stop the fixture's remote timer, then start it at this frame with its 42 seconds left.
function lastSeconds(audio) {
  const srv = serverFor('screen-s0042'), read = srv.answers['/api/rewards'];
  let asked = 0;
  srv.answers['/api/rewards'] = () => { asked++; return read(); };
  const w = load({now: '2026-09-23T17:40:00', clock: CLOCK, audio, overrides: srv.answers});
  open(w);
  card(w, '.screen-go').click(); w.server.flush();
  card(w, '.screen-go').click(); w.server.flush();
  return {w, srv, reads: () => asked};
}
function expireHere(audio) {
  const {w, srv} = lastSeconds(audio);
  w.advance(42000); srv.move(42000); w.every('');
  return w;
}

test('Crossing zero here: time’s up at once, one ask of the server, one chime, and nothing counts on', () => {
  const audio = audioStub();
  const {w, srv, reads} = lastSeconds(audio);
  const before = reads();
  second(w, srv, 41);
  assert.equal(ring(w), '0:01left');
  assert.equal(audio.chimes(), 0);
  second(w, srv);
  assert.equal(ring(w), 'Time’s up');
  assert.equal(reads() - before, 1, 'one ask, for the server’s stop');
  assert.equal(audio.chimes(), 1, 'one chime');
  assert.equal(w.$('stop-chime').hidden, false);
  w.$('stop-chime').click();
  assert.equal(w.$('stop-chime').hidden, true);
  assert.deepEqual(audio.tones.slice(0, 3).map(t => t[0]), [523.25, 659.25, 783.99], 'three rising tones');
  assert.equal(toastText(w), 'Time’s up for June');
  assert.equal(card(w, '.screen-line').textContent, 'Timer stopped at 5:40 PM');
  assert.equal(card(w, '.screen-go').disabled, true);
  second(w, srv, 90);
  assert.deepEqual([ring(w), reads() - before, audio.chimes()], ['Time’s up', 1, 1], 'and stays: no ask, no chime, no count');
  assert.ok(!/over/.test(w.$('screen-card').textContent));
  w.every('loadRewards');
  assert.equal(audio.chimes(), 1, 'the minute’s read of the same stop chimes nothing');
});

test('A reload reports a recent stop without autoplay, and ignores an old stop', () => {
  const audio = audioStub();
  const w = load({now: '2026-09-23T17:40:00', clock: CLOCK, audio, overrides: {'/api/rewards': rewardsOf('screen-sover')}});
  assert.equal(audio.made, 0);
  assert.equal(toastText(w), 'Time’s up for June');
  open(w);
  assert.equal(ring(w), 'Time’s up');
  w.every('loadRewards'); second(w, null, 5);
  assert.equal(audio.chimes(), 0, 'polling cannot start sound');
  const late = audioStub();
  load({now: '2026-09-23T17:40:00', audio: late, overrides: {'/api/rewards': rewardsOf('screen-over')}});
  assert.equal(late.chimes(), 0, 'stopped at 5:30: too long ago to ring for');
});

test('Without sound the timer still stops, and the toast says the frame couldn’t play its chime', async () => {
  // No Web Audio at all.
  let w = expireHere();
  assert.equal(toastText(w), 'Time’s up. This frame couldn’t play its chime.');
  assert.equal(ring(w), 'Time’s up');
  // A context the browser keeps suspended, and one whose resume() fails.
  for (const resume of [ctx => Promise.resolve(), () => Promise.reject(Error('not allowed'))]) {
    const audio = audioStub({state: 'suspended', resume});
    w = expireHere(audio);
    await settle();
    assert.equal(audio.chimes(), 0);
    assert.equal(toastText(w), 'Time’s up. This frame couldn’t play its chime.');
    assert.equal(card(w, '.screen-go').disabled, true, 'stopped all the same');
  }
  // A context that comes up when resumed plays.
  const audio = audioStub({state: 'suspended', resume: ctx => { ctx.state = 'running'; return Promise.resolve(); }});
  w = expireHere(audio);
  await settle();
  assert.equal(audio.chimes(), 1);
  assert.equal(toastText(w), 'Time’s up for June');
});

test('Settings plays the chime on request, once someone has screen time', () => {
  let w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': {unit: 'min', day: '2026-09-23', now: Date.now(), people: [], pinSet: true}}});
  assert.equal(w.$('screen-chime-row').hidden, true, 'nobody has it: nothing to hear');
  const audio = audioStub();
  w = load({now: '2026-09-23T17:40:00', audio, overrides: {'/api/rewards': rewardsOf('screen')}});
  assert.equal(w.$('screen-chime-row').hidden, false);
  assert.equal(w.$('screen-chime').textContent, 'Play the chime');
  w.$('screen-chime').click();
  assert.equal(audio.chimes(), 1);
  assert.equal(toastText(w), '', 'the sound is the answer');
  assert.equal(w.$('screen-chime').textContent, 'Stop chime');
  w.$('screen-chime').click();
  assert.equal(w.$('screen-chime').textContent, 'Play the chime');
  assert.equal(audio.chimes(), 1, 'a second press stops the preview');
  w = load({now: '2026-09-23T17:40:00', overrides: {'/api/rewards': rewardsOf('screen')}});
  w.$('screen-chime').click();
  assert.equal(toastText(w), 'This frame couldn’t play its chime. Check that its sound is on.');
});

test('A tick changes the ring and its number in place: the same Stop keeps focus, and nothing is announced', () => {
  const w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: {'/api/rewards': rewardsOf('screen-s2437')}});
  open(w);
  const stop = card(w, '.screen-go'), arc = card(w, '.ring-arc'), number = card(w, '.ring-number'), offsets = [arc.getAttribute('stroke-dashoffset')];
  stop.focus();
  for (const text of ['24:36', '24:35', '24:34']) {
    second(w);
    assert.equal(ring(w), text + 'left');
    assert.equal(card(w, '.screen-go'), stop, 'the same button');
    assert.equal(card(w, '.ring-number'), number, 'the same number');
    assert.equal(w.document.activeElement, stop, 'focus stays on Stop');
    offsets.push(arc.getAttribute('stroke-dashoffset'));
  }
  assert.equal(new Set(offsets).size, 4, 'the arc moves every second');
  assert.ok(Number(offsets[1]) > Number(offsets[0]), 'and shrinks');
  assert.equal(label(w), '24 minutes left of 40 today', 'its label waits for the minute');
  assert.equal(w.$('screen-card').querySelectorAll('[aria-live]').length, 0, 'no live region reads seconds');
  second(w, null, 35);
  assert.equal(ring(w), '23:59left');
  assert.equal(label(w), '23 minutes left of 40 today', 'the minute moved: one redraw, one new label');
});

test('Stopped between minutes it keeps the seconds, never rounded up; on a whole minute it is the big minutes', () => {
  let w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: {'/api/rewards': rewardsOf('screen-stop2437')}});
  open(w);
  assert.equal(ring(w), '24:37left');
  assert.equal(label(w), '24 minutes 37 seconds left of 40 today');
  w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: {'/api/rewards': rewardsOf('screen-stop25')}});
  open(w);
  assert.equal(ring(w), '25min left');
  assert.equal(card(w, '.ring-number').className, 'ring-number');
});

test('Stop and start again keep the seconds, and so does undoing a stop', () => {
  const srv = serverFor('screen-s2437'), w = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: srv.answers});
  open(w);
  second(w, srv, 3);
  assert.equal(ring(w), '24:34left');
  card(w, '.screen-go').click(); w.server.flush();
  assert.equal(ring(w), '24:34left', 'stopped where it was');
  assert.equal(card(w, '.screen-go').textContent, 'Start');
  second(w, srv, 20);
  assert.equal(ring(w), '24:34left', 'and stays there');
  card(w, '.screen-go').click(); w.server.flush();
  second(w, srv, 2);
  assert.equal(ring(w), '24:32left', 'on again from the same second');
  card(w, '.screen-go').click(); w.server.flush();
  second(w, srv, 5);
  w.$('toast-undo').click(); w.server.flush();
  assert.equal(ring(w), '24:27left', 'an undone stop charges every second since it started');
  second(w, srv);
  assert.equal(ring(w), '24:26left');
});

test('A reload in the middle of a minute shows the same second as the wall that was already on', () => {
  const srv = serverFor('screen-s2437'), before = load({now: '2026-09-23T17:40:00', clock: CLOCK, overrides: srv.answers});
  open(before);
  second(before, srv, 30);
  assert.equal(ring(before), '24:07left');
  const after = load({now: '2026-09-23T17:40:30', clock: '2026-09-23T17:40:30-05:00', overrides: srv.answers});
  open(after);
  assert.equal(ring(after), ring(before));
  second(before, srv); second(after);
  assert.equal(ring(after), '24:06left');
  assert.equal(ring(before), '24:06left');
});

// Today or tomorrow, a minute at a time (MER-2435). Saturday 14 November at 7:10 PM in Chicago; the server is the real
// rewards.js on its own clock, so the day the panel names and the date it sends are the server's.
const SAT = '2026-11-14T19:10:00-06:00';
function weekend() {
  let t = Date.parse(SAT);
  const r = createRewards({persist: false, now: () => t, zone: () => 'America/Chicago', initial: {people: [{id: 'june', name: 'June', on: true, allowance: 30, days: {'2026-11-14': {allowance: 30, entries: [{id: 'e1', at: '2026-11-14T22:05:00.000Z', kind: 'adjust', minutes: -5, by: 'g'}]}}}]}});
  const sent = [], answer = out => ({...out, pinSet: true});
  return {sent, move: ms => { t += ms; }, answers: {
    '/api/rewards': () => answer(r.read()), 'POST /api/rewards/unlock': {token: 'T'.repeat(43), expiresIn: 120},
    'POST /api/rewards/adjust': body => { sent.push(['adjust', body]); try { return answer(r.adjust(body.person, body.minutes, body.reason, 'wall', {day: body.day, key: body.key})); } catch (e) { return {__status: e.status, error: e.message}; } },
    'POST /api/rewards/remove': body => { sent.push(['remove', body]); return answer(r.remove(body.person, body.entry, 'wall', body.day)); },
    'POST /api/rewards/restore': body => { sent.push(['restore', body]); return answer(r.restore(body.person, body.entry, 'wall', body.day)); }
  }};
}
const unlockWall = w => {
  w.$('screen-manage').click();
  const key = k => w.$('keypad').children.find(b => b.textContent === k);
  for (const d of '2580') key(d).click();
  key('OK').click(); w.server.flush();
};
const panel = w => card(w, '.screen-manage-panel');
const press = (w, text) => { const b = panel(w).querySelectorAll('button').find(x => x.textContent === text); assert.ok(b, 'no button ' + text); b.click(); };
const pressedIn = box => box.children.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);

test('Unlocked, the panel names tomorrow from the server, steps a minute at a time, and its button says the whole act', () => {
  const srv = weekend(), w = load({now: '2026-11-14T19:10:00', clock: SAT, overrides: srv.answers});
  open(w); unlockWall(w);
  const [sign, day, presets] = panel(w).querySelectorAll('.choices');
  assert.deepEqual(sign.children.map(b => b.textContent), ['Add', 'Take away']);
  assert.deepEqual(day.children.map(b => b.textContent), ['Today', 'Tomorrow, Sun'], 'the server\'s tomorrow, not the frame\'s clock');
  assert.deepEqual([pressedIn(day), presets.children.map(b => b.textContent), pressedIn(presets)], [['Today'], ['1', '5', '10', '15', '30'], ['1']], 'opens on Today and 1');
  const minutes = () => panel(w).querySelector('.screen-minutes');
  assert.deepEqual(minutes().querySelectorAll('.step').map(b => [b.getAttribute('aria-label'), b.disabled]), [['One minute less', true], ['One minute more', false]]);
  assert.equal(card(w, '.screen-manage-panel .screen-go').textContent, 'Add 1 min today');
  press(w, 'Take away'); press(w, 'Tomorrow, Sun');
  for (let i = 0; i < 3; i++) minutes().querySelectorAll('.step')[1].click();
  assert.equal(minutes().querySelector('.setting-value').textContent, '4 min');
  assert.deepEqual(pressedIn(panel(w).querySelectorAll('.choices')[2]), [], 'no preset is 4');
  press(w, '5');
  assert.deepEqual(pressedIn(panel(w).querySelectorAll('.choices')[2]), ['5']);
  minutes().querySelectorAll('.step')[0].click();
  assert.equal(card(w, '.screen-manage-panel .screen-go').textContent, 'Take away 4 min from Sunday');
  assert.equal(srv.sent.length, 0, 'the stepper and presets write nothing');
  press(w, 'Add');
  assert.equal(card(w, '.screen-manage-panel .screen-go').textContent, 'Add 4 min to Sunday');
  press(w, 'Today');
  assert.equal(card(w, '.screen-manage-panel .screen-go').textContent, 'Add 4 min today');
});

test('Four minutes from Sunday: one press, sent with Sunday\'s date and its own key; the line, the record, the toast and Undo', () => {
  const srv = weekend(), w = load({now: '2026-11-14T19:10:00', clock: SAT, overrides: srv.answers});
  open(w); unlockWall(w);
  press(w, 'Take away'); press(w, 'Tomorrow, Sun'); press(w, '5');
  panel(w).querySelector('.screen-minutes').querySelectorAll('.step')[0].click();
  const go = () => card(w, '.screen-manage-panel .screen-go');
  go().click();
  assert.equal(go().disabled, true, 'it waits for the answer');
  go().click();
  w.server.flush();
  assert.equal(srv.sent.length, 1, 'a second tap before the answer sends nothing');
  const [, body] = srv.sent[0];
  assert.deepEqual([body.person, body.minutes, body.day], ['june', -4, '2026-11-15']);
  assert.match(body.key, /^[A-Za-z0-9_-]{8,40}$/);
  assert.equal(go().disabled, false);
  assert.equal(toastText(w), 'Took 4 min from June’s Sunday');
  assert.equal(ring(w), '25min left', 'today is as it was');
  assert.equal(card(w, '.screen-ahead').textContent, 'Sunday starts with 26 min');
  assert.deepEqual(card(w, '.screen-record').querySelectorAll('.screen-row').map(r => r.textContent),
    ['SunTaken awaySet tonight at 7:10 PM−4 minRemove', '4:05 PMTaken away−5 minRemove']);
  w.$('toast-undo').click(); w.server.flush();
  assert.deepEqual(srv.sent[1][0], 'remove');
  assert.equal(srv.sent[1][1].day, '2026-11-15', 'Undo removes it from Sunday');
  assert.equal(card(w, '.screen-ahead'), null, 'nothing is set for Sunday now');
  assert.equal(card(w, '.screen-row').className, 'screen-row removed');
  card(w, '.screen-row .quiet').click(); w.server.flush();
  assert.deepEqual([srv.sent[2][0], srv.sent[2][1].day], ['restore', '2026-11-15']);
  assert.equal(card(w, '.screen-ahead').textContent, 'Sunday starts with 26 min');
  // A second press of the same choice is a new press, with a new key.
  go().click(); w.server.flush();
  assert.notEqual(srv.sent[3][1].key, body.key);
  assert.equal(card(w, '.screen-ahead').textContent, 'Sunday starts with 22 min');
});

test('After midnight, Saturday\'s Sunday is refused once the page knows; a change set last night says so in today\'s record', () => {
  const srv = weekend(), w = load({now: '2026-11-14T19:10:00', clock: SAT, overrides: srv.answers});
  open(w); unlockWall(w);
  press(w, 'Take away'); press(w, 'Tomorrow, Sun');
  card(w, '.screen-manage-panel .screen-go').click(); w.server.flush();
  assert.equal(toastText(w), 'Took 1 min from June’s Sunday');
  srv.move(5 * 3600000);                                    // 12:10 AM Sunday on the server
  press(w, 'Today');
  const before = srv.sent.length;
  // The panel still shows Saturday as today until the page hears otherwise: its press is refused, nothing lands on Sunday.
  card(w, '.screen-manage-panel .screen-go').click(); w.server.flush();
  assert.equal(srv.sent.length, before + 1);
  assert.equal(srv.sent[before][1].day, '2026-11-14');
  assert.equal(toastText(w), 'Saturday is over, so nothing changed.');
  assert.deepEqual(panel(w).querySelectorAll('.choices')[1].children.map(b => b.textContent), ['Today', 'Tomorrow, Mon'], 'it asked again and moved on');
  assert.equal(ring(w), '29min left', 'Sunday: 30, less the minute set last night');
  assert.deepEqual(card(w, '.screen-record').querySelectorAll('.screen-row').map(r => r.textContent), ['7:10 PMTaken awaySet Saturday−1 minRemove']);
});

test('Each unlock opens on Today and one minute', () => {
  const srv = weekend(), w = load({now: '2026-11-14T19:10:00', clock: SAT, overrides: srv.answers});
  open(w); unlockWall(w);
  press(w, 'Tomorrow, Sun'); press(w, '30');
  w.$('screen-manage').click();                              // Lock
  unlockWall(w);
  assert.equal(card(w, '.screen-manage-panel .screen-go').textContent, 'Add 1 min today');
});
