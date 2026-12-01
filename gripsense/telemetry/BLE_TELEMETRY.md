# GripSense BLE telemetry protocol, version 1

This interface collects MG996R identification data for an independently
developed Chrome Web Bluetooth dashboard. The implementation uses ESP-IDF
5.2.8 and NimBLE on the classic dual-core ESP32. No dashboard is embedded.

## Hardware and calibration mode

Inspection confirmed that Rev A connects incoming PWM from J1.3 directly
to servo J2.3 in copper. GPIO34 only observes that signal through U4.
The firmware cannot change the servo pulse width or disconnect servo power.
The existing algorithm learns a current baseline, detects contact/grip and
asserts J3 STATUS; a robot/Uno can use STATUS to stop increasing its command.
There is no existing on-board PWM force regulator to disable or restore.

**Calibration mode is enabled at boot in the supplied BLE build.** It:

- Leaves the physical PWM passthrough unchanged.
- Bypasses the grip detector and keeps J3 STATUS released (HIGH with the
  Uno pull-up), so its existing STATUS guard cannot regulate the experiment.
- Suspends baseline learning, checkpoint writes and normal TEACH gestures.
- Retains sensor/PWM fault indication and the existing dim LED patterns.
- Acquires current at a target of 100 Hz and reports raw current and voltage.

Disabling calibration restores the existing detector, baseline learning,
TEACH and STATUS behaviour. Detection still runs every 2 ms in that mode,
with telemetry at 100 Hz. Stored baseline and taught margin are preserved.
Mode changes reset contact debounce and cancel an active TEACH gesture.
The boot TEACH gestures for OTA and factory reset still work.

The Uno remains responsible for generating all experimental PWM commands.
If it previously stopped its ramp, entering calibration does not resume that
ramp: send a new position command. The reported PWM is the measured incoming
command, not a shaft-position measurement or a servo acknowledgement.

## Advertising and GATT

| Item | Value |
| --- | --- |
| Advertised complete name | `GripSense` (case-sensitive) |
| Custom primary service | `7b183224-9168-443e-a927-7aeea07e8100` |
| Telemetry characteristic | `7b183224-9168-443e-a927-7aeea07e8101` |
| Telemetry properties | **Notify** only; CCCD `0x2902` provided by NimBLE |
| Mode characteristic | `7b183224-9168-443e-a927-7aeea07e8102` |
| Mode properties | **Read**, **Write with response** |
| Standard services | Generic Access `0x1800`, Generic Attribute `0x1801` |
| Simultaneous clients | One |
| ATT MTU required | 23 (20 bytes of notification payload); no larger MTU needed |
| Pairing/bonding | Not required; no application authentication or bonding |

The custom service UUID is in legacy advertising data. The complete name is
in the scan response because flags + a 128-bit UUID + the name exceed a
31-byte advertising payload. Advertising interval is 100–150 ms.
Advertising resumes after disconnect or a failed connection attempt.

The peripheral requests a 7.5–15 ms connection interval, latency zero,
2-second supervision timeout. The browser/OS central chooses the actual
parameters. More than one notification can arrive in a connection event.
Notifications are not application-acknowledged or replayed.

## Telemetry packet

Each notification contains **exactly one 20-byte binary packet**. All
multibyte values are **little-endian**. Floats are IEEE-754 binary32.
Do not parse the packet as text, and do not use browser arrival time as the
measurement timestamp.

| Offset | Bytes | Type | Field | Meaning / units |
| ---: | ---: | --- | --- | --- |
| 0 | 1 | `uint8` | version | Always `1` |
| 1 | 1 | `uint8` | flags | Bitmask below |
| 2 | 2 | `uint16` | pulse_us | Latest valid incoming PWM pulse width, µs; `0` if invalid |
| 4 | 4 | `uint32` | sequence | Scheduled sample number, beginning at `0` when acquisition starts |
| 8 | 4 | `uint32` | timestamp_ms | ESP32 monotonic milliseconds since boot, at acquisition-loop entry before current read |
| 12 | 4 | `float32` | current_ma | Signed raw current in mA; NaN when invalid |
| 16 | 4 | `float32` | bus_voltage_v | INA219 bus voltage in V; NaN when read failed |

| Flag bit | Mask | Meaning when set |
| ---: | --- | --- |
| 0 | `0x01` | Current valid: current read succeeded, bus/overflow status read succeeded, calibration matches, math overflow clear |
| 1 | `0x02` | Bus voltage read succeeded |
| 2 | `0x04` | PWM valid: a 400–3000 µs pulse was received within the preceding 100 ms |
| 3 | `0x08` | Calibration mode was used for this acquisition iteration |
| 4 | `0x10` | INA219 bus register reported math overflow; current is invalid |
| 5 | `0x20` | INA219 calibration register was successfully read and equals `16384` |
| 6 | `0x40` | At least one 10 ms sampling slot was skipped before this sample |
| 7 | `0x80` | Reserved; zero in version 1 |

A missing PWM signal does not stop current/voltage sampling. Its pulse field
is zero and bit 2 is clear. A missing sensor produces invalid fields rather
than fake zero readings. Honour flags even if a numeric field looks plausible.
Bit 1 does not by itself establish that current is valid or that the measured
voltage is suitable for operating the servo.

