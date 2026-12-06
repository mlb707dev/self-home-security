# 3. Verify alerts

Prove that every event your camera app shows also reaches this system before you cancel any subscription.

`scripts/event-watch.sh` runs as the `app.homecam.eventwatch` agent. It follows Scrypted's log and writes each motion or doorbell line, with a timestamp, to `~/homecam/events.log`:

```
2026-01-01 18:02:55 i Driveway motionDetected: true
2026-01-01 18:03:25 i Driveway motionDetected: false
```

The example is illustrative, but the format is real. A motion event appears as `true`, followed by `false` about 30 seconds later.

## Walk test

1. Walk past each camera and press the doorbell. Note the times.
2. Check that each event lands within a few seconds:

   ```bash
   tail -50 ~/homecam/events.log
   ```

3. Over a full day, compare the log with your camera app's event history. Fix any event that's missing from the log before you rely on the system.

Offline cameras and cameras with low batteries report nothing; that's expected.
