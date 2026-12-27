// The network device kind on the server: inspect and query run through the environments machine connection of the
// card's jump machine (a Radius machine or This device). The jump machine runs the cisco-cli wrapper, which connects
// to the device over SSH with credentials kept on the jump machine; no device password enters Pi state, results or
// the audit trail. Every inspect/query appends one line to the shared hash-chained audit trail (best-effort).
import { createHash } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { callerKeyOf, defineFacet, plugin, str } from "@earendil-works/pi-roam/v1";
import { Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { NetdevDeviceKind } from "./contract.ts";
import { DEFAULT_WRAPPER, parseWrapperResult, validateQuery, wrapperCommand } from "./core.ts";
import { netdevPlugin } from "./plugin.ts";

const Jump = netdevPlugin.thingValue(NetdevDeviceKind, "jump", { version: 1, schema: str(), empty: "" });
const Host = netdevPlugin.thingValue(NetdevDeviceKind, "host", { version: 1, schema: str(), empty: "" });
const Label = netdevPlugin.thingValue(NetdevDeviceKind, "label", { version: 1, schema: str(), empty: "" });
const Wrapper = netdevPlugin.thingValue(NetdevDeviceKind, "wrapper", { version: 1, schema: str(), empty: "" });

type Json = Record<string, unknown>;

export type MachineRunOptions = { cwd?: string; timeout?: number; onOutput?: (text: string) => void };

/** What the server needs of a reached jump machine: a command runner. */
export type MachineLike = {
	platform: string;
	home: string;
	exec(command: string, options: MachineRunOptions, ctx: unknown): Promise<{ exitCode: number; output: string }>;
};

type Reach = (machine: string, ctx: unknown) => Promise<MachineLike | undefined>;

type HostLike = {
	platform: string;
	home: string;
	env: {
		exec(
			command: string,
			options: { cwd?: unknown; timeout?: number; onOutput?: (text: string) => void },
			context: unknown,
		): Promise<{ ok: true; value: { exitCode: number } } | { ok: false; error: { message?: string } }>;
	};
};
type KeepLike = {
	reach(machine: unknown, kind: unknown, context: unknown): Promise<HostLike | undefined>;
	status(machine: unknown): string;
};

const MACHINE_INTERFACE = "pi.environments.machine";
const environments = plugin("pi.environments");
const MachineConnections = environments.registry<KeepLike, KeepLike>("connections", { version: 1 });

let reachOverride: Reach | undefined;

/** Tests: replace the environments machine reach with a fake host (undefined restores the real one). */
export function setReachForTests(reach: Reach | undefined): void {
	reachOverride = reach;
}

// ------------------------------------------------------------------ the shared audit trail (hash-chained JSONL)

const GENESIS = "0".repeat(64);

function auditPath(): string {
	return process.env.OLU_AUDIT_EVENTS ?? join(homedir(), ".config", "pi", "hyp-audit", "events.jsonl");
}

function hashOf(
	prev: string,
	e: { seq: number; at: number; actor: string; action: string; subject: string; detail: string },
): string {
	const body = [prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n");
	return createHash("sha256").update(body).digest("hex");
}

function auditText(value: string, max = 400): string {
	let out = "";
	for (const ch of String(value ?? "")) {
		const code = ch.charCodeAt(0);
		out += code < 32 || code === 127 ? " " : ch;
	}
	return out.replace(/\s+/g, " ").trim().slice(0, max);
}

function redact(text: string): string {
	return String(text ?? "")
		.replace(/\/\/([^/\s:@]+):([^/\s@]+)@/g, "//[redacted]@")
		.replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, "$1[redacted]")
		.replace(
			/((?:password|passwd|pwd|token|secret|api[_-]?key|authorization)\s*[=:]\s*)(?:bearer\s+)?[^\s"']+/gi,
			"$1[redacted]",
		);
}

function withAuditLock<T>(path: string, fn: () => T): T | undefined {
	const lock = path + ".lock";
	let fd: number | undefined;
	const deadline = Date.now() + 2000;
	while (fd === undefined && Date.now() < deadline) {
		try {
			fd = openSync(lock, "wx");
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10000) unlinkSync(lock);
			} catch {
				// another writer may have released it
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}
	if (fd === undefined) return undefined;
	try {
		return fn();
	} finally {
		try {
			closeSync(fd);
		} catch {
			// ignore
		}
		try {
			unlinkSync(lock);
		} catch {
			// ignore
		}
	}
}

function appendAudit(action: string, subject: string, detail: string, actor: string): void {
	try {
		const path = auditPath();
		mkdirSync(dirname(path), { recursive: true });
		withAuditLock(path, () => {
			let prev = GENESIS;
			let seq = 0;
			if (existsSync(path)) {
				const lines = readFileSync(path, "utf8")
					.split("\n")
					.filter((l) => l.trim() !== "");
				const last = lines[lines.length - 1];
				if (last !== undefined) {
					try {
						const j = JSON.parse(last) as Json;
						seq = Number(j.seq ?? 0);
						prev = String(j.hash ?? GENESIS);
					} catch {
						// unreadable last line: continue after the numbering it would have had
					}
				}
			}
			const e = {
				seq: seq + 1,
				at: Date.now(),
				actor: auditText(actor, 120),
				action: auditText(action, 200),
				subject: auditText(subject, 200),
				detail: auditText(detail, 400),
			};
			appendFileSync(path, JSON.stringify({ ...e, prev, hash: hashOf(prev, e) }) + "\n");
		});
	} catch {
		// the audit is best-effort: a card operation must not fail because of it
	}
}

function field(data: Record<string, unknown>, key: string): string {
	const value = data[key];
	return value === null || value === undefined ? "" : String(value);
}

export default defineFacet((host) => {
	thingServer(host, NetdevDeviceKind, {
		values: [Jump, Host, Label, Wrapper],
		implement: ({ thing, self, caller }) => {
			const jump = Jump.at(self, thing);
			const targetHost = Host.at(self, thing);
			const label = Label.at(self, thing);
			const wrapper = Wrapper.at(self, thing);
			const things = self.get(Things, {});
			const machineKeep = reachOverride === undefined ? self.registry(MachineConnections) : undefined;
			const jumpId = () => String(jump.value.value);
			const hostAddress = () => String(targetHost.value.value);
			const wrapperPath = () => String(wrapper.value.value) || DEFAULT_WRAPPER;
			const subject = () => String(label.value.value || hostAddress() || jumpId());
			const actor = () => {
				const p = caller as unknown as { name?: unknown; kind?: unknown };
				return (typeof p.name === "string" && p.name !== "" ? p.name : String(p.kind ?? "unknown")) || "unknown";
			};
			const realReach = async (id: string, ctx: unknown): Promise<MachineLike | undefined> => {
				const keep = machineKeep?.value;
				if (keep === undefined) return undefined;
				const workspace = await things.pi({}, ctx as never);
				const answer = await things.answerOf(
					{ workspace, thing: id as never, callerKey: callerKeyOf({ kind: "server" } as never) },
					ctx as never,
				);
				if (answer === null) return undefined;
				if (answer.kind !== MACHINE_INTERFACE && answer.implements !== MACHINE_INTERFACE) return undefined;
				const host = await keep.reach(id, answer.kind, ctx);
				if (host === undefined) return undefined;
				return {
					platform: host.platform,
					home: String(host.home),
					exec: async (command, options, c) => {
						let out = "";
						const res = await host.env.exec(
							command,
							{
								cwd: options.cwd as never,
								timeout: options.timeout,
								onOutput: (text: string) => {
									out += text;
									options.onOutput?.(text);
								},
							},
							c as never,
						);
						if (!res.ok) throw new Error(res.error.message ?? "netdev: command failed");
						return { exitCode: res.value.exitCode, output: out };
					},
				};
			};
			const reach = (id: string, ctx: unknown) => (reachOverride ?? realReach)(id, ctx);
			const runWrapper = async (args: string[], ctx: unknown, timeoutMs: number) => {
				const host = await reach(jumpId(), ctx);
				if (host === undefined) throw new Error("netdev: jump machine " + jumpId() + " can't be reached");
				const command = wrapperCommand(wrapperPath(), args);
				let output = "";
				const res = await host.exec(
					command,
					{
						timeout: timeoutMs,
						onOutput: (text) => {
							output += text;
							if (output.length > 100000) output = output.slice(-100000);
						},
					},
					ctx,
				);
				return { exitCode: res.exitCode, output };
			};
			return {
				jump: () => jump.value,
				host: () => targetHost.value,
				label: () => label.value,
				wrapper: () => wrapper.value,
				inspect: async (_args, ctx) => {
					const started = Date.now();
					try {
						const res = await runWrapper(["inspect"], ctx, 90000);
						const data = parseWrapperResult(res.output, res.exitCode);
						const rows = Array.isArray(data.interfaces) ? data.interfaces : [];
						const interfaces = rows.map((row) => {
							const entry = row !== null && typeof row === "object" ? (row as Record<string, unknown>) : {};
							return {
								interface: field(entry, "interface"),
								ip: field(entry, "ip"),
								ok: field(entry, "ok"),
								method: field(entry, "method"),
								status: field(entry, "status"),
								protocol: field(entry, "protocol"),
							};
						});
						const version = field(data, "version");
						const result = {
							ok: true,
							host: field(data, "host") || hostAddress(),
							hostname: field(data, "hostname"),
							version,
							uptime: field(data, "uptime"),
							interfaces,
							checkedAt: field(data, "checkedAt") || new Date().toISOString(),
							durationMs:
								typeof data.durationMs === "number" && Number.isFinite(data.durationMs)
									? Math.max(0, Math.round(data.durationMs))
									: Date.now() - started,
						};
						appendAudit("netdev.inspect", subject(), hostAddress() + " -> " + (version || "ok"), actor());
						return result;
					} catch (e) {
						const why = e instanceof Error ? e.message : String(e);
						appendAudit(
							"netdev.inspect",
							subject(),
							hostAddress() + " -> failed: " + redact(auditText(why, 160)),
							actor(),
						);
						throw e;
					}
				},
				query: async ({ command }, ctx) => {
					const started = Date.now();
					let cmd = "";
					try {
						cmd = validateQuery(command);
						const res = await runWrapper(["show", cmd], ctx, 90000);
						const data = parseWrapperResult(res.output, res.exitCode);
						const result = {
							ok: true,
							command: field(data, "command") || cmd,
							output: field(data, "output").slice(-20000),
							durationMs:
								typeof data.durationMs === "number" && Number.isFinite(data.durationMs)
									? Math.max(0, Math.round(data.durationMs))
									: Date.now() - started,
						};
						appendAudit("netdev.query", subject(), cmd + " -> exit " + res.exitCode, actor());
						return result;
					} catch (e) {
						const why = e instanceof Error ? e.message : String(e);
						appendAudit(
							"netdev.query",
							subject(),
							(auditText(cmd || String(command ?? ""), 120) || "(empty)") +
								" -> failed: " +
								redact(auditText(why, 160)),
							actor(),
						);
						throw e;
					}
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			const jump = String(input.jump ?? "").trim();
			const host = String(input.host ?? "").trim();
			const label = String(input.label ?? "").trim();
			const wrapper = String(input.wrapper ?? "").trim() || DEFAULT_WRAPPER;
			if (jump === "") throw new Error("netdev: the jump machine is empty");
			if (host === "") throw new Error("netdev: the device host is empty");
			await Jump.start(thing, jump, ctx);
			await Host.start(thing, host, ctx);
			await Label.start(thing, label, ctx);
			await Wrapper.start(thing, wrapper, ctx);
		},
	});
});
