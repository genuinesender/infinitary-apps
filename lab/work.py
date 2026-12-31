# Another task's ordinary program: work.py read|hold|build SECONDS NOTE. Writes a line each round and "finished" at its end.
# read : holds 150 MiB and searches 1.5 GiB of files over and over, as a text search or a compile does.
# hold : holds 500 MiB and uses all of it over and over, as a test run or a local server does.
# build: holds 200 MiB, and for 20 seconds at its middle PEAK MiB, as a link step does.
import os, sys, time
mode, seconds, note = sys.argv[1], float(sys.argv[2]), open(sys.argv[3], "a", buffering=1)
print(os.getpid(), f"{time.time():.1f}", "started", file=note)
def hold(mib): return [bytearray(os.urandom(1 << 20) * 4) for _ in range(mib // 4)]
def use(held):
    for b in held:
        for i in range(0, len(b), 4096): b[i] = (b[i] + 1) % 256
held = hold({"read": 150, "hold": 500, "build": 200}[mode])
start, files, peaked = time.time(), f"/var/tmp/lab-files-{os.path.basename(sys.argv[3])}", False
if mode == "read":
    os.makedirs(files, exist_ok=True)
    for n in range(24):
        with open(f"{files}/{n}", "wb") as f: f.write(os.urandom(1 << 20) * 64)
while time.time() - start < seconds:
    use(held)
    if mode == "read":
        for n in range(24):
            with open(f"{files}/{n}", "rb") as f:
                while f.read(1 << 20): pass
    elif mode == "build" and not peaked and time.time() - start > seconds / 2:
        peaked, more, until = True, hold(int(os.environ.get("PEAK", "3000"))), time.time() + 20
        while time.time() < until: use(more)
        del more
    else: time.sleep(0.2)
    print(f"{time.time():.1f}", file=note)
print(f"{time.time():.1f}", "finished", file=note)
