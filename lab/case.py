#!/usr/bin/env python3
"""case.py VERSION NUMBER MODE [KEY=VALUE ...] (root): one run of the leftover case, as one fresh made-up user.
MODE plain: the app as it ships. again: plain, then Start again on each task that closed as failed. dropin: one settings file that limits every task's group. max: MemoryMax and MemorySwapMax by hand on the leftover's task. highmax: those and MemoryHigh at 90% of it.
Settings: LIMIT (MiB, 2048), RATE (MiB a second, 100), WATCH (seconds at most, 420), WORK (seconds each task works, 330), TASKS (names)."""
import glob, json, os, re, shutil, sqlite3, subprocess as sp, sys, time
version, number, mode = sys.argv[1:4]
opt = {"LIMIT": "2048", "RATE": "100", "WATCH": "360", "WORK": "480", "PEAK": "3000",
       "TASKS": "read1:claude read2:claude read3:claude hold4:claude hold5:claude hold6:claude read7:pi hold8:pi"}
opt.update(a.split("=", 1) for a in sys.argv[4:])
name = f"{version}-{mode}-{number}"
user = f"h{number}"
out = f"/var/lab/{name}"
shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
def sh(cmd, **kw): return sp.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True, **kw)
def read(path, default=""):
    try: return open(path).read()
    except OSError: return default
def num(path):
    try: return int(read(path).strip())
    except ValueError: return 0
lines = []
def say(text): lines.append(text); print(text, flush=True)
def until(seconds, check, step=0.25):
    end = time.time() + seconds
    while time.time() < end:
        got = check()
        if got: return got
        time.sleep(step)
    return None
sh(f"userdel -rf {user}"); sh(f"useradd -m -s /bin/bash {user}")
uid = int(sh(f"id -u {user}").stdout); run = f"/run/user/{uid}"; home = f"/home/{user}"; data = f"{home}/.config/infinitary"
os.chown(out, uid, uid)
sh("systemctl restart systemd-oomd"); sh(f"loginctl enable-linger {user}")
until(20, lambda: os.path.exists(f"{run}/bus"))
env = f"runuser -u {user} -- env -i -C {home} LANG=C.UTF-8 HOME={home} USER={user} LOGNAME={user} XDG_RUNTIME_DIR={run} DBUS_SESSION_BUS_ADDRESS=unix:path={run}/bus INFINITARY_TELEMETRY=off PATH=/usr/bin:/bin"
def as_user(cmd, **kw): return sh(f"{env} {cmd}", **kw)
AXI = "/opt/infinitary/resources/axi-bin/infinitary-axi"
root = f"/sys/fs/cgroup/user.slice/user-{uid}.slice/user@{uid}.service"; crew = f"{root}/infinitary.slice/infinitary-crew.slice"
as_user(f"mkdir -p {data}/integrations/inbox {home}/.local/bin")
as_user(f"sh -c 'umask 077; echo \"x-infinitary-axi-key: $(head -c32 /dev/urandom | od -An -tx1 | tr -d \" \\n\")\" > {data}/integrations/inbox/key; chmod 700 {data}/integrations/inbox'")
since = time.time()
sh(f"systemd-run --quiet --unit=stand-in-{user} --uid={user} -p WorkingDirectory={home} -p OOMScoreAdjust=-900 -E HOME={home} -E LAB_DIR={out} -E LEAK_RATE={opt['RATE']} -E WORK_SECONDS={opt['WORK']} -E PEAK={opt['PEAK']} /opt/lab/node /opt/lab/stand-in.mjs")
if not until(20, lambda: read(f"{out}/port")): say("no stand-in"); print(sh(f"journalctl -u stand-in-{user} --no-pager | tail -5").stdout); sys.exit(1)
with open(f"{home}/.local/bin/claude", "w") as f: f.write(f"#!/bin/sh\nexec {read(out + '/claude-client')} \"$@\"\n")
sh(f"chmod 755 {home}/.local/bin/claude; chown -R {user}: {home}")
started = as_user("/usr/bin/infinitary start-at-boot", timeout=60)
open(f"{out}/start-at-boot.txt", "w").write(started.stdout + started.stderr)
unit = until(10, lambda: next((os.path.basename(p) for p in glob.glob(f"{home}/.config/systemd/user/*.service")), None))
def systemctl(words): return as_user(f"systemctl --user {words}").stdout.strip()
def main_pid(): return int(systemctl(f"show -p MainPID --value {unit}") or 0)
if not until(90, lambda: as_user(f"{AXI} allowance").returncode == 0, 1): say("the app's door never answered"); print(started.stdout, started.stderr, as_user(f'{AXI} allowance'), systemctl('list-units --type=service --no-legend'), sh(f'ls -la {data} {home}/.config').stdout, sh(f'journalctl _UID={uid} --no-pager -o cat | grep -v Listening | tail -40; tail -5 {out}/requests.log', ).stdout); sys.exit(1)
watched = lambda: " ".join(re.findall(r"Path: (\S+)", sh("timeout 20 oomctl").stdout.partition("Memory Pressure Monitored")[2])) or "nothing"
first_watch = watched()
if mode == "dropin":
    folder = f"{home}/.config/systemd/user/infinitary-crew-.slice.d"
    as_user(f"mkdir -p {folder}"); open(f"{folder}/50-limit.conf", "w").write(f"[Slice]\nMemoryMax={opt['LIMIT']}M\nMemorySwapMax={int(opt['LIMIT']) // 8}M\n"); sh(f"chown -R {user}: {folder}")
