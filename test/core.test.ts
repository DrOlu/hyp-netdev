// Core helper tests: read-only show allowlist, POSIX quoting for the jump wrapper and wrapper JSON parsing.
import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_WRAPPER, parseWrapperResult, shellQuote, validateQuery, wrapperCommand } from "../core.ts";

it("normalizes and allows read-only show commands, including include filters", () => {
	assert.equal(validateQuery("  show   ip   interface brief "), "show ip interface brief");
	assert.equal(validateQuery("show version | include Version"), "show version | include Version");
	assert.equal(validateQuery("show interfaces Gi1"), "show interfaces Gi1");
	assert.equal(validateQuery("SHOW CLOCK"), "SHOW CLOCK");
	assert.equal(validateQuery("show ip ospf interface brief"), "show ip ospf interface brief");
	assert.equal(validateQuery("show ip protocols"), "show ip protocols");
});

it("refuses state-changing, unknown and malformed commands", () => {
	for (const bad of [
		"",
		"configure terminal",
		"show running-config",
		"write memory",
		"reload",
		"show version; reload",
		"show version\nreload",
		"show version | append foo",
		"show version | include x | include y",
	]) {
		assert.throws(() => validateQuery(bad), /netdev:/, bad);
	}
});

it("quotes arguments for the jump machine shell and builds wrapper commands", () => {
	assert.equal(shellQuote("show ip interface brief"), "'show ip interface brief'");
	assert.equal(shellQuote("it's"), "'it'\\''s'");
	assert.equal(wrapperCommand("", ["inspect"]), "'" + DEFAULT_WRAPPER + "' 'inspect'");
	assert.equal(wrapperCommand("/opt/cisco-cli", ["show", "show clock"]), "'/opt/cisco-cli' 'show' 'show clock'");
});

it("parses wrapper JSON and turns errors into exceptions", () => {
	assert.deepEqual(parseWrapperResult('{"ok":true,"host":"h"}\n', 0), { ok: true, host: "h" });
	assert.throws(() => parseWrapperResult('{"ok":false,"error":"auth failed"}', 0), /auth failed/);
	assert.throws(() => parseWrapperResult('{"ok":true}', 2), /exited 2/);
	assert.throws(() => parseWrapperResult("not json", 0), /did not return JSON/);
});
