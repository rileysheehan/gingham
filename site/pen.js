// A small set of pen strokes for the Ashbys’ slips of paper.
// Each glyph has an advance and a path, on a 20-unit baseline.
const alphabet={
  J:[15,'M3 2Q9 1 15 1M12 2C12 10 14 20 7 20Q2 21 1 15'],
  S:[15,'M14 4C12 -4 -4 4 4 9L11 12C20 17 2 25 1 17'],
  T:[15,'M0 3Q6 2 16 2M8 3Q7 11 8 21'],
  H:[16,'M3 2Q2 11 2 20M14 1L13 20M1 12L15 10'],
  W:[22,'M1 2L5 20Q6 22 11 7L16 20Q18 18 22 1'],
  P:[15,'M2 2Q0 10 2 21M2 3C17 -3 19 11 2 12'],
  a:[12,'M10 11C7 6 0 13 2 18Q5 24 10 11Q9 21 12 20'],
  b:[12,'M2 1Q1 9 2 20C3 8 12 6 11 14Q10 21 3 20'],
  c:[11,'M10 11C5 6 -2 18 4 20Q7 21 11 17'],
  d:[13,'M10 11C4 6 -2 20 4 20Q11 19 12 1L11 18Q11 21 13 20'],
  e:[11,'M2 16C15 13 9 6 4 11C-2 18 4 24 11 17'],
  f:[9,'M10 3Q3 -4 3 14L3 24M0 12L9 11'],
  g:[12,'M10 11C5 6 -2 19 4 20Q8 21 11 10C11 24 9 31 1 26'],
  h:[12,'M2 1Q1 10 2 20C4 9 10 6 10 14Q9 21 12 20'],
  i:[5,'M2 10L2 19L4 20M2 5L2.5 4'],
  k:[11,'M2 1Q1 10 2 20M10 9L3 15L11 20'],
  l:[6,'M2 1Q0 23 5 20'],
  m:[18,'M1 10L2 20Q6 2 9 14L9 19Q16 2 16 15L17 20'],
  n:[12,'M1 10L2 20C4 11 10 5 10 14Q10 20 12 20'],
  o:[12,'M8 10C2 8 -2 21 6 20C13 19 12 10 7 10'],
  p:[12,'M2 10L2 27M2 17C3 9 12 6 11 14Q10 21 3 20'],
  r:[9,'M1 10L2 20Q3 9 9 10'],
  s:[10,'M9 11C6 7 -2 13 4 15C16 17 5 23 1 19'],
  t:[9,'M4 4Q1 25 9 19M0 11L9 10'],
  u:[13,'M2 10C0 24 7 22 11 10Q10 21 13 20'],
  v:[11,'M1 10Q3 18 5 20Q8 16 11 9'],
  w:[16,'M1 10Q2 18 4 20L9 11Q9 19 12 20L16 9'],
  y:[12,'M1 10C1 20 7 24 11 10Q9 30 1 27'],
  '?':[12,'M1 6C3 -3 16 1 10 8Q5 12 6 15M6 20L6.5 19'],
  '.':[5,'M2 20L2.6 19'],'!':[5,'M3 1L2 14M2 20L2.5 19'],'’':[4,'M3 3L1 8'], ' ':[6,'']
};
function hand(lines){
  const paths=lines.map((line,n)=>{
    let x=0;
    const path=Array.from(line).map((letter,i)=>{
      const [advance,d]=alphabet[letter];
      const element='<path transform="translate('+x+' '+(Math.sin(i*2+n)*.94)+') rotate('+(Math.cos(i*4+n)*4)+')" d="'+d+'"/>';
      x+=advance+1.5;
      return d?element:'';
    }).join('');
    return '<g transform="translate(7 '+(n*36+5)+') skewX(-7) scale('+Math.min(1.48,(n===2?161:209)/x)+',1.33)">'+path+'</g>';
  });
  return '<svg role="img" aria-label="'+lines.join(' ')+'" viewBox="0 0 224 119" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.15">'+paths.join('')+'</svg>';
}
