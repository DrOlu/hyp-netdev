# Changelog

## [0.1.1] - 2026-12-26

- Allowlist: add read-only OSPF/IP routing protocol queries (show ip ospf, show ip ospf interface [brief], show ip protocols).

## [0.1.0] - 2026-12-26

- First release: **hyp.netdev** Network device card for SSH-CLI devices through a Pi Roam jump machine.
- Read-only inspect (hostname, version, uptime, interfaces) and query (allowlisted show commands).
- Shared hash-chained audit trail for inspect/query; credentials stay on the jump machine.
- Cisco C8000V wrapper (cisco-cli) installed on the aws-linux jump host: Python 3 stdlib pty SSH, pinned host key, 0600 credential file, read-only command allowlist.
- 8 unit tests (core + server) and 3 page tests.
