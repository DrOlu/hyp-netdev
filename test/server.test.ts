// The device kind on the server: inspect and query run the wrapper on the fake jump machine; every call appends a
// hash-chained audit line; bad commands are refused before reaching the machine; Viewer reads but cannot query.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { NetdevDeviceKind } from "../contract.ts";
import { netdevPlugin } from "../plugin.ts";
import nodeServer, { type MachineLike, setReachForTests } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HOST = "172.31.25.236";
const WRAPPER = "/home/ec2-user/.local/bin/cisco-cli";
let k: KindServer<typeof NetdevDeviceKind>;
let auditFile = "";
let calls: Array<{ command: string; timeout?: number }> = [];

const fakeHost = (machine: string): MachineLike | undefined => {
	if (machine === "missing") return undefined;
	return {
		platform: "posix",
		home: "/home/ec2-user",
		exec: async (command, options) => {
			calls.push({ command, timeout: options.timeout });
			if (command.includes("'inspect'")) {
				const out = JSON.stringify({
					ok: true,
					host: HOST,
					hostname: "ip-172-31-25-236",
					version: "17.18.03a",
					uptime: "9 minutes",
					interfaces: [
						{ interface: "GigabitEthernet1", ip: HOST, ok: "YES", method: "DHCP", status: "up", protocol: "up" },
					],
					checkedAt: "2026-12-26T22:42:42Z",
					durationMs: 12,
				});
				options.onOutput?.(out + "\n");
				return { exitCode: 0, output: out + "\n" };
			}
			if (command.includes("'show'")) {
				const out = JSON.stringify({
					ok: true,
					command: "show ip interface brief",
					output:
						"Interface IP-Address OK? Method Status Protocol\nGigabitEthernet1 " + HOST + " YES DHCP up up\n",
					durationMs: 9,
				});
				options.onOutput?.(out + "\n");
				return { exitCode: 0, output: out + "\n" };
			}
			options.onOutput?.('{"ok":false,"error":"unknown wrapper call"}\n');
			return { exitCode: 1, output: '{"ok":false,"error":"unknown wrapper call"}\n' };
		},
	};
};

beforeEach(async () => {
	auditFile = join(mkdtempSync(join(tmpdir(), "netdev-audit-")), "events.jsonl");
	process.env.OLU_AUDIT_EVENTS = auditFile;
	calls = [];
	setReachForTests(async (machine: string) => fakeHost(machine));
	k = await kindServer({ name: netdevPlugin.name, root: ROOT, server: nodeServer }, NetdevDeviceKind, context);
});
afterEach(() => {
	delete process.env.OLU_AUDIT_EVENTS;
	setReachForTests(undefined);
	k.close();
});

type Entry = {
	seq: number;
	at: number;
	actor: string;
	action: string;
	subject: string;
	detail: string;
	prev: string;
	hash: string;
};

async function participant(jump = "m-1") {
	const ann = await k.person("Ann");
	const device = await k.thingIn(k.pi, "device", { jump, host: HOST, label: "Cisco C8000V", wrapper: WRAPPER });
	await k.role(k.pi, device, { kind: "person", person: ann.person }, "participant");
	return { ann, device };
}

it("inspect runs the wrapper on the jump machine, parses the result and audits it", async () => {
	const { ann, device } = await participant();
	let out: Record<string, unknown> | undefined;
	await k.holding(ann, k.pi, device, async (ref, ctx) => {
		out = (await ref.inspect!({}, ctx)) as Record<string, unknown>;
	});
	assert.equal(out?.hostname, "ip-172-31-25-236");
	assert.equal(out?.version, "17.18.03a");
	assert.equal((out?.interfaces as unknown[]).length, 1);
	assert.equal(calls[0]?.command, "'" + WRAPPER + "' 'inspect'");
	assert.equal(calls[0]?.timeout, 90000);
	const e = JSON.parse(readFileSync(auditFile, "utf8").trim()) as Entry;
	assert.equal(e.action, "netdev.inspect");
	assert.equal(e.subject, "Cisco C8000V");
	assert.match(e.detail, /172\.31\.25\.236 -> 17\.18\.03a/);
	assert.equal(e.prev, "0".repeat(64));
	assert.equal(
		e.hash,
		createHash("sha256")
			.update([e.prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n"))
			.digest("hex"),
	);
});

it("query runs an allowlisted show command and refuses other commands before reaching the machine", async () => {
	const { ann, device } = await participant();
	let out: { command?: string; output?: string } | undefined;
	await k.holding(ann, k.pi, device, async (ref, ctx) => {
		out = (await ref.query!({ command: "show ip interface brief" }, ctx)) as { command?: string; output?: string };
		await assert.rejects(() => ref.query!({ command: "configure terminal" }, ctx), /allowlisted read-only show/);
	});
	assert.equal(out?.command, "show ip interface brief");
	assert.match(out?.output ?? "", /GigabitEthernet1/);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.command, "'" + WRAPPER + "' 'show' 'show ip interface brief'");
	const lines = readFileSync(auditFile, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Entry);
	assert.equal(lines.length, 2);
	assert.equal(lines[0]?.action, "netdev.query");
	assert.match(lines[0]?.detail ?? "", /show ip interface brief -> exit 0/);
	const refused = lines[1]!;
	assert.equal(refused.action, "netdev.query");
	assert.match(refused.detail, /configure terminal -> failed:/);
	assert.equal(refused.prev, lines[0]?.hash);
});

it("an unreachable jump machine fails and is audited", async () => {
	const { ann, device } = await participant("missing");
	await k.holding(ann, k.pi, device, async (ref, ctx) => {
		await assert.rejects(() => ref.inspect!({}, ctx), /jump machine missing can.t be reached/);
	});
	const e = JSON.parse(readFileSync(auditFile, "utf8").trim()) as Entry;
	assert.match(e.detail, /failed: netdev: jump machine missing/);
});

it("lets a Viewer inspect but not query", async () => {
	const ann = await k.person("Ann");
	const device = await k.thingIn(k.pi, "device", { jump: "m-1", host: HOST, label: "Cisco", wrapper: WRAPPER });
	await k.role(k.pi, device, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, device, async (ref, ctx) => {
		assert.equal(ref.query, undefined);
		const out = await ref.inspect!({}, ctx);
		assert.equal(out.ok, true);
	});
});
