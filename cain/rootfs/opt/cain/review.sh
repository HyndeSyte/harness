#!/bin/bash
# Cain's way to ask for an outside-model review (review/main.ts runs them).
#   review.sh submit <brief.json>     queue a brief; prints its id
#   review.sh status <id>             the review and each seat, with any fix
#   review.sh result <id>             the machine-readable result, once finished
#   review.sh useful <id> <seat> <n>  how many of a seat's findings were adopted
#   review.sh spend | health          this month's spend per seat against the runner's caps, and the
#                                     round count per open change; the nightly seat check
#   review.sh guard                   the usage guard's reading, in two lines
#   review.sh diff <base> <head> [checkout] [room]
#                                     a pull request's diff from a local checkout, as a ready part of a
#                                     brief's body: lock, vendored and generated files named, not shown
#                                     (git's index lines left out); the full base and head shas on stderr
# No keys here: they live only in the review runner's environment.
exec bun /opt/cain/review/cli.ts "$@"
