export const SERVICE = '7b183224-9168-443e-a927-7aeea07e8100';
export const TELEMETRY = '7b183224-9168-443e-a927-7aeea07e8101';
export const MODE = '7b183224-9168-443e-a927-7aeea07e8102';

export function decodeTelemetry(v) {
  if (v.byteLength !== 20 || v.getUint8(0) !== 1) throw new Error('Unsupported GripSense telemetry packet (expected version 1, 20 bytes).');
  const flags = v.getUint8(1);
  return {
    version: 1, flags, pulseUs: v.getUint16(2, true), sequence: v.getUint32(4, true),
    timestampMs: v.getUint32(8, true), currentMa: v.getFloat32(12, true), busVoltageV: v.getFloat32(16, true),
    currentValid: Boolean(flags & 1), voltageValid: Boolean(flags & 2), pwmValid: Boolean(flags & 4),
    calibration: Boolean(flags & 8), overflow: Boolean(flags & 16), sensorCalibrated: Boolean(flags & 32),
    scheduleGap: Boolean(flags & 64),
  };
}

// A new tracker is required on every subscription: reconnect cannot prove boot continuity.
export class SampleTracker {
  constructor() { this.previous = null; this.elapsedMs = 0; this.received = 0; this.missing = 0; this.duplicates = 0; }
  accept(sample) {
    let missingSlots = 0, deltaMs = 0;
    if (this.previous) {
      const delta = (sample.sequence - this.previous.sequence) >>> 0;
      if (!delta) { this.duplicates++; return { duplicate: true }; }
      deltaMs = (sample.timestampMs - this.previous.timestampMs) >>> 0;
      // Backwards movement outside the wrap boundary is a reset/discontinuity.
      if (delta > 0x7fffffff || deltaMs > 0x7fffffff) return { discontinuity: true };
      missingSlots = delta - 1;
    }
    this.elapsedMs += deltaMs;
    this.previous = sample;
    this.received++;
    this.missing += missingSlots;
    return { ...sample, elapsedMs: this.elapsedMs, missingSlots, deltaMs };
  }
}

export const CSV_FIELDS = ['segment', 'version', 'flags', 'sequence', 'timestampMs', 'elapsedMs', 'deltaMs', 'missingSlots', 'pulseUs', 'currentMa', 'busVoltageV', 'currentValid', 'voltageValid', 'pwmValid', 'calibration', 'overflow', 'sensorCalibrated', 'scheduleGap'];
export function toCsv(samples) {
  // Keep raw numeric values even when flags invalidate them. NaN stays explicit.
  return CSV_FIELDS.join(',') + '\r\n' + samples.map(s => CSV_FIELDS.map(key => String(s[key])).join(',')).join('\r\n') + '\r\n';
}
