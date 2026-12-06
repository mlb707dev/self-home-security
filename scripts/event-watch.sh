#!/bin/bash
# Timestamps every camera event Scrypted logs (motion, doorbell) into ~/homecam/events.log.
# Compare that file against the camera app's own event history to prove alerts arrive.
tail -n 0 -F "$HOME/homecam/scrypted.log" | while IFS= read -r line; do
  case "$line" in
    *motionDetected*|*binaryState*|*ding*|*Ding*) echo "$(date "+%Y-%m-%d %H:%M:%S") $line" >> "$HOME/homecam/events.log";;
  esac
done