Current is the signed INA219 current-register value multiplied by exactly
`0.125 mA`. All sensor counts retain their original resolution, including
negative readings; there is no averaging, smoothing, baseline subtraction,
clamping or force conversion in the telemetry path. Normal grip detection
continues to use its existing integer-mA units separately.

The sensor configuration remains `0x399F`, with 20 mΩ shunt, calibration
`16384`, 125 µA/current-register LSB, 400 kHz I2C and unchanged pins. Shunt
and bus conversions each take nominally 532 µs in continuous mode, about
1.064 ms for a full cycle. Voltage resolution is 4 mV. Bus voltage is measured
at INA219 VIN−, on the servo side of the shunt, relative to board ground.
See the [TI INA219 datasheet](https://www.ti.com/lit/ds/symlink/ina219.pdf).

These are polls of continuously converted registers. Current and voltage
are sequential I2C reads and can straddle sensor conversion cycles; they
are not simultaneous ADC measurements. The timestamp precedes those reads,
not the INA219's unknown internal conversion instant. PWM is the most recent
completed pulse at observation time and will repeat across several 100 Hz
samples for a 50 Hz command source. Its edge-ISR measurement has scheduling
jitter; the actual electrical passthrough does not depend on that ISR.

### Timing and loss

Target acquisition/notification frequency is **100 Hz** (one sample per
10 ms; 2,000 payload bytes/second). Sampling continues without a subscriber.
Sequence numbers continue through unsubscribed periods, disconnections,
queue congestion and mode changes. Reboot restarts sequence numbering.

For two packets in the same boot session:

```js
const delta = (current.sequence - previous.sequence) >>> 0;
const missingSlots = delta > 0 ? delta - 1 : 0;
const elapsedMs = (current.timestampMs - previous.timestampMs) >>> 0;
```

Sequence wraps modulo 2^32 (about 497 days at 100 Hz). Timestamp wraps
modulo 2^32 milliseconds (about 49.7 days). Start a new dataset segment
after a reboot; a first packet following reconnect does not prove continuity
with a previous boot. A zero sequence delta is a duplicate, not a new sample.

The sense task is pinned to core 1. NimBLE host/radio use core 0. The sense
task makes no BLE calls or heap allocations and submits to an eight-sample
queue with **zero wait**. NimBLE drains at most four samples per 5 ms host
event. Queue-full, mbuf-allocation and notification-submission failures drop
samples. Samples older than 100 ms are discarded before submission to BLE.
That limit excludes buffering already inside the OS/radio/browser.
Subscription generations prevent old queued data reaching a new subscriber.

Sampling uses absolute FreeRTOS deadlines. After an overrun, missed slots
are skipped and reflected in sequence numbers and bit 6; no catch-up burst
is generated. Sensor faults can exceed a deadline because the original
100 ms I2C timeout/recovery behaviour is retained. Timestamp deltas expose
actual timing. A sequence gap without bit 6 can indicate a transport drop
or time spent disconnected. Sequence counts alone cannot identify every
transport-layer loss mechanism.
The schedule allows up to one 1 ms RTOS tick of early wakeup to avoid losing
samples when RTOS and microsecond-clock phases differ. Actual timestamps
remain unadjusted; use their deltas for identification.

In calibration, no per-sample logs or baseline/TEACH flash writes occur.
Allow at least five seconds after boot before collecting a run: existing
OTA startup validation may write OTA metadata once after three seconds.
BLE is not started in the separate Wi-Fi OTA maintenance mode.

## Mode control

Read returns **one byte**, the currently requested mode:

| Value | Mode |
| --- | --- |
| `0x01` | Enable calibration passthrough |
| `0x00` | Restore normal grip detection, learning and TEACH |

Write exactly one byte with response. Other lengths return ATT error
`0x0D`; values other than 0/1 return ATT error `0x13`. The write response
acknowledges the request. The sense task applies it on its next iteration,
normally within 10 ms; an in-progress I2C timeout can delay it. A mode read
reports the request, while telemetry bit 3 confirms what was actually used.
Wait for packets with the desired bit value before recording a run. Older
queued packets may still arrive immediately after a successful mode write.

Mode is held in RAM. Disconnect/reconnect preserves it; a power cycle/reset
restores the build default. No mode change writes NVS. To start in normal
mode after every reset, disable `CONFIG_GRIPSENSE_CALIBRATION_DEFAULT` in
menuconfig and rebuild. Disabling `CONFIG_GRIPSENSE_BLE_TELEMETRY` restores
the original normal-mode default and removes this GATT interface.

## Chrome connection and subscription

Use Chrome on a platform supporting Web Bluetooth, serve the dashboard over
HTTPS or localhost, and initiate `requestDevice()` from a user gesture.
Chrome's [Web Bluetooth documentation](https://developer.chrome.com/docs/capabilities/bluetooth)
describes permissions, service filters and notifications.

```js
const SERVICE = '7b183224-9168-443e-a927-7aeea07e8100';
const TELEMETRY = '7b183224-9168-443e-a927-7aeea07e8101';
const MODE = '7b183224-9168-443e-a927-7aeea07e8102';

// Call from a Connect button handler. A service filter grants service access.
const device = await navigator.bluetooth.requestDevice({
  filters: [{ services: [SERVICE] }],
});
const server = await device.gatt.connect();
const service = await server.getPrimaryService(SERVICE);
const telemetry = await service.getCharacteristic(TELEMETRY);
const mode = await service.getCharacteristic(MODE);

function decodeTelemetry(v) {
  if (v.byteLength !== 20 || v.getUint8(0) !== 1) {
    throw new Error('Unsupported GripSense telemetry packet');
  }
  const flags = v.getUint8(1);
  return {
    version: 1, flags,
    pulseUs: v.getUint16(2, true),
    sequence: v.getUint32(4, true),
    timestampMs: v.getUint32(8, true),
    currentMa: v.getFloat32(12, true),
    busVoltageV: v.getFloat32(16, true),
    currentValid: Boolean(flags & 0x01),
    voltageValid: Boolean(flags & 0x02),
    pwmValid: Boolean(flags & 0x04),
    calibration: Boolean(flags & 0x08),
    overflow: Boolean(flags & 0x10),
    sensorCalibrated: Boolean(flags & 0x20),
    scheduleGap: Boolean(flags & 0x40),
  };
}

telemetry.addEventListener('characteristicvaluechanged', event => {
  const sample = decodeTelemetry(event.target.value);
  // Buffer acquisition data independently of chart rendering. Record only
  // desired-mode samples, retaining validity flags and sequence/timestamps.
  console.log(sample);
});
await mode.writeValueWithResponse(Uint8Array.of(1));
await telemetry.startNotifications(); // Chrome writes the CCCD for you

// Later, restore existing detection:
// await mode.writeValueWithResponse(Uint8Array.of(0));
// const requestedMode = (await mode.readValue()).getUint8(0);
// await telemetry.stopNotifications();
// device.gatt.disconnect();

device.addEventListener('gattserverdisconnected', () => {
  // Mark a data gap. On reconnect, reacquire services/characteristics,
  // reinstall the listener and call startNotifications() again.
});
```

If filtering by `{ name: 'GripSense' }`, also provide
`optionalServices: [SERVICE]`. Reconnection needs a fresh subscription;
notifications do not automatically resume. The device's mode and acquisition
continue throughout disconnection. Keep sample buffering separate from
chart refresh rate to avoid losing data in a busy browser tab.

Golden packet (hex), also covered by the native tests:

```text
01 2f c4 09 ef cd ab 89 67 45 23 01 00 00 00 be 00 00 a0 40
```

It decodes to flags `0x2f`, pulse `2500`, sequence `0x89abcdef`, timestamp
`0x01234567`, current `-0.125 mA`, voltage `5 V`.

## Build, install and validation

From `gripsense_fw`, with ESP-IDF 5.2.8 active:

```sh
idf.py -B build_ble build
./test/run.sh
# If the sibling VirtualLab headers are available:
sh test/run_acquisition.sh
```

For an existing local `sdkconfig`, enable Bluetooth, select NimBLE and
BLE-only controller mode, then enable the two GripSense BLE/calibration
options. Defaults do not override an existing saved configuration. The
tracked defaults select a single peripheral connection, ATT MTU 23 and
NimBLE on core 0. Keep the existing 4 MB/dual-OTA partition layout.

Install `gripsense_fw/build_ble/gripsense_fw.bin` through the existing OTA
page as described in [OTA.md](OTA.md). Use only the application binary.
This change does not require a partition migration or erasing calibration.

Native tests cover packet bytes, timing gaps/wrap, full signed current
resolution and existing detection/baseline regressions. The ESP32 build
verifies the real NimBLE APIs and partition fit. **Radio delivery at 100 Hz,
Chrome subscription, reconnection and electrical timing still require bench
verification; a successful build is not evidence of measured BLE throughput.**
The optional acquisition harness executes the real sense loop with a fake
clock and sensor, checking 100 Hz acquisition despite failed BLE submissions,
mode changes, STATUS bypass, unchanged baseline and timeout gaps. Driver
tests verify the preserved INA219 setup, raw signed reads and invalid data.

On the bench: capture at least 60 seconds, calculate timestamp/sequence
deltas, verify raw values against instruments, disconnect/reconnect during
PWM, switch both modes, and confirm STATUS and TEACH behaviour. Compare
input and output PWM with a scope while BLE is connected and disconnected.

## Extending for control

`telemetry_sample_t` and its explicit encoder separate acquisition from
transport. Future force estimates, targets, gains and control outputs can
be added through additional versioned characteristics/encoders. Keep this
version-1 20-byte layout stable; larger packets need a new version/UUID and
an explicit MTU or fragmentation contract. Do not silently append fields.
The existing detector remains available as the normal-mode policy.
Closed-loop actuation must command the external PWM generator or use a
hardware revision that permits ESP32 PWM output; Rev A cannot override its
direct J1-to-J2 connection through firmware alone.
