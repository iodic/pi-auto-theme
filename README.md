# pi-auto-theme

Automatically switch [pi](https://github.com/badlogic/pi-mono) themes based on system appearance.

Polls system dark/light mode every 3 seconds and applies the matching theme. Works with any installed pi themes.

![pi-auto-theme](previews/preview.png)

## Install

```bash
pi install git:github.com/iodic/pi-auto-theme
```

Or add to `~/.pi/agent/settings.json`:

```json
{
  "packages": ["git:github.com/iodic/pi-auto-theme"]
}
```

## Usage

On first run, auto-theme maps to pi's built-in `dark` and `light` themes. Use `/auto-theme config` to pick your preferred themes:

```
/auto-theme config
```

This opens a picker for both dark and light mode themes from all installed themes.

### Commands

| Command | Description |
|---------|-------------|
| `/auto-theme` | Show current config, status, and detection method |
| `/auto-theme config` | Pick which themes map to dark & light mode |
| `/auto-theme on` | Enable auto-switching |
| `/auto-theme off` | Disable auto-switching |

### Example with ayu themes

```json
{
  "packages": [
    "git:github.com/iodic/pi-ayu-themes",
    "git:github.com/iodic/pi-auto-theme"
  ]
}
```

Then run `/auto-theme config` and select `ayu-dark` for dark mode and `ayu-light` for light mode.

## Config

Saved to `~/.pi/agent/auto-theme.json`:

```json
{
  "dark": "ayu-dark",
  "light": "ayu-light",
  "enabled": true
}
```

## Platform Support

| Platform | Detection Method | Tracks System Changes |
|----------|-----------------|----------------------|
| **macOS** | `defaults read -g AppleInterfaceStyle` | ✅ Yes (polls every 3s) |
| **Linux (GNOME/GTK)** | `gsettings get org.gnome.desktop.interface color-scheme` | ✅ Yes (polls every 3s) |
| **Linux (KDE)** | `kreadconfig5 --group General --key ColorScheme` | ✅ Yes (polls every 3s) |
| **Windows** | Registry `AppsUseLightTheme` key | ✅ Yes (polls every 3s) |
| **Any terminal** | OSC 11 background color query | ❌ One-time at startup |
| **Fallback** | `COLORFGBG` environment variable | ❌ One-time at startup |

Detection methods are tried in the order listed above. The first successful method is used.

**OSC 11** works on most modern terminals (iTerm2, Kitty, WezTerm, Ghostty, Windows Terminal, xterm) and queries the actual terminal background color. It's used as a fallback when no OS-level detection succeeds (e.g., Linux without GNOME/KDE, or running over SSH).

## License

MIT
