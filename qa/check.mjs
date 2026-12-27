// Only synthetic integer prices. This file is a test harness, not a Steam data source or a production solver.
// node qa/check.mjs                      -> validate fixtures with the independent exhaustive oracle
// node qa/check.mjs ./qa/adapter.mjs     -> also run export async function solve(input) from your real adapter
// input={owned:string[], target:string[], region:"CN", currency:"CNY", offers:Offer[]}
// offer.kind=fixed | together | complete. complete.quote counts only missing content for an EXACT owned state.
// fixed or together has a full price. together is blocked by any owned component. All purchased content persists.
// requires lists content needed before buying. unavailable, unknown price, wrong region/currency: cannot quote.
// return null for no priced path, otherwise {cost: integer, ids: string[]} in purchase order.
// cost is minimum over confirmed offers in this test ONLY. Unknown offers need separate coverage warnings in the UI.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const offer = (id,items,price,extra={}) => ({id,items,kind:'fixed',price,region:'CN',currency:'CNY',...extra});
const game=offer('game',['base'],5000);
const story=offer('story',['s'],3000,{requires:['base']});
const pack=offer('gold',['base','s','skin'],6200);
const bonus=offer('bonus',['skin'],1500,{requires:['base']});
const together=offer('together',['base','s'],4800,{kind:'together'});
const complete=offer('complete',['base','s','skin'],null,{kind:'complete',quotes:[{missing:['s','skin'],price:3400},{missing:['skin'],price:1000}]});
const permuted=offer('two',['s','bonus'],4400,{requires:['base']});
const cases=[
['新购版比逐件便宜',[],['base','s'],[game,story,pack],6200],
['已有本体只补剧情',['base'],['base','s'],[game,story,pack,bonus],3000],
['拥有目标不再推荐',['base','s'],['base','s'],[pack,story],0],
['必须一并购买与已拥有冲突',['base'],['s'],[together,story],3000],
['无已购时可用整套',[],['base','s'],[game,together,story],4800],
['集齐一套只用匹配报价',['base'],['s','skin'],[complete,story,bonus],3400],
['集齐一套已拥有剧情',['s','base'],['skin'],[complete,bonus],1000],
['折后价适用条件不符，不能套价',['skin','base'],['s'],[complete],null],
['本体前置缺失',[],['s'],[story],null],
['先本体再剧情',[],['s'],[story,game],8000],
['零元商品顺序也要正确',[],['s'],[offer('free',['s'],0,{requires:['base']}),game],5000],
['未定价不是免费',['base'],['s'],[offer('x',['s'],null)],null],
['无效报价不能污染有效比较',['base'],['s'],[offer('unknown',['s'],null),story],3000],
['跨区、混币、下架均不可选',['base'],['s'],[offer('us',['s'],100,{region:'US',currency:'USD'}),offer('mixed',['s'],1,{currency:'USD'}),offer('expired',['s'],1,{available:false}),story],3000],
['局部最便宜未必是总价最优',['base'],['s','bonus'],[story,permuted,offer('extension',['bonus'],2400)],4400],
['固定价不减去已拥有部分',['base'],['skin','s'],[pack],6200],
['买入后重算后续资格',[],['base','skin','s'],[game,story,complete,bonus],8400],
['同一权益不可重复计入',['base'],['s','s','skin'],[story,bonus],4500],
['交叉包含的两包少买一件',['base'],['s','bonus','x'],[permuted,offer('other',['bonus','x'],1950),story,offer('x',['x'],2500)],4950],
];
function step(input,owned,o){
 if(!o || o.available===false || o.region!==input.region || o.currency!==input.currency || !(o.requires??[]).every(x=>owned.has(x))) return null;
 const missing=o.items.filter(x=>!owned.has(x));
 if(!missing.length || (o.kind==='together' && missing.length!==o.items.length))return null;
 const price=o.kind==='complete'?o.quotes.find(q=>q.missing.length===missing.length && missing.every(x=>q.missing.includes(x)))?.price:o.price;
 if(!Number.isSafeInteger(price)||price<0)return null;
 return [new Set([...owned,...missing]),price];
}
const done=(input,state)=>input.target.every(x=>state.has(x));
function oracle(input,state){
 if(done(input,state))return 0;
 let best=Infinity;
 for (const o of input.offers){const p=step(input,state,o); if(p)best=Math.min(best,p[1]+oracle(input,p[0]));}
 return best;
}
const adapter=process.argv[2] ? await import(pathToFileURL(resolve(process.argv[2])).href) : null;
for (const [name,owned,target,offers,want] of cases){
 const input={owned,target,offers,region:'CN',currency:'CNY'};
 assert.equal(oracle(input,new Set(owned)),want??Infinity,name+' / fixture');
 if(adapter){
  const got=await adapter.solve(structuredClone(input));
  if(want===null){assert.equal(got,null,name);continue;}
  assert.equal(got?.cost,want,name);assert(Array.isArray(got.ids),name);
  let state=new Set(owned),pay=0;
  for(const id of got.ids){
   const next=step(input,state,offers.find(o=>o.id===id));assert(next,name+' / invalid purchase '+id);
   state=next[0];pay+=next[1];
  }
  assert(done(input,state),name+' / incomplete');assert.equal(pay,want,name+' / charged');
 }
}
console.log(cases.length+' passed: '+(adapter?'production adapter + fixtures':'fixtures ONLY, no product tested'));
