(() => {
  const $ = s => document.querySelector(s);
  const all = s => Array.from(document.querySelectorAll(s));
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const kitchen = $('.kitchen-day'), mount = $('.mini');
  const {wall, dialog, open} = wallDialog(mount);
  const notes = [
    {words:['Trash to the','curb before','school?'], view:'chores', task:'trash', name:'Chores'},
    {words:['Have we got','balloons for','Saturday?'], view:'grocery', task:'balloons', name:'Grocery'},
    {words:['Will you take','the books','back today?'], view:'family', task:'library-books', name:'Family'},
    {words:['Will you help','June pick','a book?'], view:'june', task:'pick-a-book', name:'June’s list'}
  ];
  notes.forEach(n=>n.ink=hand(n.words));
  const papers = all('.paper');
  const marks = all('[data-time]');
  const slider = $('#time'), knob = $('.knob'), output = $('output'), story = $('#story');
  const screen = $('.screen'), clock = $('.s-clock'), phase = clock.querySelector('span');
  const shone = $('.noon-light'), tint = $('.tint'), light = $('#shaft'), pool = $('#pool');
  const blue = $('#blue'), orb = $('#orb'), panel = $('.s-today');
  const event = $('.s-today .s-item.event'), title = event.querySelector('.s-title'), meta = event.querySelector('.s-meta');
  const lines = all('.s-dayline').map(el=>({
    dot:el.querySelector('.s-dl-now'), past:el.querySelector('.past'), next:el.querySelector('.s-dl-rule:not(.past)')
  }));
  const temps = $('.s-temp'), today = $('.s-todaylabel'), sun = $('.s-sunline'), trash = $('.s-today [data-task]');
  const events = [
    [480,'Before school','8 AM','School drop-off','#4a8fd9'],
    [510,'School drop-off','Now, until 8:30 AM','School drop-off','#4a8fd9'],
    [720,'At school','12 PM','Lunch','#3f9a6e'],
    [780,'Lunchtime','Now, until 1 PM','Lunch','#3f9a6e'],
    [1020,'After lunch','5 PM','Soccer practice','#d9782f'],
    [1170,'Soccer practice','Now, until 7:30 PM','Soccer practice','#d9782f'],
    [Infinity,'Tomorrow’s plans','12:30 PM','Early release','#4a8fd9']
  ];
  let active = -1, lastMinute = -1, lastEvent, highlighted;
  function setPaper(button,i) {
    const n = notes[i], done = wall.done.has(n.task);
    if (!button.hasAttribute('aria-label') || +button.dataset.note !== i) {
      button.dataset.note = i;
      button.querySelector('.writing').innerHTML = n.ink;
      button.querySelector('.doodle use').setAttribute('href','#art-'+i);
      if (!quiet.matches && lastMinute>=0) button.querySelector('.writing').animate(
        [{opacity:0,transform:'translateY(-6px)'},{opacity:1,transform:'none'}],
        {duration:240,easing:'cubic-bezier(.2,.8,.2,1)'});
    }
    button.classList.toggle('complete',done);
    button.classList.toggle('current',active===i);
    const action = (done ? 'View ' : 'Open ') + n.name;
    button.querySelector('.go span').textContent = action;
    button.setAttribute('aria-label',n.words.join(' ')+(done?' Done. ':' ')+action);
  }
  function refreshNotes() {
    // On the line the current slip trades places with the next errand.
    papers.forEach((paper,i)=>{
      const onLeft = active%2===0;
      const neighbor = active===3 ? 2 : active+1;
      setPaper(paper,(i===0)===onLeft ? active : neighbor);
    });
  }
  const format = t => (Math.floor(t/60)%12||12)+':'+String(t%60).padStart(2,'0')+(t<720?' AM':' PM');
  function draw(x) {
    const p = bound(x), t = Math.round(420 + p * span);
    knob.style.transform = 'translate3d('+x*100+'%,0,0)';
    if (t === lastMinute) return;
    const dusk = bound((t-1010)/185), day = bound((t-420)/175)*(1-dusk);
    const dark = t>=1144;
    const next = nearest(p);
    if (next !== active) {
      active = next;
      refreshNotes();
      marks.forEach((m,i)=>m.setAttribute('aria-current',i===active?'time':'false'));
      if (!dialog.open && lastMinute>=0) wall.show('calendar');
    }
    const row = events.find(r=>t<r[0]);
    const stamp = format(t);
    if (lastEvent !== row) {
      lastEvent=row;
      story.textContent = row[1];
      meta.textContent=row[2];
      title.textContent=row[3];
      event.style.setProperty('--rail',row[4]);
      // What is on now reads first; what is next is a step lighter (dist/style.css, the polish pass).
      event.classList.toggle('happening',row[2].startsWith('Now'));
      event.classList.toggle('next',!row[2].startsWith('Now'));
      today.textContent=t>=1170?'Tomorrow':'Today';
      trash.hidden=t>=1170;
    }
    slider.setAttribute('aria-valuenow',t);
    slider.setAttribute('aria-valuetext',stamp+', '+row[1]);
    output.value = stamp;
    clock.firstChild.nodeValue=stamp.split(' ')[0];
    if (phase.lastChild.nodeValue!==stamp.slice(-2)) phase.lastChild.nodeValue=stamp.slice(-2);
    const temperature = Math.round(63+15*Math.sin(p*Math.PI*.96))+'°';
    if (temps.textContent!==temperature) temps.textContent=temperature;
    if (lastMinute<0 || dark!==(lastMinute>=1144)) {
      screen.classList.toggle('after-dark',dark);
      sun.textContent=dark?'Sunrise tomorrow 7:26 AM':'Sunset 7:04 PM';
    }
    kitchen.classList.toggle('dark',dusk>=.56);
    kitchen.classList.toggle('school',t>=510);
    kitchen.classList.toggle('practice',t>=930 && t<1170);
    kitchen.classList.toggle('shopping',t>=605 && t<930);
    shone.style.opacity=day*.32;
    tint.style.opacity=dusk*.965;
    blue.style.opacity=day;
    // The wall's own sky for this minute of the Ashbys' Thursday (sky.js).
    const sky = window.wallSky(new Date(2026,9,8,0,t), false, {rise:445, set:1144});
    panel.style.setProperty('--sky-top',sky.top);
    panel.style.setProperty('--sky-bottom',sky.bottom);
    panel.style.setProperty('--sky-ink',sky.ink);
    light.style.opacity=(1-dusk)*.85;
    pool.style.opacity=(1-dusk)*.68;
    if (!quiet.matches) {
      orb.style.transform='translateY('+(-186+Math.pow(2*p-1,2)*248)+'px)';
      light.style.transform='translateX('+p*855+'px)';
      pool.style.transform='translateX('+(-p*488)+'px)';
    }
    const now=(t-360)/1080;
    for(const line of lines) {
      line.dot.style.transform='translateX('+100*now+'%)';
      line.past.style.transform='scaleX('+(now-.024)+')';
      line.next.style.transform='scaleX('+(.976-now)+')';
    }
    lastMinute=t;
  }
  const motor = wireTime({slider,quiet,draw,initial:0,dialog});
  mount.addEventListener('taskchange',refreshNotes);
  function unmark() {
    if (highlighted) highlighted.classList.remove('target');
    highlighted = null;
  }
  mount.addEventListener('viewchange',unmark);
  dialog.addEventListener('close',unmark);
  function explore(view,task) {
    motor.freeze();
    if (view) wall.show(view);
    open();
    if (!task) return;
    const row=dialog.querySelector('[data-view="'+view+'"] [data-task="'+task+'"]');
    if (!row) return;
    highlighted=row;
    row.classList.add('target');
    const list=row.closest('.s-listbody');
    if (list) list.scrollTop += row.getBoundingClientRect().top-list.getBoundingClientRect().top-list.clientHeight*.32;
    if (row.tabIndex>=0) row.focus({preventScroll:true});
  }
  for(const button of papers) button.onclick=()=>{
    const i=+button.dataset.note;
    if (i!==active) motor.go(i,true);
    explore(notes[i].view,notes[i].task);
  };
  all('[data-explore]').forEach(b=>{
    b.setAttribute('aria-haspopup','dialog');
    b.onclick=()=>explore(b.dataset.explore);
  });
  // Even a tiny dock target opens its own view in the enlarged wall.
  $('.closer').onclick=e=>{
    const hit = e.detail && all('.mini [data-tab],.mini [data-task],.mini .s-add').find(el=>{
      const r=el.getBoundingClientRect();
      return r.width>0 && e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom;
    });
    if (!hit) return explore();
    if (hit.classList.contains('s-add')) {explore();hit.click();return}
    explore(hit.dataset.tab || hit.dataset.list, hit.dataset.task);
  };
  const footer = $('#austin-clock');
  const austin = new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/Chicago'});
  function localTime() {
    footer.textContent='It’s '+austin.format(new Date())+' in Austin.';
    setTimeout(localTime,60050-Date.now()%60000);
  }
  localTime();
})();
