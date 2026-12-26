// The network device card on page stand-ins: inspect summary and interfaces, query box and output, Read-only hides it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { NetdevDeviceKind, NetdevDeviceView } from "../contract.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const device = ids.thing("d1", NetdevDeviceKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
beforeEach(async () => {
	const jump = standInValue<string>("m-1");
	const host = standInValue<string>("172.31.25.236");
	const label = standInValue<string>("Cisco C8000V");
	const wrapper = standInValue<string>("/home/ec2-user/.local/bin/cisco-cli");
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: device, kind: NetdevDeviceKind.name, name: "Cisco C8000V", ticks: ["read", "operate"] }],
			},
			serve: [
				standIn(NetdevDeviceKind, ({ self }) => ({
					jump: () => jump.watch(self),
					host: () => host.watch(self),
					label: () => label.watch(self),
					wrapper: () => wrapper.watch(self),
					inspect: async () => ({
						ok: true,
						host: "172.31.25.236",
						hostname: "ip-172-31-25-236",
						version: "17.18.03a",
						uptime: "9 minutes",
						interfaces: [
							{
								interface: "GigabitEthernet1",
								ip: "172.31.25.236",
								ok: "YES",
								method: "DHCP",
								status: "up",
								protocol: "up",
							},
						],
						checkedAt: "2026-12-26T22:42:42Z",
						durationMs: 12,
					}),
					query: async ({ command }: { command: string }) => ({
						ok: true,
						command,
						output:
							"Interface IP-Address OK? Method Status Protocol\nGigabitEthernet1 172.31.25.236 YES DHCP up up\n",
						durationMs: 9,
					}),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "hyp.netdev", facet: web }],
			address: "/w/" + pi + "/t/" + device + "?view=" + NetdevDeviceView,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("shows device details, inspection summary and interfaces", async () => {
	await page.screen.findByText("Cisco C8000V");
	await page.screen.findByText("Device host: 172.31.25.236");
	await page.screen.findByText("Jump machine: m-1");
	await page.screen.findByText(/Hostname: ip-172-31-25-236/);
	await page.screen.findByText("Interfaces (1)");
	await page.screen.findByText(/GigabitEthernet1/);
	assert.deepEqual(page.errors, []);
});

it("runs an allowlisted show query and displays the output", async () => {
	const input = await page.screen.findByPlaceholderText("read-only show command (e.g. show ip interface brief)");
	await page.user.type(input, "show ip interface brief");
	await page.user.click(await page.screen.findByRole("button", { name: "Query" }));
	await waitFor(() => {
		const out = document.body.querySelector("[data-netdev-output]");
		assert.ok(out, "output block should appear");
		assert.match(out.textContent ?? "", /GigabitEthernet1 172.31.25.236/);
	});
	assert.deepEqual(page.errors, []);
});

it("with Read alone hides the query box", async () => {
	page.behavior.setTicks(device, ["read"]);
	await page.screen.findByText("You can see this device but not query it.");
	await waitFor(() =>
		assert.ok(page.screen.queryByPlaceholderText("read-only show command (e.g. show ip interface brief)") === null),
	);
	assert.deepEqual(page.errors, []);
});
