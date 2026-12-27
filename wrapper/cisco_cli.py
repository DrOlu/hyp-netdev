#!/usr/bin/env python3
"""Read-only Cisco IOS-XE CLI wrapper for hyp.netdev.

Runs allowlisted show commands over SSH from the Linux jump host.
Credentials live in ~/.config/hyp-netdev/cisco.json (0600); never print them.
"""
import json
import os
import pty
import re
import select
import sys
import time
import datetime

CONFIG = os.path.expanduser("~/.config/hyp-netdev/cisco.json")
KNOWN_HOSTS = os.path.expanduser("~/.config/hyp-netdev/known_hosts")

ALLOWED_BASE = [
    "show version",
    "show ip interface brief",
    "show interfaces",
    "show ip interface",
    "show ip route",
    "show ip ospf interface brief",
    "show ip ospf interface",
    "show ip ospf",
    "show ip ospf neighbor",
    "show ip protocols",
    "show arp",
    "show ip arp",
    "show cdp neighbors",
    "show lldp neighbors",
    "show vlan brief",
    "show spanning-tree",
    "show clock",
    "show hostname",
    "show inventory",
    "show license",
    "show ntp status",
    "show logging",
    "show mac address-table",
    "show etherchannel summary",
    "show port-channel summary",
    "show standby",
    "show hsrp",
    "show ip bgp summary",
    "show ip ospf neighbor",
    "show processes cpu",
    "show memory statistics",
    "show users",
    "show ssh",
    "show ip nat translations",
]

def fail(message, code=1):
    print(json.dumps({"ok": False, "error": str(message)[:500]}))
    sys.exit(code)

def load_config():
    try:
        with open(CONFIG, encoding="utf-8") as f:
            cfg = json.load(f)
        for key in ("host", "port", "username", "password"):
            if key not in cfg or cfg[key] in ("", None):
                raise ValueError("missing " + key)
        return cfg
    except Exception as e:
        fail("config error: " + str(e))

def validate_show(command):
    cmd = " ".join(str(command or "").strip().split())
    if not cmd or len(cmd) > 240:
        raise ValueError("empty or too long command")
    if any(ord(c) < 32 or c in ";\r\n\x00" for c in cmd):
        raise ValueError("control characters are not allowed")
    base = cmd.split("|", 1)[0].strip()
    base_norm = " ".join(base.split()).lower()
    allowed = False
    for a in ALLOWED_BASE:
        if base_norm == a or base_norm.startswith(a + " "):
            allowed = True
            break
    if not allowed:
        raise ValueError("command not in the read-only allowlist")
    if "|" in cmd:
        parts = cmd.split("|")
        if len(parts) > 2 or not re.fullmatch(r"[A-Za-z0-9 ._/-]+", cmd):
            raise ValueError("invalid filter syntax")
        filt = parts[1].strip().lower()
        if not re.match(r"^(include|exclude|begin|section|count)\b", filt):
            raise ValueError("unsupported filter")
    elif not re.fullmatch(r"[A-Za-z0-9 ._/-]+", cmd):
        raise ValueError("invalid characters in command")
    return cmd

