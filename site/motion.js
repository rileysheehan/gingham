/* Positions are fractions of the day. Velocity is measured in days per second.
   The elastic travel belongs to the handle only. The clock never leaves Thursday. */
const stops = [420, 720, 1020, 1230];
const span = stops.at(-1) - stops[0];
const fraction = minutes => (minutes - stops[0]) / span;
const points = stops.map(fraction);
const bound = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));
const nearest = x => points.reduce((best, p, i) =>
  Math.abs(p - x) < Math.abs(points[best] - x) ? i : best, 0);
function rubber(x) {
  const extra = x - bound(x);
  return bound(x) + extra * .53 / (1 + Math.abs(extra) * 6.7);
}
function destination(x) {
  const stop = points[nearest(x)];
  return Math.abs(x - stop) < .083 ? stop : bound(Math.round(x * 162) / 162);
}
function integrate(body, elapsed) {
  // Small substeps keep the spring stable even after a skipped animation frame.
  const steps = Math.ceil(elapsed / .006);
  for (let i = 0, dt = elapsed / steps; i < steps; i++) {
    if (body.target == null) {
      body.v *= Math.exp(-5.6 * dt);
      body.x += body.v * dt;
      if (body.x <= 0 || body.x >= 1) {
        body.target = bound(body.x);
        body.v = bound(body.v, -1.75, 1.75);
      } else if (Math.abs(body.v) < .34) {
        body.target = destination(body.x + body.v / 5.6);
      }
    } else {
      const outside = body.x < 0 || body.x > 1;
      const k = outside ? 390 : 204;
      const damping = outside ? 22 : 24;
      body.v += (k * (body.target - body.x) - damping * body.v) * dt;
      body.x += body.v * dt;
    }
  }
  if (body.target != null && Math.abs(body.x-body.target) < .00025 && Math.abs(body.v) < .004) {
    body.x = body.target;
    body.v = 0;
    return true;
  }
  return false;
}

function wireTime({slider, quiet, draw, initial, dialog}) {
  const stage = document.querySelector('.kitchen-day');
  const camera = stage.querySelector('.camera');
  const body = {x:points[initial], v:0, target:null};
  let pointer, frame = 0, lastFrame, rect, lastY, travel = 0, snapTimer, scrollFrame;
  const value = () => bound(body.x);
  function paint(sync = true) {
    draw(body.x);
    if (sync && travel) {
      lastY = Math.round(value() * travel);
      if (window.scrollY !== lastY) window.scrollTo(0, lastY);
    }
  }
  function cancel() {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(scrollFrame);
    clearTimeout(snapTimer);
    frame = scrollFrame = 0;
    body.v = 0;
    body.target = null;
  }
  function tick(now) {
    const done = integrate(body, bound((now - lastFrame) / 1000, .001, .045));
    lastFrame = now;
    paint();
    frame = done ? 0 : requestAnimationFrame(tick);
  }
  function animate() {
    cancelAnimationFrame(frame);
    lastFrame = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function go(index, immediate = false) {
    cancel();
    body.target = points[bound(index,0,3)];
    if (quiet.matches || immediate) {
      body.x = body.target;
      paint();
    } else animate();
  }
  function step(dir) {
    const x = frame && body.target != null ? body.target : value();
    const index = dir > 0 ? points.findIndex(p=>p>x+.0005) :
      points.reduce((n,p,i)=>p<x-.0005 ? i:n,-1);
    go(index === -1 && dir > 0 ? 3 : Math.max(0,index));
  }
  document.querySelectorAll('[data-time]').forEach(b=>b.onclick=()=>go(stops.indexOf(+b.dataset.time)));
  slider.onkeydown = e => {
    switch (e.key) {
      case 'Home': go(0); break;
      case 'End': go(3); break;
      case 'ArrowRight': case 'ArrowUp': step(1); break;
      case 'ArrowDown': case 'ArrowLeft': step(-1); break;
      default: return;
    }
    e.preventDefault();
  };
  const read = e => (e.clientX - rect.left) / rect.width;
  function move(e) {
    if (!pointer || e.pointerId !== pointer.id) return;
    const raw = read(e) + pointer.offset;
    if (pointer.raw === raw) return;
    pointer.raw = raw;
    body.x = quiet.matches ? points[nearest(raw)] : rubber(raw);
    const samples = pointer.samples;
    samples.push([e.timeStamp,body.x]);
    while (samples.length > 2 && e.timeStamp - samples[0][0] > 85) samples.shift();
    if (!frame) frame = requestAnimationFrame(()=>{ frame=0; paint() });
  }
  slider.onpointerdown = e => {
    if (pointer || !e.isPrimary || e.button !== 0) return;
    cancel();
    slider.focus({preventScroll:true});
    slider.setPointerCapture(e.pointerId);
    rect = slider.getBoundingClientRect();
    pointer = {id:e.pointerId, samples:[], offset:0};
    // Grabbing the knob itself moves it from where it is, not from under the finger.
    const x = read(e);
    if (Math.abs(x-value()) * rect.width < 20) pointer.offset = value() - x;
    slider.classList.add('dragging');
    move(e);
  };
  function release(e) {
    if (!pointer || e.pointerId !== pointer.id) return;
    if (e.type === 'pointerup') move(e);
    const samples = pointer.samples, first = samples[0], last = samples.at(-1);
    const flick = e.type === 'pointerup' && e.timeStamp - last[0] < 75 && last[0] > first[0];
    pointer = null;
    slider.classList.remove('dragging');
    cancel();
    if (quiet.matches) {go(nearest(body.x),true);return}
    body.v = flick ? bound((last[1]-first[1]) * 1000 / Math.max(16,last[0]-first[0]),-3.1,3.1) : 0;
    if (body.x <= 0 || body.x >= 1) {
      body.target = value();
      body.v = bound(body.v,-.9,.9);
    } else if (Math.abs(body.v)<.34) body.target = destination(body.x + body.v/5.6);
    paint();
    animate();
  }
  slider.onpointermove = move;
  slider.onpointerup = slider.onpointercancel = slider.onlostpointercapture = release;
  function follow() {
    if (!travel || dialog.open || pointer || Math.abs(lastY-window.scrollY)<1.1) return;
    cancel();
    scrollFrame = requestAnimationFrame(()=>{
      scrollFrame = 0;
      body.x = bound(window.scrollY/travel);
      lastY = window.scrollY;
      paint(false);
      // Let native touch and trackpad inertia finish before taking up the last few pixels.
      if (window.scrollY > 0 && window.scrollY < travel) snapTimer = setTimeout(()=>{
        const i = nearest(body.x);
        if (!dialog.open && Math.abs(body.x-points[i])<.044) go(i);
      },180);
    });
  }
  function measure() {
    travel = quiet.matches ? 0 : Math.max(0,stage.offsetHeight-camera.offsetHeight);
    if (travel && !dialog.open) body.x = bound(window.scrollY/travel);
    paint(false);
  }
  window.addEventListener('scroll',follow,{passive:true});
  window.addEventListener('resize',measure);
  quiet.addEventListener('change',()=>{
    cancel();
    body.x = points[nearest(body.x)];
    measure();
  });
  dialog.addEventListener('close',()=>{if (travel) follow()});
  measure();
  return {go,freeze(){cancel();body.x=value();paint(false)}};
}
