# Network device

A Pi Roam plugin card for network devices that expose an SSH CLI (Cisco IOS-XE first) and are reachable through a Pi Roam jump machine.

## What it does

- **Inspect**: runs the wrapper on the jump machine to get hostname, IOS-XE version, uptime and interface status.
- **Query**: runs one allowlisted read-only show command (show version, show ip interface brief, show ip route, show interfaces, etc.) and shows the output.
- **Audit**: every inspect and query appends a hash-chained line to the shared audit trail.
- **No device password in Pi**: credentials live only on the jump machine (~/.config/hyp-netdev/cisco.json, mode 0600); Pi state/results carry only the jump machine thing id, target host, label and wrapper path.
- **Safe by default**: only read-only show commands from a fixed allowlist are accepted; config, shell and state-changing commands are refused.

The plugin expects a wrapper executable on the jump machine (default /home/ec2-user/.local/bin/cisco-cli) that supports:

    cisco-cli inspect
    cisco-cli show "<allowlisted show command>"

and prints one JSON object. The wrapper source is bundled in wrapper/cisco_cli.py (example config: wrapper/cisco.json.example). The Cisco C8000V wrapper uses Python 3 stdlib only (pty + ssh), a credential file at ~/.config/hyp-netdev/cisco.json and a pinned host key in ~/.config/hyp-netdev/known_hosts.

## Make a card

Add a **Network device** card in the workspace (for example AWS) with:

- **Jump machine**: the machine thing id of the Linux jump machine (Radius machine or This device)
- **Device host**: the device management address on the jump network (e.g. 172.31.25.236)
- **Label**: display name
- **Wrapper path**: optional; defaults to /home/ec2-user/.local/bin/cisco-cli

## Verify

    npm run check
    npm test
    npm run test:page
