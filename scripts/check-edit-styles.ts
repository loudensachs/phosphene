import assert from 'node:assert/strict';
import {DEFAULT_OPTIONS as defaults, resolveStyle, STYLES} from '../src/ui/editStyles';
for (const style of STYLES) for (const other of STYLES) {
  const mix=resolveStyle({...defaults,style,layers:[{style:other,weight:100}]});
  for (const [pool,rate,max] of [[mix.fx,mix.fxMul,7],[mix.tr,mix.trMul,15],[mix.bl,mix.blendRate,5]] as const) {
    assert(Math.abs(pool.reduce((s,[,w])=>s+w,0)-rate)<1e-9);
    assert(pool.every(([id,w])=>id>=1 && id<=max && w>0));
  }
  assert.equal(mix.warmth,(resolveStyle({...defaults,style}).warmth+resolveStyle({...defaults,style:other}).warmth)/2);
}
const custom=resolveStyle({...defaults,overrides:{look:'Chrome Noir',tr:'Hard Cuts',bl:'Long Exposure'}});
assert.equal(custom.saturation,0);
assert.equal(custom.trMul,0);
assert.deepEqual(custom.bl,[[5,.8]]);
console.log('Checked all style pairs and independent overrides');
