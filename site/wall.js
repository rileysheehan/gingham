/* One live wall, including when the kitchen zooms in. The sample never leaves this page.
   The wall's own behaviour from dist/app.js, at the scale of a picture: the dock, check-off with a ten-second Undo, the
   tab counts, a named aisle's count of what is left, June's cheer, and the photo whole over a matte taken from it. */
// dist/app.js photoMatte: three bands from a 12 × 9 copy, so the photograph is never composited twice.
function photoMatte(img) {
  try {
    const tile=document.createElement('canvas');tile.width=12;tile.height=9;
    const ctx=tile.getContext('2d');ctx.drawImage(img,0,0,12,9);
    const pixels=ctx.getImageData(0,0,12,9).data,stops=[];
    for(let band=0;band<3;band++){
      const sum=[0,0,0];
      for(let i=0;i<36;i++)for(let k=0;k<3;k++)sum[k]+=pixels[4*(36*band+i)+k]/36;
      stops.push('rgb('+sum.map(Math.round).join(',')+')');
    }
    return 'linear-gradient('+stops.join(',')+')';
  } catch(e) { return 'none'; }
}
function makeWall(host) {
  const panel=host.querySelector('.screen-box');
  panel.inert=false;
  const find=s=>panel.querySelector(s), all=s=>Array.from(panel.querySelectorAll(s));
  const tabs=all('[data-tab]'), rows=all('[data-task]'), toast=find('.s-toast');
  const done=new Set(), cheer=find('.s-cheer'), form=find('.addition'), input=find('.addition input');
  let timer, celebration, previous, page=0, serial=0, current=find('[aria-pressed=true]').dataset.tab;
  function turn(step) {
    page=Math.min(2,Math.max(0,page+step));
    all('.s-day').forEach((day,i)=>day.classList.toggle('visible',Math.floor(i/2)===page));
    all('.pages button').forEach((b,i)=>b.disabled=page===2*i);
  }
  all('.pages button').forEach((b,i)=>b.onclick=()=>turn(i?1:-1));
  turn(0);
  function show(key) {
    current=key;
    form.hidden=true;
    for(const v of all('.s-view'))v.inert=false;
    if(key==='photos') {
      const pic=find('.pic img');
      if(!pic.hasAttribute('src')){
        pic.onload=()=>{find('.s-photo').style.setProperty('--matte',photoMatte(pic));pic.classList.add('on')};
        pic.src=pic.dataset.src;
      }
    }
    all('[data-view]').forEach(v=>{
      v.hidden=v.dataset.view!==key;
      if(!v.hidden && v.querySelector('.s-listbody'))v.querySelector('.s-listbody').scrollTop=0;
    });
    tabs.forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===key));
    host.dispatchEvent(new CustomEvent('viewchange',{detail:key}));
  }
  tabs.forEach(b=>b.onclick=()=>show(current===b.dataset.tab?'calendar':b.dataset.tab));
  function refresh() {
    rows.forEach(r=>{
      const checked=done.has(r.dataset.task);
      r.classList.toggle('done',checked);
      r.setAttribute('aria-checked',checked);
    });
    for(const tab of tabs){
      const count=tab.querySelector('b');
      if(!count)continue;
      const n=all('[data-view="'+tab.dataset.tab+'"] [data-task]:not(.done)').length;
      count.textContent=n;
      count.hidden=!n;
      tab.setAttribute('aria-label',tab.getAttribute('aria-label').replace(/\d+/,String(n)));
    }
    // A named aisle in a list of several says how many are left in it (dist/app.js renderList).
    for(const card of all('.s-listbody')){
      const groups=card.querySelectorAll('.s-group');
      for(const group of groups){
        let count=group.querySelector('.remaining');
        if(!count){count=document.createElement('span');count.className='remaining';group.append(count)}
        const n=group.parentNode.querySelectorAll('[data-task]:not(.done)').length;
        count.textContent=n;count.setAttribute('aria-label',n+' left');
        count.hidden=!n||groups.length<2;
      }
    }
    host.dispatchEvent(new Event('taskchange'));
  }
  function clearToast(commit=false){
    if(toast.contains(document.activeElement)) {
      const row=rows.find(r=>r.dataset.task===previous && r.getClientRects().length);
      (row||find('[aria-pressed=true]')).focus({preventScroll:true});
    }
    if(commit && done.has(previous)){
      for(const row of rows.filter(r=>r.dataset.task===previous)){
        row.setAttribute('aria-disabled','true');
        row.tabIndex=-1;
      }
    }
    toast.hidden=true;clearTimeout(timer);
    cheer.classList.remove('on');clearTimeout(celebration);
  }
  function toggle(row,delay=10000){
    if(row.getAttribute('aria-disabled')==='true')return;
    const key=row.dataset.task;
    clearToast(previous!==key);
    if(done.has(key))done.delete(key);
    else{
      done.add(key);previous=key;
      row.classList.add('just');setTimeout(()=>row.classList.remove('just'),460);
      const label=row.querySelector('.s-text,.what')||row.querySelector('.s-title');
      const emoji=row.querySelector('.s-emoji');
      toast.querySelector('span').textContent='Checked off “'+(emoji?emoji.textContent+' ':'')+label.textContent+'”';
      toast.hidden=false;timer=setTimeout(()=>{clearToast(true);refresh()},delay);
      if(row.dataset.list==='june'){
        cheer.textContent='🎉';cheer.classList.add('on');
        celebration=setTimeout(()=>cheer.classList.remove('on'),1100);
      }
    }
    refresh();
  }
  find('.s-undo').onclick=()=>{clearToast();done.delete(previous);refresh()};
  function bind(row){
    row.tabIndex=0;row.setAttribute('role','checkbox');
    row.onclick=()=>toggle(row);
    row.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();if(!e.repeat)toggle(row)}};
  }
  rows.forEach(bind);
  function add(list,text) {
    text=text.trim();
    if(!text)return;
    const card=find('[data-view="'+list+'"] .s-listbody');
    const row=document.createElement('div');
    row.className='s-item new-item';
    row.dataset.list=list;row.dataset.task='added-'+ ++serial;
    row.innerHTML='<i class="s-check"></i><div><span class="s-title"></span></div>';
    row.querySelector('.s-title').textContent=text;
    bind(row);rows.push(row);card.prepend(row);card.scrollTop=0;
    refresh();
    return row;
  }
  for(const button of all('.s-add'))button.onclick=()=>{
    form.hidden=false;
    for(const v of all('.s-view'))v.inert=true;
    form.querySelector('span').textContent='Add to '+button.closest('.s-view').querySelector('.s-h').lastChild.textContent;
    input.value='';input.focus();
  };
  function cancel(){
    form.hidden=true;
    for(const v of all('.s-view'))v.inert=false;
    find('[data-view="'+current+'"] .s-add').focus({preventScroll:true});
  }
  find('.cancel').onclick=cancel;
  form.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel()}};
  form.onsubmit=e=>{
    e.preventDefault();
    if(add(current,input.value))cancel();
    else input.focus();
  };
  refresh();
  return {show,done,add,toggle,reset(){
    done.clear();clearToast();previous=null;
    for(const row of all('.new-item')){rows.splice(rows.indexOf(row),1);row.remove()}
    rows.forEach(r=>{r.tabIndex=0;r.removeAttribute('aria-disabled')});
    refresh();turn(-2);show('calendar');
  }};
}
function wallDialog(mount){
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label','The Ashbys’ wall display');
  dialog.innerHTML='<div class="dialogbar"><span>The Ashbys’ wall</span><button class="link restart">Start over</button><button class="outline" autofocus>Close</button></div><div class="frame"></div>';
  document.body.append(dialog);
  const wall=makeWall(mount), frame=dialog.querySelector('.frame');
  const panel=mount.querySelector('.screen-box');
  dialog.querySelector('.outline').onclick=()=>dialog.close();
  dialog.querySelector('.restart').onclick=wall.reset;
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
  dialog.addEventListener('close',()=>{mount.append(panel);panel.querySelector('.addition').hidden=true;panel.querySelectorAll('.s-view').forEach(v=>v.inert=false)});
  return {wall,dialog,open(){frame.append(panel);dialog.showModal()}};
}