def run_session(cfg, commands):
    password = str(cfg["password"])
    cmd = [
        "ssh", "-tt",
        "-p", str(cfg["port"]),
        "-o", "StrictHostKeyChecking=yes",
        "-o", "UserKnownHostsFile=" + KNOWN_HOSTS,
        "-o", "PreferredAuthentications=password,keyboard-interactive",
        "-o", "PubkeyAuthentication=no",
        "-o", "ConnectTimeout=10",
        "-o", "NumberOfPasswordPrompts=1",
        str(cfg["username"]) + "@" + str(cfg["host"]),
    ]
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp("ssh", cmd)
        os._exit(127)
    buf = b""
    def drain(seconds):
        nonlocal buf
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = select.select([fd], [], [], 0.15)
            if not r:
                continue
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                return False
            if not chunk:
                return False
            buf += chunk
        return True
    def wait(pattern, timeout):
        end = time.time() + timeout
        rx = re.compile(pattern, re.S | re.M)
        while time.time() < end:
            if rx.search(buf.decode("utf-8", "replace")):
                return True
            if not drain(0.2):
                break
        return bool(rx.search(buf.decode("utf-8", "replace")))
    try:
        if not wait(r"(?i)password\s*:", 15):
            text = buf.decode("utf-8", "replace")
            if "permission denied" in text.lower() or "authentication failed" in text.lower():
                raise RuntimeError("authentication failed")
            raise RuntimeError("no password prompt (host unreachable or SSH refused)")
        os.write(fd, (password + "\n").encode())
        # Wait for a CLI prompt (# or >) on its own line after authentication.
        if not wait(r"(?m)^[^\r\n]{1,80}[#>]\s*$", 15):
            text = buf.decode("utf-8", "replace")
            if "permission denied" in text.lower() or "authentication failed" in text.lower():
                raise RuntimeError("authentication failed")
            raise RuntimeError("no CLI prompt after login")
        text = buf.decode("utf-8", "replace")
        m = None
        for m in re.finditer(r"(?m)^([^\r\n]{1,80}[#>])\s*$", text):
            pass
        prompt = m.group(1) if m else None
        if not prompt:
            raise RuntimeError("could not identify CLI prompt")
        def run_one(command, timeout=25):
            nonlocal buf
            buf = b""
            os.write(fd, (command + "\n").encode())
            end = time.time() + timeout
            rx = re.compile(re.escape(prompt) + r"\s*$")
            seen_prompt = False
            while time.time() < end:
                s = buf.decode("utf-8", "replace")
                # Ignore the echoed command line; require prompt after it.
                if rx.search(s) and len(s) > len(command) + len(prompt):
                    seen_prompt = True
                    break
                if not drain(0.2):
                    break
            if not seen_prompt:
                raise RuntimeError("command timed out or SSH session closed: " + command[:80])
            s = buf.decode("utf-8", "replace")
            s = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", s)
            lines = s.replace("\r", "").split("\n")
            # Drop echoed command and trailing prompt line.
            if lines and lines[0].strip() == command.strip():
                lines = lines[1:]
            while lines and lines[-1].strip() == "":
                lines.pop()
            if lines and lines[-1].strip() == prompt.strip():
                lines.pop()
            return "\n".join(lines).rstrip() + "\n"
        run_one("terminal length 0", 10)
        outputs = []
        for c in commands:
            outputs.append(run_one(c))
        try:
            os.write(fd, b"exit\n")
            time.sleep(0.3)
        except OSError:
            pass
        return outputs
    finally:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.waitpid(pid, 0)
        except OSError:
            pass

def parse_interfaces(text):
    rows = []
    for line in text.splitlines():
        line = line.rstrip()
        if not line or line.startswith("Interface") or line.startswith("Interface "):
            continue
        m = re.match(r"^(\S+)\s+(\S+)\s+(YES|NO)\s+(\S+)\s+(\S+)\s+(\S+)\s*$", line)
        if m:
            rows.append({
                "interface": m.group(1),
                "ip": m.group(2),
                "ok": m.group(3),
                "method": m.group(4),
                "status": m.group(5),
                "protocol": m.group(6),
            })
    return rows

def inspect(cfg):
    started = time.time()
    outs = run_session(cfg, ["show version", "show ip interface brief"])
    ver = outs[0]
    version = None
    hostname = None
    uptime = None
    m = re.search(r"Cisco IOS XE Software,\s+Version\s+(\S+)", ver)
    if m:
        version = m.group(1)
    if version is None:
        m = re.search(r"Cisco IOS Software[^\n]*Version\s+(\S+)", ver)
        if m:
            version = m.group(1)
    m = re.search(r"(?m)^(\S+)\s+uptime is\s+(.+?)\s*$", ver)
    if m:
        hostname = m.group(1)
        uptime = m.group(2)
    interfaces = parse_interfaces(outs[1])
    return {
        "ok": True,
        "host": cfg["host"],
        "hostname": hostname,
        "version": version,
        "uptime": uptime,
        "interfaces": interfaces,
        "checkedAt": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "durationMs": int((time.time() - started) * 1000),
    }

def main():
    args = sys.argv[1:]
    if not args:
        fail("usage: cisco-cli inspect | show <command>")
    cfg = load_config()
    mode = args[0].lower()
    try:
        if mode == "inspect":
            print(json.dumps(inspect(cfg)))
            return
        if mode == "show":
            if len(args) < 2:
                fail("usage: cisco-cli show <command>")
            command = " ".join(args[1:])
            cmd = validate_show(command)
            started = time.time()
            out = run_session(cfg, [cmd])[0]
            print(json.dumps({
                "ok": True,
                "command": cmd,
                "output": out[:60000],
                "durationMs": int((time.time() - started) * 1000),
            }))
            return
        fail("unknown mode: " + mode)
    except ValueError as e:
        fail(str(e))
    except Exception as e:
        fail(str(e))

if __name__ == "__main__":
    main()
