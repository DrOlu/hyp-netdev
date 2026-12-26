// The network device kind (hyp.netdev.device): a Cisco IOS-XE (or similar SSH CLI) device reached through a Pi Roam
// jump machine. Read: fields and inspect (version, uptime, interfaces). Operate: read-only allowlisted show queries.
import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	opt,
	participant,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { netdevPlugin } from "./plugin.ts";

/** The device's one view (hyp.netdev.device). */
export const NetdevDeviceView = netdevPlugin.view("device");

export const InterfaceRow = obj({
	interface: str(),
	ip: str(),
	ok: str(),
	method: str(),
	status: str(),
	protocol: str(),
});

export const InspectResult = obj({
	ok: bool(),
	host: str(),
	hostname: str(),
	version: str(),
	uptime: str(),
	interfaces: arr(InterfaceRow),
	checkedAt: str(),
	durationMs: int(),
});

export const QueryResult = obj({
	ok: bool(),
	command: str(),
	output: str(),
	durationMs: int(),
});

export const NetdevDeviceKind = netdevPlugin.thing("device", {
	version: 1,
	make: { atLeast: editor },
	state: { jump: str(), host: str(), label: str(), wrapper: str() },
	input: obj({
		jump: str({ min: 1, max: 200 }),
		host: str({ min: 1, max: 200 }),
		label: opt(str({ max: 120 })),
		wrapper: opt(str({ max: 500 })),
	}),
	methods: {
		/** Inspects the device via the wrapper on the jump machine: version, uptime, interface status. */
		inspect: method(obj({}), InspectResult),
		/** Runs one allowlisted read-only show command on the device. */
		query: method(obj({ command: str({ min: 1, max: 240 }) }), QueryResult),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["jump", "host", "label", "wrapper", "inspect"],
			atLeast: viewer,
		},
		operate: {
			label: messages.message("tickOperate"),
			gives: ["read", "query"],
			atLeast: participant,
		},
	},
});

export type NetdevDeviceId = IdOf<typeof NetdevDeviceKind>;
export const NetdevDeviceId = str<NetdevDeviceId>();
