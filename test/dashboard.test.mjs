import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import * as protocol from '../gripsense/telemetry/protocol.mjs';
const source = fs.readFileSync(new URL('../gripsense/telemetry/app.mjs', import.meta.url),'utf8').replace(/^import .*;\n/,'');
function setup({supported=true, failWrite=false}={}) {
  const elements = new Map(), intervals=[], timeouts=[], downloads=[];
  const makeElement = id => ({id,disabled:false,textContent:'',hidden:true,attributes:{},events:{},clientWidth:800,clientHeight:160,
    classList:{toggle(){}},setAttribute(k,v){this.attributes[k]=v;},addEventListener(k,v){this.events[k]=v;},
    click(){ if(id==='a') downloads.push(this); else return this.events.click?.(); },getContext(){return new Proxy({}, {get:()=>()=>{},set:()=>true});}});
  const get = id => {if(!elements.has(id))elements.set(id,makeElement(id)); return elements.get(id);};
  const listeners=new Map(); let notifications=0,writes=[],clock=100,activeMode=1,readCount=0;
  const characteristic={addEventListener(k,v){listeners.set(k,v);},removeEventListener(k,v){if(listeners.get(k)===v)listeners.delete(k);},async startNotifications(){notifications++;}};
  const mode={async readValue(){readCount++;return new DataView(Uint8Array.of(activeMode).buffer);},async writeValueWithResponse(v){if(failWrite)throw new Error('write failed');writes.push(v[0]);activeMode=v[0];}};
  const device={name:'GripSense',events:{},addEventListener(k,v){this.events[k]=v;},removeEventListener(k){delete this.events[k];}};
  device.gatt={connected:false,async connect(){this.connected=true;return{async getPrimaryService(){return{async getCharacteristic(id){return id===protocol.MODE?mode:characteristic;}};}};},disconnect(){this.connected=false;device.events.gattserverdisconnected?.();}};
  const sandbox={...protocol,document:{getElementById:get,createElement:()=>makeElement('a')},navigator:supported?{bluetooth:{async requestDevice(options){assert.deepEqual(Array.from(options.filters[0].services),[protocol.SERVICE]);return device;}}}:{},
    window:{isSecureContext:true,devicePixelRatio:1,addEventListener(){},confirm:()=>true},performance:{now:()=>clock},setInterval:f=>intervals.push(f),setTimeout:f=>{timeouts.push(f);return timeouts.length;},clearTimeout(){},Blob,URL};
  vm.runInNewContext(source,sandbox);
  const tick=()=>intervals.forEach(f=>f());
  const send=(seq,ms,flags=0x2f)=>{const bytes=new Uint8Array(20),v=new DataView(bytes.buffer); v.setUint8(0,1);v.setUint8(1,flags);v.setUint16(2,1500,true);v.setUint32(4,seq,true);v.setUint32(8,ms,true);v.setFloat32(12,-.125,true);v.setFloat32(16,5,true);listeners.get('characteristicvaluechanged')?.({target:{value:v}});tick();};
  return{get,tick,send,click:async id=>{assert.equal(get(id).disabled,false,`${id} should be enabled`);await get(id).click();tick();},device,writes,downloads,advance:ms=>{clock+=ms;tick();},notifications:()=>notifications,readCount:()=>readCount,listeners};
}
test('unsupported browsers explain compatibility and disable connection',()=>{const h=setup({supported:false});assert.equal(h.get('connect').disabled,true);assert.equal(h.get('compatibility').hidden,false);});
test('connect reads mode without writes, records signed raw samples and exports CSV',async()=>{
  const h=setup();await h.click('connect');assert.equal(h.notifications(),1);assert.equal(h.readCount(),1);assert.deepEqual(h.writes,[]);
  h.send(0,4000);assert.equal(h.get('record').disabled,true);h.send(1,5010);assert.equal(h.get('record').disabled,false);
  assert.equal(h.get('current').textContent,'-0.125');await h.click('record');h.send(2,5020);h.send(3,5030,0x38);
  assert.equal(h.get('current').textContent,'—');await h.click('stop');assert.match(h.get('record-status').textContent,/2 samples/);
  await h.click('export');assert.equal(h.downloads.length,1);assert.match(h.downloads[0].download,/\.csv$/);
});
test('mode writes wait for matching telemetry and stop the current run',async()=>{
  const h=setup();await h.click('connect');h.send(0,6000);await h.click('record');h.send(1,6010);
  await h.click('normal');assert.deepEqual(h.writes,[0]);assert.equal(h.get('record').disabled,true);
  assert.match(h.get('record-status').textContent,/mode change requested/);h.send(2,6020);assert.equal(h.get('record').disabled,true);
  h.send(3,6030,0x27);assert.equal(h.get('record').disabled,false);assert.match(h.get('mode-status').textContent,/Telemetry: normal detection/);
});
test('disconnect retains the recording and reconnect installs one fresh listener and segment',async()=>{
  const h=setup();await h.click('connect');h.send(500,10000);await h.click('record');h.send(501,10010);await h.click('disconnect');
  assert.equal(h.get('export').disabled,false);assert.match(h.get('record-status').textContent,/Bluetooth disconnected/);assert.equal(h.listeners.size,0);
  await h.click('connect');h.send(900,20000);assert.equal(h.notifications(),2);assert.equal(h.listeners.size,1);assert.equal(h.get('missing').textContent,'0');assert.equal(h.get('received').textContent,'1');
});
test('device reset and stalled stream stop recording; malformed packets are counted',async()=>{
  const h=setup();await h.click('connect');h.send(500,10000);await h.click('record');h.send(501,10010);h.send(0,1);
  assert.match(h.get('record-status').textContent,/timing reset/);assert.equal(h.get('record').disabled,true);
  h.send(501,10000);await h.click('record');h.send(502,10010);h.advance(2100);assert.match(h.get('record-status').textContent,/stalled/);
  h.listeners.get('characteristicvaluechanged')({target:{value:new DataView(new ArrayBuffer(19))}});h.tick();assert.equal(h.get('malformed').textContent,1);
});
test('failed mode write blocks recording until requested mode can be read again',async()=>{
  const h=setup({failWrite:true});await h.click('connect');h.send(0,6000);await h.click('normal');h.send(1,6010);assert.equal(h.get('record').disabled,true);assert.match(h.get('message').textContent,/Mode write failed/);
});
