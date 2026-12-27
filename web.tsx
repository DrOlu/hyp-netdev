// The network device card: jump machine / target / wrapper fields, inspection summary (hostname, version, uptime,
// interfaces) and a read-only show-query box. Read alone hides the query box.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CloudIcon,
	ErrorLine,
	InputRow,
	type MakeProps,
	RowList,
	type ThingViewProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { NetdevDeviceKind, NetdevDeviceView } from "./contract.ts";
import { messages } from "./messages.ts";

type InterfaceT = { interface: string; ip: string; ok: string; method: string; status: string; protocol: string };
type InspectT = {
	ok: boolean;
	host: string;
	hostname: string;
	version: string;
	uptime: string;
	interfaces: InterfaceT[];
	checkedAt: string;
	durationMs: number;
};
type QueryT = { ok: boolean; command: string; output: string; durationMs: number };

export default defineFacet((_host, self) => {
	thingPage(self, NetdevDeviceKind, {
		title: messages.message("kindTitle"),
		icon: CloudIcon,
		make: { component: DeviceMake },
		views: [
			{
				id: NetdevDeviceView,
				title: messages.message("view"),
				area: "main",
				component: DeviceScreen,
				read: ["jump", "host", "label", "wrapper"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

/** The make step: jump machine thing id, device host, optional label and wrapper path. */
function DeviceMake({ onState, prefill }: MakeProps<{ jump: string; host: string; label?: string; wrapper?: string }>) {
	const { t } = useMessages(messages);
	const [jump, setJump] = useState(prefill?.jump ?? "");
	const [host, setHost] = useState(prefill?.host ?? "");
	const [label, setLabel] = useState(prefill?.label ?? "");
	const [wrapper, setWrapper] = useState(prefill?.wrapper ?? "");
	const j = jump.trim();
	const h = host.trim();
	const l = label.trim().slice(0, 120);
	const w = wrapper.trim().slice(0, 500);
	useMakeState(
		onState,
		() =>
			j === ""
				? { kind: "missing", line: t("makeMissingJump") }
				: h === ""
					? { kind: "missing", line: t("makeMissingHost") }
					: { kind: "ready", input: { jump: j, host: h, label: l, wrapper: w } },
		[j, h, l, w, t],
	);
	return (
		<RowList>
			<InputRow
				data={{ "data-netdev-jump": "" }}
				label={t("makeJump")}
				onChange={setJump}
				placeholder={t("makeJumpPlaceholder")}
				value={jump}
			/>
			<InputRow
				data={{ "data-netdev-host": "" }}
				label={t("makeHost")}
				onChange={setHost}
				placeholder={t("makeHostPlaceholder")}
				value={host}
			/>
			<InputRow
				data={{ "data-netdev-label": "" }}
				label={t("makeLabel")}
				onChange={setLabel}
				placeholder={t("makeLabelPlaceholder")}
				value={label}
			/>
			<InputRow
				data={{ "data-netdev-wrapper": "" }}
				label={t("makeWrapper")}
				onChange={setWrapper}
				placeholder={t("makeWrapperPlaceholder")}
				value={wrapper}
			/>
		</RowList>
	);
}

/** A device card: details, Inspect summary and read-only query box. */
function DeviceScreen({ held }: ThingViewProps<typeof NetdevDeviceKind, ["jump", "host", "label", "wrapper"]>) {
	const { jump, host, label, wrapper } = held.data;
	const read = held.can.read;
	const operate = held.can.operate;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [inspect, setInspect] = useState<InspectT | null>(null);
	const [inspectError, setInspectError] = useState<string | null>(null);
	const [inspecting, setInspecting] = useState(false);
	const [query, setQuery] = useState("");
	const [result, setResult] = useState<QueryT | null>(null);
	const [queryError, setQueryError] = useState<string | null>(null);

	const loadInspect = async () => {
		if (read === undefined || inspecting) return;
		setInspecting(true);
		const r = await action.overlap((ctx) => read.inspect({}, ctx));
		setInspecting(false);
		if (r.kind === "done") {
			setInspect(r.value as InspectT);
			setInspectError(null);
		} else if (r.kind === "failed") {
			setInspect(null);
			setInspectError(r.error);
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: inspect once, when the read tick is there
	useEffect(() => {
		void loadInspect();
	}, []);

	const onQuery = async () => {
		const c = query.trim();
		if (c === "" || operate === undefined || action.pending) return;
		setResult(null);
		setQueryError(null);
		const r = await action.run((ctx) => operate.query({ command: c }, ctx));
		if (r.kind === "done") setResult(r.value as QueryT);
		else if (r.kind === "failed") setQueryError(r.error);
	};

	const interfaceLines =
		inspect === null
			? ""
			: inspect.interfaces.map((i) => i.interface + "  " + i.ip + "  " + i.status + "/" + i.protocol).join("\n");

	return (
		<Stack gap="small">
			<Text data-netdev-label>{label || t("unnamed")}</Text>
			<Text data-netdev-host>{t("host") + ": " + host}</Text>
			<Text data-netdev-jump>{t("jump") + ": " + jump}</Text>
			<Text data-netdev-wrapper>{t("wrapper") + ": " + wrapper}</Text>
			{inspecting ? (
				<Text data-netdev-status>{t("inspecting")}</Text>
			) : read === undefined ? (
				<Text data-netdev-status>{t("noRead")}</Text>
			) : inspect !== null ? (
				<Stack gap="small">
					<Text data-netdev-status>
						{t("hostname") +
							": " +
							(inspect.hostname || inspect.host) +
							" · " +
							t("version") +
							": " +
							inspect.version +
							" · " +
							t("uptime") +
							": " +
							inspect.uptime}
					</Text>
					<Text data-netdev-checked>{t("checkedAt") + " " + inspect.checkedAt}</Text>
					<Text data-netdev-interfaces-label>{t("interfaces") + " (" + inspect.interfaces.length + ")"}</Text>
					<pre data-netdev-interfaces>{interfaceLines}</pre>
				</Stack>
			) : inspectError !== null ? (
				<ErrorLine text={inspectError} />
			) : (
				<Text data-netdev-status>{t("noInspect")}</Text>
			)}
			{read !== undefined && (
				<Button data-netdev-inspect pending={inspecting} onClick={() => void loadInspect()}>
					{t("inspect")}
				</Button>
			)}
			{operate === undefined ? (
				<Text data-netdev-no-operate>{t("noOperate")}</Text>
			) : (
				<Stack gap="small">
					<input
						data-netdev-query
						aria-label={t("queryPlaceholder")}
						placeholder={t("queryPlaceholder")}
						value={query}
						onChange={(e) => setQuery(e.currentTarget.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								void onQuery();
							}
						}}
					/>
					<Button
						data-netdev-query-submit
						pending={action.pending}
						disabled={query.trim() === ""}
						onClick={() => void onQuery()}
					>
						{t("queryButton")}
					</Button>
				</Stack>
			)}
			{result !== null && (
				<Stack gap="small">
					<Text data-netdev-query-command>{result.command}</Text>
					<Text data-netdev-query-duration>{t("duration") + ": " + result.durationMs + " ms"}</Text>
					<Text data-netdev-output-label>{t("output")}</Text>
					<pre data-netdev-output>{result.output}</pre>
				</Stack>
			)}
			<ErrorLine
				text={
					queryError !== null
						? t("queryError") + ": " + queryError
						: inspectError === null
							? action.error
							: undefined
				}
			/>
		</Stack>
	);
}
