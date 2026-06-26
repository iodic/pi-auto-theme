/**
 * Auto-switches pi theme based on macOS system appearance (dark/light mode).
 *
 * Polls system appearance every 3 seconds and applies the configured theme.
 * Config is saved to ~/.pi/agent/auto-theme.json.
 *
 * Commands:
 *   /auto-theme          - Show current config and status
 *   /auto-theme config   - Pick light & dark themes from installed themes
 *   /auto-theme on       - Enable auto-switching
 *   /auto-theme off      - Disable auto-switching
 *
 * macOS only — no-op on other platforms.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execAsync = promisify(exec);

const CONFIG_DIR = join(homedir(), ".pi", "agent");
const CONFIG_FILE = join(CONFIG_DIR, "auto-theme.json");

interface AutoThemeConfig {
	dark: string;
	light: string;
	enabled: boolean;
}

const DEFAULT_CONFIG: AutoThemeConfig = {
	dark: "dark",
	light: "light",
	enabled: true,
};

function loadConfig(): AutoThemeConfig {
	try {
		const raw = readFileSync(CONFIG_FILE, "utf-8");
		return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
	} catch {
		return { ...DEFAULT_CONFIG };
	}
}

function saveConfig(config: AutoThemeConfig): void {
	mkdirSync(CONFIG_DIR, { recursive: true });
	writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + "\n");
}

async function isDarkMode(): Promise<boolean> {
	try {
		const { stdout } = await execAsync(
			"defaults read -g AppleInterfaceStyle",
		);
		return stdout.trim() === "Dark";
	} catch {
		// AppleInterfaceStyle is missing when in light mode
		return false;
	}
}

function isMac(): boolean {
	return process.platform === "darwin";
}

export default function (pi: ExtensionAPI) {
	let intervalId: ReturnType<typeof setInterval> | null = null;
	let lastErrorKey: string | null = null;
	let config = loadConfig();

	function applyTheme(ctx: {
		ui: {
			theme: { readonly name?: string };
			setTheme: (name: string) => { success: boolean; error?: string };
			notify: (msg: string, level: "info" | "warning" | "error") => void;
		};
	}) {
		return async () => {
			const dark = await isDarkMode();
			const themeName = dark ? config.dark : config.light;
			const activeThemeName = ctx.ui.theme.name;

			if (activeThemeName === themeName) {
				lastErrorKey = null;
				return;
			}

			const result = ctx.ui.setTheme(themeName);
			if (result.success) {
				lastErrorKey = null;
				return;
			}

			const errorKey = `${themeName}:${result.error ?? ""}`;
			if (errorKey !== lastErrorKey) {
				lastErrorKey = errorKey;
				ctx.ui.notify(
					`auto-theme: theme "${themeName}" not found: ${result.error}`,
					"warning",
				);
			}
		};
	}

	pi.on("session_start", async (_event, ctx) => {
		if (!isMac() || !config.enabled) return;

		const sync = applyTheme(ctx);
		await sync();

		intervalId = setInterval(async () => {
			if (config.enabled) await sync();
		}, 3000);
	});

	pi.on("session_shutdown", () => {
		if (intervalId) {
			clearInterval(intervalId);
			intervalId = null;
		}
	});

	pi.registerCommand("auto-theme", {
		description: "Configure automatic dark/light theme switching",
		handler: async (args, ctx) => {
			if (!isMac()) {
				ctx.ui.notify("auto-theme only works on macOS", "warning");
				return;
			}

			const trimmed = (args ?? "").trim();

			if (trimmed === "config") {
				const allThemes = ctx.ui.getAllThemes();
				const themeNames = allThemes.map((t) => t.name);

				if (themeNames.length === 0) {
					ctx.ui.notify("No themes found. Install themes first.", "warning");
					return;
				}

				const darkChoice = await ctx.ui.select(
					`Dark mode theme (current: ${config.dark}):`,
					themeNames,
				);
				if (darkChoice === undefined) return;

				const lightChoice = await ctx.ui.select(
					`Light mode theme (current: ${config.light}):`,
					themeNames,
				);
				if (lightChoice === undefined) return;

				config.dark = darkChoice;
				config.light = lightChoice;
				config.enabled = true;
				saveConfig(config);

				// Force reapply
				lastErrorKey = null;
				const sync = applyTheme(ctx);
				await sync();

				// Restart polling if not already running
				if (!intervalId) {
					intervalId = setInterval(async () => {
						if (config.enabled) await sync();
					}, 3000);
				}

				ctx.ui.notify(`auto-theme: dark → ${config.dark}, light → ${config.light}`, "info");
			} else if (trimmed === "off") {
				config.enabled = false;
				saveConfig(config);
				if (intervalId) {
					clearInterval(intervalId);
					intervalId = null;
				}
				ctx.ui.notify("auto-theme disabled", "info");
			} else if (trimmed === "on") {
				config.enabled = true;
				saveConfig(config);
				lastErrorKey = null;
				const sync = applyTheme(ctx);
				await sync();
				if (!intervalId) {
					intervalId = setInterval(async () => {
						if (config.enabled) await sync();
					}, 3000);
				}
				ctx.ui.notify("auto-theme enabled", "info");
			} else {
				const dark = await isDarkMode();
				const status = config.enabled ? "enabled" : "disabled";
				const appearance = dark ? "dark" : "light";
				ctx.ui.notify(
					`auto-theme [${status}]: system=${appearance}, dark → ${config.dark}, light → ${config.light}`,
					"info",
				);
			}
		},
	});
}