sh(f"systemctl restart user@{uid}.service")  # as after a reboot: the app starts from its own unit, with no reload of the session's systemd
if not until(90, lambda: as_user(f"{AXI} allowance").returncode == 0, 1): say("the app's door never answered after the session's restart"); sys.exit(1)
time.sleep(5)
if f"/user@{uid}.service" not in watched(): say(f"LAB INVALID: the session is not watched; before the restart: {first_watch}; now: {watched()}"); sys.exit(1)
for words in ["api inf:models:slots:set openrouter/~openai/gpt-luna-latest medium true", "api inf:settings:firstmate-model:set '{\"provider\":\"openrouter\",\"id\":\"~openai/gpt-luna-latest\"}'"]:
    got = as_user(f"{AXI} {words}")
    if got.returncode: say(f"refused: {words}: {(got.stdout + got.stderr)[:400]}")
def rows(query):
    try:
        with sqlite3.connect(f"file:{data}/firstmate.db?mode=ro", uri=True, timeout=5) as db: return db.execute(query).fetchall()
    except sqlite3.Error as error: return [("error", str(error))]
def ids(): return {t[4:]: i for i, t in rows("select id, title from tasks where title like 'lab-%'")}
def start(task, model):
    got = as_user(f"{AXI} say 'start work: lab-{task} on {model}'")
    if got.returncode: say(f"say refused: {(got.stdout + got.stderr)[:300]}")
tasks = [t.split(":") for t in opt["TASKS"].split()]
for task, model in tasks:
    start(task, model)
    if not until(45, lambda: read(f"{out}/{task}.txt")): say(f"{task} never started its program")
time.sleep(15)
def show(u, *props): return systemctl(f"show {u} " + " ".join(f"-p {p}" for p in props)).replace("\n", " ")
def mib(value): return round(value / 1048576)
say(f"== {name}: {sh('dpkg-query -W infinitary').stdout.strip()}; {sh('systemctl --version').stdout.splitlines()[0]}; kernel {os.uname().release}; {read('/proc/meminfo').split()[1]} kB of memory")
say(f"app: unit {unit}, pid {main_pid()}, {show(unit, 'ActiveState', 'NRestarts', 'Restart', 'RestartUSec', 'OOMPolicy')}; log: " + "; ".join(l for l in sh(f"journalctl _UID={uid} --no-pager -o cat").stdout.splitlines() if "crew-groups" in l or "task-keeper" in l))
say(f"crew group: high {mib(num(crew + '/memory.high'))} MiB, max {mib(num(crew + '/memory.max'))} MiB, swap {mib(num(crew + '/memory.swap.max'))} MiB; {show('infinitary-crew.slice', 'ManagedOOMMemoryPressure', 'ManagedOOMMemoryPressureLimit')}")
say("session: " + sh(f"systemctl show user@{uid}.service -p ManagedOOMMemoryPressure -p ManagedOOMMemoryPressureLimit").stdout.replace("\n", " "))
say(f"systemd-oomd watches: {watched()} (right after start at boot was turned on: {first_watch})")
app_pid, app_was = main_pid(), time.time()
start("leak", "claude")
noted = until(60, lambda: read(f"{out}/leak.txt").split())
if not noted: say("the leftover never started"); sys.exit(1)
leak, born = int(noted[0]), float(noted[1]); slices = {task: f"infinitary-crew-{i}.slice" for task, i in ids().items()}
t = lambda: round(time.time() - born, 1)
if mode in ("max", "highmax"):
    limit = int(opt["LIMIT"]); words = [f"MemoryMax={limit}M", f"MemorySwapMax={limit // 8}M"] + ([f"MemoryHigh={limit * 9 // 10}M"] if mode == "highmax" else [])
    say(f"limit by hand on the leftover's task at {t()} s: {' '.join(words)} -> {as_user('systemctl --user set-property --runtime ' + slices['leak'] + ' ' + ' '.join(words)).stderr.strip() or 'taken'}")
