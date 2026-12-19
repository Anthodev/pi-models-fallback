import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { readConfig } from "./config.ts";
import { configure } from "./menu.ts";
import { registerRuntime } from "./runtime.ts";

function configFile() {
	return join(getAgentDir(), "models-fallback.json");
}

export default function fallback(pi: ExtensionAPI): void {
	pi.registerCommand("fallback", {
		description: "Configure model fallback rules",
		async handler(_args, ctx) {
			try {
				await configure(ctx, configFile());
			} catch {
				ctx.ui.notify("Fallback: could not read, validate or save models-fallback.json.", "error");
			}
		},
	});
	registerRuntime(pi, () => readConfig(configFile()));
}
