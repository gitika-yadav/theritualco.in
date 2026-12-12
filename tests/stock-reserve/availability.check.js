const Module = require('module'); const orig = Module._load;
const rows = [];
const add=(pid,color,stock)=>rows.push({product_id:pid,product_name:pid,color,stock,sold:0,active:true,early_bird_limit:0});
for (const c of ['Black','Cream','Pink','Coffee']) for (const p of ['yoga-mat-5mm','pilates-ring','pilates-ball','capsule-1kg','capsule-2kg','ankle-weights-2lb','yoga-block','yoga-belt']) add(p,c,50);
rows.find(r=>r.product_id==='ankle-weights-2lb'&&r.color==='Coffee').stock=3;   // cuffs at 3 -> out
rows.find(r=>r.product_id==='yoga-mat-5mm'&&r.color==='Coffee').stock=5;        // mats 5 -> 2 sellable
rows.find(r=>r.product_id==='yoga-belt'&&r.color==='Pink').stock=0;
Module._load = function(req, ...a){ if (req==='@supabase/supabase-js') return { createClient:()=>({ from:()=>{ const q={select:()=>q,eq:()=>q,then:(r)=>r({data:rows,error:null})}; return q; } }) }; return orig.call(this, req, ...a); };
const { handler } = require(require('path').join(__dirname,'../../netlify/functions/get-availability.js'));
handler({queryStringParameters:{}}).then(r=>{ const d=JSON.parse(r.body);
  console.log('cuffs coffee', d['ankle-weights-2lb'].colors.coffee);
  console.log('mat coffee', d['yoga-mat-5mm'].colors.coffee);
  console.log('complete coffee', d['pilates-complete-kit'].colors.coffee, 'black', d['pilates-complete-kit'].colors.black.stock);
  console.log('starter coffee', d['pilates-starter-kit'].colors.coffee.stock, '2kg', d['pilates-starter-kit-2kg'].colors.coffee.stock);
  console.log('essentials pink', d['yoga-essentials-kit'].colors.pink.stock, 'studio coffee', d['yoga-studio-kit'].colors.coffee.stock);
});