if mode == "dropin": say("each task's group: " + "; ".join(f"{k} max {mib(num(f'{crew}/{v}/memory.max'))} MiB swap {mib(num(f'{crew}/{v}/memory.swap.max'))} MiB" for k, v in slices.items()) + f"; crew max {mib(num(crew + '/memory.max'))} MiB")
def alive(pid):
    state = read(f"/proc/{pid}/stat").rsplit(")", 1)
    return len(state) == 2 and state[1].split()[0] != "Z" and "leak.py" in read(f"/proc/{pid}/cmdline")
def pressure(path):
    m = re.search(r"^full avg10=([\d.]+)", read(f"{path}/memory.pressure"), re.M); return float(m[1]) if m else 0
def stat(path, key):
    m = re.search(rf"^{key} (\d+)$", read(f"{path}/memory.stat"), re.M); return int(m[1]) if m else 0
time.sleep(8)
say(f"the command ended; leftover alive {alive(leak)} at {t()} s, parent {sh(f'ps -o ppid=,comm= -p $(ps -o ppid= -p {leak})').stdout.strip()}, session {sh(f'ps -o sid= -p {leak}').stdout.strip()}, group {read(f'/proc/{leak}/cgroup').strip().split('/')[-1]}")
oomd = lambda: [l for l in sh(f"journalctl -u systemd-oomd --since @{int(since)} -o json --no-pager").stdout.splitlines() if "Killed " in l]
samples, last_stop, stops, leak_end, app_seen, monitor = [], None, 0, None, [app_pid], open(f"{out}/monitor.jsonl", "w")
while t() < int(opt["WATCH"]):
    pid = main_pid() if len(samples) % 2 == 0 else app_seen[-1]
    if pid != app_seen[-1]: app_seen.append(pid); say(f"  {t()} s: the app's main program is now {pid or 'gone'}")
    here = alive(leak)
    if not here and leak_end is None: leak_end = t(); say(f"  {leak_end} s: the leftover ended")
    row = {"t": t(), "free": round(int(re.search(r"MemAvailable:\s+(\d+)", read("/proc/meminfo"))[1]) / 1024), "crew": mib(num(f"{crew}/memory.current")), "swap": mib(num(f"{crew}/memory.swap.current")), "crewfull": pressure(crew), "userfull": pressure(root), "leak": here, "app": pid,
           "tasks": {task: [mib(num(f"{crew}/{s}/memory.current")), stat(f"{crew}/{s}", "pgscan"), pressure(f"{crew}/{s}")] for task, s in slices.items()}}
    samples.append(row); monitor.write(json.dumps(row) + "\n"); monitor.flush()
    found = len(oomd()) if len(samples) % 3 == 0 else stops
    if found != stops: stops, last_stop = found, time.time()
    if leak_end is not None and time.time() - born > leak_end + 60 and (last_stop is None or time.time() - last_stop > 60): break
    time.sleep(1)
def who(path):
    for task, i in ids().items():
        if i in path: return task
    return "THE APP" if str(unit).removesuffix(".service") in path or "app-infinitary" in path else path.replace(f"/user.slice/user-{uid}.slice/user@{uid}.service", "")
order = []
for l in oomd():
    e = json.loads(l); m = re.search(r"Killed (\S+) due to (.*)", e["MESSAGE"]); at = round(int(e["__REALTIME_TIMESTAMP"]) / 1e6 - born, 1)
    judged = re.search(r"for (\S+) being ([\d.]+%) > ([\d.]+%)", m[2])
    order.append({"at": at, "who": who(m[1]), "by": "crew limit" if judged and judged[1].endswith("infinitary-crew.slice") else "session limit", "pressure": judged and judged[2], "limit": judged and judged[3]})
    say(f"  systemd-oomd at {at} s: {order[-1]['who']} ({order[-1]['by']}, {order[-1]['pressure']} > {order[-1]['limit']})")
text = sh(f"journalctl -u systemd-oomd --since @{int(since)} -o short-unix --no-pager").stdout
empty = 0
for block in re.split(r"(?m)^(?=.*Considered \d+ cgroups)", text)[1:]:
    if "Killed /" not in block: empty += 1
if empty: say(f"  systemd-oomd chose {empty} more times and stopped nothing")
kernel = [json.loads(l) for l in sh(f"journalctl -k --since @{int(since)} -o json --no-pager").stdout.splitlines() if "Killed process" in l]
for e in kernel: say(f"  kernel at {round(int(e['__REALTIME_TIMESTAMP']) / 1e6 - born, 1)} s: {e['MESSAGE'][:150]}")
def finished(task): return "finished" in read(f"{out}/{task}.txt")
def ran_to(task):
    m = re.findall(r"^([\d.]+)", read(f"{out}/{task}.txt"), re.M); return round(float(m[-1]) - born, 1) if m else None
