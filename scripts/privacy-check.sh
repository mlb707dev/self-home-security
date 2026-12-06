#!/bin/bash
# Same check the pre-push hook runs; see scripts/privacy-check.js.
exec node "$(dirname "$0")/privacy-check.js" "$@"
