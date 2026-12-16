// The site's mock of the wall paints its sky window with the wall's own sky (site/sky.js, a copy of paintSky's values and
// rules in dist/app.js).
// The site and the product stay in sync (docs/PLAN.md), so these fail the moment the two copies differ, and check that
// every minute of the site's sky holds its words at the contrast the wall holds its own.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'dist/app.js'), 'utf8');
const site = fs.readFileSync(path.join(root, 'site/sky.js'), 'utf8');
const squash = s => s.replace(/\s+/g, ' ').trim();
const grab = (src, re, what) => { const m = src.match(re); assert.ok(m, what + ' not found'); return m; };
// paintSky's own body, so a second `frames` elsewhere in app.js is never the one compared.
const paintSky = app.slice(app.indexOf('function paintSky()'));

test('The sky\'s colours and inks are the wall\'s', () => {
  const sky = src => new Function('return ' + grab(src, /var SKY = (\{[\s\S]*?\n\s*\});/, 'SKY')[1])();
  assert.deepEqual(sky(site), sky(app));
  const inks = src => grab(src, /var INK_NAVY = (\[[^\]]*\]), INK_CREAM = (\[[^\]]*\]), SKY_CONTRAST = ([\d.]+);/, 'INK_NAVY, INK_CREAM, SKY_CONTRAST').slice(1).map(v => JSON.parse(v));
  assert.deepEqual(inks(site), inks(app));
});

test('The sky is blended, flipped and held by the wall\'s rules', () => {
  const frames = src => squash(grab(src, /var frames = \[[\s\S]*?\];/, 'frames')[0]);
  assert.equal(frames(site), frames(paintSky));
  const flip = /var light = luminance\(mix\(top, bottom, 0\.5\)\) > ([\d.]+);/;
  assert.equal(grab(site, flip, 'the ink flip')[1], grab(paintSky, flip, 'the ink flip')[1]);
  const hold = /function hold\(c\) \{.*\}/;
  assert.equal(grab(site, hold, 'hold')[0], grab(paintSky, hold, 'hold')[0]);
  for (const fn of [/function mix\(a, b, t\) \{.*\}/, /function luminance\(c\) \{[\s\S]*?\n {2}\}/, /function contrast\(a, b\) \{.*\}/])
    assert.equal(squash(grab(site, fn, fn.source)[0]), squash(grab(app, fn, fn.source)[0]));
  // With no forecast, the wall's day: sunrise 7 AM, sunset 7 PM (app.js sunTimes).
  assert.match(app, /return \{ rise: base \+ 7 \* 3600000, set: base \+ 19 \* 3600000 \};/);
  assert.match(site, /var sun = \{ rise: base \+ 7 \* 3600000, set: base \+ 19 \* 3600000 \};/);
});

// Loads site/sky.js once, as the page does, and asks it for the sky at a minute of October 8, the Ashbys' Thursday: `dark`
// is the wall's Appearance set to Dark, `sun` the sample day's sunrise and sunset in minutes (none: the product's fallback).
function sky(dark, sun) {
  const window = {};
  vm.runInNewContext(site, { window, Date });
  assert.equal(typeof window.wallSky, 'function', 'site/sky.js gives the page wallSky()');
  const rgb = s => s.match(/[\d.]+/g).slice(0, 3).map(Number);
  return minute => {
    const s = window.wallSky(new Date(2026, 9, 8, 0, minute), dark, sun);
    return { top: rgb(s.top), bottom: rgb(s.bottom), ink: rgb(s.ink) };
  };
}
const lum = c => { const ch = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

test('Every minute of the day, the wall\'s words hold on its sky', () => {
  for (const dark of [false, true]) {
    const paint = sky(dark);
    for (let m = 0; m < 1440; m++) {
      const s = paint(m), when = (dark ? 'dark ' : 'light ') + Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
      if (dark) assert.deepEqual(s.ink, [253, 246, 238], 'the dark scheme is a night sky with cream ink at ' + when);
      // The wall's 8:1, at every point of the gradient. Each end is held to 8:1 and then rounded to whole RGB values, as
      // the wall rounds its own, which can cost a few hundredths (7.97:1 at worst).
      for (let i = 0; i <= 10; i++) {
        const bg = mix(s.top, s.bottom, i / 10);
        assert.ok(ratio(s.ink, bg) >= 7.95, 'the ink at ' + when);
        // Secondary words are the ink at 85%: AA for body text, 4.5:1, at every point of the sky.
        assert.ok(ratio(mix(bg, s.ink, 0.85), bg) >= 4.5, 'the secondary ink at ' + when);
      }
    }
  }
});

// The kitchen's time scrub (site/script.js) paints the mock's sky window for its minute, under the sample day's sun: dawn
// at 7 AM, day by noon, dusk through practice, night after the theme turns at sunset.
test('The kitchen\'s Thursday, 7 AM to 8:30 PM, keeps the wall\'s 8:1 on its sky', () => {
  const paint = sky(false, { rise: 445, set: 1144 });
  for (let m = 420; m <= 1230; m++) {
    const s = paint(m);
    for (let i = 0; i <= 10; i++) assert.ok(ratio(s.ink, mix(s.top, s.bottom, i / 10)) >= 7.95, 'the ink at minute ' + m);
  }
  assert.deepEqual(paint(1230).ink, [253, 246, 238], 'night has cream ink');
  assert.deepEqual(paint(720).ink, [11, 37, 69], 'noon has navy ink');
  assert.match(fs.readFileSync(path.join(root, 'site/script.js'), 'utf8'), /window\.wallSky\(new Date\(2026,9,8,0,t\), false, \{rise:445, set:1144\}\)/);
});