end, columns = {}, [c[1] for c in rows("pragma table_info(tasks)")]
fields = [c for c in ("id", "title", "status", "closed_reason", "error") if c in columns]
time.sleep(3)
for r in rows(f"select {', '.join(fields)} from tasks where title like 'lab-%'"):
    d = dict(zip(fields, r)); task = d.pop("title")[4:]; d["program"] = "ran on" if finished(task) or (task != "leak" and (ran_to(task) or 0) > t() - 30) else f"last wrote at {ran_to(task)} s"
    d["events"] = [e[0][:170] for e in rows(f"select text from task_events where task_id = '{d['id']}' order by rowid desc limit 5")]; end[task] = d
for task, d in sorted(end.items()): say(f"  task {task}: {d['status']} {d.get('closed_reason') or ''}; program {d['program']}")
kept = {}
for ref in sh(f"find {data} -maxdepth 5 -name packed-refs -o -maxdepth 8 -path '*refs/infinitary/kept/*' -type f").stdout.split():
    for task, d in end.items():
        if d["id"] in ref: kept[task] = ref
for task, d in end.items():
    if d["status"] in ("open", "active"): continue
    repo = kept[task].split("/refs/")[0] if task in kept else None
    text = as_user(f"git --git-dir={repo} show refs/infinitary/kept/{d['id']}:notes-{task}.txt").stdout.strip() if repo else ""
    say(f"  {task} closed; its unsaved file was {'kept: ' + text if text else 'not found in the kept copy'}; {d['events'][:3]}")
say(f"app: pids {app_seen}, {show(unit, 'ActiveState', 'NRestarts', 'Result')}")
def starts(task): return len(re.findall("started", read(f"{out}/{task}.txt")))
def again(names, when):
    got = {}
    for task in names:
        old, n = end[task]["id"], starts(task); r = as_user(f"{AXI} api inf:task:run {old} start-again null")
        began = bool(until(40, lambda: starts(task) > n)); got[task] = [began, time.time(), (r.stdout + r.stderr).strip()[:160]]
    time.sleep(60)
    for task, (began, at, answer) in got.items():
        runs = began and (ran_to(task) or 0) > t() - 10; found = read(f"{out}/{task}.found").split()
        row = next((r for r in rows(f"select status, closed_reason from tasks where title = 'lab-{task}' order by created_at desc limit 1")), None)
        say(f"  start again {when}: {task}: program {'started' if began else 'did not start: ' + answer}, {'still running 60 s later' if runs else 'not running 60 s later'}, task {row}, its saved file in the new working copy: {found[-1] if len(found) > 1 else 'not asked'}")
        tries.append({"task": task, "when": when, "began": began, "runs": runs, "found": found[1:], "row": row})
tries = []
if mode == "again":
    lost = [k for k, d in sorted(end.items()) if d.get("closed_reason") == "failed"]
    if leak_end is None: again(lost[::2], "beside the leftover"); lost = lost[1::2]
if leak_end is None:
    before = t(); answer = as_user(f"{AXI} api inf:task:abort {end['leak']['id']}"); gone = until(60, lambda: not alive(leak), 0.5)
    say(f"  leftover still alive at {before} s; its task stopped then ({answer.returncode}); leftover ended {f'by {t()} s' if gone else 'NOT, still alive 60 s later'}")
if mode == "again": again(lost, "once the leftover was gone")
sh(["sqlite3", f"{data}/firstmate.db", f".backup {out}/record.db"])
peak = max((r["tasks"].get("leak", [0])[0] for r in samples), default=0)
summary = {"version": version, "mode": mode, "case": number, "options": opt, "order": order, "kernel": [e["MESSAGE"][:150] for e in kernel], "empty_rounds": empty, "tries": tries, "watched": watched(), "leak_end": leak_end, "leak_peak_mib": peak, "app_pids": app_seen,
           "tasks": {k: {"status": d["status"], "reason": d.get("closed_reason"), "program": d["program"]} for k, d in end.items()},
           "failed": sorted(k for k, d in end.items() if d.get("closed_reason") == "failed" or d["status"] == "failed")}
json.dump(summary, open(f"{out}/summary.json", "w"), indent=1); open(f"{out}/result.txt", "w").write("\n".join(lines) + "\n")
say(f"SUMMARY {name}: stopped in order {[o['who'] for o in order]}, kernel {len(kernel)}, app lost {len(app_seen) > 1}, failed {summary['failed']}, leftover ended {leak_end}, peak {peak} MiB")
sh(f"journalctl _UID={uid} --no-pager -o short-precise > {out}/app-journal.txt; journalctl -u systemd-oomd --since @{int(since)} --no-pager -o short-precise > {out}/oomd-journal.txt; systemctl stop stand-in-{user}; loginctl disable-linger {user}; systemctl stop user@{uid}.service")
sh(f"pkill -KILL -u {user}; userdel -rf {user}; rm -rf /var/tmp/lab-files-*")
