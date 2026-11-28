import test from 'node:test'; import assert from 'node:assert/strict';
import { toP, toBps, fmt, divR, mulBps, mulDiv } from '../src/money.js';
import * as L from '../src/engine/ledger.js'; import { ratios } from '../src/engine/ratios.js';
import * as C from '../src/engine/calc.js'; import { totp, totpOk } from '../src/auth.js';
const acc = [['1000','Cash','A','cash'],['1100','Receivables','A','rec'],['1200','Inventory','A','inv'],['1500','PPE','A','nca'],['1510','AccDep','A','nca'],['2000','Payables','L','cl'],['2500','Loan','L','ncl'],['3000','Capital','E','eq'],['4000','Sales','R','rev'],['5000','COGS','X','cogs'],['5100','Rent','X','opex'],['5400','Dep','X','opex'],['5900','Fin','X','fin']].map(([code,name,type,group])=>({code,name,type,group,nonCash:code==='5400'}));
const J=(id,date,...ls)=>({id,date,lines:ls.map(([a,dr,cr])=>({a,dr:dr||0,cr:cr||0}))});
const js=[J('1','2026-01-01',['1000',1000000],['3000',0,1000000]),J('2','2026-01-05',['1500',600000],['1000',0,600000]),J('3','2026-02-01',['1100',500000],['4000',0,500000]),J('4','2026-02-02',['5000',200000],['1200',0,200000]),J('5','2026-02-03',['1200',300000],['2000',0,300000]),J('6','2026-02-10',['1000',250000],['1100',0,250000]),J('7','2026-02-28',['5100',50000],['1000',0,50000]),J('8','2026-02-28',['5400',20000],['1510',0,20000])];
test('money parsing is exact', () => { assert.equal(toP('1,500.5'),150050); assert.equal(toP('0.1'),10); assert.equal(toP('1.234'),null); assert.equal(toP('-5'),null); assert.equal(toP('-5',true),-500); assert.equal(toBps('17.5'),1750); assert.equal(fmt(-123456),'(1,234.56)'); assert.equal(divR(5,2),3); assert.equal(divR(-5,2),-3); assert.equal(mulBps(100001,1750),17500); assert.equal(mulDiv(-7,1,2),-4); assert.equal(mulDiv(7,1,2),4); });
test('line validation', () => { assert.equal(L.checkLines([{a:'1000',dr:5,cr:0},{a:'4000',dr:0,cr:5}],acc),null); assert.ok(L.checkLines([{a:'1000',dr:5,cr:0},{a:'4000',dr:0,cr:4}],acc)); assert.ok(L.checkLines([{a:'9',dr:5,cr:0},{a:'4000',dr:0,cr:5}],acc)); assert.ok(L.checkLines([{a:'1000',dr:5,cr:5},{a:'4000',dr:0,cr:0}],acc)); assert.ok(L.checkLines([{a:'1000',dr:5,cr:0}],acc)); });
test('trial balance and statements tie out', () => {
  const tb=L.trialBalance(acc,js,'2026-12-31'); assert.ok(tb.balanced);
  const p=L.pnl(acc,js,'2026-01-01','2026-12-31').totals; assert.equal(p.revenue,500000); assert.equal(p.gross,300000); assert.equal(p.net,230000);
  const b=L.financialPosition(acc,js,'2026-12-31'); assert.equal(b.totals.check,0); assert.equal(b.currentProfit,230000);
});
test('cash flow reconciles to the cash movement', () => { const cf=L.cashFlow(acc,js,'2026-01-01','2026-12-31'); assert.equal(cf.difference,0); assert.equal(cf.net,cf.actual); });
test('closing journal does not distort P&L but BS stays balanced', () => {
  const close={id:'9',date:'2026-12-31',closing:true,lines:[{a:'4000',dr:500000,cr:0},{a:'5000',dr:0,cr:200000},{a:'5100',dr:0,cr:50000},{a:'5400',dr:0,cr:20000},{a:'3000',dr:0,cr:230000}]};
  const all=[...js,close]; assert.equal(L.pnl(acc,all,'2026-01-01','2026-12-31').totals.net,230000); assert.equal(L.financialPosition(acc,all,'2026-12-31').totals.check,0); assert.equal(L.cashFlow(acc,all,'2026-01-01','2026-12-31').difference,0);
});
test('ratios: values and honest unavailability', () => {
  const r=ratios(acc,js,'2026-01-01','2026-12-31'), g=n=>r.ratios.find(x=>x.name===n);
  assert.ok(Math.abs(g('Gross profit margin').value-60)<1e-9); assert.equal(g('Receivables turnover').value,null); assert.match(g('Receivables turnover').reason,/not available/);
  assert.equal(g('Interest coverage').value,null); assert.equal(g('Price to earnings').value,null); assert.equal(g('Working capital').value,650000);
  const r2=ratios(acc,js,'2026-01-01','2026-12-31',{creditSales:500000,creditPurchases:300000,shares:100}); assert.notEqual(r2.ratios.find(x=>x.name==='Receivables turnover').value,null); assert.equal(r2.ratios.find(x=>x.name==='Earnings per share').value,2300);
});
test('depreciation methods', () => {
  const sl=C.depreciation({cost:10000000,residual:1000000,life:3,method:'sl'}); assert.deepEqual(sl.map(r=>r.charge),[3000000,3000000,3000000]); assert.equal(sl[2].nbv,1000000);
  const odd=C.depreciation({cost:10000,residual:0,life:3,method:'sl'}); assert.equal(odd.reduce((s,r)=>s+r.charge,0),10000);
  const part=C.depreciation({cost:12000000,residual:0,life:2,method:'sl',startMonth:7}); assert.equal(part[0].charge,3000000); assert.equal(part.reduce((s,r)=>s+r.charge,0),12000000);
  const rb=C.depreciation({cost:10000000,residual:2000000,life:5,method:'rb',rateBps:4000}); assert.equal(rb[0].charge,4000000); assert.equal(rb[1].charge,2400000); assert.ok(rb.every(r=>r.nbv>=2000000));
  const dd=C.depreciation({cost:10000000,residual:0,life:5,method:'ddb'}); assert.equal(dd[0].charge,4000000);
  const sy=C.depreciation({cost:15000,residual:0,life:5,method:'syd'}); assert.deepEqual(sy.map(r=>r.charge),[5000,4000,3000,2000,1000]);
  const u=C.depreciation({cost:10000000,residual:1000000,method:'uop',totalUnits:90000,units:[20000,30000]}); assert.deepEqual(u.map(r=>r.charge),[2000000,3000000]);
  assert.throws(()=>C.depreciation({cost:100,residual:200,life:3,method:'sl'}),C.CalcError); assert.throws(()=>C.depreciation({cost:100,method:'uop',totalUnits:10,units:[11]}),C.CalcError);
});
test('investment appraisal', () => {
  const f=[-100000,50000,50000,50000], a=C.appraise(f,10); assert.equal(a.npv,24343); assert.ok(Math.abs(a.irr.value-0.2337519)<1e-6); assert.ok(Math.abs(a.payback-2)<1e-9); assert.ok(Math.abs(a.pi-1.2434)<1e-3); assert.ok(a.discountedPayback>2&&a.discountedPayback<3);
  assert.equal(C.irr([-100,-5]).value,null); assert.equal(C.irr([-100,0.01]).value,null); assert.throws(()=>C.appraise([100,50],10),C.CalcError);
  const w=C.wacc({equity:600,debt:400,ke:15,kd:10,tax:30}); assert.ok(Math.abs(w.wacc-11.8)<1e-9);
});
test('cost accounting', () => {
  const c=C.cvp({price:10000,vcu:6000,fixed:4000000,actualUnits:1500}); const g=n=>c.find(x=>x[0]===n)[1]; assert.equal(g('Break-even units'),1000); assert.equal(g('Break-even sales'),10000000); assert.equal(g('Profit'),2000000); assert.equal(g('Margin of safety (sales)'),5000000);
  const k=C.costing({dm:100,dl:50,de:10,foh:40,wipOpen:5,wipClose:15,fgOpen:20,fgClose:10,selling:30}); assert.deepEqual(k.map(x=>x[1]),[160,200,190,200,230]);
  const a=C.absVsMarginal({produced:1000,sold:800,price:100,vcu:60,fixed:20000}); assert.equal(a.find(x=>x[0]==='Difference')[1],4000);
  const v=C.variances({mSp:100,mAp:110,mAq:50,mSq:48,lSr:200,lAr:190,lAh:10,lSh:11,fBud:5000,fAct:5200,aUnits:90,bUnits:100}); assert.equal(v[0].amount,-500); assert.equal(v[0].nature,'Adverse'); assert.equal(v[2].nature,'Favourable'); assert.equal(v[4].amount,-200);
  const fb=C.flexBudget({fixed:1000,vcu:10,budgetUnits:100,actualUnits:80,actualCost:1900}); assert.equal(fb[1][1],1800); assert.equal(fb[3][1],-100);
});
test('loan amortisation clears to zero', () => { const l=C.loan({principal:1000000,ratePct:12,months:12}); assert.equal(l.rows.at(-1).balance,0); assert.equal(l.rows.reduce((s,r)=>s+r.principal,0),1000000); });
test('stock FIFO / weighted average / NRV', () => {
  const lines=[{t:'R',q:10,c:100},{t:'R',q:10,c:200},{t:'I',q:15}];
  const f=C.valuation({method:'fifo',lines}); assert.equal(f.rows[2].cost,10*100+5*200); assert.equal(f.cost,5*200);
  const w=C.valuation({method:'wac',lines}); assert.equal(w.rows[2].cost,Math.round(3000*15/20)); assert.equal(w.cost,3000-w.rows[2].cost);
  const n=C.valuation({method:'fifo',lines,nrvPerUnit:150}); assert.equal(n.nrv,750); assert.equal(n.writedown,250); assert.equal(n.carrying,750); assert.throws(()=>C.valuation({method:'fifo',lines:[{t:'I',q:1}]}),C.CalcError);
  const s=new C.Stock('fifo'); s.receive(10,1000); s.receive(10,2000); s.writeDown(300); assert.equal(s.v,2700); assert.equal(s.layers.reduce((a,l)=>a+l.t,0),2700);
});
test('forecasting methods', () => {
  const lin=C.forecast({series:[10,20,30,40],method:'linear',ahead:2}); assert.ok(Math.abs(lin.forecast[0]-50)<1e-9); assert.ok(Math.abs(lin.forecast[1]-60)<1e-9);
  assert.ok(Math.abs(C.forecast({series:[10,20,30,40],method:'sma',window:2,ahead:1}).forecast[0]-35)<1e-9);
  assert.ok(Math.abs(C.forecast({series:[10,20,30,40],method:'wma',window:2,weights:[1,3],ahead:1}).forecast[0]-37.5)<1e-9);
  assert.equal(C.forecast({series:[5,5,5,5],method:'ses',alpha:.5,ahead:1}).forecast[0],5);
  const se=C.forecast({series:[1,3,1,3,1,3,1,3],method:'seasonal',period:2,ahead:2}); assert.ok(Math.abs(se.forecast[0]-1)<1e-6&&Math.abs(se.forecast[1]-3)<1e-6);
  assert.throws(()=>C.forecast({series:[1,2],method:'sma'}),C.CalcError); assert.match(C.forecast({series:[1,2,3],method:'growth'}).note,/not guaranteed/);
});
test('audit tools', () => {
  const m=C.materiality({base:100000000,pctBps:500,perfPct:75,trivialPct:5}); assert.deepEqual(m.map(x=>x[1]),[5000000,3750000,250000]);
  assert.ok(Math.abs(C.auditRisk({target:5,ir:80,cr:50}).dr-12.5)<1e-9);
  const s=C.musSize({bookValue:100000000,tolerable:3000000,confidence:95}); assert.ok(Math.abs(s.rf-2.9957)<1e-3); assert.equal(s.n,100); assert.throws(()=>C.musSize({bookValue:1,tolerable:1,confidence:95,expected:5}),C.CalcError);
  const pop=Array.from({length:100},(_,i)=>({ref:'R'+i,amt:(i+1)*1000}));
  const a=C.sampleItems({method:'random',pop,n:10,seed:7}), b=C.sampleItems({method:'random',pop,n:10,seed:7}); assert.deepEqual(a,b); assert.equal(new Set(a.map(x=>x.ref)).size,10);
  assert.equal(C.sampleItems({method:'systematic',pop,n:10,seed:3}).length,10);
  const mus=C.sampleItems({method:'mus',pop,n:10,seed:3}); assert.equal(mus.length,10); assert.equal(new Set(mus.map(m=>m.ref)).size,10); const big=C.sampleItems({method:'mus',pop:[{ref:'BIG',amt:900000},...pop],n:10,seed:3}); assert.ok(big.some(m=>m.ref==='BIG'&&/Key item/.test(m.basis)));
  const st=C.sampleItems({method:'stratified',pop,n:10,seed:3,strata:[50000]}); assert.equal(st.filter(x=>x.basis.startsWith('Top')).length,51);
});
test('tax engine uses supplied rules only', () => {
  const rule={slabs:[{from:0,to:60000000,fixed:0,rateBps:0},{from:60000000,to:120000000,fixed:0,rateBps:500},{from:120000000,to:null,fixed:3000000,rateBps:1500}]};
  C.validateRule(rule); assert.equal(C.computeTax(rule,{income:50000000}).net,0); assert.equal(C.computeTax(rule,{income:80000000}).net,1000000); assert.equal(C.computeTax(rule,{income:200000000}).net,3000000+12000000);
  assert.equal(C.computeTax(rule,{income:80000000,credits:5000000}).net,0); assert.equal(C.computeTax({rateBps:2900,threshold:0},{income:1000000}).net,290000);
  assert.throws(()=>C.validateRule({slabs:[{from:5,to:null,fixed:0,rateBps:1}]}),C.CalcError); assert.throws(()=>C.validateRule({slabs:[{from:0,to:10,fixed:0,rateBps:1},{from:10,to:20,fixed:0,rateBps:1}]}),C.CalcError);
  assert.equal(C.taxRecon({pbt:100,add:[20],less:[5]})[3][1],115);
});
test('payslip', () => {
  const p=C.payslip({basic:10000000,allowances:2000000,otHours:10,otRateBps:20000,hoursPerMonth:200,rules:[{name:'Fund',basis:'basic',rateBps:1000,account:'2100'},{name:'Employer fund',basis:'basic',rateBps:500,employer:true,account:'2100'}],incomeTax:300000,advance:100000});
  assert.equal(p.overtime,1000000); assert.equal(p.gross,13000000); assert.equal(p.net,13000000-1000000-300000-100000); assert.equal(p.employerCost,13000000+500000); assert.throws(()=>C.payslip({basic:100,advance:500}),C.CalcError);
});
test('TOTP matches RFC 6238 vector', () => { const s='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; assert.equal(totp(s,59000),'287082'); assert.ok(totpOk(s,'287082',59000)); assert.ok(!totpOk(s,'000000',59000)); });
