# GripSense site

Static website deployed from GitHub to Netlify. The existing published site directory is `gripsense/`; no build step or new dependencies are required.

## Bluetooth telemetry

Open `/telemetry/` in Chrome on a Web Bluetooth supported platform over HTTPS (or localhost). Connect from the button and select the board. Connection reads the requested mode without changing it. Use the mode buttons explicitly; telemetry confirms the applied mode. Calibration bypasses the STATUS grip guard, and disconnect does not restore normal mode.

The page displays current, servo-side voltage and measured incoming PWM. It cannot generate PWM or control servo power. The existing Uno remains the actuator controller.

Recording preserves version 1 raw samples, flags, sequence numbers and device timestamps in a downloadable CSV. Charts refresh independently at 10 Hz, display the last ten seconds and break at missing/invalid samples. Buffering is browser-local; recordings stop on disconnect, timing reset, mode change, a two-second stream stall or 360,000 samples. Download before closing the page. Each subscription starts a new dataset segment because reconnect cannot prove continuity across reboot.

## Local verification

Requires Node.js 18+ for tests; there are no npm dependencies.

```sh
node --test test/*.test.mjs
python3 -m http.server 8765 --directory gripsense
```

Open `http://localhost:8765/telemetry/`. Tests cover packet decoding, wraparound/loss, invalid values, and the dashboard lifecycle with a simulated BLE device. They do not establish real radio throughput or hardware behavior.

## Hardware acceptance

Using the updated firmware, capture at least 60 seconds. Check CSV timestamp and sequence deltas, signed raw values and flags against instruments. Disconnect/reconnect, switch modes and verify that recording stops and mode confirmation is required. Verify STATUS and TEACH behavior and compare input/output PWM on a scope. The BLE protocol is retained at `gripsense/telemetry/BLE_TELEMETRY.md`.
