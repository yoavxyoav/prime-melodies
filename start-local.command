#!/bin/zsh
# Double-click in Finder to run Prime Melodies locally.
set -e
cd -- "${0:A:h}"
exec python3 local_server.py
