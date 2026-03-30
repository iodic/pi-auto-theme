/**
 * Auto-switches pi theme based on system appearance (dark/light mode).
 *
 * Detection methods (in order):
 *   1. macOS: `defaults read -g AppleInterfaceStyle`
 *   2. Linux (GNOME/GTK): `gsettings get org.gnome.desktop.interface color-scheme`
 *   3. Linux (KDE): `kreadconfig5 --group General --key ColorScheme`
 *   4. All platforms: OSC 11 terminal background color query
 *   5. Fallback: COLORFGBG environment variable
 *
 * Polls system appearance every 3 seconds and applies the configured theme.
 * Config is saved to ~/.pi/agent/auto-theme.json.
 *
 * Commands:
 *   /auto-theme          - Show current config and status
 *   /auto-theme config   - Pick light & dark themes from installed themes
 *   /auto-theme on       - Enable auto-switching
 *   /auto-theme off      - Disable auto-switching
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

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

// ---------------------------------------------------------------------------
// Detection: macOS
// ---------------------------------------------------------------------------

async function detectMacOS(): Promise<boolean | null> {
	if (process.platform !== "darwin") return null;
	try {
		const { stdout } = await execAsync(
			"defaults read -g AppleInterfaceStyle",
		);
		return stdout.trim() === "Dark";
	} catch {
		// AppleInterfaceStyle key is absent in light mode
		return false;
	}
}

// ---------------------------------------------------------------------------
// Detection: Linux desktop environments
// ---------------------------------------------------------------------------

async function detectLinuxDE(): Promise<boolean | null> {
	if (process.platform !== "linux") return null;

	// GNOME / GTK-based (Ubuntu, Fedora, Pop!_OS, etc.)
	try {
		const { stdout } = await execAsync(
			"gsettings get org.gnome.desktop.interface color-scheme",
		);
		const value = stdout.trim().replace(/'/g, "");
		if (value === "prefer-dark") return true;
		if (value === "prefer-light" || value === "default") return false;
	} catch {
		// gsettings not available or schema not found
	}

	// KDE Plasma
	try {
		const { stdout } = await execAsync(
			"kreadconfig5 --group General --key ColorScheme",
		);
		const scheme = stdout.trim().toLowerCase();
		if (scheme) {
			return scheme.includes("dark");
		}
	} catch {
		// kreadconfig5 not available
	}

	return null;
}

// ---------------------------------------------------------------------------
// Detection: Windows
// ---------------------------------------------------------------------------

async function detectWindows(): Promise<boolean | null> {
	if (process.platform !== "win32") return null;

	try {
		const { stdout } = await execAsync(
			'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize" /v AppsUseLightTheme',
		);
		// Output contains "AppsUseLightTheme    REG_DWORD    0x0" (dark) or "0x1" (light)
		const match = stdout.match(/AppsUseLightTheme\s+REG_DWORD\s+0x(\d+)/i);
		if (match) {
			return match[1] === "0"; // 0 = dark mode, 1 = light mode
		}
	} catch {
		// Registry query failed
	}

	return null;
}

// ---------------------------------------------------------------------------
// Detection: OSC 11 terminal background query
// ---------------------------------------------------------------------------

// Cache the OSC 11 result since terminal background rarely changes
let osc11Cached: boolean | null | undefined = undefined;

async function detectOSC11(): Promise<boolean | null> {
	// Only attempt once — if it failed/timed out, don't retry every 3s
	if (osc11Cached !== undefined) return osc11Cached;

	const result = await queryTerminalBackground(500);
	if (result === null) {
		osc11Cached = null;
		return null;
	}

	// Perceived luminance using sRGB coefficients
	const luminance = (0.299 * result.r + 0.587 * result.g + 0.114 * result.b) / 255;
	osc11Cached = luminance < 0.5; // true = dark
	return osc11Cached;
}

function queryTerminalBackground(
	timeoutMs: number,
): Promise<{ r: number; g: number; b: number } | null> {
	return new Promise((resolve) => {
		const stdin = process.stdin;

		if (!stdin.isTTY) {
			resolve(null);
			return;
		}

		const wasRaw = stdin.isRaw;
		stdin.setRawMode(true);
		stdin.resume();

		let buffer = "";

		const timeout = setTimeout(() => {
			cleanup();
			resolve(null);
		}, timeoutMs);

		function cleanup() {
			clearTimeout(timeout);
			stdin.removeListener("data", onData);
			try {
				stdin.setRawMode(wasRaw ?? false);
			} catch {
				// stdin may have been destroyed
			}
			stdin.pause();
		}

		function onData(data: Buffer) {
			buffer += data.toString();
			// Response: \e]11;rgb:RRRR/GGGG/BBBB\e\\  or  \e]11;rgb:RR/GG/BB\a
			// Terminal may return 2 or 4 hex digits per channel
			const match = buffer.match(
				/\x1b\]11;rgb:([0-9a-fA-F]{2,4})\/([0-9a-fA-F]{2,4})\/([0-9a-fA-F]{2,4})/,
			);
			if (match) {
				cleanup();
				// Normalize to 0-255: take first 2 hex digits
				const r = parseInt(match[1].substring(0, 2), 16);
				const g = parseInt(match[2].substring(0, 2), 16);
				const b = parseInt(match[3].substring(0, 2), 16);
				resolve({ r, g, b });
			}
		}

		stdin.on("data", onData);

		// Send OSC 11 query: "what is the background color?"
		process.stdout.write("\x1b]11;?\x07");
	});
}

// ---------------------------------------------------------------------------
// Detection: COLORFGBG environment variable (last resort)
// ---------------------------------------------------------------------------

function detectCOLORFGBG(): boolean | null {
	const colorfgbg = process.env.COLORFGBG;
	if (!colorfgbg) return null;

	const parts = colorfgbg.split(";");
	if (parts.length >= 2) {
		const bg = parseInt(parts[parts.length - 1], 10);
		if (!Number.isNaN(bg)) {
			return bg < 8; // true = dark
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Combined detection
// ---------------------------------------------------------------------------

async function isDarkMode(): Promise<boolean> {
	// Try platform-specific detection first (these track system theme changes)
	const mac = await detectMacOS();
	if (mac !== null) return mac;

	const linux = await detectLinuxDE();
	if (linux !== null) return linux;

	const win = await detectWindows();
	if (win !== null) return win;

	// Terminal-level detection (static — doesn't track system changes)
	const osc = await detectOSC11();
	if (osc !== null) return osc;

	const colorfgbg = detectCOLORFGBG();
	if (colorfgbg !== null) return colorfgbg;

	// Default to dark
	return true;
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
	let intervalId: ReturnType<typeof setInterval> | null = null;
	let currentAppearance: "dark" | "light" | null = null;
	let config = loadConfig();

	function applyTheme(ctx: {
		ui: {
			setTheme: (name: string) => { success: boolean; error?: string };
			notify: (msg: string, level: "info" | "warning" | "error") => void;
		};
	}) {
		return async () => {
			const dark = await isDarkMode();
			const appearance = dark ? "dark" : "light";

			if (appearance !== currentAppearance) {
				currentAppearance = appearance;
				const themeName = dark ? config.dark : config.light;
				const result = ctx.ui.setTheme(themeName);
				if (!result.success) {
					ctx.ui.notify(
						`auto-theme: theme "${themeName}" not found: ${result.error}`,
						"warning",
					);
				}
			}
		};
	}

	pi.on("session_start", async (_event, ctx) => {
		if (!config.enabled) return;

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
				currentAppearance = null;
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
				currentAppearance = null;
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
				const method = getDetectionMethod();
				ctx.ui.notify(
					`auto-theme [${status}]: system=${appearance} (${method}), dark → ${config.dark}, light → ${config.light}`,
					"info",
				);
			}
		},
	});
}

/** Return a human-readable label for the detection method that will be used. */
function getDetectionMethod(): string {
	if (process.platform === "darwin") return "macOS";
	if (process.platform === "win32") return "Windows registry";
	if (process.platform === "linux") return "Linux DE / OSC 11";
	return "fallback";
}
