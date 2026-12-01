import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTelemetry, SampleTracker, toCsv } from '../gripsense/telemetry/protocol.mjs';
const golden = Uint8Array.from('01 2f c4 09 ef cd ab 89 67 45 23 01 00 00 00 be 00 00 a0 40'.split(' '), s => parseInt(s,16));
const decode = bytes => decodeTelemetry(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
const sample = (sequence, timestampMs) => ({...decode(golden), sequence, timestampMs});
test('golden packet decodes signed current, little endian fields and flags', () => {
  const s = decode(golden);
  assert.equal(s.pulseUs,2500); assert.equal(s.sequence,0x89abcdef); assert.equal(s.timestampMs,0x01234567);
  assert.equal(s.currentMa,-.125); assert.equal(s.busVoltageV,5);
  assert.equal(s.currentValid,true); assert.equal(s.voltageValid,true); assert.equal(s.pwmValid,true);
  assert.equal(s.calibration,true); assert.equal(s.overflow,false); assert.equal(s.sensorCalibrated,true); assert.equal(s.scheduleGap,false);
});
test('honors DataView offsets and rejects wrong length and version', () => {
  const wrapped = new Uint8Array(30); wrapped.set(golden,5);
  assert.equal(decodeTelemetry(new DataView(wrapped.buffer,5,20)).currentMa,-.125);
  assert.throws(()=>decode(new Uint8Array(19))); const wrong = golden.slice(); wrong[0]=2; assert.throws(()=>decode(wrong));
});
test('invalid sensor fields remain raw and flags remain independent', () => {
  const bytes=golden.slice(); bytes[1]=0x10;
  const v=new DataView(bytes.buffer); v.setFloat32(12,NaN,true); v.setFloat32(16,NaN,true);
  const s=decode(bytes); assert.ok(Number.isNaN(s.currentMa)); assert.equal(s.currentValid,false); assert.equal(s.voltageValid,false); assert.equal(s.pwmValid,false); assert.equal(s.overflow,true);
  const csv=toCsv([{...s,segment:1,elapsedMs:0,deltaMs:0,missingSlots:0}]); assert.match(csv,/NaN,NaN,false,false,false/);
});
test('tracks loss, duplicates and actual elapsed device time', () => {
  const t = new SampleTracker(); t.accept(sample(1,100)); const s=t.accept(sample(4,133));
  assert.equal(s.missingSlots,2); assert.equal(s.deltaMs,33); assert.equal(s.elapsedMs,33);
  assert.equal(t.accept(sample(4,133)).duplicate,true); assert.equal(t.received,2); assert.equal(t.duplicates,1); assert.equal(t.missing,2);
});
test('sequence and timestamp wrap independently without introducing a reset', () => {
  const t=new SampleTracker(); t.accept(sample(0xffffffff,0xfffffff9)); const s=t.accept(sample(0,3));
  assert.equal(s.elapsedMs,10); assert.equal(s.missingSlots,0);
  const u=new SampleTracker(); u.accept(sample(10,0xffffffff)); assert.equal(u.accept(sample(11,9)).deltaMs,10);
});
test('backward timestamps or sequence start a discontinuity, reconnect uses a new tracker', () => {
  const t=new SampleTracker(); t.accept(sample(100,10000)); assert.equal(t.accept(sample(0,1)).discontinuity,true);
  const u=new SampleTracker(); u.accept(sample(100,10000)); assert.equal(u.accept(sample(101,1)).discontinuity,true);
  const fresh=new SampleTracker(); assert.equal(fresh.accept(sample(999,90000)).elapsedMs,0); assert.equal(fresh.missing,0);
});
