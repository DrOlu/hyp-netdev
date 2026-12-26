// Pure helpers for the netdev card: the read-only show allowlist, POSIX shell quoting for the jump wrapper,
// and parsing the wrapper's JSON envelope.

export const DEFAULT_WRAPPER = "/home/ec2-user/.local/bin/cisco-cli";

/** Read-only show commands the wrapper may run. Longer forms start with one of these. */
export const ALLOWED_BASE: readonly string[] = [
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
];

const SAFE_CHARS = /^[A-Za-z0-9 ._/-]+$/;
const FILTER_RE = /^(include|exclude|begin|section|count)\b/;

/** Normalizes and validates a read-only show command; throws a plain error when refused. */
export function validateQuery(command: string): string {
	const raw = String(command ?? "");
	for (const ch of raw) {
		const code = ch.charCodeAt(0);
		if (code < 32 || code === 127) throw new Error("netdev: control characters are not allowed");
	}
	const normalized = raw.trim().replace(/\s+/g, " ");
	if (normalized === "") throw new Error("netdev: the command is empty");
	if (normalized.length > 240) throw new Error("netdev: the command is too long");
	const parts = normalized.split("|");
	if (parts.length > 2) throw new Error("netdev: only one pipe filter is allowed");
	const base = parts[0].trim();
	const baseLower = base.toLowerCase();
	const allowed = ALLOWED_BASE.some((prefix) => baseLower === prefix || baseLower.startsWith(prefix + " "));
	if (!allowed) throw new Error("netdev: only allowlisted read-only show commands are allowed");
	if (!SAFE_CHARS.test(base)) throw new Error("netdev: invalid characters in command");
	if (parts.length === 2) {
		const filter = parts[1].trim();
		if (!SAFE_CHARS.test(filter)) throw new Error("netdev: invalid characters in command");
		if (!FILTER_RE.test(filter.toLowerCase())) {
			throw new Error("netdev: unsupported filter (use include/exclude/begin/section/count)");
		}
	}
	return normalized;
}

/** POSIX single-quote a value for the jump machine's shell. */
export function shellQuote(value: string): string {
	return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

/** Builds the wrapper command line run on the jump machine. */
export function wrapperCommand(wrapper: string, args: string[]): string {
	const path = String(wrapper ?? "").trim() || DEFAULT_WRAPPER;
	return [path, ...args].map(shellQuote).join(" ");
}

/** Parses the wrapper's JSON result; throws when the wrapper reported an error. */
export function parseWrapperResult(stdout: string, exitCode = 0): Record<string, unknown> {
	const text = String(stdout ?? "").trim();
	const lines = text.split("\n").filter((line) => line.trim() !== "");
	const last = lines[lines.length - 1] ?? "";
	let parsed: unknown;
	try {
		parsed = JSON.parse(last);
	} catch {
		throw new Error("netdev: the wrapper did not return JSON");
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("netdev: the wrapper returned an unexpected result");
	}
	const obj = parsed as Record<string, unknown>;
	if (obj.ok === false) throw new Error("netdev: " + String(obj.error ?? "the wrapper failed"));
	if (exitCode !== 0) throw new Error("netdev: the wrapper exited " + String(exitCode));
	return obj;
}
