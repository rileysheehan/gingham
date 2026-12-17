/*
  The frame's page. Plain ES5 on purpose: photo-frame WebViews are old, and there is no build step.
  Layout: Today (a sky-colored panel with the clock) on the left, the next six days on the right,
  a "Later" reach to four weeks out, and one tab per Todoist list.
*/
(function () {
  'use strict';

  var OVERDUE_UP = 2;         // overdue chores Today moves up, after the next thing; any more wait at the end
  var WINDOW_DAYS = 28;      // keep in step with integrations.js
  var STRIP_DAYS = 6;        // days shown to the right of Today
  var UNDO_MS = 10000;        // long enough to notice a chore checked off by a passing five-year-old
  var HOME_AFTER_MS = 120000;   // drift back to the calendar, on today
  var LIST_AFTER_MS = 600000;   // a list is read while cooking, so it holds the screen far longer
  var PHOTO_CHROME_MS = 12000;  // photo mode is for the photo; the title and dock are only a way back

  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  var cal = null, tasks = null, weather = null, photos = [];
  var calProblem = false, tasksProblem = false;
  var page = 0, mode = 'calendar', themeChoice = 'auto';
  // Household preferences from the Settings view, stored on the server. These defaults are used until they load.
  var PREFS = { rest: 'photos', restAfter: 5, mornings: 0, photoEvery: 60, appearance: 'auto', clock: 'auto', temperature: 'auto', calendarView: 'week', textSize: 'standard' };
  var prefs = withDefaults({});
  // What the server sends, over these defaults, so a setting it does not send yet still has its value.
  function withDefaults(data) { var out = {}, k; for (k in PREFS) out[k] = PREFS[k]; for (k in data) out[k] = data[k]; return out; }
  var pending = {};          // task id -> true while "done" but not yet sent or not yet refetched
  var undo = null;           // {task, timer}
  var lastTouch = Date.now(), loadedDay = '', version = null, previousFocus = null;
  var slideFront = 'a', slideTimer = null, photoInfo = {};
  var slideDeck = {items: []}, slideSeen = [], slideAt = -1;

  var query = {};
  location.search.replace(/[?&]([^=&]+)=([^&]*)/g, function (m, k, v) { query[k] = decodeURIComponent(v); });

  function $(id) { return document.getElementById(id); }
  function node(tag, cls, text) { var el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; }
  function pad(n) { return ('0' + n).slice(-2); }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function sameDay(a, b) { return iso(a) === iso(b); }
  // Every date in this app is house time: a Date whose local fields read as the wall clock where the household
  // lives, whatever timezone the frame itself is set to. Frameo resets the device to its own zone each time it
  // restarts, and a frame six hours off is worse than no frame. The zone comes from the server (/api/household) and
  // is remembered, so the clock is right from the first paint on every start after the first.
  var household = { name: '', timezone: 'UTC', place: '' };
  var countdowns = [];       // what the household is counting down to, soonest first: {name, date, word}
  try { household.timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) {}   // until the server says, the device's own
  try { var remembered = JSON.parse(localStorage.getItem('frame.household') || 'null'); if (remembered && remembered.timezone) household = remembered; } catch (e) {}
  var HOUSE_TZ = household.timezone, houseClock = null;
  try { houseClock = new Intl.DateTimeFormat('en-US', { timeZone: HOUSE_TZ, hour12: false, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch (e) {}
  function toHouse(instant) {
    if (!houseClock || !houseClock.formatToParts) return instant;
    var p = {};
    houseClock.formatToParts(instant).forEach(function (part) { p[part.type] = part.value; });
    return new Date(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second, instant.getMilliseconds());
  }
  function now() { return query.now ? parse(query.now) : toHouse(new Date()); }

  // Old Chrome reads "2026-09-23" and "2026-09-23T21:00:00" as UTC. Anything without an explicit
  // offset is already wall-clock time in this house, so build those by hand; anything with one is an
  // absolute instant, converted to house time.
  function parse(value) {
    var m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?(?:\.\d+)?)?$/.exec(value);
    return m ? new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : toHouse(new Date(value));
  }
  function houseTime(ms) { return toHouse(new Date(ms)); }
  function houseMs(value) { return new Date(value).getTime(); }
  function hasTime(value) { return value.length > 10; }
  // 12- or 24-hour, as Settings says; on Automatic, as the household's country writes a time. The country comes from the
  // place picked on the setup page, and the convention from the browser's own locale data (Unicode CLDR) for that
  // country's main language: 24-hour in Germany, Britain or Mexico, 12-hour in the US, India or Australia. A household
  // whose country is not known yet keeps the 12-hour clock it always had.
  function hours24() { return prefs.clock === '24' || (prefs.clock !== '12' && countryUses24(household.country)); }
  var clockConvention = {};
  function countryUses24(country) {
    if (!/^[A-Z]{2}$/.test(country || '')) return false;
    if (country in clockConvention) return clockConvention[country];
    var uses24 = false;
    try {
      var tag = 'en-' + country;
      if (typeof Intl.Locale === 'function') tag = new Intl.Locale('und-' + country).maximize().language + '-' + country;
      var o = new Intl.DateTimeFormat(tag, { hour: 'numeric' }).resolvedOptions();
      uses24 = o.hourCycle ? o.hourCycle === 'h23' || o.hourCycle === 'h24' : o.hour12 === false;
    } catch (e) {}
    return (clockConvention[country] = uses24);
  }
  // Fahrenheit or Celsius, as Settings says; on Automatic, as the household's country: Fahrenheit in the US and the few
  // places that still use it, Celsius everywhere else. A household whose country is not known yet keeps the Fahrenheit
  // it always had. The server always asks Open-Meteo in Fahrenheit, so its cache and the fixtures stay one thing.
  var FAHRENHEIT = ['US', 'BS', 'BZ', 'KY', 'LR', 'PW', 'FM', 'MH'];
  function celsius() { return prefs.temperature === 'C' || (prefs.temperature !== 'F' && /^[A-Z]{2}$/.test(household.country || '') && FAHRENHEIT.indexOf(household.country) < 0); }
  // A temperature from the server, in °F, as a whole number in the unit shown. (+ 0 turns a rounded -0 into 0.)
  function deg(f) { return Math.round(celsius() ? (f - 32) * 5 / 9 : f) + 0; }
  // "4 PM", "4:30 PM" or "16:00", "16:30": the 12-hour form drops :00 as people say it, the 24-hour form never does.
  function clockTime(d) { var h = d.getHours(), m = d.getMinutes(); return hours24() ? pad(h) + ':' + pad(m) : (h % 12 || 12) + (m ? ':' + pad(m) : '') + (h < 12 ? ' AM' : ' PM'); }
  // When something was last true, for a time that may be from another day: "5:39 PM" today, then "yesterday 5:39 PM",
  // then "Mon, Sep 21, 5:39 PM". After a night's outage a bare "5:39 PM" reads as this afternoon.
  function since(ms) {
    var d = houseTime(ms), today = startOfDay(now());
    if (sameDay(d, today)) return clockTime(d);
    return (sameDay(d, addDays(today, -1)) ? 'yesterday' : shortDay(d) + ',') + ' ' + clockTime(d);
  }
  function shortDay(d) { return DAYS[d.getDay()].slice(0, 3) + ', ' + MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getDate(); }
  // The calendar's title: "September", or "Sep – Oct" when the days shown cross a month, short so the week rail beside it
  // never moves.
  function monthSpan(a, b) { return a.getMonth() === b.getMonth() ? MONTHS[a.getMonth()] : MONTHS[a.getMonth()].slice(0, 3) + ' – ' + MONTHS[b.getMonth()].slice(0, 3); }
  function monthDay(d) { return MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getDate(); }
  // Within the coming six days a weekday names a day without doubt ("Fri"); past that it takes a date ("Oct 11").
  function nearDay(d) { return d < addDays(startOfDay(now()), 7); }
  function dayName(d) { return nearDay(d) ? DAYS[d.getDay()].slice(0, 3) : monthDay(d); }
  // The first day of the household's week, 0 for Sunday to 6 for Saturday, found the way the clock's convention is: from
  // the browser's own locale data (Unicode CLDR) for the household's country. Sunday in the US, Canada, Mexico, Brazil,
  // Japan or Israel, Monday across most of Europe and in Australia, Saturday in Egypt. A household whose country is not
  // known yet keeps Sunday, the week this product has always shown; an engine with no week data (Firefox) gives Monday,
  // the ISO week, to any household it can place outside the US.
  var weekConvention = {};
  function weekStart() {
    var country = household.country || '';
    if (!/^[A-Z]{2}$/.test(country)) return 0;
    if (country in weekConvention) return weekConvention[country];
    var first = country === 'US' ? 0 : 1;
    try {
      var tag = 'und-' + country;
      if (typeof Intl.Locale === 'function') {
        var locale = new Intl.Locale(new Intl.Locale(tag).maximize().language + '-' + country);
        var info = typeof locale.getWeekInfo === 'function' ? locale.getWeekInfo() : locale.weekInfo;
        if (info && info.firstDay) first = info.firstDay % 7;
      }
    } catch (e) {}
    return (weekConvention[country] = first);
  }

  var unpaired = false;      // the server does not know this frame: it was never paired, or was revoked
  var pairing = null;        // {device, code, until}: the code this screen is showing while it waits to be approved
  var firstRun = null;       // {address}: this tablet runs its own server and nobody looks after the household yet
  var firstCode = null;      // {code, until}: the code that lets a phone become its first owner
  function firstRunStep() {
    if (!firstRun) { firstCode = null; return; }
    if (!firstCode || Date.now() > firstCode.until) post('/api/owner-code', {}, function (status, data) { if (status === 200 && data.code) { firstCode = { code: data.code, until: Date.now() + (data.expiresIn - 30) * 1000 }; render(); } });
    loadHousehold();
  }
  setInterval(firstRunStep, 5000);
  function post(url, body, done, headers) {
    var xhr = new XMLHttpRequest(); xhr.open('POST', url); xhr.timeout = 20000;
    xhr.setRequestHeader('X-Gingham', '1'); xhr.setRequestHeader('Content-Type', 'application/json');
    for (var h in headers || {}) xhr.setRequestHeader(h, headers[h]);
    xhr.onload = function () { var data = null; try { data = JSON.parse(xhr.responseText); } catch (e) {} done(xhr.status, data || {}); };
    xhr.onerror = xhr.ontimeout = function () { done(0, {}); };
    xhr.send(JSON.stringify(body || {}));
  }
  function pairStep() {
    if (!unpaired) { pairing = null; return; }
    if (!pairing || Date.now() > pairing.until) {
      post('/api/pair/start', {}, function (status, data) {
        if (status === 200 && data.code) { pairing = { device: data.device, code: data.code, until: Date.now() + (data.expiresIn - 20) * 1000 }; render(); }
      });
      return;
    }
    post('/api/pair/poll', { device: pairing.device }, function (status) {
      if (status === 200) { unpaired = false; pairing = null; loadHousehold(); loadSettings(); loadCalendar(); loadTasks(); loadWeather(); loadPhotos(); }
      else if (status === 410) { pairing = null; pairStep(); }
    });
  }
  setInterval(pairStep, 5000);
  // Keeps the last good frame for a reload during an outage; see sw.js. Absent on plain http away from this device.
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('/sw.js')['catch'](function () {}); } catch (e) {} }
  function get(url, done, fail) {
    var xhr = new XMLHttpRequest(); xhr.open('GET', url); xhr.timeout = 55000;
    xhr.onload = function () {
      var data = null;
      try { if (xhr.status === 200) data = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status === 401 && !unpaired) { unpaired = true; render(); pairStep(); } else if (xhr.status === 200 && unpaired) { unpaired = false; }
      checkVersion(xhr.getResponseHeader('X-Frame-Version'));
      if (data) done(data); else fail();
    };
    xhr.onerror = xhr.ontimeout = fail; xhr.send();
  }
  // The server hashes its own assets. A changed hash means the app was updated: reload, but never
  // out from under someone's hands.
  function checkVersion(v) {
    if (!v) return;
    if (version === null) { version = v; return; }
    if (v !== version && !undo && !screenUndo && !dialogOpen() && Date.now() - lastTouch > 10000) location.reload();
  }
  // Any sheet or dialog up means someone is in the middle of something: a half-typed grocery item, a PIN, a day's chores.
  // Screen time unlocked is the same: a grown-up is at the wall, behind the PIN.
  function dialogOpen() { return !$('event-dialog').hidden || !$('day-dialog').hidden || !$('manage-dialog').hidden || !$('add-dialog').hidden || !$('legend-dialog').hidden || !!manage; }

  /* ---------- Sky ---------- */
  var SKY = {
    night: { top: [7, 11, 26], bottom: [20, 28, 58] },
    dawn: { top: [143, 166, 220], bottom: [246, 201, 181] },
    day: { top: [111, 180, 238], bottom: [212, 236, 250] },
    dusk: { top: [38, 48, 106], bottom: [181, 86, 107] }
  };
  function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function luminance(c) {
    function ch(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  }
  function rgb(c) { return 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')'; }
  function sunTimes(t) {
    var today = iso(t), found = null;
    if (weather && weather.days) weather.days.forEach(function (d) { if (d.date === today) found = d; });
    if (found && !query.now) return { rise: houseTime(found.sunrise).getTime(), set: houseTime(found.sunset).getTime() };
    var base = startOfDay(t).getTime(); // no forecast yet: a plausible day
    return { rise: base + 7 * 3600000, set: base + 19 * 3600000 };
  }
  function paintSky() {
    var t = now().getTime(), sun = sunTimes(now()), min = 60000;
    // Keyframes around the real sunrise and sunset; colors blend continuously between them.
    var frames = [
      [sun.rise - 70 * min, 'night'], [sun.rise - 10 * min, 'dawn'], [sun.rise + 75 * min, 'day'],
      [sun.set - 100 * min, 'day'], [sun.set - 5 * min, 'dusk'], [sun.set + 50 * min, 'night']
    ];
    var forced = query.sky || (themeChoice === 'light' ? 'day' : themeChoice === 'dark' ? 'night' : '');
    var top, bottom, i;
    if (forced && SKY[forced]) { top = SKY[forced].top; bottom = SKY[forced].bottom; }
    else if (t <= frames[0][0] || t >= frames[5][0]) { top = SKY.night.top; bottom = SKY.night.bottom; }
    else for (i = 0; i < 5; i++) if (t >= frames[i][0] && t < frames[i + 1][0]) {
      var f = (t - frames[i][0]) / (frames[i + 1][0] - frames[i][0]), a = SKY[frames[i][1]], b = SKY[frames[i + 1][1]];
      top = mix(a.top, b.top, f); bottom = mix(a.bottom, b.bottom, f);
    }
    // Cloud cover drains the color toward grey: WMO 0 clear, 1 mostly clear, 2 partly, 3 overcast, 45+ fog or wet. The
    // drifting clouds carry the rest, so an overcast sky reads as clouds rather than as a flat grey.
    var code = skyCode(), cloud = query.clear ? 0 : code === 0 ? 0 : code === 1 ? 0.15 : code === 2 ? 0.3 : code === 3 ? 0.5 : code < 50 ? 0.55 : 0.65;
    function grey(c) { var l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; return mix(c, [l, l, l * 1.04], cloud); }
    top = grey(top); bottom = grey(bottom);
    var light = luminance(mix(top, bottom, 0.5)) > 0.22;
    // Around sunrise and sunset the sky passes through mid-tones that neither ink can be read on (dusk's rose bottom holds
    // cream ink at 4.3:1 and navy at 3.3:1). Either end of the gradient that falls short of SKY_CONTRAST against the ink is
    // eased away from it, a little darker under cream ink or a little lighter under navy, until it holds.
    var ink = light ? INK_NAVY : INK_CREAM, away = light ? [255, 255, 255] : [0, 0, 0];
    function hold(c) { for (var k = 0; k < 40 && contrast(ink, c) < SKY_CONTRAST; k++) c = mix(c, away, 0.05); return c; }
    top = hold(top); bottom = hold(bottom);
    var style = document.documentElement.style;
    style.setProperty('--sky-top', rgb(top)); style.setProperty('--sky-bottom', rgb(bottom));
    style.setProperty('--sky-ink', rgb(ink));
    // One decision for the whole screen: the calendar side turns dark or light at the same moment the sky's ink flips,
    // so the two halves never disagree about whether it is day. (It used its own clock, sunrise less ten minutes, and
    // lagged the sky, which starts brightening an hour before sunrise.)
    var dark = forced ? forced === 'night' || forced === 'dusk' : !light;
    document.body.className = dark ? 'theme-dark' : 'theme-light';
    if (weather || query.wx !== undefined) paintWeather(code, !light, dark);
    else if (fxKind) { fxKind = ''; fxItems = []; $('sky-fx').textContent = ''; }
  }
  var INK_NAVY = [11, 37, 69], INK_CREAM = [253, 246, 238], SKY_CONTRAST = 8;
  function contrast(a, b) { var x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function skyCode() { return query.wx !== undefined ? Number(query.wx) : weather ? weather.code : 0; }
  // Weather moves in the sky window, faintly: a sun glow or stars, clouds that take minutes to cross, rain, snow or fog.
  // Motion is a position computed from the clock once a second, never a CSS animation. Measured on the Frameo, whose
  // WebView composites on the CPU: smooth CSS drift cost 140% CPU, the same drift stepped by CSS 20%, this under 3%.
  // Rain stays still, since rain at one frame a second reads as flicker, and a storm has no lightning: a flash on a
  // dark kitchen wall pulls the eye, which ambient motion must not. Rebuilt only when the weather changes, and cleared
  // when there is no observation, so an outage never shows sunshine.
  // The clouds and the glow take their palette from the ink, not the clock: around sunset the ink is already cream while
  // the clock still says day, and white day clouds and the sun's glow behind cream ink fell to 1.4:1. Stars wait for dark.
  var fxKind = '', fxItems = [];
  function paintWeather(code, creamInk, dark) {
    var kind = code === 0 ? 'clear' : code === 1 ? 'mostly' : code === 2 ? 'partly' : code === 3 ? 'overcast' : code < 50 ? 'fog' :
      code < 60 ? 'drizzle' : code < 70 || (code >= 80 && code < 85) ? 'rain' : code < 90 ? 'snow' : 'storm';
    var key = kind + (creamInk ? '-night' : '-day') + (dark ? '-dark' : ''), box = $('sky-fx'), seed = 7, i;
    if (key === fxKind) return;
    fxKind = key; fxItems = []; box.textContent = ''; box.className = 'sky-fx ' + (creamInk ? 'night' : 'day');
    function random() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
    function add(cls, css, motion) {
      var el = node('div', cls); for (var k in css) el.style[k] = css[k];
      box.appendChild(el); if (motion) { motion.el = el; motion.phase = random(); fxItems.push(motion); } return el;
    }
    if (kind === 'clear' || kind === 'mostly' || kind === 'partly') {
      if (!creamInk) add('sun', {}, { kind: 'breathe', period: 16, low: kind === 'partly' ? 0.45 : 0.6, high: kind === 'partly' ? 0.65 : 0.9 });
      else if (dark) for (i = 0; i < (kind === 'partly' ? 14 : 26); i++) add('star', { left: (random() * 96) + '%', top: (random() * 58) + '%' }, { kind: 'twinkle', period: 5 + random() * 6 });
    }
    var clouds = { mostly: 1, partly: 2, overcast: 4, drizzle: 3, rain: 3, storm: 4, snow: 3 }[kind] || 0;
    for (i = 0; i < clouds; i++) add('cloud', { top: (4 + i * 17 + random() * 8) + '%', width: (34 + random() * 20) + 'rem', opacity: String(kind === 'overcast' || kind === 'storm' ? 0.75 : 0.55) }, { kind: 'drift', period: 170 + random() * 110 });
    if (kind === 'fog') for (i = 0; i < 3; i++) add('fog', { top: (18 + i * 26) + '%' }, { kind: 'sway', period: 140 + i * 50 });
    if (kind === 'drizzle' || kind === 'rain' || kind === 'storm') { add('rain far', {}); if (kind !== 'drizzle') add('rain near', {}); }
    if (kind === 'snow') { add('snow far', {}, { kind: 'fall', period: 90, tile: 8 }); add('snow near', {}, { kind: 'fall', period: 60, tile: 12 }); }
    tickSky();
  }
  // The frame has no light sensor, so the backlight follows the household's sun: up with sunrise, down after sunset, lowest
  // overnight, and full for two minutes after a touch so a 1 AM glance is never dim. Needs Fully Kiosk's website
  // integration (Settings -> Advanced Web Settings); without it nothing here runs and the night veil takes over.
  var lastBrightness = -1;
  function screenBridge() { return typeof fully === 'object' && fully && typeof fully.setScreenBrightness === 'function'; }
  function setBrightness(t, idle) {
    if (!screenBridge()) return;
    var sun = sunTimes(t), min = 60000, day = startOfDay(t), at = t.getTime();
    var frames = [
      [day.getTime(), 45], [addHours(day, 5.75), 45], [addHours(day, 6.25), 95], [sun.rise + 45 * min, 210],
      [sun.set - 45 * min, 210], [sun.set + 20 * min, 120], [addHours(day, 22.5), 45], [addHours(day, 24), 45]
    ];
    var level = 45, i;
    for (i = 0; i < frames.length - 1; i++) if (at >= frames[i][0] && at < frames[i + 1][0]) {
      var span = frames[i + 1][0] - frames[i][0];
      level = Math.round(frames[i][1] + (frames[i + 1][1] - frames[i][1]) * (span ? (at - frames[i][0]) / span : 0));
    }
    if (prefs.screen === 'bright') level = 210;
    else if (prefs.screen === 'dim') level = 45;
    else if (idle < 120000) level = Math.max(level, 170);
    if (Math.abs(level - lastBrightness) < 4) return;
    lastBrightness = level;
    try { fully.setScreenBrightness(level); } catch (e) { lastBrightness = -1; }
  }
  function addHours(day, hours) { return day.getTime() + hours * 3600000; }
  function tickSky() {
    if (!fxItems.length) return;
    var s = Date.now() / 1000, rem = window.innerWidth / 120, width = $('sky-fx').clientWidth;
    fxItems.forEach(function (m) {
      var cycle = m.period ? (s / m.period + m.phase) % 1 : 0, wave = Math.sin(cycle * 2 * Math.PI), st = m.el.style;
      if (m.kind === 'drift') { var w = m.el.offsetWidth; st.transform = 'translate3d(' + Math.round(-w + cycle * (width + w)) + 'px,0,0)'; }
      else if (m.kind === 'sway') st.transform = 'translate3d(' + Math.round(wave * width * 0.08) + 'px,0,0)';
      else if (m.kind === 'fall') st.transform = 'translate3d(0,' + Math.round(cycle * m.tile * rem) + 'px,0)';
      else if (m.kind === 'breathe') { st.opacity = (m.low + (m.high - m.low) * (wave + 1) / 2).toFixed(2); st.transform = 'scale(' + (1 + 0.04 * wave).toFixed(3) + ')'; }
      else if (m.kind === 'twinkle') st.opacity = (0.2 + 0.1 * wave).toFixed(2);   // at most 30%: a star behind a letter stays under it
    });
  }

  /* ---------- Weather ---------- */
  function describe(code) { if (code === 0) return 'Clear'; if (code === 1) return 'Mostly clear'; if (code === 2) return 'Partly cloudy'; if (code === 3) return 'Overcast'; if (code < 50) return 'Foggy'; if (code < 60) return 'Drizzle'; if (code < 70) return 'Rain'; if (code < 80) return 'Snow'; if (code < 85) return 'Showers'; if (code < 90) return 'Snow showers'; return 'Thunderstorms'; }
  // The moon as it is tonight. The phase is arithmetic on the date, the days since a known new moon (6 January 2000, 18:14
  // UTC) over the mean synodic month, so it costs no call and no data; it can be up to about a day from the almanac's,
  // which a 5rem moon does not show. The lit side runs from the limb to the terminator, an ellipse the phase narrows, and
  // the rest of the disc is drawn faintly, so a thin crescent still reads as the moon and a new moon as a moon at all.
  // A waxing moon is lit on the right as seen north of the equator; south of it, the household sees it mirrored.
  var NEW_MOON = Date.UTC(2000, 0, 6, 18, 14), SYNODIC_DAYS = 29.530588853;
  function moonPhase(ms) { var p = (ms - NEW_MOON) / 86400000 / SYNODIC_DAYS; return p - Math.floor(p); }
  function moonMark(ms) {
    var p = moonPhase(ms), k = Math.cos(2 * Math.PI * p), right = (p < 0.5) !== !!household.south;
    var disc = '<circle class="moon-dark" cx="32" cy="32" r="22"/>';
    if ((1 - k) / 2 < 0.01) return disc;
    var limb = right ? 1 : 0, terminator = (k > 0) === right ? 0 : 1, rx = Math.max(0.01, Math.abs(k) * 22).toFixed(2);
    return disc + '<path class="moon" d="M32 10A22 22 0 0 ' + limb + ' 32 54A' + rx + ' 22 0 0 ' + terminator + ' 32 10Z"/>';
  }
  // `night` swaps the sun for tonight's moon; only the current conditions use it, since forecasts describe the day.
  function drawIcon(svg, code, night) {
    var sun = night ? moonMark(query.now ? now().getTime() : Date.now()) : '<circle class="sun" cx="32" cy="32" r="11"/><path class="sun" d="M32 11V6m0 52v-5M11 32H6m52 0h-5M17 17l-3.5-3.5m37 37L47 47M17 47l-3.5 3.5m37-37L47 17"/>';
    var cloud = '<path d="M18 46a10 10 0 0 1-1-20 15 15 0 0 1 28-2 11 11 0 1 1 4 22Z"/>';
    var mark;
    if (code === 0 || code === 1) mark = sun;
    // Partly cloudy at night: the moon is a filled disc, so the cloud takes its own shape out of it rather than let it show
    // through (a mask, since the cloud has no fill that could match the sky behind it).
    else if (code === 2 && night) mark = '<mask id="behind-cloud"><rect width="64" height="64" fill="#fff"/>' + cloud.replace('<path', '<path fill="#000" stroke="#000" stroke-width="5"') + '</mask><g mask="url(#behind-cloud)"><g transform="translate(14,-6) scale(.62)">' + sun + '</g></g>' + cloud;
    else if (code === 2) mark = '<g transform="translate(14,-6) scale(.62)">' + sun + '</g>' + cloud.replace('<path', '<path fill="var(--wx-fill,none)"');
    else if (code === 3) mark = cloud;
    else if (code < 50) mark = '<path d="M21 33a8 8 0 0 1-1-16 12 12 0 0 1 23-2 9 9 0 1 1 3 18Z"/><path d="M10 43h44M17 51h30"/>'; // fog: a cloud over drifting lines, not a menu glyph
    else if ((code >= 71 && code <= 77) || code === 85 || code === 86) mark = cloud + '<path d="M22 53v7m-3-5.5 6 4m0-4-6 4M42 53v7m-3-5.5 6 4m0-4-6 4"/>';
    else if (code >= 95) mark = cloud + '<path class="bolt" d="m35 40-9 13h8l-4 10 14-16h-9l4-7Z"/>';
    else mark = cloud + '<path class="drop" d="m22 52-3 7m15-7-3 7m15-7-3 7"/>';
    svg.innerHTML = mark;
  }
  function renderNow() {
    if (!weather) { $('now').hidden = true; return; }
    $('now').hidden = false;
    var t = now().getTime(), sun = sunTimes(now());
    drawIcon($('now-icon'), weather.code, t < sun.rise || t > sun.set);
    $('now-temp').textContent = deg(weather.temperature) + '°';
    $('now-summary').textContent = describe(weather.code);
    // Apple's form: H and L first, then the one extra that matters today (rain, or a big feels-like gap). "H:104°" has
    // no space inside it to break at, so a label never wraps away from its number.
    var feels = deg(weather.feelsLike), detail = 'H:' + deg(weather.high) + '° L:' + deg(weather.low) + '°';
    if (weather.rain >= 20) detail += ' · ' + weather.rain + '% rain';
    else if (Math.abs(feels - deg(weather.temperature)) >= (celsius() ? 2 : 4)) detail += ' · Feels like ' + feels + '°';
    $('now-detail').textContent = detail + (weather.stale ? ' · not updating' : '');
  }
  // A day's forecast in one short row: the icon, with the chance of rain under it where weather apps put it (so a wet day
  // never overflows the row), then the high and the low.
  function forecastNode(day, cls) {
    var fc = forecastFor(day), row = node('div', cls);
    if (!fc) return row;
    var wx = node('span', 'wx'), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'wx-icon'); svg.setAttribute('viewBox', '0 0 64 64'); svg.setAttribute('aria-hidden', 'true');
    drawIcon(svg, fc.code); wx.appendChild(svg);
    if (fc.rain >= 30) wx.appendChild(node('small', '', fc.rain + '%'));
    row.appendChild(wx);
    row.appendChild(node('b', '', deg(fc.high) + '°')); row.appendChild(node('span', '', deg(fc.low) + '°'));
    row.setAttribute('aria-label', describe(fc.code) + ', high ' + deg(fc.high) + ', low ' + deg(fc.low) + (fc.rain >= 30 ? ', ' + fc.rain + ' percent chance of rain' : ''));
    return row;
  }
  function forecastFor(day) {
    var key = iso(day), found = null;
    if (weather && weather.days) weather.days.forEach(function (d) { if (d.date === key) found = d; });
    return found;
  }

  /* ---------- Items ---------- */
  function calendarOf(id) { var found = null; (cal ? cal.calendars : []).forEach(function (c) { if (c.id === id) found = c; }); return found || { name: 'Calendar', color: '#7f8aa3' }; }
  // Everything that belongs to one day, in the order a glance needs it: all-day events (compact), then anything with
  // a time, then chores due that day, then overdue chores. `today` drops events that are already over, and puts what is
  // happening now and what is next ahead of everything else. `skip` is a task shown elsewhere (tonight's dinner).
  function itemsFor(day, today, skip) {
    var next = addDays(day, 1), list = [], t = now();
    (cal ? cal.events : []).forEach(function (e) {
      var start = parse(e.start), end = parse(e.end);
      if (!(start < next && end > day)) return;
      // A timed event belongs to the day it starts; only one that runs a full day or longer spills onto the next. The
      // exception is Today while it is still going: at ten past midnight an 11:30 PM pickup is "Now, until 12:30 AM",
      // not gone. The week's columns keep the rule, so it never shows twice there.
      var carried = !e.allDay && start < day && end - start < 86400000;
      if (carried && !(today && end > t)) return;
      if (today && !e.allDay && end <= t) return;
      var spans = e.allDay || (start < day && !carried) || end - start >= 86400000, continues = start < day && !carried;
      var lastDay = e.allDay ? addDays(end, -1) : startOfDay(end);
      list.push({ kind: 'event', event: e, allDay: spans, at: continues ? day : start, end: end, continues: continues, through: spans && lastDay > day ? lastDay : null, rank: spans ? 0 : 1 });
    });
    (tasks ? tasks.tasks : []).forEach(function (task) {
      if (!task.due || task === skip) return;
      // A chore with a time is late once its time has passed, not only once its day has: a 4 PM chore at 11 PM is overdue.
      var due = parse(task.due), timed = hasTime(task.due), overdue = today && (due < day || (timed && due < t));
      if ((due >= day && due < next) || overdue) list.push({ kind: 'task', task: task, allDay: !timed || overdue, at: due, overdue: overdue, rank: overdue ? 3 : timed ? 1 : 2 });
    });
    list.sort(function (a, b) { return a.rank - b.rank || a.at - b.at; });
    if (!today) return list;
    // Today is cut from the bottom when it overflows, so its order is what survives: whatever is happening now, then the
    // next timed thing, then overdue chores, then anything else with a time in the next three hours, then the rest as
    // sorted. All-day rows frame the day; at 10:58 PM they must not stand between the family and an 11:30 PM pickup.
    // Overdue comes straight after next (DESIGN.md, 2026-09-22): a late chore is the thing most likely to need doing and the
    // one a busy day always hid. At most OVERDUE_UP of them, oldest first, move up; a backlog beyond that would push every
    // one of the coming hours off the panel, so the rest keep their place at the end, behind "N more". Only the next row
    // says how soon, and only within three hours: every row saying it was a column of arithmetic; one row saying it is
    // the answer to "do I need to move?".
    var happening = [], soon = [], late = [], rest = [], first = null;
    list.forEach(function (item) {
      if (item.overdue) late.push(item);
      else if (item.allDay) rest.push(item);
      else if (item.at <= t) { item.now = true; happening.push(item); }
      else if (!first) { first = item; item.next = true; item.countdown = !!relative(item.at); }
      else if (relative(item.at)) soon.push(item);
      else rest.push(item);
    });
    return happening.concat(first ? [first] : [], late.slice(0, OVERDUE_UP), soon, rest, late.slice(OVERDUE_UP));
  }
  // The first event or dated chore on or after `from`, within the loaded window.
  function upNext(from) {
    for (var d = from, end = parse(cal.to); d < end; d = addDays(d, 1)) { var items = itemsFor(d, false); if (items.length) return items[0]; }
    return null;
  }
  function relative(at) {
    var mins = Math.round((at - now()) / 60000);
    if (mins <= 0 || mins > 180) return '';
    if (mins < 60) return 'in ' + mins + ' min';
    return 'in ' + Math.floor(mins / 60) + ' hr' + (mins % 60 >= 5 ? ' ' + (mins % 60) + ' min' : '');
  }
  var LEADING_EMOJI = /^((?:[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2190-\u2BFF\u2600-\u27BF\u3030\uFE0F])+)\s*/;
  // A row is a meta line over a title. The meta line holds one fact, when: a time ("4 PM"), a span ("Through Friday") or
  // a state that stands for a time ("Overdue"). It opens with that fact on every row, so the left edge of a day reads as a
  // column of times from across the room; a place may trail the time, and nothing else may. Whose it is goes after the
  // title as a monogram, and a date the section already implies is never repeated. A `compact` row (Today, past the now
  // and next rows) is one line: the same fact in a time column, then the title.
  function itemNode(item, inToday, compact, agenda) {
    var el = node('button', 'item ' + item.kind), body = node('span', 'item-body'), meta = '', place = '', note = '', emoji = '';
    if (item.kind === 'event') {
      var c = calendarOf(item.event.calendar);
      el.style.setProperty('--rail', c.color);
      // A private event is the time it takes and nothing else. Its rail is broken, the way calendars draw tentative or
      // blocked time, and its title is lighter, so it reads as taken rather than as an event called "Busy" — in ink, since
      // a title in the calendar's colour fell to 2:1 on the sky.
      if (item.event.busy) el.className += ' busy';
      if (item.allDay) {
        // All-day and multi-day events are one line: they frame the day rather than fill it.
        el.className += ' allday' + (item.continues ? ' continues' : '');
        // Today's panel says how long a trip runs.
        // So does the agenda, which is one line a row like Today's; the week's columns show it by repeating it, dimmed.
        if (item.through && (inToday || agenda)) meta = compact ? 'Until ' + dayName(item.through) : 'Through ' + DAYS[item.through.getDay()];
        // A one-line row says so in its time column. Left empty, the column put a hole between the rail and the title, and
        // the rail stood alone at the far left like a mark that had lost its row.
        else if (compact) meta = ALL_DAY;
      } else {
        meta = clockTime(item.at);
        if (inToday) {
          if (item.at <= now()) { meta = 'Now, until ' + clockTime(item.end); el.className += ' happening'; }
          else if (item.countdown) meta += ' · ' + relative(item.at);
          if (item.event.location && !compact) place = item.event.location.split(/\n|,/)[0];
        }
      }
      el.onclick = function () { openEvent(item.event, el); };
    } else {
      var done = !!pending[item.task.id];
      el.insertBefore(node('span', 'check'), null);
      el.setAttribute('role', 'checkbox'); el.setAttribute('aria-checked', String(done));
      if (done) el.className += ' done';
      // Under Today the day is given, so an overdue chore says only that it is; its date is in the list view.
      if (item.overdue) { el.className += ' overdue'; meta = 'Overdue'; }
      else if (!item.allDay) { meta = clockTime(item.at); if (inToday && item.countdown) meta += ' · ' + relative(item.at); }
      var owner = listOf(item.task.project);
      if (owner.person && owner.color) el.style.setProperty('--tick', owner.color);
      el.onclick = function () { toggleTask(item.task); };
    }
    // The next thing's time is the one read from across the room, so it is set larger (see .item.next in style.css).
    if (inToday && item.next) el.className += ' next';
    // A compact row always has its time cell, so the agenda's titles line up in a column; in Today an empty one is hidden
    // (see untimedColumn).
    if (compact) el.className += ' compact';
    if (meta || compact) {
      // Keep the time in full ink. Give its explanation a quieter voice without changing what is read.
      var split = inToday && item.countdown ? meta.indexOf(' · ') : -1;
      var when = node('span', 'item-meta', split < 0 ? meta : meta.slice(0, split));
      if (split >= 0) when.appendChild(node('span', 'qualifier', meta.slice(split)));
      body.appendChild(when);
    }
    el.setAttribute('data-row', item.kind + ':' + (item.task || item.event).id);
    // The place trails the time in a span of its own, so Today can drop it whole when it would not fit (wholePlaces).
    if (place && meta) body.lastChild.appendChild(node('span', 'item-place', ' · ' + place));
    var text = item.kind === 'event' ? item.event.title : taskTitle(item.task);
    if (item.kind === 'task' && item.inList && listOf(item.task.project).kid) { var lead = LEADING_EMOJI.exec(cleanTitle(item.task.title)); if (lead) emoji = lead[1]; }
    if (emoji) el.appendChild(node('span', 'kid-emoji', emoji));
    // The words sit in a span of their own, so a done row strikes the words and not the space before a person's mark.
    var title = node('span', 'item-title'); title.appendChild(node('span', 'item-text', text));
    if (item.kind === 'event' && isBirthday(item.event)) title.insertBefore(candleNode(), title.firstChild);
    if (note) title.appendChild(node('span', 'item-note', ' · ' + note));
    body.appendChild(title);
    // On one line the title is cut before the monogram is, so there the monogram follows the title rather than sits in it.
    // In a title the mark follows a space, not a margin. When a narrow column wraps it onto a line of its own the space
    // goes with the break, so the mark starts on the title's own edge; a margin came along and indented it.
    if (item.kind === 'task') whoseMarks(item.task, item.inList).forEach(function (mark, i) {
      if (!compact && !i) title.appendChild(node('span', 'mark-gap', ' '));
      (compact ? body : title).appendChild(mark);
    });
    el.appendChild(body);
    return el;
  }
  // A birthday gets a candle. An all-day event with the word "birthday" (or "birthdays") in its title, as calendars name a
  // person's birthday, draws a small candle before its title wherever it appears: Today, Tomorrow, the week, Later, the
  // agenda and a day sheet. It is a heuristic and an English one: "birthdayparty" is not the word, "Geburtstag" is not
  // looked for, and a timed party is an event like any other. The candle is a shape, not a colour, so it never rests on
  // the calendar's colour alone: in that colour on a card, and in the ink on the sky, where calendar colours are 2-3:1.
  var BIRTHDAY = /\bbirthdays?\b/i;
  function isBirthday(event) { return !!event.allDay && !event.busy && BIRTHDAY.test(event.title || ''); }
  function candleNode() {
    var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'candle'); svg.setAttribute('viewBox', '0 0 14 24'); svg.setAttribute('aria-hidden', 'true');
    // A flame over the candle, drawn with the line glyphs' round strokes but heavier, since it sits in a title and is sized
    // in CSS to the title's capitals: the flame's tip at the cap height, the candle's foot on the baseline.
    [['flame', 'M7 .9c1.9 2.2 2.9 3.6 2.9 5a2.9 2.9 0 0 1-5.8 0C4.1 4.5 5.1 3.1 7 .9Z'], ['', 'M3.3 12.4h7.4v10.3H3.3z']].forEach(function (d) {
      var p = document.createElementNS(ns, 'path'); if (d[0]) p.setAttribute('class', d[0]); p.setAttribute('d', d[1]); svg.appendChild(p);
    });
    return svg;
  }
  // Today's one-line rows share a time column so their titles line up. A row with nothing to say there has no column at
  // all: style.css hides an empty one, so an untimed chore's title sits right after its ring (an empty column read as a
  // gap, not as a column). An all-day event says "All day" there, but only beside a real time: with no time among the
  // one-line rows, "All day" would be the only thing in the column, saying what its absence already says, so it goes too.
  var ALL_DAY = 'All day';
  function untimedColumn(nodes) {
    var metas = nodes.filter(function (el) { return /\bcompact\b/.test(el.className); }).map(function (el) { return el.querySelector('.item-meta'); });
    var timed = metas.some(function (m) { return m && m.textContent && m.textContent !== ALL_DAY; });
    if (!timed) metas.forEach(function (m) { if (m && m.textContent === ALL_DAY) m.textContent = ''; });
    return nodes;
  }
  // A place is shown whole or not at all: the meta line is cut with an ellipsis as a backstop, and a cut fell on the place,
  // mid-word ("Springfie…"), on the two most-read rows on the wall. Dropping it leaves the time and the countdown, which fit.
  function wholePlaces(box) {
    var places = box.querySelectorAll('.item-place');
    for (var i = 0; i < places.length; i++) { var meta = places[i].parentNode; if (meta.scrollWidth > meta.clientWidth + 1) meta.removeChild(places[i]); }
  }
  // Shows as many whole items as fit in `box`, then "and N more" (a button when there is somewhere to go).
  // Nothing is ever cut mid-line. Skipped while the box is hidden, since a hidden box measures zero; a box that is shown
  // but squeezed to nothing holds nothing, so its caller can drop the heading over it rather than leave it bare.
  function fitItems(box, nodes, onMore) {
    box.textContent = '';
    for (var i = 0; i < nodes.length; i++) box.appendChild(nodes[i]);
    if (!box.clientHeight && box.offsetParent !== null && nodes.length) { box.textContent = ''; return 0; }
    if (!nodes.length || !box.clientHeight || box.scrollHeight <= box.clientHeight + 2) return nodes.length;
    var more = node(onMore ? 'button' : 'p', 'more'), shown = nodes.length;
    if (onMore) more.onclick = onMore;
    box.appendChild(more);
    // Find the longest prefix that fits with the link. A packed day used to force a layout per hidden row.
    function show(count) {
      while (shown > count) box.removeChild(nodes[--shown]);
      while (shown < count) box.insertBefore(nodes[shown++], more);
      more.textContent = (nodes.length - shown) + ' more';
    }
    var low = 0, high = nodes.length - 1;
    while (low < high) {
      show(Math.ceil((low + high) / 2));
      if (box.scrollHeight <= box.clientHeight + 2) low = shown;
      else high = shown - 1;
    }
    show(low);
    return shown;
  }
  // Todoist titles may carry markdown links; show the words, not the syntax.
  function cleanTitle(title) { return tidy(title.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|__/g, '')); }
  // A young child's list starts a title with an emoji, and in that list it is the row's picture, sized for someone who
  // cannot read yet (renderList). Everywhere else (Today, the week, the agenda, Later, a day sheet) the row is read by
  // everyone, and whose it is is already the monogram after the title, the mark every person's chore carries; a colour
  // emoji in an Inter title there was a third mark, and the one thing on those rows that looked unplanned. So it goes.
  // Whether a task is a kid's comes from its list, for every row, not from where the row is drawn.
  function taskTitle(task) { var text = cleanTitle(task.title), lead = listOf(task.project).kid && LEADING_EMOJI.exec(text); return lead ? text.slice(lead[0].length) : text; }
  // A list is marked by what it is: a household list by a glyph, a person's list by their monogram in their color.
  var GLYPHS = {
    home: ['M4 10.5 12 4l8 6.5', 'M6 9v10.5h12V9', 'M10 19.5v-5h4v5'],
    sparkles: ['M10.5 3.5c.7 4.2 2.3 5.8 6.5 6.5-4.2.7-5.8 2.3-6.5 6.5-.7-4.2-2.3-5.8-6.5-6.5 4.2-.7 5.8-2.3 6.5-6.5z', 'M18.5 14.5c.35 1.8 1 2.45 2.75 2.75-1.75.3-2.4.95-2.75 2.75-.35-1.8-1-2.45-2.75-2.75 1.75-.3 2.4-.95 2.75-2.75z'],
    cart: ['M2.5 4h2.6l2.3 10.5h10.2L20 7.5H6', 'M8 19.5a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0', 'M15 19.5a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0'],
    repeat: ['M17 2.5l3 3-3 3', 'M4 11.5v-1a5 5 0 0 1 5-5h11', 'M7 21.5l-3-3 3-3', 'M20 12.5v1a5 5 0 0 1-5 5H4'],
    suitcase: ['M4 8h16v11H4z', 'M9 8V5.5h6V8', 'M9 8v11M15 8v11'],
    list: ['M9.5 6.5h10M9.5 12h10M9.5 17.5h10', 'M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01']
  };
  function listOf(name) {
    var found = (tasks && tasks.lists || []).filter(function (l) { return l.name === name; })[0];
    return found || { name: name, icon: 'list', person: false, color: '' };
  }
  // A person's initial on their colour. The letter takes whichever ink reads better on that colour, white or the night
  // surface's near-black (--mono-on-dark, --mono-on-light in tokens.css): white on every person colour fell to 2.8:1 on
  // the palette's orange. With no colour it sits on --ink-2 in --mono-ink.
  var MONO_ON_DARK = [255, 255, 255], MONO_ON_LIGHT = [12, 17, 29];
  function monogram(name, color) {
    var c = /^#[0-9a-f]{6}$/i.test(color || '') ? [1, 3, 5].map(function (i) { return parseInt(color.slice(i, i + 2), 16); }) : null;
    var a = node('span', c ? 'avatar ' + (contrast(MONO_ON_DARK, c) >= contrast(MONO_ON_LIGHT, c) ? 'on-dark' : 'on-light') : 'avatar', name.charAt(0).toUpperCase());
    if (c) a.style.backgroundColor = color;
    return a;
  }
  // A person, as their initial in the color their calendar uses: the mark their own list carries.
  function personMark(name, color, label) {
    var a = monogram(name, color);
    a.setAttribute('title', name); a.setAttribute('aria-label', label);
    return a;
  }
  function assigneeMark(task) {
    var who = task.assignee && tasks && tasks.people && tasks.people[task.assignee];
    return who ? personMark(who.name, who.color, 'Assigned to ' + who.name) : null;
  }
  // Whose a chore is, after its title wherever it appears: a person's list outside that list, then an assignee, each as
  // the monogram their list carries, and one mark when they are the same person.
  function whoseMarks(task, inList) {
    var owner = listOf(task.project), who = assigneeMark(task), marks = [];
    if (!inList && owner.person && !(who && who.getAttribute('title') === owner.name)) marks.push(personMark(owner.name, owner.color, 'On ' + owner.name + '’s list'));
    if (who) marks.push(who);
    return marks;
  }
  function listMark(name) {
    var l = listOf(name), svg;
    if (l.person) { var a = monogram(l.name, l.color); a.setAttribute('aria-hidden', 'true'); return a; }
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'glyph'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    (GLYPHS[l.icon] || GLYPHS.list).forEach(function (d) { var p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); svg.appendChild(p); });
    return svg;
  }
  // Typed titles mix straight and curly apostrophes ("Sam's", "Sam’s"); at wall size the difference shows.
  function tidy(text) { return String(text || '').replace(/(\w)'/g, '$1\u2019').replace(/[ \t]+/g, ' ').replace(/^\s+|\s+$/g, ''); }

  /* ---------- Setup from a phone ---------- */
  // Wherever the wall asks someone to open the setup page on a phone, it shows a QR code of the whole link, code and all,
  // so a phone's camera opens it with nothing typed; the typed address stays beside it for a phone without a camera app.
  // The code rides in the part after "#", which a browser never sends to a server, and the setup page wipes it from the
  // address as soon as it has read it. The code itself is drawn by qr.js, this project's own encoder.
  function qrNode(text, label) {
    var qr = typeof qrMatrix === 'function' ? qrMatrix(text) : null;
    if (!qr) return null;
    var n = qr.size, quiet = 4, d = '', ns = 'http://www.w3.org/2000/svg';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (qr.dark[r][c]) d += 'M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z';
    var svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 ' + (n + 2 * quiet) + ' ' + (n + 2 * quiet)); svg.setAttribute('class', 'qr');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); svg.setAttribute('data-text', text);
    svg.setAttribute('shape-rendering', 'crispEdges');
    path.setAttribute('d', d); svg.appendChild(path);
    return svg;
  }
  // The link a phone on the Wi-Fi can open. A tablet running its own server knows its address on the Wi-Fi (and a name
  // for it, which is kinder to type); anywhere else, the page's own address is the one a phone reaches too.
  function phoneAddress() {
    var own = household.address || '', name = household.named || '';
    var usable = function (a) { return a && !/^https?:\/\/(127\.|localhost|\[::1\])/.test(a); };
    var origin = usable(location.origin) ? location.origin : '';
    return { link: usable(own) ? own : origin || (usable(name) ? name : ''), typed: usable(name) ? name : usable(own) ? own : origin };
  }
  function bare(url) { return url.replace(/^https?:\/\//, ''); }
  // The server a frame waiting to be paired belongs to, named for whoever looks after the frames: its host, without
  // Gingham's own port (4173), which says nothing a person needs, and never a loopback address, which names this tablet
  // to itself and nothing to anyone else (it is then left out).
  function serverName() {
    if (/^(127\.|localhost$|\[::1\]$)/.test(location.hostname)) return '';
    return location.hostname + (location.port && location.port !== '4173' ? ':' + location.port : '');
  }

  /* ---------- Dinner ---------- */
  // What's for dinner is the kitchen's own question. A chore due today called "Dinner: tacos al pastor", on any list, is
  // not a row among Today's rows: it is one line above the countdown, "Dinner tacos al pastor", at the countdown's size,
  // found before Today is ranked so it never takes the next row's place. A tap checks it off like any chore, with the same
  // undo. The first one due today is the line; any others stay rows. It is a convention in English, like a kid's emoji:
  // nothing to set up, and nothing changes for a household that never types it.
  var DINNER = /^dinner:\s*(\S[\s\S]*)$/i;
  function dinnerFor(day) {
    var found = null;
    (tasks ? tasks.tasks : []).forEach(function (task) {
      var m = !found && task.due && sameDay(parse(task.due), day) && DINNER.exec(cleanTitle(task.title));
      if (m) found = { task: task, what: m[1] };
    });
    return found;
  }
  function renderDinner(dinner) {
    var line = $('dinner');
    line.hidden = !dinner; line.textContent = '';
    if (!dinner) { line.onclick = null; return; }
    var done = !!pending[dinner.task.id];
    line.className = 'dinner' + (done ? ' done' : '');
    line.appendChild(node('b', '', 'Dinner')); line.appendChild(node('span', '', dinner.what));
    line.setAttribute('aria-checked', String(done)); line.setAttribute('aria-label', 'Dinner: ' + dinner.what);
    line.onclick = function () { toggleTask(dinner.task); };
  }

  /* ---------- Render ---------- */
  // The left panel is the same in every view: the day, the clock, the weather, today, and tomorrow. Today always gets
  // the room it needs; tomorrow gets what is left, and both end in "and N more" rather than a clipped line.
  function renderToday() {
    var t = now(), today = startOfDay(t), h = t.getHours(), tomorrowDay = addDays(today, 1);
    $('today-weekday').textContent = DAYS[t.getDay()];
    $('today-date').textContent = MONTHS[t.getMonth()] + ' ' + t.getDate();
    $('clock').textContent = (h % 12 || 12) + ':' + pad(t.getMinutes());
    if (hours24()) $('clock').textContent = pad(h) + ':' + pad(t.getMinutes());
    $('ampm').textContent = hours24() ? '' : h < 12 ? 'AM' : 'PM'; $('ampm').hidden = hours24();
    var sun = sunTimes(t), tomorrowSky = forecastFor(tomorrowDay), line = '';
    if (weather && !query.now) line = t.getTime() < sun.rise ? 'Sunrise ' + clockTime(new Date(sun.rise)) : t.getTime() < sun.set ? 'Sunset ' + clockTime(new Date(sun.set)) : tomorrowSky ? 'Sunrise tomorrow ' + clockTime(houseTime(tomorrowSky.sunrise)) : '';
    $('sun-line').textContent = line;

    // The nearest thing the household is counting down to: one line, set before the lists are fitted so they
    // give it the room. "Sleeps" is nights still to sleep, which is the same number as days.
    var counting = '';
    for (var ci = 0; ci < countdowns.length && !counting; ci++) {
      var left = Math.round((parse(countdowns[ci].date) - today) / 86400000);
      if (left === 0) counting = 'Today: ' + tidy(countdowns[ci].name);
      else if (left > 0) counting = left + ' ' + (countdowns[ci].word === 'days' ? (left === 1 ? 'day' : 'days') : (left === 1 ? 'sleep' : 'sleeps')) + ' until ' + tidy(countdowns[ci].name);
    }
    $('countdown').textContent = counting; $('countdown').hidden = !counting;
    renderDayLine(today, t);

    // Tomorrow appears only when all of today fits; on a packed day today gets the whole panel.
    var dinner = dinnerFor(today), todayItems = itemsFor(today, true, dinner && dinner.task), list = $('today-list'), allToday = true;
    $('tomorrow').hidden = true;
    renderDinner(dinner);
    if (!todayItems.length) {
      list.textContent = '';
      // Before anyone has set it up there is no calendar to be empty, so it says so rather than "Nothing planned".
      // With the lists down too, the dock only loses their tabs, which says nothing; Today is where it is read, so it says so.
      list.appendChild(node('p', 'today-empty', firstRun || unpaired ? 'Not set up yet' : cal ? (itemsFor(today, false).length ? 'Nothing else today' : 'Nothing planned') : calProblem ? (tasksProblem && !tasks ? 'Can’t reach the calendar or the lists' : 'Can’t reach the calendar') : ''));
    } else allToday = fitItems(list, untimedColumn(todayItems.map(function (item) { return itemNode(item, true, !item.now && !item.next); })), function () { openDay(today); }) === todayItems.length;
    wholePlaces(list);
    // An empty tomorrow is not shown: "Nothing planned" twice says nothing. When today and tomorrow are both empty, the
    // space answers the next question instead: what is the next thing actually planned?
    var coming = cal && allToday ? itemsFor(tomorrowDay, false) : [], label = 'Tomorrow', onMore = function () { openDay(tomorrowDay); };
    if (!coming.length && cal && !todayItems.length) { var next = upNext(addDays(today, 2)); if (next) { coming = [next]; label = 'Up next'; } }
    if (!coming.length) return;
    $('tomorrow-label').textContent = label; $('tomorrow').hidden = false;
    // The evening hands over to tomorrow: from sunset, once nothing timed is left today, the question at the stove is
    // tomorrow, and whether it needs a coat. Tomorrow's eyebrow carries its forecast, and its first timed thing leads its
    // rows with the next row's time, so "7:45 AM" reads from across the room. The rows keep their size: a bigger row costs
    // a row, and the first try at this cut the very row it meant to show. While today still has a next thing, nothing changes.
    var evening = label === 'Tomorrow' && t.getTime() >= sun.set && !todayItems.some(function (item) { return item.now || item.next; });
    var lead = evening ? coming.filter(function (item) { return !item.allDay; })[0] : null;
    if (lead) coming = [lead].concat(coming.filter(function (item) { return item !== lead; }));
    var wx = $('tomorrow-wx');
    wx.hidden = !(evening && tomorrowSky);
    if (!wx.hidden) {
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), rain = tomorrowSky.rain >= 30 ? ' · ' + tomorrowSky.rain + '% rain' : '';
      svg.setAttribute('class', 'wx-icon'); svg.setAttribute('viewBox', '0 0 64 64'); svg.setAttribute('aria-hidden', 'true'); drawIcon(svg, tomorrowSky.code);
      wx.textContent = ''; wx.appendChild(svg); wx.appendChild(node('b', '', deg(tomorrowSky.high) + '°')); wx.appendChild(node('span', '', deg(tomorrowSky.low) + '°' + rain));
      wx.setAttribute('aria-label', describe(tomorrowSky.code) + ', high ' + deg(tomorrowSky.high) + ', low ' + deg(tomorrowSky.low) + (rain ? ', ' + tomorrowSky.rain + ' percent chance of rain' : ''));
    }
    var nodes = coming.map(function (item) {
      var el = itemNode(item, false);
      if (item === lead) el.className += ' next';
      if (label === 'Up next') { var meta = el.querySelector('.item-meta') || el.lastChild.insertBefore(node('span', 'item-meta'), el.lastChild.firstChild); meta.textContent = shortDay(item.at) + (item.allDay ? '' : ' · ' + clockTime(item.at)); }
      return el;
    });
    if (!fitItems($('tomorrow-list'), nodes, onMore)) $('tomorrow').hidden = true;
  }
  // The day line: the rule over TODAY is today itself, 6 AM to midnight. Each timed event is a bar in its calendar's colour
  // sitting on the rule, as long as it lasts; a chore with a time is a ring, in ink like every ring on the sky; now is a dot
  // with a halo, and the rule is heavier behind it. Ticks at noon and 6 PM, and no words: from across the room it is the
  // shape of the day (how much is left, where the gaps are, that the evening is full), as the crossed-off rail is the
  // shape of the week, and the rows under it say what. It lives in the hairline that was already there, so it costs no
  // row, and it is drawn with the clock once a minute: nothing on it moves in between. The rule stops short of a ring or
  // the dot rather than run through it, so nothing needs a fill to hide it (a fill would show as a disc on a passing cloud).
  // A day with nothing timed keeps the plain hairline: it has no shape worth drawing.
  var DAY_FROM = 6, DAY_TO = 24;
  function renderDayLine(today, t) {
    var box = $('dayline'), from = addHours(today, DAY_FROM), span = addHours(today, DAY_TO) - from, marks = [], gaps = [];
    var x = function (ms) { return Math.max(0, Math.min(100, (ms - from) / span * 100)); };
    (cal ? itemsFor(today, false) : []).forEach(function (item) {
      if (item.allDay) return;
      if (item.kind === 'event') {
        // Something over before 6 AM (a pickup that ran past midnight) has no place on the line.
        if (item.end.getTime() <= from) return;
        var bar = node('i', 'dl-event' + (item.event.busy ? ' busy' : '')), a = x(item.at.getTime());
        bar.style.left = a + '%'; bar.style.width = (x(item.end.getTime()) - a) + '%'; bar.style.setProperty('--rail', calendarOf(item.event.calendar).color);
        marks.push(bar);
      } else {
        var ring = node('i', 'dl-chore' + (pending[item.task.id] ? ' done' : '')), at = x(item.at.getTime());
        ring.style.left = at + '%'; marks.push(ring); gaps.push({ at: at, r: 0.75 });
      }
    });
    box.hidden = !marks.length;
    if (box.hidden) { box.textContent = ''; return; }
    var nowAt = x(t.getTime()), dot = node('i', 'dl-now');
    dot.style.left = nowAt + '%'; gaps.push({ at: nowAt, r: 0.8 });
    // The rule is drawn in pieces between the gaps, behind now heavier than ahead of it. A gap's radius is in rem and its
    // place in per cent, so the radius is turned into per cent of the line's width (one rem is 1/120 of the frame's width,
    // or 1/67.5 of its height on a wider screen, as style.css sets it).
    var rem = Math.min(window.innerWidth / 120, window.innerHeight / 67.5), width = box.clientWidth || rem * 33;
    gaps.sort(function (a, b) { return a.at - b.at; });
    var pieces = [], edge = 0;
    gaps.forEach(function (g) {
      var r = g.r * rem / width * 100;
      if (g.at - r > edge) pieces.push([edge, g.at - r]);
      edge = Math.max(edge, g.at + r);
    });
    if (edge < 100) pieces.push([edge, 100]);
    box.textContent = '';
    [12, 18].forEach(function (h) { var tick = node('i', 'dl-tick'); tick.style.left = x(addHours(today, h)) + '%'; box.appendChild(tick); });
    pieces.forEach(function (p) { var rule = node('i', p[1] <= nowAt ? 'dl-rule past' : 'dl-rule'); rule.style.left = p[0] + '%'; rule.style.width = (p[1] - p[0]) + '%'; box.appendChild(rule); });
    marks.forEach(function (m) { box.appendChild(m); });
    box.appendChild(dot);
  }
  function renderStrip() {
    $('view-calendar').className = 'view' + (cal && !firstRun ? '' : ' no-calendar');
    // The agenda is the same days as a list; every state before there is a calendar to show is said in the strip's card.
    var agenda = cal && !firstRun && prefs.calendarView === 'agenda';
    $('agenda').hidden = !agenda; $('strip').hidden = !!agenda;
    // Setting up and pairing are a message, not a list, so the card hugs it rather than fill the pane (style.css .hug).
    $('strip').className = 'strip' + (firstRun || (!cal && unpaired) ? ' hug' : '');
    if (agenda) { $('later').hidden = true; renderAgenda(); return; }
    if (firstRun) {
      // A tablet that is its own server, not yet looked after by anyone: say how to become that person. The QR code is the
      // way in; the typed address is the fallback, set quieter. The code links to the numbers, which every phone reaches;
      // the name is kinder to type, and older Android phones need the numbers, so both are offered to be typed.
      var at = phoneAddress(), code = firstCode ? firstCode.code : '', qr = code && at.link ? qrNode(at.link + '/setup#code=' + code.replace(/-/g, ''), 'QR code that opens the setup page with this code') : null;
      var intro = node('div', 'loading pairing welcome' + (qr ? ' with-qr' : '')), words = node('div', 'welcome-words');
      if (qr) { var plate = node('div', 'qr-plate'); plate.appendChild(qr); intro.appendChild(plate); }
      words.appendChild(node('p', 'loading-title', 'Set up from a phone'));
      words.appendChild(node('p', 'welcome-lead', qr ? 'On the same Wi-Fi, point your phone’s camera at this code and open the link it shows.' : 'On the same Wi-Fi, open this address on your phone and enter the code.'));
      if (qr) words.appendChild(node('p', 'welcome-or', 'No camera? Type this address and enter the code:'));
      var plain = bare(at.link || firstRun.address || location.origin) + '/setup', typed = at.typed ? bare(at.typed) + '/setup' : plain;
      words.appendChild(node('p', 'pair-address', typed));
      if (typed !== plain) words.appendChild(node('p', 'pair-or', 'or ' + plain));
      words.appendChild(node('p', 'pair-code', code || '··· ···'));
      // Said only here: the first-run screen is shown only by a tablet that is its own server (the server sends needsSetup
      // to its own tablet alone), the one case where nothing the household connects leaves it.
      words.appendChild(node('p', 'pair-host', 'Everything stays on this tablet.'));
      intro.appendChild(words);
      $('strip').textContent = ''; $('strip').appendChild(intro); $('later').hidden = true;
      $('month').textContent = 'Welcome'; return;
    }
    if (!cal) {
      // The failure could be the server, the network or the calendar's provider, and the frame cannot tell which, so it names none of them.
      // A note alone in the corner of a full-height card is what a failed render looks like, so it sits in the middle of the
      // card, as the first-run screen does; a frame waiting to be paired lays itself out below.
      var note = node('div', 'loading outage'); note.appendChild(node('p', 'loading-title', unpaired ? 'This frame isn’t set up yet' : calProblem ? 'Can’t reach the calendar' : 'Loading the calendar…'));
      if (unpaired) {
        // A frame waiting to be let into a household: a phone that already manages one scans the code and lands on the
        // setup page with the code filled in, one tap from adding this frame.
        var pairAt = phoneAddress().link, pairQr = pairing && pairAt ? qrNode(pairAt + '/setup#pair=' + pairing.code.replace(/-/g, ''), 'QR code that opens the setup page to add this frame') : null;
        note.className = 'loading pairing' + (pairQr ? ' welcome with-qr' : '');
        var pairWords = node('div', 'welcome-words'), heading = note.firstChild;
        if (pairQr) { note.removeChild(heading); pairWords.appendChild(heading); var pairPlate = node('div', 'qr-plate'); pairPlate.appendChild(pairQr); note.appendChild(pairPlate); }
        if (pairQr) pairWords.appendChild(node('p', 'welcome-lead', 'On a phone that manages your household, point the camera at this code to add this frame.'));
        pairWords.appendChild(node('p', pairQr ? 'welcome-or' : '', (pairQr ? 'Or enter' : 'Enter') + ' this code on your household’s setup page, or give it to whoever looks after your frames.'));
        pairWords.appendChild(node('p', 'pair-code', pairing ? pairing.code : '··· ···'));
        if (serverName()) pairWords.appendChild(node('p', 'pair-host', serverName()));
        if (pairQr) note.appendChild(pairWords); else while (pairWords.firstChild) note.appendChild(pairWords.firstChild);
      }
      else if (calProblem) {
        note.insertBefore(glyphNode(['M5 5h14a2 2 0 0 1 2 2v4M3 10V7a2 2 0 0 1 2-2M3 10h18M3 10v9a2 2 0 0 0 2 2h7M8 3v4m8-4v4', 'M16 15l5 5m0-5-5 5']), note.firstChild);
        note.appendChild(node('p', '', 'Trying again every minute'));
      }
      $('strip').textContent = ''; $('strip').appendChild(note); $('later').hidden = true;
      // A frame waiting to be paired is being set up, as the first run is, so it says the same; a month over a frame that has
      // no calendar yet named nothing it could show.
      $('month').textContent = unpaired ? 'Welcome' : MONTHS[addDays(startOfDay(now()), 1).getMonth()]; return;
    }
    var today = startOfDay(now()), first = addDays(today, 1 + page * STRIP_DAYS), last = addDays(first, STRIP_DAYS - 1);
    var strip = $('strip'), busiest = 0, columns = []; strip.textContent = '';
    $('month').textContent = monthSpan(first, last);
    for (var i = 0; i < STRIP_DAYS; i++) {
      var d = addDays(first, i), col = node('section', 'day' + (d.getDay() % 6 === 0 ? ' weekend' : ''));
      if (page === 0 && i === 0) col.className += ' tomorrow-day';
      col.setAttribute('aria-label', DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate());
      // The weekday as an eyebrow over the date, as in Apple's calendar widget.
      var name = node('p', 'day-name');
      name.appendChild(node('span', 'eyebrow', page === 0 && i === 0 ? 'Tomorrow' : DAYS[d.getDay()].slice(0, 3)));
      name.appendChild(node('b', '', String(d.getDate()))); col.appendChild(name);
      col.appendChild(forecastNode(d, 'forecast'));
      var items = node('div', 'day-items'), dayItems = itemsFor(d, false); busiest = Math.max(busiest, dayItems.length);
      col.appendChild(items); strip.appendChild(col);
      columns.push({ box: items, items: dayItems, day: d });
    }
    $('previous').disabled = page === 0;
    $('next').disabled = (page + 2) * STRIP_DAYS + 1 > WINDOW_DAYS;
    $('back-today').hidden = page === 0;
    fitLegend();
    if (!busiest) strip.className += ' clear-week';
    renderLater(addDays(last, 1), busiest);
    // Fit the columns only now: the Later rows below take height from the week, so measuring earlier would overflow.
    columns.forEach(function (c) { fitItems(c.box, c.items.map(function (item) { return itemNode(item, false); }), function () { openDay(c.day); }); });
  }
  // Past the strip, only what is actually planned, one line per distinct thing (a weekly event
  // shows its next occurrence, not four of them).
  function renderLater(from, busiest) {
    var rows = [], seen = Object.create(null), windowEnd = parse(cal.to), room = busiest <= 3 ? 6 : busiest <= 5 ? 4 : 3;
    cal.events.forEach(function (e) { var at = parse(e.start); if (at >= from && at < windowEnd) rows.push({ at: at, title: e.title, allDay: e.allDay, event: e }); });
    (tasks ? tasks.tasks : []).forEach(function (t) { if (t.due && parse(t.due) >= from && parse(t.due) < windowEnd) rows.push({ at: parse(t.due), title: taskTitle(t), allDay: !hasTime(t.due), task: t }); });
    rows.sort(function (a, b) { return a.at - b.at; });
    rows = rows.filter(function (r) { if (seen[r.title]) return false; seen[r.title] = true; return true; });
    var box = $('later-rows'); box.textContent = ''; $('later').hidden = false;
    rows.slice(0, room).forEach(function (r) {
      var row = node('button', 'later-row'), dot = node('i', r.task ? 'ring' : '');
      var owner = r.task ? listOf(r.task.project) : null, what = node('span', 'what');
      if (r.event) dot.style.backgroundColor = calendarOf(r.event.calendar).color;
      else if (owner.person && owner.color) dot.style.borderColor = owner.color;
      row.appendChild(dot);
      row.appendChild(node('span', 'when', shortDay(r.at))); row.appendChild(node('span', 'time', r.allDay ? '' : clockTime(r.at)));
      // Whose it is follows the title as a monogram, as it does in Today and the week; the title is cut before the mark is.
      var named = what.appendChild(node('span', 'what-title', r.title));
      if (r.event && isBirthday(r.event)) { var candle = named.insertBefore(candleNode(), named.firstChild); candle.style.color = calendarOf(r.event.calendar).color; }
      if (r.task) whoseMarks(r.task, false).forEach(function (mark) { what.appendChild(mark); });
      row.appendChild(what);
      row.onclick = r.event ? function () { openEvent(r.event, row); } : function () { setMode('list:' + r.task.project); };
      box.appendChild(row);
    });
    var through = addDays(windowEnd, -1), until = MONTHS[through.getMonth()].slice(0, 3) + ' ' + through.getDate();
    if (!rows.length) box.appendChild(node('p', 'later-note', (busiest ? 'Nothing else planned through ' : 'Nothing planned through ') + until));
    else if (rows.length > room) box.appendChild(node('p', 'later-note', (rows.length - room) + ' more through ' + until));
  }
  /* ---------- Agenda ---------- */
  // The days ahead as one list, the household's other way to see them (Settings -> Appearance -> Calendar). It starts
  // tomorrow, because Today is the left panel, and runs as far as the frame has the calendar (four weeks, as far as
  // Later reached), so Later folds into it: one list, not two. A day with things on it is a date, then its rows, then its
  // weather at the right; each row is Today's one-line row (a time column, the title, whose it is after the title), so a
  // long title gets a whole line rather than a tower. Days with nothing planned fold into one quiet line, "Nothing planned
  // Sat-Sun", so a quiet month is a few lines instead of a wall of empty days. A new month gets a heading where it
  // starts. Paging is by screenful and always breaks between days, never inside one, except for a day too long for
  // a screen by itself, which ends in "N more" like a day anywhere else.
  var agendaStarts = [0];    // where each page of the agenda begins, as found by laying it out
  function agendaBlocks() {
    var today = startOfDay(now()), end = parse(cal.to), blocks = [], run = null;
    for (var d = addDays(today, 1); d < end; d = addDays(d, 1)) {
      var items = itemsFor(d, false);
      if (items.length) { run = null; blocks.push({ day: d, items: items }); }
      else if (run) run.to = d;
      else { run = { from: d, to: d }; blocks.push(run); }
    }
    if (run) run.last = true;
    return blocks;
  }
  // "Nothing planned tomorrow", "Nothing planned Saturday", "Nothing planned Sat–Sun"; past the coming week, by date:
  // "Nothing planned Oct 5–8". A run that reaches the end of what the frame has says how far that is.
  function nothingPlanned(run, alone) {
    var from = run.from, to = run.to, tomorrow = addDays(startOfDay(now()), 1);
    if (run.last) return (alone ? 'Nothing planned' : 'Nothing else planned') + ' through ' + monthDay(to);
    if (sameDay(from, to)) return 'Nothing planned ' + (sameDay(from, tomorrow) ? 'tomorrow' : nearDay(from) ? DAYS[from.getDay()] : shortDay(from));
    if (nearDay(to)) return 'Nothing planned ' + DAYS[from.getDay()].slice(0, 3) + '–' + DAYS[to.getDay()].slice(0, 3);
    return 'Nothing planned ' + monthDay(from) + (from.getMonth() === to.getMonth() ? '–' + to.getDate() : ' – ' + monthDay(to));
  }
  function agendaNode(block, alone) {
    if (!block.day) return node('p', 'agenda-empty', nothingPlanned(block, alone));
    var d = block.day, el = node('section', 'agenda-day' + (d.getDay() % 6 === 0 ? ' weekend' : ''));
    var tomorrow = sameDay(d, addDays(startOfDay(now()), 1)), date = node('p', 'agenda-date');
    el.setAttribute('aria-label', DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate());
    if (tomorrow) el.className += ' tomorrow-day';
    date.appendChild(node('b', '', String(d.getDate()))); date.appendChild(node('span', '', tomorrow ? 'Tomorrow' : DAYS[d.getDay()].slice(0, 3)));
    var rows = node('div', 'agenda-items');
    block.items.forEach(function (item) { rows.appendChild(itemNode(item, false, true, true)); });
    el.appendChild(date); el.appendChild(rows); el.appendChild(forecastNode(d, 'agenda-wx'));
    return el;
  }
  function renderAgenda() {
    var box = $('agenda'), blocks = agendaBlocks();
    if (page > 0 && agendaStarts[page] >= blocks.length) { page = 0; agendaStarts = [0]; }
    if (page > 0 && agendaStarts[page] === undefined) page = 0;
    // The card is as tall as its list, up to the room there is, so a quiet month is a short card on a calm page rather than
    // one line at the top of an empty slab. The room is measured from the view, not from the card.
    var view = $('view-calendar').getBoundingClientRect(), room = Math.max(0, Math.floor(view.bottom - box.getBoundingClientRect().top));
    var start = agendaStarts[page] || 0, nextStart = null, lastMonth = null, firstDay = null, lastDay = null;
    box.textContent = '';
    for (var i = start; i < blocks.length; i++) {
      var block = blocks[i], el = agendaNode(block, blocks.length === 1), heading = null, begins = block.day || block.from;
      // A month's heading where it starts, below the first; the view's title already names the first.
      if (lastMonth !== null && block.day && begins.getMonth() !== lastMonth) { heading = node('h2', 'eyebrow agenda-month', MONTHS[begins.getMonth()]); box.appendChild(heading); }
      box.appendChild(el);
      if (room && box.scrollHeight > room + 2) {
        // It does not fit. A day that has the page to itself, or that would leave a good part of the page empty, shows
        // what fits and ends in "N more"; otherwise it waits for the next page. The next page starts with that day whole.
        var rows = block.day && el.querySelector('.agenda-items'), left = rows ? box.getBoundingClientRect().top + room - rows.getBoundingClientRect().top - 12 : 0;
        if (rows && (i === start || left > room * 0.3)) {
          rows.style.maxHeight = Math.max(0, left) + 'px';
          var nodes = [], d = block.day;
          while (rows.firstChild) nodes.push(rows.removeChild(rows.firstChild));
          if (fitItems(rows, nodes, function () { openDay(d); }) || i === start) { nextStart = i === start ? i + 1 : i; lastDay = block.day; if (!firstDay) firstDay = begins; break; }
        }
        box.removeChild(el); if (heading) box.removeChild(heading);
        nextStart = i; break;
      }
      if (!firstDay) firstDay = begins;
      lastDay = block.day || block.to;
      // A heading marks where a month's days begin, so it follows the days, not the runs of nothing between them.
      if (block.day || lastMonth === null) lastMonth = begins.getMonth();
    }
    agendaStarts.length = page + 1;
    if (nextStart !== null && nextStart < blocks.length) agendaStarts[page + 1] = nextStart;
    firstDay = firstDay || addDays(startOfDay(now()), 1); lastDay = lastDay || firstDay;
    $('month').textContent = monthSpan(firstDay, lastDay);
    $('previous').disabled = page === 0;
    $('next').disabled = agendaStarts[page + 1] === undefined;
    $('back-today').hidden = page === 0;
    fitLegend();
  }
  function pageNext() {
    if (prefs.calendarView === 'agenda' && cal) { if (agendaStarts[page + 1] !== undefined) { page++; renderStrip(); } return; }
    if (!$('next').disabled) { page++; renderStrip(); }
  }

  /* ---------- The week, crossed off ---------- */
  // How far through this calendar week the household is, the way a child keeps a paper calendar: the seven days of the
  // week as marks, each day that is over crossed off with one stroke, today ringed, the days ahead plain. A day is crossed
  // off when it ends at midnight house time; it is a state, drawn on every render, never an animation. A countdown the
  // household keeps ("3 sleeps until June's birthday") that lands this week puts a star on its day, so the days still to
  // cross off can be counted to it. The week starts as the household's country starts it (weekStart). The rail sits in
  // the calendar's header in both views and never grows, so it costs the days below it nothing.
  function renderRail() {
    var rail = $('week-rail');
    rail.hidden = !!(firstRun || unpaired);
    if (rail.hidden) return;
    var today = startOfDay(now()), first = addDays(today, -((today.getDay() - weekStart() + 7) % 7)), starred = {};
    countdowns.forEach(function (c) { var d = parse(c.date), key = iso(d); if (d >= today && d < addDays(first, 7) && !starred[key]) starred[key] = tidy(c.name); });
    rail.textContent = '';
    var said = [];
    for (var i = 0; i < 7; i++) {
      var d = addDays(first, i), key = iso(d), state = d < today ? 'over' : sameDay(d, today) ? 'now' : 'ahead';
      var mark = node('span', 'mark mark-' + state + (starred[key] ? ' starred' : ''));
      mark.appendChild(node('b', '', String(d.getDate())));
      if (starred[key]) mark.appendChild(starNode());
      rail.appendChild(mark);
      said.push(DAYS[d.getDay()] + ' ' + d.getDate() + (state === 'over' ? ', crossed off' : state === 'now' ? ', today' : '') + (starred[key] ? ', ' + starred[key] : ''));
    }
    rail.setAttribute('aria-label', 'This week: ' + said.join('; '));
  }
  function starNode() {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('class', 'star'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', 'M12 2.2l2.95 6.2 6.8.85-5 4.7 1.3 6.75L12 17.4l-6.05 3.3 1.3-6.75-5-4.7 6.8-.85z');
    svg.appendChild(p); return svg;
  }
  function renderLegend() {
    var legend = $('legend'); legend.textContent = '';
    (cal ? cal.calendars : []).forEach(function (c) { var s = node('span', '', c.name), dot = node('i'); dot.style.backgroundColor = c.color; s.insertBefore(dot, s.firstChild); legend.appendChild(s); });
  }
  // The legend wraps to a second line before it pushes anything. A third line would spill out of the header, so when two
  // are not enough (five or more calendars beside the Today button) it is set smaller and closer, in three lines at most.
  // When even three are not enough (seven or eight long names beside Today, or more calendars than that) it keeps the
  // names that fit, whole and at that size, and ends in "N more", which opens every calendar in a sheet: the wall's rule
  // for anything that runs out of room. A name is never cut, and a colour never stands without its name.
  function fitLegend() {
    // Two lines stand about a tenth taller than the header, and three set tight about a twelfth; a third line at the
    // normal size makes it half as tall again, and a fourth tight one nearly so, so 1.4 and 1.25 tell them apart.
    var legend = $('legend'), spans = legend.querySelectorAll('span'), old = legend.querySelector('.legend-more'), i;
    if (old) legend.removeChild(old);
    for (i = 0; i < spans.length; i++) spans[i].hidden = false;
    legend.className = 'legend';
    var head = legend.parentNode.getBoundingClientRect().height, tall = function () { return legend.getBoundingClientRect().height; };
    if (!head || tall() <= head * 1.4) return;
    legend.className = 'legend tight';
    if (tall() <= head * 1.25) return;
    var more = node('button', 'legend-more'), shown = spans.length;
    more.onclick = openLegend; legend.appendChild(more);
    do { shown--; spans[shown].hidden = true; more.textContent = (spans.length - shown) + ' more'; } while (shown > 1 && tall() > head * 1.25);
    more.setAttribute('aria-label', (spans.length - shown) + ' more calendars');
  }
  // Every calendar, with its colour, reached from the legend's "N more".
  function openLegend() {
    var list = $('legend-list'); list.textContent = '';
    (cal ? cal.calendars : []).forEach(function (c) { var row = node('p', 'calendar-row', c.name), dot = node('i'); dot.style.backgroundColor = c.color; row.insertBefore(dot, row.firstChild); list.appendChild(row); });
    $('legend-dialog').hidden = false; list.scrollTop = 0; $('close-legend').focus();
  }
  function closeLegend() {
    if ($('legend-dialog').hidden) return;
    $('legend-dialog').hidden = true; ($('legend').querySelector('.legend-more') || $('tab-calendar')).focus();
  }
  function renderTabs() {
    var tabs = $('tabs'), active = document.activeElement, focusTab = tabs.contains(active) && active.getAttribute('data-view'), scroll = tabs.scrollLeft;
    while (tabs.children.length > 1) tabs.removeChild(tabs.lastChild);
    $('tab-calendar').setAttribute('aria-pressed', String(mode === 'calendar'));
    var named = [];
    (tasks ? tasks.projects : []).forEach(function (project) {
      var count = tasks.tasks.filter(function (t) { return t.project === project && !pending[t.id]; }).length;
      var style = listOf(project), b = node('button', 'list-tab'); b.appendChild(listMark(project)); b.appendChild(node('span', 'label', project));
      // A count is work to be done, so an empty list shows none; a screen reader still hears "Garage, 0 items".
      if (count) b.appendChild(node('b', '', String(count)));
      b.setAttribute('data-view', 'list:' + project);
      b.setAttribute('aria-label', project + ', ' + count + (count === 1 ? ' item' : ' items'));
      b.setAttribute('aria-pressed', String(mode === 'list:' + project));
      b.onclick = function () { setMode(mode === 'list:' + project ? 'calendar' : 'list:' + project); };
      tabs.appendChild(b);
      // How readily it gives up its name when the dock is short of room: a person's list first, since a coloured monogram
      // is already a name, then a list with a glyph of its own, then one with the plain glyph, whose mark says nothing
      // alone. The open list keeps its name.
      if (mode !== 'list:' + project) named.push({ tab: b, rank: style.person ? 0 : GLYPHS[style.icon] && style.icon !== 'list' ? 1 : 2 });
    });
    // Screen time is a view like a list, with its glyph and no count: a count is work to be done, and minutes left are not.
    if (screenPerson()) {
      var st = node('button', 'list-tab'); st.appendChild(glyphNode(TIMER_GLYPH)); st.appendChild(node('span', 'label', 'Screen time'));
      // A short dock hides the label, so the tab keeps its name the way a list's does.
      st.setAttribute('data-view', 'screen');
      st.setAttribute('aria-label', 'Screen time');
      st.setAttribute('aria-pressed', String(mode === 'screen'));
      st.onclick = function () { setMode(mode === 'screen' ? 'calendar' : 'screen'); };
      tabs.appendChild(st);
      if (mode !== 'screen') named.push({ tab: st, rank: 1 });
    }
    // Photos is a view like the lists, so it lives in the same row with its count.
    if (photos.length) {
      var p = node('button', '', 'Photos');
      p.setAttribute('data-view', 'photos');
      p.setAttribute('aria-pressed', String(mode === 'photos'));
      p.onclick = function () { setMode(mode === 'photos' ? 'calendar' : 'photos'); };
      tabs.appendChild(p);
    }
    // More lists than the dock can hold: names go one at a time until the row fits, never a kind of list at once (a fifth
    // list used to take three household names with it, and left the one empty list the only name on the dock). A
    // person's list goes first, then a list with its own glyph, each kind from the right; then the pills tighten; then a
    // list with the plain glyph gives up its name, last. Settings sits outside the row and never moves, since it is the
    // way to fix the frame at the wall.
    var room = tabs.parentNode.clientWidth - $('settings-button').offsetWidth - 24;
    var shorten = function (rank) { for (var i = named.length - 1; i >= 0 && tabs.scrollWidth > room; i--) if (named[i].rank === rank) named[i].tab.className += ' short'; };
    // One tab is not a choice to make, so it is drawn as a plain label (style.css .lone).
    tabs.className = tabs.children.length > 1 ? 'tabs' : 'tabs lone';
    shorten(0); shorten(1);
    if (tabs.scrollWidth > room) tabs.className = 'tabs tight';
    shorten(2);
    tabs.scrollLeft = scroll || 0;
    if (focusTab) {
      var target = $('tab-calendar');
      for (var j = 0; j < tabs.children.length; j++) if (tabs.children[j].getAttribute('data-view') === focusTab) target = tabs.children[j];
      target.focus({preventScroll:true});
      if (target.scrollIntoView && tabs.scrollWidth > tabs.clientWidth) {
        target.scrollIntoView({block:'nearest', inline:'nearest'});
      }
    }
    clipTabs();
  }
  function clipTabs() { var tabs = $('tabs'); tabs.className = tabs.className.replace(/ ?clipped/g, '') + (tabs.scrollWidth - tabs.clientWidth - tabs.scrollLeft > 4 ? ' clipped' : ''); }
  function renderList() {
    if (mode.indexOf('list:') !== 0) return;
    $('list-add').hidden = !tasks || tasks.projects.indexOf(mode.slice(5)) < 0;
    if ($('list-add').hidden) {
      $('list-title').textContent = mode.slice(5); $('list-status').textContent = '';
      var box = $('list-body'); box.textContent = ''; box.className = 'list-body empty';
      box.appendChild(node('p', 'list-empty', tasks ? 'List not found' : tasksProblem ? 'Can’t reach the lists' : 'Loading the list…'));
      return;
    }
    var project = mode.slice(5), body = $('list-body'), groups = Object.create(null), order = [], style = listOf(project);
    var scroll = body.getAttribute('data-project') === project ? body.scrollTop : 0;
    body.setAttribute('data-project', project);
    var items = tasks.tasks.filter(function (t) { return t.project === project; });
    var heading = $('list-title'); heading.textContent = ''; heading.appendChild(listMark(project)); heading.appendChild(node('span', 'list-name', project));
    // The subhead says what the list is for, from its Todoist description; a stale list says so instead. With no
    // description it says nothing: the empty circle on each row already says the row can be checked off.
    var problem = (tasks.problems || []).indexOf(project) >= 0;
    $('list-status').textContent = tasksProblem || tasks.stale ? 'Can’t refresh this list. It is from ' + since(tasks.updatedAt) + '.' :
      problem ? 'Can’t refresh this list. It may be out of date.' : style.description || '';
    body.textContent = ''; body.className = 'list-body' + (style.kid ? ' kid' : '');
    // The card scrolls; the columns inside it grow with the list, so nothing can end up in a column off to the side.
    var columns = node('div', 'list-columns');
    body.appendChild(columns);
    // Todoist's own order, grouped by its sections: a grocery list reads aisle by aisle.
    items.forEach(function (t) { var key = t.section || ''; if (!groups[key]) { groups[key] = []; order.push(key); } groups[key].push(t); });
    order.forEach(function (key) {
      var group = node('div', key ? 'group named' : 'group');
      if (key) {
        var label = node('h3', '', key), count = groups[key].filter(function (t) { return !pending[t.id]; }).length;
        if (count && order.length > 1) {
          var remaining = node('span', 'remaining', String(count));
          remaining.setAttribute('aria-label', count + ' left'); label.appendChild(remaining);
        }
        group.appendChild(label);
      }
      groups[key].forEach(function (t) {
        var meta = [], due = t.due ? parse(t.due) : null;
        var late = due && (due < startOfDay(now()) || (hasTime(t.due) && due < now()));
        if (due) meta.push((late ? 'Overdue since ' : '') + shortDay(due) + (hasTime(t.due) ? ' · ' + clockTime(due) : '') + (t.recurring ? ' · repeats' : ''));
        if (t.labels) meta.push(t.labels);
        var el = itemNode({ kind: 'task', task: t, allDay: true, at: due, inList: true }, false);
        if (late) el.className += ' overdue';
        if (t.labels && !due) el.className += ' store';
        if (meta.length) el.lastChild.appendChild(node('span', 'item-meta', meta.join(' · ')));
        group.appendChild(el);
      });
      columns.appendChild(group);
    });
    if (!items.length) {
      body.className += ' empty';
      var empty = node('p', 'list-empty', problem ? 'Can’t load this list' : 'Nothing on this list');
      if (!style.person) empty.insertBefore(listMark(project), empty.firstChild);
      // Said where it is needed and only while it is: how a picture gets onto a row of a young child's list.
      if (style.kid && !problem) empty.appendChild(node('span', 'list-empty-hint', 'Start an item with an emoji, like “🦷 Brush teeth”, and it becomes the picture here.'));
      columns.appendChild(empty);
    }
    // One column reads best, so a list spreads into two, then three, only when it would otherwise scroll.
    if (body.scrollHeight > body.clientHeight + 2) columns.className = 'list-columns two';
    if (body.scrollHeight > body.clientHeight + 2) columns.className = 'list-columns three';
    // Keep the child's larger targets. Tighten only after measuring three columns, never from a task count.
    if (!style.kid && body.scrollHeight > body.clientHeight + 2) body.className += ' dense';
    // An item whose follower starts a new column ends that column, so it drops its divider too.
    var rows = columns.querySelectorAll('.item');
    var ends = [];
    for (var r = 0; r < rows.length - 1; r++) if (rows[r + 1].offsetLeft > rows[r].offsetLeft + 2) ends.push(rows[r]);
    ends.forEach(function (el) { el.className += ' column-end'; });
    body.scrollTop = scroll;
    fadeIfScrolls(body);
  }
  // A scrolling list fades at the bottom until it has been scrolled to the end, so "there is more" is visible.
  function fadeIfScrolls(box) {
    var more = box.scrollHeight - box.clientHeight - box.scrollTop > 4;
    if (more === /\bhas-more\b/.test(box.className)) return;
    box.className = box.className.replace(/ ?has-more/g, '') + (more ? ' has-more' : '');
  }
  function renderNotice() {
    var text = '';
    if (calProblem || (cal && cal.stale)) text = cal ? 'Can’t refresh the calendar. Showing it from ' + since(cal.updatedAt) + ' and retrying every minute.' : 'Can’t reach the calendar. Trying again every minute.';
    // With no calendar at all the card itself says so; the notice is for a calendar that is showing stale data.
    if ($('notice').textContent !== text) $('notice').textContent = text;
    $('notice').hidden = !text || !cal || mode !== 'calendar';
    // The notice lives with the week, and the frame rests on photos most of the day, so the left panel, which is the same
    // in every view, carries one quiet line as well: Today and its chores are exactly what an old answer gets wrong.
    var partial = cal && (cal.problems || []).length, partialLists = tasks && (tasks.problems || []).length;
    var calOld = cal && (cal.stale || calProblem), listsOld = tasks && (tasks.stale || tasksProblem), stale = '';
    if (calOld || listsOld) stale = (calOld && listsOld ? 'Calendar and lists' : calOld ? 'Calendar' : 'Lists') + ' not updated since ' + since(calOld && listsOld ? Math.min(houseMs(cal.updatedAt), houseMs(tasks.updatedAt)) : calOld ? cal.updatedAt : tasks.updatedAt);
    if (!stale && !unpaired && !firstRun) {
      if (cal && tasksProblem && !tasks) stale = 'Can’t reach the lists';
      if (!cal && calProblem && tasks && itemsFor(startOfDay(now()), true).length) stale = 'Can’t reach the calendar';
      if (!stale && (partial || partialLists)) stale = partial && partialLists ? 'Some calendars and lists aren’t updating' :
        partial ? 'Some calendars aren’t updating' : 'Some lists aren’t updating';
    }
    if ($('stale-line').textContent !== stale) $('stale-line').textContent = stale;
    $('stale-line').hidden = !stale;
    var updated = function (at, stuck) { return 'Updated ' + since(at) + (stuck ? ', not updating now' : ''); };
    $('status-calendar').textContent = cal ? updated(cal.updatedAt, cal.stale || calProblem || partial) : calProblem ? 'Can’t reach the calendar' : 'Not loaded yet';
    $('status-tasks').textContent = tasks ? updated(tasks.updatedAt, tasks.stale || tasksProblem || partialLists) : tasksProblem ? 'Can’t reach the lists' : 'Not loaded yet';
    $('status-weather').textContent = weather ? 'Open-Meteo, updated ' + since(weather.fetchedAt) + (weather.stale ? ', not updating now' : '') : weatherProblem ? 'Can’t reach the forecast' : 'Not loaded yet';
    $('status-photos').textContent = photosProblem || photoInfo.error ? 'Can’t refresh photos' : !photoInfo.configured ? 'No album connected' : !photos.length ? 'The album is empty' : photos.length + (photos.length === 1 ? ' photo' : ' photos') + (photoInfo.syncedAt ? ', updated ' + since(photoInfo.syncedAt) : '');
  }
  // A warning takes space on both sides. Reserve it before fitting whole rows, even on the first failed poll.
  function render() {
    var active = document.activeElement, key = active && active.getAttribute('data-row');
    var region = key && ['list-body','today-list','tomorrow-list','strip','agenda'].filter(function (id) { return $(id).contains(active); })[0];
    var index = region && Array.prototype.indexOf.call($(region).querySelectorAll('.item'), active);
    paintSky(); renderNow(); renderNotice(); renderToday(); renderLegend(); renderRail(); renderStrip(); renderTabs(); renderList(); renderScreen();
    if (sheetDay && !$('day-dialog').hidden) fillDay();
    if (region && !document.body.contains(active)) {
      var rows = $(region).querySelectorAll('.item'), target = rows[Math.min(index, rows.length - 1)];
      for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-row') === key) { target = rows[i]; break; }
      if (target) target.focus({preventScroll:true});
      else if (region === 'list-body') $('list-add').focus();
    }
    if (mode === 'settings') fadeIfScrolls(document.querySelector('.settings-card'));
  }

  /* ---------- Modes ---------- */
  function setMode(next) {
    if (next === 'photos' && !photos.length) next = 'calendar';
    if (next === 'screen' && !screenPerson() && !manage) next = 'calendar';
    var leaving = mode;
    if (leaving === 'settings' && leaving !== next && $('stop-chime').hidden) stopChime();
    mode = next;
    // Leaving screen time locks it: unlocked is for the grown-up standing at it, not for whoever comes next.
    if (leaving === 'screen' && mode !== 'screen') lockScreen();
    $('view-calendar').hidden = mode !== 'calendar'; $('view-list').hidden = mode.indexOf('list:') !== 0;
    $('view-photos').hidden = mode !== 'photos'; $('view-settings').hidden = mode !== 'settings'; $('view-screen').hidden = mode !== 'screen';
    $('settings-button').setAttribute('aria-pressed', String(mode === 'settings'));
    if (mode === 'settings') { fadeIfScrolls(document.querySelector('.settings-card')); if (leaving !== 'settings') { loadUpdates(); pollInstall(); showUpdateIfDue(); } }
    if (mode !== 'photos') document.body.removeAttribute('data-rest');
    if (mode === 'photos' && leaving !== 'photos') startSlides();
    if (mode !== 'photos' && leaving === 'photos') stopSlides();
    render();
  }

  /* ---------- Settings ---------- */
  var CHOICES = {
    rest: [['photos', 'Photos'], ['calendar', 'Calendar']],
    restAfter: [[2, '2 min'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min']],
    mornings: [[0, 'Off'], [8, function () { return 'Until ' + clockTime(new Date(2000, 0, 1, 8)); }], [9, function () { return 'Until ' + clockTime(new Date(2000, 0, 1, 9)); }], [10, function () { return 'Until ' + clockTime(new Date(2000, 0, 1, 10)); }]],
    photoEvery: [[30, '30 sec'], [60, '1 min'], [120, '2 min'], [300, '5 min']],
    appearance: [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']],
    clock: [['auto', 'Automatic'], ['12', '12-hour'], ['24', '24-hour']],
    temperature: [['auto', 'Automatic'], ['F', '°F'], ['C', '°C']],
    calendarView: [['week', 'Week'], ['agenda', 'Agenda']],
    textSize: [['smaller', 'Smaller'], ['standard', 'Standard'], ['larger', 'Larger']],
    screen: [['auto', 'With the sun'], ['bright', 'Bright'], ['dim', 'Dim']]
  };
  function renderSettings() {
    var groups = document.querySelectorAll('[data-setting]');
    for (var i = 0; i < groups.length; i++) (function (box) {
      var key = box.getAttribute('data-setting');
      var focused = Array.prototype.indexOf.call(box.children, document.activeElement);
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', box.parentNode.firstChild.textContent);
      box.textContent = '';
      CHOICES[key].forEach(function (choice) {
        var b = node('button', '', typeof choice[1] === 'function' ? choice[1]() : choice[1]);
        b.setAttribute('aria-pressed', String(prefs[key] === choice[0]));
        b.onclick = function () { saveSetting(key, choice[0]); };
        box.appendChild(b);
      });
      if (focused >= 0) box.children[focused].focus({preventScroll:true});
    })(groups[i]);
    renderRepair(); renderScreenSetting();
  }
  // Fixing the frame at the wall, so nobody needs a computer for the usual trouble. Reloading always works; restarting
  // the browser or the frame needs Fully Kiosk's website integration (Settings → Advanced Web Settings), and those
  // buttons stay hidden until it is on. Unplugging the frame is the last resort and always works.
  function renderRepair() {
    var box = $('repair'), bridge = typeof fully === 'object' && fully, actions = [['Reload', function () { location.reload(); }]];
    if (bridge && fully.restartApp) actions.push(['Restart browser', function () { fully.restartApp(); }]);
    if (bridge && fully.rebootDevice) actions.push(['Restart frame', function () { fully.rebootDevice(); }]);
    box.textContent = '';
    actions.forEach(function (action) {
      var b = node('button', '', action[0]);
      if (action[0] === 'Reload') { b.onclick = action[1]; box.appendChild(b); return; }
      // Second tap confirms a restart, so a passing hand never does one.
      b.onclick = function () {
        if (b.getAttribute('aria-pressed') === 'true') { b.setAttribute('aria-pressed', 'false'); action[1](); return; }
        for (var i = 0; i < box.children.length; i++) box.children[i].setAttribute('aria-pressed', 'false');
        b.setAttribute('aria-pressed', 'true'); b.textContent = 'Tap again to confirm';
        setTimeout(function () { b.setAttribute('aria-pressed', 'false'); b.textContent = action[0]; }, 6000);
      };
      box.appendChild(b);
    });
    $('repair-note').textContent = bridge ? 'Still stuck? Unplug it.' : 'Unplug the frame and plug it back in to fix the rest.';
  }
  /* ---------- Updates ---------- */
  // Which Gingham this is, and whether a newer one is out. The server asks GitHub once a day (updates.js); this only
  // shows the answer, in Settings and nowhere else: nothing about an update ever goes over the family's day. When the
  // page runs in Gingham's Android app, the app installs the update itself on a tap (UpdateInstaller.java): it
  // downloads the release's file for this tablet, checks it against the release's SHA256SUMS, and hands it to Android,
  // which asks the person to confirm. Anywhere else the notice says how whoever runs the server updates it.
  var updateInfo = null;     // /api/updates: {version, form, check, mayChange, checkedAt, latest, available, app, appAvailable, howTo}
  var checkingNow = false;
  var install = { state: 'idle' }, installTimer = null;
  function appBridge() {
    try { if (typeof fully === 'object' && fully && typeof fully.ginghamApp === 'function') { var a = JSON.parse(fully.ginghamApp()); if (a && a.version) return a; } } catch (e) {}
    return null;
  }
  var app = appBridge();
  function loadUpdates() {
    get('/api/updates' + (app ? '?app=' + encodeURIComponent(app.version) : ''), function (data) { if (data.version) { updateInfo = data; renderUpdates(); } }, function () {});
  }
  function canInstall() { return !!(app && app.installs && updateInfo && updateInfo.latest && updateInfo.appAvailable); }
  // The app's own install, as it goes. Asked about once a second while something is happening, and not otherwise.
  function pollInstall() {
    clearTimeout(installTimer); installTimer = null;
    if (!app || typeof fully.updateStatus !== 'function') return;
    try { install = JSON.parse(fully.updateStatus()) || { state: 'idle' }; } catch (e) { install = { state: 'idle' }; }
    if (install.state !== 'idle' && install.state !== 'failed') installTimer = setTimeout(pollInstall, 1000);
    renderUpdates();
  }
  function startInstall() {
    if (!canInstall()) return;
    try { fully.installUpdate(updateInfo.latest.version); } catch (e) { return; }
    pollInstall();
  }
  function mb(bytes) { return Math.max(1, Math.round(bytes / 1048576)); }
  var INSTALL_FAILED = {
    checksum: 'The download didn’t match the checksum published with the release, so it was thrown away.',
    network: 'The download stopped before it finished. Check the Wi-Fi, then try again.',
    missing: 'This release has no app for this tablet yet. Try again later.',
    cancelled: 'The update was cancelled.',
    install: 'Android didn’t install it.'
  };
  function updateButton(box, label, action, primary) {
    var b = node('button', primary ? 'go' : 'quiet', label); b.onclick = action; box.appendChild(b); return b;
  }
  function renderUpdates() {
    var info = updateInfo;
    $('update-dot').hidden = !canInstall();
    if (!info) { $('update-version').textContent = ''; $('update-state').textContent = ''; $('update-card').hidden = true; return; }
    // The running version. In the app showing a server elsewhere, the two can differ, and both are worth saying.
    $('update-version').textContent = app && app.version !== info.version && info.form !== 'app' ? 'App ' + app.version + ' · server ' + info.version : 'Gingham ' + info.version;
    var behind = info.latest && (info.available || info.appAvailable);
    $('update-state').textContent = !info.check ? 'Not checking' : behind ? '' : info.checkedAt ? 'Up to date, checked ' + since(info.checkedAt) : 'Not checked yet';
    // On or Off, where this frame may say; on a shared server, only what its operator chose.
    var box = $('update-check'); box.textContent = ''; box.hidden = !info.mayChange; $('update-locked').hidden = !!info.mayChange;
    if (!info.mayChange) $('update-locked').textContent = (info.check ? 'On' : 'Off') + ', set by whoever runs this frame’s server';
    [[true, 'On'], [false, 'Off']].forEach(function (choice) {
      var b = node('button', '', choice[1]); b.setAttribute('aria-pressed', String(info.check === choice[0]));
      b.onclick = function () { saveUpdateCheck(choice[0]); }; box.appendChild(b);
    });
    // Check now, beside the switch and with its authority: a release published just after the day's check shows now
    // rather than tomorrow. The server asks GitHub at most once a minute whoever presses it (updates.js).
    var now = $('update-now'); now.textContent = ''; now.hidden = !info.mayChange || !info.check;
    if (!now.hidden) { var press = node('button', '', checkingNow ? 'Checking…' : 'Check now'); press.disabled = checkingNow; press.onclick = checkUpdatesNow; now.appendChild(press); }
    renderUpdateCard(info);
  }
  function renderUpdateCard(info) {
    var card = $('update-card'), latest = info.latest, installs = canInstall();
    // A server that is behind is worth saying only where this page is not the app updating itself as a whole.
    var serverBehind = !!(latest && info.available && !(app && info.form === 'app'));
    card.hidden = !latest || !(installs || serverBehind);
    if (card.hidden) return;
    var actions = $('update-actions'), lines = $('update-lines'), state = installs ? install.state : 'idle';
    actions.textContent = ''; lines.textContent = '';
    $('update-progress').hidden = true; $('update-label').textContent = ''; $('update-foot').textContent = '';
    var title = 'Gingham ' + latest.version + ' is available', sub = '', showNotes = true;
    if (!installs) sub = info.howTo;
    else if (state === 'permission') {
      title = 'Let Gingham install its update';
      sub = 'Android asks this once, to keep apps from installing things without you.';
      showNotes = false;
      $('update-label').textContent = 'How';
      ['Tap Open Android settings.', 'Turn on “Allow from this source”.', 'Come back with the back arrow. The update carries on by itself.'].forEach(function (step, i) {
        var row = node('p', 'update-step'); row.appendChild(node('span', 'update-mark', String(i + 1))); row.appendChild(document.createTextNode(step)); lines.appendChild(row);
      });
      updateButton(actions, 'Open Android settings', function () { try { fully.openInstallPermission(); } catch (e) {} }, true);
      updateButton(actions, 'Cancel', cancelInstall);
    } else if (state === 'downloading') {
      title = 'Downloading Gingham ' + latest.version;
      sub = install.total > 0 ? mb(install.done) + ' of ' + mb(install.total) + ' MB' : 'Starting…';
      $('update-progress').hidden = false;
      $('update-bar').style.width = (install.total > 0 ? Math.min(100, Math.round(100 * install.done / install.total)) : 0) + '%';
      updateButton(actions, 'Cancel', cancelInstall);
    } else if (state === 'verifying') {
      title = 'Checking the download';
      sub = 'Making sure it matches the checksum published with the release.';
      $('update-progress').hidden = false; $('update-bar').style.width = '100%';
    } else if (state === 'confirm') {
      title = 'Confirm on Android’s screen';
      sub = 'Tap Update (or Install) to finish. The frame starts again on Gingham ' + latest.version + ' with everything as it was.';
      showNotes = false;
    } else if (state === 'failed') {
      title = install.reason === 'cancelled' ? 'Update cancelled' : 'The update didn’t install';
      sub = (install.reason === 'space' ? 'This tablet needs about ' + (install.needMb || 400) + ' MB free for it. Free up some space, then try again.'
        : INSTALL_FAILED[install.reason] || INSTALL_FAILED.install) + (install.reason === 'install' && install.detail ? ' Android said: ' + install.detail : '') + ' Nothing on this frame changed.';
      updateButton(actions, install.reason === 'cancelled' ? 'Install' : 'Try again', startInstall, true);
    } else {
      sub = 'Installs over this one. Your calendars, lists, photos and settings stay as they are.';
      updateButton(actions, 'Install', startInstall, true);
    }
    // A shared server behind the app: said once, under the rest.
    if (installs && serverBehind && info.howTo) $('update-foot').textContent = 'Its server is behind too. ' + info.howTo;
    $('update-title').textContent = title; $('update-sub').textContent = sub;
    if (showNotes) {
      var notes = latest.notes || { lines: [] };
      if (notes.lines.length) $('update-label').textContent = 'What’s new';
      notes.lines.forEach(function (text) { var row = node('p', 'update-note'); row.appendChild(node('span', 'update-mark', '•')); row.appendChild(document.createTextNode(text)); lines.appendChild(row); });
      if (!$('update-foot').textContent) $('update-foot').textContent = (notes.more || !notes.lines.length ? 'The full notes are on ' : 'Release notes: ') + String(latest.url || '').replace(/^https:\/\//, '');
    }
  }
  // An install under way holds Settings on screen, as a dialog holds the wall: someone may be off in Android's own
  // settings granting the permission, and should come back to where they left.
  function installing() { return install.state !== 'idle' && install.state !== 'failed'; }
  // The dot on Settings leads somewhere: opened while this frame can install an update, or while one is under way,
  // Settings starts at Updates rather than leaving it below the fold.
  function showUpdateIfDue() {
    if (!canInstall()) return;
    var card = document.querySelector('.settings-card'), group = document.querySelector('.setting-group.updates');
    if (card && group && group.offsetTop) { card.scrollTop = group.offsetTop - card.offsetTop; fadeIfScrolls(card); }
  }
  function cancelInstall() { try { fully.cancelUpdate(); } catch (e) {} pollInstall(); }
  function checkUpdatesNow() {
    if (checkingNow) return;
    checkingNow = true; renderUpdates();
    post('/api/updates/check' + (app ? '?app=' + encodeURIComponent(app.version) : ''), {}, function (status, data) {
      checkingNow = false;
      if (data.version) updateInfo = data;
      renderUpdates();
      // A newer one brings its card; the same one is worth a word, since the time beside it may not even change.
      if (status === 200 && data.version && !(data.available || data.appAvailable)) toast('Gingham is up to date.', false);
      else if (status !== 200) toast(data.error || 'Couldn’t check. The frame’s server isn’t answering.', false);
    });
  }
  function saveUpdateCheck(on) {
    post('/api/updates', { check: on }, function (status, data) {
      if (status === 200 && data.version) { updateInfo = data; renderUpdates(); if (on) setTimeout(loadUpdates, 5000); }
      else toast(data.error || 'Couldn’t save that setting. The frame’s server isn’t answering.', false);
    });
  }

  /* ---------- Screen time ---------- */
  // A person's minutes for today (rewards.js on the server, DESIGN.md → Screen time): a ring with what is left, the day's
  // sum, its record, and a timer anyone may start or stop. Adding, taking away, removing from the record and who has it
  // need the household PIN: the server hands this page a token for it, kept in this variable and nowhere else (no cookie,
  // no storage, no address), and refuses every such change without one. A record, not a monitor: it counts only while the
  // timer is on, and says so. Time is the server's, so a frame with a wrong clock still counts right.
  var screen = null;          // /api/rewards: {day, now, people, pinSet}
  var screenAt = 0;           // Date.now() when it arrived; the server's time since is screen.now plus what has passed here
  var screenSeq = 0;          // counts answers, so a second answer in the same millisecond is still drawn
  var screenProblem = false;  // the last ask failed: show what we had, said so, with its controls off
  var manage = null;          // {token} while a grown-up has screen time unlocked
  var screenUndo = null;      // {run, timer}: the Undo in the toast, for a screen time change
  // A grown-up's change (MER-2435): add or take away, today or tomorrow, a minute at a time. Each unlock opens on Today and 1.
  var manageChoice = { sign: 1, minutes: 1, day: 'today', reason: null }, setupAllowance = 30, confirmOff = null;
  var CHANGE_PRESETS = [1, 5, 10, 15, 30], CHANGE_MAX = 240;
  var adjusting = false;      // a change is on its way: its button waits for the answer
  var pressed = null;         // {sig, key}: the last press whose answer never came, so pressing it again is the same press
  var screenName = null;      // the name being typed to turn it on, kept across a redraw
  var REASONS = { chores: 'Chores', reading: 'Reading', helping: 'Helping', other: 'Other' };
  var TIMER_GLYPH = ['M12 21a8 8 0 1 0 0-16a8 8 0 1 0 0 16z', 'M12 9v4l2.5 2', 'M10 2.5h4'];
  var MINUS = '−';
  // The person the wall draws. One for now; the ring is a component so that more can stand side by side later.
  function screenPerson() { var on = screen ? screen.people.filter(function (p) { return p.on; }) : []; return on[0] || null; }
  function passed() { return screen ? Math.max(0, Date.now() - screenAt) : 0; }
  // What is left and used, in seconds, counted on from the server's answer while a timer runs, and never past zero: there
  // the server stops the timer.
  function live(p) { var run = p.timer ? Math.min(Math.max(0, p.left), Math.floor(passed() / 1000)) : 0; return { left: p.left - run, used: p.used + run }; }
  // When time ran out, as an instant on the server's clock, while nothing is left: the stop time's up made (the newest
  // timer in the record), or, in the moment before the server's answer says so, where a running timer reached zero.
  // Zero when the day simply has no time left.
  function upAt(p, now) {
    if (now.left > 0) return 0;
    if (p.timer) return screen.now + Math.max(0, p.left) * 1000;
    for (var i = 0; i < p.entries.length; i++) if (p.entries[i].kind === 'timer' && !p.entries[i].removed) return p.entries[i].timeUp ? p.entries[i].at : 0;
    return 0;
  }
  function timerRunning() { var p = screenPerson(); return !!(p && p.timer); }
  function mins(n) { return n + ' min'; }
  function signed(n) { return n > 0 ? '+' + mins(n) : n < 0 ? MINUS + mins(-n) : mins(0); }
  function usedText(seconds) { return seconds > 0 && seconds < 30 ? 'under a minute' : mins(Math.round(seconds / 60)); }
  function entryLabel(e) {
    if (e.kind === 'timer') return 'Timer';
    if (e.kind === 'earn') return 'Earned for ' + (REASONS[e.reason] || 'Other').toLowerCase();
    return e.minutes > 0 ? 'Added' : 'Taken away';
  }
  // A date the server named ('2026-11-15') as its weekday: the server's date, never the frame's clock.
  function weekdayOf(date) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date || ''); return m ? DAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).getUTCDay()] : ''; }
  function houseDay(ms) { var d = houseTime(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  // The whole act, said on its button: "Add 1 min today", "Take away 4 min from Sunday", "Add 5 min to Sunday".
  function actText(sign, minutes, day) { return (sign > 0 ? 'Add ' : 'Take away ') + mins(minutes) + (day === 'today' ? ' today' : (sign > 0 ? ' to ' : ' from ') + weekdayOf(screen.tomorrow)); }
  function tomorrowChanged(p) { return !!(p.tomorrow && p.tomorrow.entries.some(function (e) { return !e.removed; })); }
  // One press, one change: a key made when the button is pressed, and sent again with the same press if its answer never
  // came, so the server adds it once however many times it arrives.
  function pressKey(sig) {
    if (pressed && pressed.sig === sig) return pressed.key;
    var key = 'w', c = window.crypto, parts = [];
    if (c && c.getRandomValues) { var a = new Uint32Array(4); c.getRandomValues(a); for (var i = 0; i < 4; i++) parts.push(a[i]); }
    else for (var j = 0; j < 4; j++) parts.push(Math.floor(Math.random() * 4294967296));
    parts.forEach(function (n) { key += ('0000000' + n.toString(36)).slice(-7); });
    pressed = { sig: sig, key: key };
    return key;
  }
  function entryAmount(e) { return e.kind === 'timer' ? (e.seconds < 30 ? 'under a minute' : MINUS + mins(Math.round(e.seconds / 60))) : signed(e.minutes); }
  function glyphNode(paths) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'glyph'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (d) { var p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); svg.appendChild(p); });
    return svg;
  }
  // The person's mark: their own list's colour, if they have one, as everywhere else on the wall.
  function screenMark(name) { var l = listOf(name), a = monogram(name, l.person ? l.color : ''); a.setAttribute('aria-hidden', 'true'); return a; }

  function loadRewards() {
    get('/api/rewards', applyRewards, function () { screenProblem = true; renderScreen(); });
  }
  function applyRewards(data) {
    if (!data || !data.people) return;
    var hadTab = !!screenPerson();
    screen = data; screenAt = Date.now(); screenSeq++; screenProblem = false;
    heardTimeUp();
    if (mode === 'screen' && !screenPerson() && !manage) setMode('calendar');
    else { if (hadTab !== !!screenPerson()) renderTabs(); renderScreen(); renderScreenSetting(); }
  }
  // A change, with the manage token when it needs one. A 403 that says "locked" means the token is gone (two quiet minutes,
  // or the server restarted): the page forgets it too and says so.
  // `after(status)` hears every answer first. A 409 may mean the day the page showed is over: what is true now is asked for.
  function screenPost(action, body, done, guarded, after) {
    var headers = guarded && manage ? { 'X-Gingham-Manage': manage.token } : null;
    post('/api/rewards/' + action, body, function (status, data) {
      if (after) after(status);
      if (status === 200) { applyRewards(data); if (done) done(data); return; }
      if (status === 403 && data.locked) { manage = null; renderScreen(); toast('Locked. Enter the household PIN to change screen time.', false); return; }
      toast(data.error || 'Can’t reach the frame’s server. Nothing changed.', false);
      if (status === 0) { screenProblem = true; renderScreen(); }
      else if (status === 409) loadRewards();
    }, headers);
  }
  function screenToast(text, undoFn) {
    if (undo) commit();
    dropScreenUndo();
    toast(text, !!undoFn);
    if (!undoFn) return;
    screenUndo = { run: function () { dropScreenUndo(); $('toast').hidden = true; undoFn(); }, timer: setTimeout(function () { screenUndo = null; $('toast').hidden = true; }, UNDO_MS) };
  }
  function dropScreenUndo() { if (screenUndo) { clearTimeout(screenUndo.timer); screenUndo = null; } }

  function startTimer(p) {
    prepareAudio();
    screenPost('start', { person: p.id }, function (data) {
      armChime(data, p.id);
      if (data.changed) screenToast('Timer on for ' + p.name, function () { screenPost('cancel-start', { person: p.id }); });
    });
  }
  function stopTimer(p) {
    screenPost('stop', { person: p.id }, function (data) {
      var entry = data.changed && data.changed.entry, made = entry && personIn(data, p.id).entries.filter(function (e) { return e.id === entry; })[0];
      if (made) screenToast('Timer off. ' + usedText(made.seconds).replace(/^u/, 'U') + ' used', function () { prepareAudio(); screenPost('resume', { person: p.id, entry: entry }, function (data) { armChime(data, p.id); }); });
    });
  }
  function personIn(data, id) { return data.people.filter(function (x) { return x.id === id; })[0] || { entries: [] }; }
  // `date` is the day the button said, as the server named it when the panel was drawn: a press that crosses midnight
  // is refused if that day is over, and never moved to the next one.
  function adjustTime(p, date) {
    if (adjusting) return;
    var minutes = manageChoice.sign * manageChoice.minutes, reason = manageChoice.sign > 0 ? manageChoice.reason : null, later = date !== screen.day ? weekdayOf(date) : '';
    var key = pressKey(JSON.stringify([p.id, minutes, reason, date]));
    adjusting = true; renderScreen();
    screenPost('adjust', { person: p.id, minutes: minutes, reason: reason, day: date, key: key }, function (data) {
      var changed = data.changed || {}, why = reason ? ' for ' + REASONS[reason].toLowerCase() : '';
      manageChoice.reason = null; renderScreen();
      var text = !later ? (minutes > 0 ? 'Added ' + mins(minutes) : 'Took away ' + mins(-minutes)) + why
        : (minutes > 0 ? 'Added ' + mins(minutes) + ' to ' : 'Took ' + mins(-minutes) + ' from ') + p.name + '’s ' + later + why;
      screenToast(text, changed.entry && function () { screenPost('remove', { person: p.id, entry: changed.entry, day: changed.day }, null, true); });
    }, true, function (status) {
      adjusting = false;
      // Answered for sure, either way: the next press is a new one. No answer: pressing again resends this one.
      if (status === 200 || (status >= 400 && status < 500)) pressed = null;
      renderScreen();
    });
  }
  function removeEntry(p, e, day) {
    screenPost('remove', { person: p.id, entry: e.id, day: day }, function () {
      screenToast('Removed ' + entryLabel(e).charAt(0).toLowerCase() + entryLabel(e).slice(1) + ', ' + entryAmount(e), function () { screenPost('restore', { person: p.id, entry: e.id, day: day }, null, true); });
    }, true);
  }
  function restoreEntry(p, e, day) { screenPost('restore', { person: p.id, entry: e.id, day: day }, function () { screenToast('Put back ' + entryAmount(e), null); }, true); }
  function setAllowance(p, value) {
    screenPost('person', { id: p.id, allowance: value }, function () { screenToast('From tomorrow, each day starts at ' + mins(value), null); }, true);
  }
  function turnOff(p) {
    screenPost('person', { id: p.id, on: false }, function () { screenToast('Screen time is off for ' + p.name + '. Its record is kept.', null); }, true);
  }
  function turnOn(body) {
    screenPost('person', body, function () { screenToast('Screen time is on', null); }, true);
  }

  // Start or Resume on this wall arms just that timer. A reload or another wall can report a stop silently.
  var chimed = {}, askedAt = null, UP_CHIME_MS = 120000, armedSince = null;
  function armChime(data, id) {
    var person = personIn(data, id);
    if (data.changed && person.timer) armedSince = person.timer.since;
  }
  function timeUp(p, from) {
    if (chimed[from]) return;
    chimed[from] = true;
    if (from !== armedSince) { screenToast('Time’s up for ' + p.name, null); return; }
    armedSince = null;
    chime(function (played) {
      screenToast(played ? 'Time’s up for ' + p.name : 'Time’s up. This frame couldn’t play its chime.', null);
      $('stop-chime').hidden = !played;
    });
  }
  // Once a second: a running timer at zero here is asked about once, so the server's stop arrives without a polling loop.
  function watchTimeUp() {
    var p = screenPerson();
    if (!p || !p.timer || live(p).left > 0 || askedAt === p.timer.since) return;
    askedAt = p.timer.since;
    timeUp(p, p.timer.since);
    loadRewards();
  }
  function heardTimeUp() {
    screen.people.forEach(function (p) {
      if (p.on) p.entries.forEach(function (e) { if (e.timeUp && !e.removed && screen.now - e.at <= UP_CHIME_MS) timeUp(p, e.from); });
    });
  }
  // Three soft rising tones, twice, about three seconds in all, made here with Web Audio: no file to fetch. `done(true)`
  // once it plays, and `done(false)` when this page can't make a sound: no Web Audio, a context the browser keeps
  // suspended (its resume() never settling is the same), or an error.
  var audio = null, CHIME = [523.25, 659.25, 783.99];
  var tones = [], chimeReset, soundRequest = 0;
  function prepareAudio() {
    try {
      var Context = window.AudioContext || window.webkitAudioContext;
      if (!audio && Context) audio = new Context();
      if (audio && audio.state === 'suspended' && audio.resume) {
        var result = audio.resume(); if (result && result.catch) result.catch(function () {});
      }
    } catch (e) {} // The timer works without sound.
  }
  function stopChime() {
    soundRequest++; clearTimeout(chimeReset);
    tones.forEach(function (tone) { try { tone.stop(); } catch (e) {} });
    tones = []; $('stop-chime').hidden = true; $('screen-chime').textContent = 'Play the chime';
  }
  function chime(done) {
    stopChime();
    var request = soundRequest;
    var said = false, Context = window.AudioContext || window.webkitAudioContext;
    function answer(played) {
      if (said || request !== soundRequest) return;
      said = true;
      if (played) chimeReset = setTimeout(stopChime, 3150);
      else stopChime();
      done(played);
    }
    function play() {
      if (said || request !== soundRequest) return;
      try {
        var t0 = audio.currentTime + 0.05;
        for (var pass = 0; pass < 2; pass++) for (var i = 0; i < CHIME.length; i++) {
          var at = t0 + pass * 1.5 + i * 0.4, tone = audio.createOscillator(), gain = audio.createGain();
          tone.type = 'sine'; tone.frequency.value = CHIME[i];
          gain.gain.setValueAtTime(0.0001, at); gain.gain.exponentialRampToValueAtTime(0.25, at + 0.03); gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
          tone.connect(gain); gain.connect(audio.destination); tones.push(tone); tone.start(at); tone.stop(at + 0.75);
        }
        answer(true);
      } catch (e) { answer(false); }
    }
    try {
      if (!Context) return answer(false);
      if (!audio) audio = new Context();
      if (audio.state === 'running') return play();
      var resumed = audio.resume ? audio.resume() : null;
      if (!resumed || !resumed.then) return audio.state === 'running' ? play() : answer(false);
      resumed.then(function () { if (audio.state === 'running') play(); else answer(false); }, function () { answer(false); });
      setTimeout(function chimeWait() { answer(false); }, 1500);
    } catch (e) { answer(false); }
  }
  function testChime() {
    if (tones.length) { stopChime(); return; }
    chime(function (played) {
      if (played) $('screen-chime').textContent = 'Stop chime';
      else toast('This frame couldn’t play its chime. Check that its sound is on.', false);
    });
  }

  // The household's PIN, on the keypad the phone's way in uses. With no PIN set, the wall says where to set one and offers
  // no other way in.
  function openScreenPin() {
    if (manage) { setMode('screen'); return; }
    openKeypad('screen');
    $('manage-eyebrow').textContent = 'Screen time';
    if (screen && !screen.pinSet) {
      $('manage-title').textContent = 'No household PIN yet';
      $('manage-note').textContent = 'Set a household PIN on the setup page to manage screen time here.';
      $('keypad').hidden = true; $('pin-dots').hidden = true; $('close-manage').focus();
    }
  }
  function unlockScreen() {
    if (pinSoFar.length < 4) { $('manage-note').textContent = 'A PIN is at least four digits.'; return; }
    var session = pinSession; pinWaiting = true; $('manage-note').textContent = 'Checking…';
    post('/api/rewards/unlock', { pin: pinSoFar }, function (status, data) {
      if (session !== pinSession) return;
      pinWaiting = false;
      pinSoFar = ''; drawPin();
      if (status !== 200 || !data.token) { $('manage-note').textContent = data.error || 'Can’t reach the frame’s server. Try again.'; return; }
      manage = { token: data.token }; confirmOff = null; manageChoice.day = 'today'; manageChoice.minutes = 1;
      closeManage(); setMode('screen');
    });
  }
  function lockScreen() {
    if (!manage) return;
    post('/api/rewards/lock', {}, function () {}, { 'X-Gingham-Manage': manage.token });
    manage = null; confirmOff = null;
    if (mode === 'screen' && !screenPerson()) setMode('calendar'); else renderScreen();
  }

  function screenButton(cls, label, action, disabled) {
    var b = node('button', cls, label); b.onclick = action; if (disabled) b.disabled = true; return b;
  }
  function segmented(choices, current, pick, disabled) {
    var box = node('div', 'choices');
    choices.forEach(function (c) {
      var b = node('button', '', c[1]); b.setAttribute('aria-pressed', String(current === c[0])); b.disabled = !!disabled;
      b.onclick = function () { pick(c[0]); renderScreen(); }; box.appendChild(b);
    });
    return box;
  }
  // A count of seconds as a timer shows it: "24:37", "0:42", "1:04:37". Never rounded up, so it never shows a second
  // that is not there.
  function countText(seconds) {
    var s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return (h ? h + ':' + pad(m) : String(m)) + ':' + pad(s % 60);
  }
  // What the ring says, from one instant: a running timer counts down in seconds, and at zero it is time's up, with
  // nothing counted past it; stopped on a whole minute it is the big minutes, and stopped between minutes it keeps the
  // seconds that are left.
  function readout(p, now) {
    if (upAt(p, now)) return { up: true };
    if (p.timer || now.left > 0 && now.left % 60) return { number: countText(now.left), unit: 'left' };
    return { number: String(Math.max(0, Math.floor(now.left / 60))), unit: 'min left' };
  }
  // The readout is sized by how many characters it has, so "24:37" fits the ring's inner circle as "25" does.
  function numberClass(text) { return 'ring-number' + (text.length > 2 ? ' n' + Math.min(text.length, 7) : ''); }
  // The ring: the arc is what is left of the day's total seconds (allowance, earned and added). The number is the glance
  // layer; what it counts is said under it in words. While a timer runs, tickRing moves both once a second.
  var ringParts = null;       // {arc, number, total}: the nodes a tick changes, and nothing else
  var RING_C = 2 * Math.PI * 88;
  function arcAt(arc, left, total) {
    var share = total > 0 ? Math.max(0, Math.min(1, left / (total * 60))) : 0;
    arc.setAttribute('stroke-dashoffset', (RING_C * (1 - share)).toFixed(2));
    // An empty arc would still draw its round end as a dot.
    arc.setAttribute('visibility', share > 0 ? 'visible' : 'hidden');
  }
  function ringNode(p, now) {
    var total = p.allowance + p.earned + p.adjusted, say = readout(p, now), minutes = Math.floor(Math.max(0, now.left) / 60);
    var box = node('div', 'ring'), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 200 200'); svg.setAttribute('aria-hidden', 'true');
    var track = document.createElementNS(NS, 'circle'); track.setAttribute('class', 'ring-track'); track.setAttribute('cx', '100'); track.setAttribute('cy', '100'); track.setAttribute('r', '88'); svg.appendChild(track);
    var arc = document.createElementNS(NS, 'circle'); arc.setAttribute('class', 'ring-arc'); arc.setAttribute('cx', '100'); arc.setAttribute('cy', '100'); arc.setAttribute('r', '88');
    arc.setAttribute('stroke-dasharray', RING_C.toFixed(2)); arc.setAttribute('transform', 'rotate(-90 100 100)'); arcAt(arc, now.left, total);
    svg.appendChild(arc);
    box.appendChild(svg);
    var inside = node('div', 'ring-text'), number = null;
    // The label is the minute, said once a minute (renderScreen redraws on it); the seconds are for the eye only.
    if (say.up) {
      inside.appendChild(node('p', 'ring-up', 'Time’s up'));
      box.setAttribute('aria-label', 'Time’s up. No time left of ' + total + ' today');
    } else {
      number = inside.appendChild(node('p', numberClass(say.number), say.number));
      inside.appendChild(node('p', 'ring-unit', say.unit));
      var spoken = minutes + (minutes === 1 ? ' minute' : ' minutes'), secs = Math.max(0, now.left) % 60;
      if (!p.timer && secs) spoken += ' ' + secs + (secs === 1 ? ' second' : ' seconds');
      box.setAttribute('aria-label', spoken + ' left of ' + total + ' today');
    }
    box.setAttribute('role', 'img');
    box.appendChild(inside);
    ringParts = p.timer && !say.up ? { arc: arc, number: number, total: total } : null;
    return box;
  }
  // Once a second while a timer runs: the arc's offset and the number's text, in place. No button, focus, scroll or
  // typed name is touched, and nothing is announced: the ring's label moves with the minute, in renderScreen.
  function tickRing(p, now) {
    if (!ringParts) return;
    var say = readout(p, now);
    arcAt(ringParts.arc, now.left, ringParts.total);
    if (!say.up && ringParts.number) {
      ringParts.number.firstChild.data = say.number;
      if (ringParts.number.className !== numberClass(say.number)) ringParts.number.className = numberClass(say.number);
    }
  }
  function sumNode(p, now) {
    var dl = node('dl', 'screen-sum');
    [['Daily', mins(p.allowance)], ['Earned', signed(p.earned)], ['Added or taken', signed(p.adjusted)], ['Used', usedText(now.used)]].forEach(function (row) {
      var d = node('div'); d.appendChild(node('dt', '', row[0])); d.appendChild(node('dd', '', row[1])); dl.appendChild(d);
    });
    return dl;
  }
  // Tomorrow's changes first, under its weekday ("Sun") and when they were set; then today's, newest first. A change set
  // last night for today says so, since its time alone would read as today's.
  function recordNode(p, unlocked) {
    var box = node('div', 'screen-record'), rows = [], next = p.tomorrow ? p.tomorrow.entries : [];
    next.forEach(function (e) { rows.push({ e: e, day: p.tomorrow.day }); });
    if (p.timer) rows.push({ e: { running: true, from: p.timer.since } });
    p.entries.forEach(function (e) { rows.push({ e: e, day: screen.day }); });
    if (!rows.length) { box.appendChild(node('p', 'screen-empty', 'Nothing yet today')); return box; }
    rows.forEach(function (r) {
      var e = r.e, ahead = r.day && r.day !== screen.day, set = ahead || e.running || e.kind === 'timer' ? '' : houseDay(e.at);
      var row = node('div', 'screen-row' + (e.removed ? ' removed' : ''));
      row.appendChild(node('span', 'when', ahead ? weekdayOf(r.day).slice(0, 3) : clockTime(houseTime(e.kind === 'timer' || e.running ? e.from : e.at))));
      var what = node('span', 'what'); what.appendChild(node('span', 'label', e.running ? 'Timer' : entryLabel(e)));
      if (e.removed) what.appendChild(node('span', 'meta', 'Removed ' + clockTime(houseTime(e.removed))));
      else if (ahead) what.appendChild(node('span', 'meta', 'Set ' + (houseTime(e.at).getHours() >= 17 ? 'tonight' : 'today') + ' at ' + clockTime(houseTime(e.at))));
      else if (set && set !== screen.day) what.appendChild(node('span', 'meta', 'Set ' + weekdayOf(set)));
      row.appendChild(what);
      row.appendChild(node('span', 'amount', e.running ? 'running' : entryAmount(e)));
      if (unlocked && !e.running) row.appendChild(screenButton('quiet', e.removed ? 'Put back' : 'Remove', function () { if (e.removed) restoreEntry(p, e, r.day); else removeEntry(p, e, r.day); }, screenProblem));
      box.appendChild(row);
    });
    return box;
  }
  // Unlocked: add or take away, today or tomorrow, any number of minutes from 1 to 240 (a stepper and presets, never a
  // typed field: the wall raises no system keyboard), with an optional reason for time earned; the allowance days start
  // with; and off. The stepper and presets change only this panel; the button is the one thing that writes.
  function manageNode(p) {
    var box = node('div', 'screen-manage-panel'), off = screenProblem, date = manageChoice.day === 'tomorrow' ? screen.tomorrow : screen.day;
    box.appendChild(segmented([[1, 'Add'], [-1, 'Take away']], manageChoice.sign, function (v) { manageChoice.sign = v; if (v < 0) manageChoice.reason = null; }, off));
    box.appendChild(segmented([['today', 'Today'], ['tomorrow', 'Tomorrow, ' + weekdayOf(screen.tomorrow).slice(0, 3)]], manageChoice.day, function (v) { manageChoice.day = v; }, off));
    var amount = node('div', 'screen-daily screen-minutes');
    amount.appendChild(node('p', '', 'Minutes'));
    amount.appendChild(screenButton('step', MINUS, function () { manageChoice.minutes = Math.max(1, manageChoice.minutes - 1); renderScreen(); }, off || manageChoice.minutes <= 1)).setAttribute('aria-label', 'One minute less');
    amount.appendChild(node('span', 'setting-value', mins(manageChoice.minutes)));
    amount.appendChild(screenButton('step', '+', function () { manageChoice.minutes = Math.min(CHANGE_MAX, manageChoice.minutes + 1); renderScreen(); }, off || manageChoice.minutes >= CHANGE_MAX)).setAttribute('aria-label', 'One minute more');
    box.appendChild(amount);
    var presets = box.appendChild(segmented(CHANGE_PRESETS.map(function (n) { return [n, String(n)]; }), manageChoice.minutes, function (v) { manageChoice.minutes = v; }, off));
    presets.className = 'choices presets'; presets.setAttribute('aria-label', 'Minutes');
    if (manageChoice.sign > 0) box.appendChild(segmented([['chores', 'Chores'], ['reading', 'Reading'], ['helping', 'Helping'], ['other', 'Other']], manageChoice.reason, function (v) { manageChoice.reason = manageChoice.reason === v ? null : v; }, off));
    box.appendChild(screenButton('screen-go', actText(manageChoice.sign, manageChoice.minutes, manageChoice.day), function () { adjustTime(p, date); }, off || adjusting));
    if (tomorrowChanged(p)) box.appendChild(node('p', 'screen-ahead', weekdayOf(p.tomorrow.day) + ' starts with ' + mins(Math.max(0, p.tomorrow.total))));
    var daily = node('div', 'screen-daily');
    daily.appendChild(node('p', '', 'Each day'));
    daily.appendChild(screenButton('step', MINUS, function () { setAllowance(p, p.nextAllowance - 5); }, off || p.nextAllowance <= 0)).setAttribute('aria-label', 'Five minutes less each day');
    daily.appendChild(node('span', 'setting-value', mins(p.nextAllowance)));
    daily.appendChild(screenButton('step', '+', function () { setAllowance(p, p.nextAllowance + 5); }, off || p.nextAllowance >= 240)).setAttribute('aria-label', 'Five minutes more each day');
    if (p.nextAllowance !== p.allowance) daily.appendChild(node('span', 'setting-hint', 'From tomorrow'));
    box.appendChild(daily);
    var offButton = screenButton('quiet screen-off', confirmOff === p.id ? 'Tap again to turn off' : 'Turn off screen time', function () {
      if (confirmOff === p.id) { confirmOff = null; turnOff(p); return; }
      confirmOff = p.id; renderScreen(); setTimeout(function () { if (confirmOff === p.id) { confirmOff = null; renderScreen(); } }, 6000);
    }, off);
    offButton.setAttribute('aria-pressed', String(confirmOff === p.id));
    box.appendChild(offButton);
    return box;
  }
  // Unlocked with nobody on: whose it is and how long their days are. Someone turned off before comes back with their record.
  function setupNode(typed) {
    var box = node('div', 'screen-setup');
    box.appendChild(node('h2', '', 'Turn on screen time'));
    box.appendChild(node('p', 'screen-setup-note', 'A daily allowance and a timer, kept here on the wall. It counts only while someone starts its timer; it never measures a device.'));
    var before = screen ? screen.people.filter(function (p) { return !p.on; }) : [];
    if (before.length) {
      var again = node('div', 'screen-again');
      before.forEach(function (p) { var b = screenButton('quiet', '', function () { turnOn({ id: p.id, on: true }); }, screenProblem); b.appendChild(screenMark(p.name)); b.appendChild(node('span', '', 'Turn on for ' + p.name)); again.appendChild(b); });
      box.appendChild(again);
    }
    var row = node('div', 'add-row'), input = screenName = node('input'); input.id = 'screen-name'; input.type = 'text'; input.maxLength = 30; input.setAttribute('autocomplete', 'off'); input.setAttribute('autocapitalize', 'words'); input.setAttribute('aria-label', 'Their name'); input.placeholder = 'Their name';
    input.value = typed || '';
    row.appendChild(input); box.appendChild(row);
    var daily = node('div', 'screen-daily');
    daily.appendChild(node('p', '', 'Each day'));
    daily.appendChild(screenButton('step', MINUS, function () { setupAllowance = Math.max(0, setupAllowance - 5); renderScreen(); }, setupAllowance <= 0)).setAttribute('aria-label', 'Five minutes less each day');
    daily.appendChild(node('span', 'setting-value', mins(setupAllowance)));
    daily.appendChild(screenButton('step', '+', function () { setupAllowance = Math.min(240, setupAllowance + 5); renderScreen(); }, setupAllowance >= 240)).setAttribute('aria-label', 'Five minutes more each day');
    box.appendChild(daily);
    box.appendChild(screenButton('screen-go', 'Turn on', function () {
      var name = input.value.replace(/^\s+|\s+$/g, '');
      if (!name) { input.focus(); return; }
      turnOn({ name: name, allowance: setupAllowance });
    }, screenProblem));
    return box;
  }
  // Drawn whole whenever what it shows changes: a new answer, a lock, and once a minute while a timer runs (the clock's
  // own once-a-second timer asks, and nothing is redrawn until the minute moves, or time runs out). Between those, the
  // same tick steps the ring and its seconds in place (tickRing). Nothing here animates.
  var screenShown = '';
  function renderScreen(force) {
    if (mode !== 'screen') { screenShown = ''; ringParts = null; return; }
    var p = screenPerson(), card = $('screen-card'), now = p ? live(p) : null;
    var key = JSON.stringify([screenSeq, screenProblem, !!manage, manageChoice, adjusting, setupAllowance, confirmOff, now && Math.floor(now.left / 60), !!(p && p.timer && now.left <= 0), now && Math.round(now.used / 60), prefs.clock]);
    $('screen-manage').textContent = manage ? 'Lock' : 'Manage';
    $('screen-manage').disabled = screenProblem && !manage;
    $('screen-note').textContent = screenProblem && screen ? 'Can’t reach the frame’s server. Showing the balance from ' + since(screen.now) + '.' : 'Counts only while the timer is on';
    if (!force && key === screenShown) { tickRing(p, now); return; }
    screenShown = key; ringParts = null;
    // Repeated key presses on a stepper must stay on that stepper, even though its panel is rebuilt.
    var active = document.activeElement, editing = screenName && screenName === active;
    var at = card.contains(active) ? Array.prototype.indexOf.call(card.querySelectorAll('button'), active) : -1;
    function restoreControl() {
      if (editing && screenName) screenName.focus({preventScroll:true});
      if (at < 0) return;
      var b = card.querySelectorAll('button')[at];
      if (b && !b.disabled && (b.getAttribute('aria-label') || b.textContent) === (active.getAttribute('aria-label') || active.textContent)) b.focus({preventScroll:true});
    }
    var keepScroll = card.querySelector('.screen-record'), scroll = keepScroll ? keepScroll.scrollTop : 0, typed = screenName ? screenName.value : '';
    screenName = null;
    card.textContent = ''; card.className = 'screen-card';
    if (!p) { if (manage) { card.className = 'screen-card hug'; card.appendChild(setupNode(typed)); restoreControl(); } return; }
    var who = node('div', 'screen-person');
    var name = node('p', 'screen-who'); name.appendChild(screenMark(p.name)); name.appendChild(node('span', '', p.name)); who.appendChild(name);
    who.appendChild(ringNode(p, now));
    var up = upAt(p, now), empty = now.left <= 0 && (!p.timer || !!up);
    who.appendChild(node('p', 'screen-line', up ? 'Timer stopped at ' + clockTime(houseTime(up)) : p.timer ? 'Timer on since ' + clockTime(houseTime(p.timer.since)) : empty ? 'No time left today' : ''));
    var act = node('div', 'screen-actions');
    act.appendChild(p.timer && !up ? screenButton('screen-go stop', 'Stop', function () { stopTimer(p); }, screenProblem) : screenButton('screen-go', 'Start', function () { startTimer(p); }, screenProblem || empty));
    if (empty) act.appendChild(node('p', 'screen-hint', 'A grown-up can add time'));
    who.appendChild(act);
    card.appendChild(who);
    var side = node('div', 'screen-side');
    if (manage) side.appendChild(manageNode(p));
    else side.appendChild(sumNode(p, now));
    side.appendChild(node('h2', 'eyebrow', 'Record'));
    var record = recordNode(p, !!manage); side.appendChild(record);
    card.appendChild(side);
    record.scrollTop = scroll; fadeIfScrolls(record);
    record.addEventListener('scroll', function () { fadeIfScrolls(record); }, { passive: true });
    restoreControl();
  }
  function renderScreenSetting() {
    var on = screen ? screen.people.filter(function (p) { return p.on; }) : [], box = $('screen-open');
    var focused = box.contains(document.activeElement);
    $('screen-who').textContent = !screen ? 'Not loaded yet' : on.length ? on.map(function (p) { return p.name; }).join(', ') : 'Nobody yet';
    box.textContent = '';
    if (screen) box.appendChild(screenButton('', on.length ? 'Manage' : 'Set up', openScreenPin, screenProblem));
    if (focused && box.firstChild) box.firstChild.focus({preventScroll:true});
    $('screen-chime-row').hidden = !on.length;
  }

  // Adding to a list at the wall, whichever kind of list it is. The dialog sits at the top of the screen so the
  // keyboard, which takes the bottom half of a wall display, never covers what is being typed; it stays open,
  // because a grocery list is rarely one thing.
  var addSession = 0;
  function openAdd() {
    if (mode.indexOf('list:') !== 0) return;
    addSession++; $('add-go').disabled = false; $('add-note').className = '';
    $('add-title').textContent = 'Add to ' + mode.slice(5); $('add-note').textContent = ''; $('add-input').value = '';
    $('add-dialog').hidden = false; $('add-input').focus();
  }
  function submitAdd() {
    var input = $('add-input'), value = input.value, title = value.trim(), session = addSession;
    if (!title || $('add-go').disabled || $('add-dialog').hidden) return;
    $('add-go').disabled = true; $('add-note').className = ''; $('add-note').textContent = 'Adding…';
    post('/api/tasks', { list: mode.slice(5), title: title }, function (status, data) {
      if (status === 200) loadTasks();
      if (session !== addSession) {
        if (status !== 200) toast('Couldn’t add “' + title + '”', false);
        return;
      }
      $('add-go').disabled = false;
      if (status !== 200) { $('add-note').className = 'error'; $('add-note').textContent = data.error || 'Can’t add that right now. Try again.'; return; }
      if (input.value === value) input.value = '';
      $('add-note').textContent = 'Added “' + title + '”';
      if (document.activeElement !== $('close-add')) input.focus();
    });
  }
  function closeAdd() {
    if ($('add-dialog').hidden) return;
    addSession++; $('add-dialog').hidden = true; $('list-add').focus();
  }
  // The way back in. Someone standing at the frame, who knows the household's PIN, gets a code; the phone that types
  // it at /setup becomes one that can manage the household. The keypad is drawn here so that no system keyboard ever
  // slides up over a wall display.
  var pinSoFar = '', pinSession = 0, pinWaiting = false, pinOpener;
  function drawPin() { var dots = ''; for (var i = 0; i < pinSoFar.length; i++) dots += '●'; $('pin-dots').textContent = dots || ' '; }
  // The same keypad unlocks screen time (openScreenPin): `purpose` says which door OK knocks on.
  function openKeypad(purpose) {
    pinSession++; pinWaiting = false; pinOpener = document.activeElement;
    pinSoFar = ''; drawPin();
    $('manage-eyebrow').textContent = 'Manage from a phone';
    $('manage-title').textContent = 'Enter the household PIN'; $('manage-note').textContent = 'Set on your household’s setup page.';
    $('keypad').hidden = false; $('pin-dots').hidden = false; $('manage-code').hidden = true; $('manage-qr').hidden = true; $('manage-typed').hidden = true;
    var pad = $('keypad'); pad.textContent = '';
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].forEach(function (key) {
      var b = node('button', key === 'OK' ? 'key go' : 'key', key);
      if (key === '⌫') b.setAttribute('aria-label', 'Delete last digit');
      b.onclick = function () {
        if (pinWaiting) return;
        if (key === '⌫') pinSoFar = pinSoFar.slice(0, -1);
        else if (key === 'OK') { if (purpose === 'screen') unlockScreen(); else askForCode(); return; }
        else if (pinSoFar.length < 8) pinSoFar += key;
        drawPin();
      };
      pad.appendChild(b);
    });
    $('manage-dialog').hidden = false; pad.firstChild.focus();
  }
  function openManage() { openKeypad('phone'); }
  function askForCode() {
    if (pinSoFar.length < 4) { $('manage-note').textContent = 'A PIN is at least four digits.'; return; }
    var session = pinSession; pinWaiting = true; $('manage-note').textContent = 'Checking…';
    post('/api/owner-code', { pin: pinSoFar }, function (status, data) {
      if (session !== pinSession) return;
      pinWaiting = false;
      pinSoFar = ''; drawPin();
      if (status !== 200) { $('manage-note').textContent = data.error || 'Can’t reach the server. Try again.'; return; }
      var at = phoneAddress(), qr = at.link ? qrNode(at.link + '/setup#code=' + String(data.code).replace(/-/g, ''), 'QR code that opens the setup page with this code') : null;
      $('keypad').hidden = true; $('pin-dots').hidden = true; $('close-manage').focus();
      $('manage-qr').textContent = ''; if (qr) $('manage-qr').appendChild(qr); $('manage-qr').hidden = !qr;
      $('manage-title').textContent = qr ? 'Point your phone’s camera at this code' : 'On your phone, open ' + bare(at.typed || location.origin) + '/setup';
      $('manage-note').textContent = qr ? 'It opens the setup page on your phone. It works once, for ten minutes.' : 'Enter this code there. It works once, for ten minutes.';
      $('manage-typed').textContent = qr ? 'No camera? Open ' + bare(at.typed || at.link) + '/setup and enter the code.' : ''; $('manage-typed').hidden = !qr;
      $('manage-code').textContent = data.code; $('manage-code').hidden = false;
    });
  }
  function closeManage() {
    if ($('manage-dialog').hidden) return;
    pinSession++; $('manage-dialog').hidden = true; pinSoFar = ''; $('manage-code').textContent = ''; $('manage-qr').textContent = '';
    if (pinOpener && document.body.contains(pinOpener)) pinOpener.focus();
  }
  var shownView = prefs.calendarView, shownSize = prefs.textSize;
  function applyPrefs() {
    themeChoice = prefs.appearance;
    // Only a household with a play page gives up selecting the clock's digits (style.css, the hold below).
    var clock = document.querySelector('.clock');
    if (clock && playPage()) {
      clock.setAttribute('data-play', ''); clock.setAttribute('role','button'); clock.setAttribute('tabindex','0');
      clock.setAttribute('aria-description','Hold Enter or Space for three seconds to open the play page');
    } else if (clock && clock.hasAttribute('data-play')) {
      ['data-play','role','tabindex','aria-description'].forEach(function (name) { clock.removeAttribute(name); });
    }
    // A different view of the calendar starts again from tomorrow, and so does a different text size, since the agenda's
    // pages were found by laying it out at the old one.
    if (prefs.calendarView !== shownView || prefs.textSize !== shownSize) { shownView = prefs.calendarView; shownSize = prefs.textSize; page = 0; agendaStarts = [0]; }
    // Text size is one number in style.css (--ts), set on the root so every rule that reads it follows; the rows are
    // measured again by the render below, so Today, the days and the lists fit whole rows at the new size.
    document.documentElement.setAttribute('data-text', prefs.textSize);
    if (mode === 'photos' && slideInterval !== prefs.photoEvery) restartSlideTimer();
    // Every time on the wall follows the clock setting, so a change redraws everything, not only the sky.
    $('mornings-note').textContent = 'Shows the calendar instead of photos from ' + clockTime(new Date(2000, 0, 1, 4)) + ' until the time you\u00a0pick.';
    renderSettings(); render();
  }
  // A tap applies at once and saves in the background; if the server cannot be reached the choice is put back.
  function saveSetting(key, value) {
    var before = prefs[key];
    if (before === value) return;
    prefs[key] = value; applyPrefs();
    var xhr = new XMLHttpRequest(), change = {}; change[key] = value;
    xhr.open('POST', '/api/settings'); xhr.timeout = 15000;
    xhr.setRequestHeader('X-Gingham', '1'); xhr.setRequestHeader('Content-Type', 'application/json');
    function failed() { prefs[key] = before; applyPrefs(); toast('Couldn’t save that setting. The frame’s server isn’t answering.', false); }
    xhr.onload = function () { if (xhr.status === 200) { try { prefs = withDefaults(JSON.parse(xhr.responseText)); } catch (e) {} applyPrefs(); } else failed(); };
    xhr.onerror = xhr.ontimeout = failed; xhr.send(JSON.stringify(change));
  }
  function loadSettings() { get('/api/settings', function (data) { if (data.rest) { prefs = withDefaults(data); applyPrefs(); } }, function () {}); }
  // Where the frame settles when no one is using it: the week on a morning if that is set, otherwise the chosen view.
  function restingView() {
    // A running timer holds its view, as a list holds the screen while cooking: the time left stays readable across the room.
    if (timerRunning()) return 'screen';
    var hour = now().getHours(), morning = prefs.mornings && hour >= 4 && hour < prefs.mornings;
    return prefs.rest === 'photos' && photos.length && !morning && !query.nophotos ? 'photos' : 'calendar';
  }

  /* ---------- Checking things off ---------- */
  // A tap marks the chore done at once but nothing is sent for ten seconds, so Undo is a true undo
  // even for repeating chores (which Todoist cannot un-complete back to the same date).
  function toggleTask(task) {
    if (pending[task.id]) { if (undo && undo.task.id === task.id) cancelUndo(); return; }
    if (undo) commit();
    dropScreenUndo();
    pending[task.id] = true;
    undo = { task: task, timer: setTimeout(commit, UNDO_MS) };
    if (listOf(task.project).kid) cheer();
    toast('Checked off “' + cleanTitle(task.title) + '”', true);
    render();
  }
  var CHEERS = ['🎉', '⭐️', '🚀', '🦖', '🏆'], cheerTimer = null;
  function cheer() {
    var el = $('cheer');
    el.textContent = CHEERS[Math.floor(Math.random() * CHEERS.length)];
    el.className = 'cheer on'; clearTimeout(cheerTimer);
    cheerTimer = setTimeout(function () { el.className = 'cheer'; }, 1100);
  }
  function cancelUndo() { clearTimeout(undo.timer); delete pending[undo.task.id]; undo = null; $('toast').hidden = true; render(); }
  function commit() {
    var task = undo.task; clearTimeout(undo.timer); undo = null; $('toast').hidden = true;
    var xhr = new XMLHttpRequest(); xhr.open('POST', '/api/tasks/' + encodeURIComponent(task.id) + '/close'); xhr.timeout = 45000;
    xhr.setRequestHeader('X-Gingham', '1');
    function failed() { delete pending[task.id]; toast('Couldn’t check that off. “' + cleanTitle(task.title) + '” is still on the list.', false); render(); }
    xhr.onload = function () { if (xhr.status === 200 || xhr.status === 404) loadTasks(function () { delete pending[task.id]; }); else failed(); };
    xhr.onerror = xhr.ontimeout = failed; xhr.send();
  }
  var toastTimer = null;
  function toast(text, canUndo) {
    if (!$('stop-chime').hidden) stopChime();
    $('toast-text').textContent = text; $('toast-undo').hidden = !canUndo; $('toast').hidden = false;
    clearTimeout(toastTimer); if (!canUndo) toastTimer = setTimeout(function () { $('toast').hidden = true; }, 6000);
  }

  /* ---------- Event detail ---------- */
  function openEvent(event, from) {
    previousFocus = from; var c = calendarOf(event.calendar), start = parse(event.start), end = parse(event.end), when;
    if (event.allDay) { var lastDay = addDays(end, -1); when = shortDay(start) + (sameDay(start, lastDay) ? ', all day' : ' to ' + shortDay(lastDay)); }
    else when = shortDay(start) + ', ' + clockTime(start) + ' to ' + (sameDay(start, end) ? '' : shortDay(end) + ', ') + clockTime(end);
    var label = $('event-calendar'), dot = node('i'); dot.style.backgroundColor = c.color; label.textContent = c.name; label.insertBefore(dot, label.firstChild);
    $('event-title').textContent = event.title; $('event-title').className = event.title.length > 60 ? 'long' : ''; $('event-time').textContent = when; $('event-location').textContent = event.location || '';
    $('event-dialog').hidden = false;
    var detail = $('event-dialog').querySelector('.dialog');
    detail.scrollTop = 0;
    if (detail.scrollHeight > detail.clientHeight) { detail.setAttribute('tabindex','0'); detail.focus(); }
    else { detail.removeAttribute('tabindex'); $('close-dialog').focus(); }
  }
  function closeEvent() {
    if ($('event-dialog').hidden) return;
    $('event-dialog').hidden = true;
    if (previousFocus && document.body.contains(previousFocus)) previousFocus.focus();
    else ($('day-dialog').hidden ? $('tab-calendar') : $('close-day')).focus();
    previousFocus = null;
  }

  /* ---------- Day sheet ---------- */
  // Everything on one day, reached from any "and N more". The sheet is drawn again on every render while it is open, so
  // a chore checked off in it shows its check, a second tap is a visible undo, and the minute's refresh reaches it too.
  var sheetDay = null, sheetOpener = null;
  function openDay(day) {
    sheetOpener = document.activeElement; sheetDay = day; fillDay();
    $('day-dialog').hidden = false; $('day-list').scrollTop = 0; fadeIfScrolls($('day-list')); $('close-day').focus();
  }
  function fillDay() {
    var day = sheetDay, isToday = sameDay(day, now()), list = $('day-list');
    var isTomorrow = sameDay(day, addDays(startOfDay(now()), 1));
    // Redrawing replaces the rows, so the one that had focus hands it to its replacement.
    var rows = list.children, focused = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i] === document.activeElement) focused = i;
    $('day-eyebrow').textContent = isToday ? 'Today' : isTomorrow ? 'Tomorrow' : DAYS[day.getDay()];
    $('day-title').textContent = (isToday || isTomorrow ? DAYS[day.getDay()] + ', ' : '') + MONTHS[day.getMonth()] + ' ' + day.getDate();
    var scroll = list.scrollTop; list.textContent = '';
    itemsFor(day, isToday).forEach(function (item) { list.appendChild(itemNode(item, isToday)); });
    list.scrollTop = scroll; fadeIfScrolls(list);
    if (focused >= 0 && list.children[Math.min(focused, list.children.length - 1)]) list.children[Math.min(focused, list.children.length - 1)].focus();
  }
  function closeDay() {
    if ($('day-dialog').hidden) return;
    $('day-dialog').hidden = true; sheetDay = null;
    (sheetOpener && document.body.contains(sheetOpener) ? sheetOpener : $('tab-calendar')).focus();
  }

  /* ---------- Photos ---------- */
  // Photos is a view on the right like the calendar and the lists: the left panel stays, and so does the dock.
  // After five quiet minutes the frame opens it on its own. Order is shuffled so nothing repeats until all have shown.
  function draw(deck) {
    if (!deck.items.length) {
      var a = photos.slice(), last = slideSeen[slideSeen.length - 1];
      for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), x = a[i]; a[i] = a[j]; a[j] = x; }
      if (last && a.length > 1 && a[a.length - 1].url === last.url) a.unshift(a.pop());
      deck.items = a;
    }
    return deck.items.pop();
  }
  function photoWhen(taken) {
    if (!taken) return '';
    var d = parse(taken), today = now();
    if (d.getMonth() === today.getMonth() && d.getDate() === today.getDate() && d.getFullYear() < today.getFullYear()) return 'This day in ' + d.getFullYear();
    return MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }
  // A three-colour matte from a tiny sample. The same photograph is never composited a second time at wall size.
  function photoMatte(img) {
    try {
      var tile = node('canvas'); tile.width = 12; tile.height = 9;
      var ctx = tile.getContext('2d');
      ctx.drawImage(img, 0, 0, 12, 9);
      var pixels = ctx.getImageData(0, 0, 12, 9).data, stops = [];
      for (var band = 0; band < 3; band++) {
        var sum = [0, 0, 0];
        for (var i = 0; i < 36; i++) for (var k = 0; k < 3; k++) sum[k] += pixels[4 * (36 * band + i) + k] / 36;
        stops.push(rgb(sum));
      }
      return 'linear-gradient(' + stops.join(',') + ')';
    } catch (e) { return 'none'; } // a surface-coloured surround if pixels are unavailable
  }
  var slideRequest = 0, slideInterval = 0, visiblePhoto = '';
  function showSlide(step) {
    if (!photos.length) return;
    var photo;
    if (step < 0) { if (slideAt <= 0) return; slideAt--; photo = slideSeen[slideAt]; }
    else if (slideAt < slideSeen.length - 1) { slideAt++; photo = slideSeen[slideAt]; }
    else { photo = draw(slideDeck); slideSeen.push(photo); if (slideSeen.length > 50) slideSeen.shift(); slideAt = slideSeen.length - 1; }
    var request = ++slideRequest, loader = new Image();
    $('photo-prev').disabled = slideAt <= 0;
    $('photo-error').hidden = true;
    $('photo-card').setAttribute('aria-label', photos.length === 1 ? 'Family photo' : 'Next photo');
    if (visiblePhoto === photo.url) return;
    loader.onload = function () {
      if (request !== slideRequest) return;
      var back = slideFront === 'a' ? 'b' : 'a';
      $('slide-' + back).src = photo.url; $('slide-' + back).className = 'slide on'; $('slide-' + slideFront).className = 'slide';
      $('slide-fill').style.backgroundImage = photoMatte(loader); slideFront = back;
      visiblePhoto = photo.url; $('photo-when').textContent = photoWhen(photo.taken);
    };
    loader.onerror = function () {
      if (request !== slideRequest) return;
      if (visiblePhoto) {
        slideSeen = slideSeen.filter(function (p) { return p.url !== photo.url; });
        slideAt = slideSeen.map(function (p) { return p.url; }).lastIndexOf(visiblePhoto);
        $('photo-prev').disabled = slideAt <= 0;
        toast('Couldn’t load that photo', false); return;
      }
      $('photo-error').textContent = 'Can’t load this photo. Tap to try again.';
      $('photo-error').hidden = false;
      $('photo-card').disabled = false; $('photo-card').setAttribute('aria-label', 'Retry photo');
    };
    loader.src = photo.url;
  }
  function restartSlideTimer() {
    clearInterval(slideTimer); slideInterval = prefs.photoEvery;
    if (photos.length > 1) slideTimer = setInterval(function () { showSlide(1); }, slideInterval * 1000);
  }
  function startSlides() {
    var single = photos.length < 2;
    $('photo-prev').hidden = $('photo-next').hidden = single;
    $('photo-card').disabled = single;
    showSlide(1); restartSlideTimer();
  }
  function stopSlides() { slideRequest++; clearInterval(slideTimer); slideTimer = null; }

  /* ---------- Data ---------- */
  function loadCalendar() {
    var today = startOfDay(now()), key = iso(today);
    get('/api/calendar?from=' + key + '&to=' + iso(addDays(today, WINDOW_DAYS)), function (data) {
      if (!data.events || !data.calendars) { calProblem = true; render(); return; }
      if (loadedDay !== key) page = 0;
      // Maps locations arrive as "Place\nStreet, City, State ZIP, Country": the panel shows the place, the dialog all of it.
      data.events.forEach(function (e) { e.title = tidy(e.title); e.location = tidy(e.location).replace(/,? *United States$/, ''); });
      cal = data; loadedDay = key; calProblem = false; render();
    }, function () { calProblem = true; if (cal && loadedDay !== key) cal = null; render(); });
  }
  function loadTasks(after) {
    get('/api/tasks', function (data) { if (data.tasks) { tasks = data; tasksProblem = false; } if (after) after(); render(); },
      function () { tasksProblem = true; if (after) after(); render(); });
  }
  function loadHousehold() {
    get('/api/household', function (data) {
      if (!data.timezone) return;
      var changed = data.timezone !== household.timezone;
      var wasNew = firstRun; firstRun = data.needsSetup ? { address: data.address || '', named: data.named || '' } : null;
      if (firstRun && !wasNew) firstRunStep();
      if (!firstRun && wasNew) { loadCalendar(); loadTasks(); loadWeather(); loadPhotos(); }
      var countryChanged = (data.country || '') !== (household.country || '');
      household = { name: data.name || '', timezone: data.timezone, place: data.place || '', country: data.country || '', south: !!data.south, address: data.address || '', named: data.named || '' };
      countdowns = data.countdowns || []; if (countryChanged) applyPrefs(); else renderToday();
      if (household.name) document.title = household.name;
      try { localStorage.setItem('frame.household', JSON.stringify(household)); } catch (e) {}
      if (changed) { location.reload(); return; }
      $('sun-note').textContent = 'Both follow sunrise and sunset' + (household.place ? ' in ' + household.place : '') + '; brightness lifts at a touch.';
    }, function () {});
  }
  // Weather is asked for every fifteen minutes, which is too long to sit on an answer that was already old: after
  // a power cut the frame boots with no clock, nothing secure connects until the network sets it, and the first
  // answers come from what was kept. An old answer is tried again in a minute.
  var weatherRetry = null, weatherProblem = false, photosProblem = false;
  function loadWeather() {
    get('/api/weather', function (data) {
      weatherProblem = false; weather = data; render();
      clearTimeout(weatherRetry); if (data.stale) weatherRetry = setTimeout(loadWeather, 60000);
    }, function () {
      if (weather) weather.stale = true;
      weatherProblem = true; render();
      clearTimeout(weatherRetry); weatherRetry = setTimeout(loadWeather, 60000);
    });
  }
  function loadPhotos() {
    get('/api/photos', function (data) {
      var before = photos.map(function (p) { return p.url; }).join();
      photosProblem = false; photos = data.photos || []; photoInfo = data;
      if (photos.map(function (p) { return p.url; }).join() !== before) {
        slideRequest++; slideDeck.items = []; slideSeen = []; slideAt = -1;
        if (!photos.some(function (p) { return p.url === visiblePhoto; })) {
          visiblePhoto = ''; $('photo-when').textContent = ''; $('slide-fill').style.backgroundImage = '';
          ['slide-a','slide-b'].forEach(function (id) { $(id).className = 'slide'; $(id).removeAttribute('src'); });
        }
        if (mode === 'photos') { if (photos.length) startSlides(); else setMode('calendar'); }
      }
      renderTabs(); renderNotice();
    }, function () { photosProblem = true; renderNotice(); });
  }

  /* ---------- Wiring ---------- */
  $('tab-calendar').onclick = function () { setMode('calendar'); };
  $('photo-next').onclick = function () { showSlide(1); restartSlideTimer(); };
  $('photo-prev').onclick = function () { showSlide(-1); restartSlideTimer(); };
  $('photo-card').onclick = function () {
    if (!$('photo-error').hidden) { slideAt--; startSlides(); return; }
    if (photos.length > 1) $('photo-next').onclick();
  };
  $('close-day').onclick = closeDay;
  $('day-dialog').onclick = function (e) { if (e.target === $('day-dialog')) closeDay(); };
  function navigateCalendar(to) {
    if (to === 'next') pageNext();
    else if (page > 0) { page = to === 'today' ? 0 : page - 1; renderStrip(); }
  }
  $('previous').onclick = function () { navigateCalendar('previous'); };
  $('next').onclick = function () { navigateCalendar('next'); };
  $('back-today').onclick = function () { navigateCalendar('today'); };
  $('toast-undo').onclick = function () { if (undo) cancelUndo(); else if (screenUndo) screenUndo.run(); };
  $('screen-manage').onclick = function () { if (manage) lockScreen(); else openScreenPin(); };
  $('screen-chime').onclick = testChime; $('stop-chime').onclick = stopChime;
  $('close-dialog').onclick = closeEvent;
  $('close-legend').onclick = closeLegend;
  $('legend-dialog').onclick = function (e) { if (e.target === $('legend-dialog')) closeLegend(); };
  $('event-dialog').onclick = function (e) { if (e.target === $('event-dialog')) closeEvent(); };
  $('settings-button').onclick = function () { setMode(mode === 'settings' ? 'calendar' : 'settings'); };
  document.addEventListener('keydown', function (e) {
    lastTouch = Date.now();
    var modal = ['event-dialog','day-dialog','legend-dialog','add-dialog','manage-dialog'].filter(function (id) { return !$(id).hidden; })[0];
    if (e.key === 'Escape') {
      if (modal) { e.preventDefault(); ({'event-dialog':closeEvent,'day-dialog':closeDay,'legend-dialog':closeLegend,'add-dialog':closeAdd,'manage-dialog':closeManage})[modal](); }
      else if (mode !== 'calendar') { setMode('calendar'); $('tab-calendar').focus(); }
    }
    if (e.key === 'Tab' && modal) {
      var controls = Array.prototype.filter.call($(modal).querySelectorAll('button,input,[tabindex="0"]'), function (el) {
        return !el.disabled && el.getClientRects().length;
      });
      var i = controls.indexOf(document.activeElement);
      if (controls.length && (i < 0 || (e.shiftKey ? i === 0 : i === controls.length - 1))) {
        e.preventDefault(); controls[e.shiftKey ? controls.length - 1 : 0].focus();
      }
    }
    if (modal === 'manage-dialog' && !$('keypad').hidden && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var key = e.key === 'Backspace' ? 9 : e.key === '0' ? 10 : /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
      if (key >= 0) { e.preventDefault(); $('keypad').children[key].click(); $('keypad').lastChild.focus(); }
    }
  });

  // A horizontal drag belongs to the page, not the button it began on. Leave vertical pans to the browser.
  function onSwipe(el, left, right) {
    var start = null, blockClick = false;
    function begin(x, y, id) { start = { x:x, y:y, id:id }; blockClick = false; }
    function end(x, y, id) {
      if (!start || start.id !== id) return;
      var dx = x - start.x, dy = y - start.y; start = null;
      if (Math.abs(dx) < 90 || Math.abs(dx) < Math.abs(dy) * 2) return;
      blockClick = true; (dx < 0 ? left : right)();
    }
    el.addEventListener('click', function (e) {
      if (blockClick && e.detail) { e.preventDefault(); e.stopImmediatePropagation(); blockClick = false; }
    }, true);
    if (window.PointerEvent) {
      el.addEventListener('pointerdown', function (e) {
        if (!e.isPrimary || e.button !== 0) { start = null; return; }
        begin(e.clientX, e.clientY, e.pointerId);
        if (el === $('photo-card') && document.body.hasAttribute('data-rest')) { start = null; blockClick = true; }
      });
      el.addEventListener('pointermove', function (e) {
        if (start && e.buttons && e.pointerId === start.id && Math.abs(e.clientX - start.x) > 16 &&
            el.setPointerCapture && !(el.hasPointerCapture && el.hasPointerCapture(e.pointerId))) el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointerup', function (e) { end(e.clientX, e.clientY, e.pointerId); });
      el.addEventListener('pointercancel', function () { start = null; });
    } else {
      el.addEventListener('touchstart', function (e) { if (e.touches.length === 1) begin(e.touches[0].clientX, e.touches[0].clientY); else start = null; }, {passive:true});
      el.addEventListener('touchend', function (e) { end(e.changedTouches[0].clientX, e.changedTouches[0].clientY); }, {passive:true});
      el.addEventListener('touchcancel', function () { start = null; });
    }
  }
  function laterDays() { if (cal && !$('next').disabled) $('next').click(); }
  function earlierDays() { if (cal && !$('previous').disabled) $('previous').click(); }
  onSwipe($('strip'), laterDays, earlierDays);
  onSwipe($('agenda'), laterDays, earlierDays);
  onSwipe($('photo-card'), function () { if (photos.length > 1) $('photo-next').click(); }, function () { if (photos.length > 1) $('photo-prev').click(); });
  // Anything that scrolls fades at the bottom until it has been scrolled to the end.
  $('tabs').addEventListener('scroll', clipTabs, { passive: true });
  [$('list-body'), $('day-list'), document.querySelector('.settings-card')].forEach(function (box) {
    box.addEventListener('scroll', function () { fadeIfScrolls(box); }, { passive: true });
  });

  $('manage-button').onclick = openManage; $('close-manage').onclick = closeManage;
  $('list-add').onclick = openAdd; $('add-go').onclick = submitAdd; $('close-add').onclick = closeAdd;
  $('add-input').onkeydown = function (e) { if (!e.isComposing && (e.key === 'Enter' || e.keyCode === 13)) { e.preventDefault(); submitAdd(); } };
  // Pressing Add must not take focus from the box, or the keyboard drops between every item.
  $('add-go').onmousedown = function (e) { e.preventDefault(); };
  // The play page (DESIGN.md → "A play page, for one household"). A household whose settings.json names one can open
  // it full screen by holding the clock for three seconds; nothing else on the wall knows it exists, and for every
  // other household holding the clock does nothing at all. A tap, a scroll, a second finger or letting go early ends
  // the hold. Gingham's app opens the page itself (the address comes from the server, never from this page) and brings
  // the wall back after a few minutes untouched; any other browser simply goes there, in this tab.
  var PLAY_HOLD_MS = 3000, PLAY_CUE_MS = 1000, PLAY_SLOP = 24, playHold = null;
  function playPage() { var p = prefs.playPage; return p && typeof p.url === 'string' && /^https:\/\//i.test(p.url) ? p : null; }
  function endPlayHold() {
    if (playHold) { clearTimeout(playHold.cue); clearTimeout(playHold.done); playHold = null; }
    if (clockBox.hasAttribute('data-hold')) clockBox.removeAttribute('data-hold');
  }
  function startPlayHold(x, y) {
    endPlayHold();
    if (!playPage()) return;
    playHold = {x: x, y: y,
      cue: setTimeout(function playCue() { clockBox.setAttribute('data-hold', ''); }, PLAY_CUE_MS),
      done: setTimeout(function playHeld() { endPlayHold(); openPlayPage(); }, PLAY_HOLD_MS)};
  }
  function movePlayHold(x, y) { if (playHold && (Math.abs(x - playHold.x) > PLAY_SLOP || Math.abs(y - playHold.y) > PLAY_SLOP)) endPlayHold(); }
  function openPlayPage() {
    var p = playPage();
    if (!p) return;
    try { if (typeof fully === 'object' && fully && typeof fully.openPlayPage === 'function') { fully.openPlayPage(); return; } } catch (e) {}
    location.assign(p.url);
  }
  var clockBox = document.querySelector('.clock');
  clockBox.addEventListener('keydown', function (e) {
    if (!playPage() || (e.key !== ' ' && e.key !== 'Enter')) return;
    e.preventDefault(); if (!e.repeat) startPlayHold(0, 0);
  });
  clockBox.addEventListener('keyup', endPlayHold);
  clockBox.addEventListener('blur', endPlayHold);
  clockBox.addEventListener('touchstart', function (e) { if (e.touches.length === 1) startPlayHold(e.touches[0].clientX, e.touches[0].clientY); else endPlayHold(); }, { passive: true });
  clockBox.addEventListener('touchmove', function (e) { if (e.touches.length !== 1) endPlayHold(); else movePlayHold(e.touches[0].clientX, e.touches[0].clientY); }, { passive: true });
  clockBox.addEventListener('touchend', endPlayHold, { passive: true });
  clockBox.addEventListener('touchcancel', endPlayHold, { passive: true });
  clockBox.addEventListener('mousedown', function (e) { if (e.button === 0) startPlayHold(e.clientX, e.clientY); });
  clockBox.addEventListener('mousemove', function (e) { movePlayHold(e.clientX, e.clientY); });
  clockBox.addEventListener('mouseup', endPlayHold); clockBox.addEventListener('mouseleave', endPlayHold);
  // Half a second into a press the browser offers its own long press (a menu, a selection), which would cancel the
  // touch; a household with a play page is holding for something else.
  clockBox.addEventListener('contextmenu', function (e) { if (playPage()) e.preventDefault(); });

  function touched() {
    lastTouch = Date.now();
    if (document.body.hasAttribute('data-rest')) document.body.removeAttribute('data-rest');
  }
  document.addEventListener('pointerdown', touched, {passive:true});
  document.addEventListener('wheel', touched, {passive:true});
  document.addEventListener('touchstart', touched, { passive: true }); document.addEventListener('mousedown', touched); document.addEventListener('keydown', touched);

  var lastMinute = -1;
  setInterval(function () {
    var t = now(), idle = Date.now() - lastTouch, busy = dialogOpen() || !!undo || !!screenUndo || installing();
    tickSky(); watchTimeUp();
    if (t.getMinutes() !== lastMinute) {
      lastMinute = t.getMinutes();
      if (loadedDay && loadedDay !== iso(t)) loadCalendar(); // midnight: slide the whole window forward
      if (screen && screen.day !== iso(t)) loadRewards();    // and a new day of screen time, which the server starts
      render();
    }
    renderScreen();
    // Quiet for two minutes: a list, Settings or a paged-ahead week goes back to this week. Quiet for the time set in
    // Settings: the resting view (photos, or the week on a morning), which also follows the morning hours as they pass.
    // An open day or event used to suspend every timer, so the frame could sit on a dialog all night.
    if (idle > HOME_AFTER_MS && dialogOpen()) { closeEvent(); closeDay(); closeManage(); closeAdd(); closeLegend(); lockScreen(); busy = !!undo || !!screenUndo || installing(); }
    // While a timer runs, "home" is screen time rather than this week.
    var onList = mode.indexOf('list:') === 0, hold = onList ? LIST_AFTER_MS : HOME_AFTER_MS, home = timerRunning() ? 'screen' : 'calendar';
    if (!busy && idle > hold && mode !== 'photos' && (home === 'screen' ? mode !== 'screen' : mode !== 'calendar' || page !== 0)) { page = 0; setMode(home); }
    if (!busy && idle > Math.max(prefs.restAfter * 60000, onList ? LIST_AFTER_MS : 0) && (mode !== restingView() || page !== 0)) { page = 0; setMode(restingView()); }
    // Photo mode goes bare a few seconds after the last touch, however it was reached: nobody wants a shrunken photo
    // with a dock under it, and the dock is only there to leave by. A touch brings it back. Night: dim rather than
    // dark, since the clock and the weather are exactly what a 1 AM or 6 AM glance wants.
    var resting = !busy && mode === 'photos' && idle > PHOTO_CHROME_MS;
    if (resting !== document.body.hasAttribute('data-rest')) { if (resting) document.body.setAttribute('data-rest', ''); else document.body.removeAttribute('data-rest'); }
    setBrightness(t, idle);
    // Without a backlight to dim, night is a black veil over the whole screen; with one, the backlight does the work.
    var hour = t.getHours() + t.getMinutes() / 60, night = hour >= 22.5 || hour < 6;
    var dim = night && idle > 120000 && !screenBridge() && prefs.screen !== 'bright' ? '0.4' : '0';
    if ($('nightfall').style.opacity !== dim) $('nightfall').style.opacity = dim;
  }, 1000);

  // ?tab=Grocery opens straight to a list, e.g. for a second screen by the pantry.
  if (query.tab) { mode = 'list:' + query.tab; $('view-calendar').hidden = true; $('view-list').hidden = false; }
  // Layout is measured to fit whole items, so measure again once the web fonts have arrived.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { render(); });
  renderSettings(); render(); loadHousehold(); loadSettings(); loadCalendar(); loadTasks(); loadWeather(); loadPhotos(); loadUpdates(); loadRewards(); pollInstall();
  setInterval(loadUpdates, 600000); setInterval(loadHousehold, 600000); setInterval(loadCalendar, 60000); setInterval(loadTasks, 60000); setInterval(loadWeather, 900000); setInterval(loadPhotos, 60000); setInterval(loadSettings, 60000); setInterval(loadRewards, 60000);
  window.addEventListener('online', function () { loadCalendar(); loadTasks(); loadWeather(); loadRewards(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { loadCalendar(); loadTasks(); } });
})();
