# The leftover: leak.py MIB_PER_SECOND NOTE. Holds more memory each second and never gives any back.
import os, sys, time
rate, note = float(sys.argv[1]), sys.argv[2]
open(note, "w").write(f"{os.getpid()} {time.time():.1f}\n")
held, start = [], time.time()
while True:
    held.append(bytearray(os.urandom(1 << 20) * 8))
    wait = start + len(held) * 8 / rate - time.time()
    if wait > 0: time.sleep(wait)
