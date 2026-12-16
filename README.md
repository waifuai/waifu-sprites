# 🎬 waifu-sprites

**Video-based AI companion for [hermes-agent](https://github.com/nousresearch/hermes-agent).**

A dashboard plugin that displays a waifu companion that reacts to your agent's state in real-time — idle, typing, thinking, calculating, and more. Two renderers share the same state feed: the default **video sprites**, or an optional **Live2D** model (56 pinned CDN models) selected in Settings → Renderer.

---

## ✨ Features

- **Real-time state tracking** — companion video changes based on agent activity (idle, typing, thinking, speaking, etc.)
- **Emotion detection** — agent replies are scanned for emotional cues and matched to expressive clips; a RANSOC picker keeps repeats varied so the same face never plays twice in a row
- **Floating overlay** — draggable sprite that stays visible over any dashboard page, or dock it inside the plugin tab
- **Manual controls** — trigger any of the 12 states or 12 emotions from the dashboard tab
- **Settings** — overlay toggle and size, state refresh interval, clip source, and **Renderer** (Sprites video or Live2D), editable right in the tab
- **Live2D renderer (optional)** — switch **Renderer → Live2D** to drive a PixiJS Live2D character from the same agent state: 56 pinned models with search/thumbnails, per-model expressions and motions, scroll zoom (5%–200%) and drag. Models and scripts load from immutable jsDelivr pins into a sandboxed iframe; see [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) for the full pin/license inventory and the unresolved rights status of 52 roster entries
- **Zero dependencies** — pure Python backend (FastAPI, already part of Hermes) and a single hand-written frontend file; no build step

---

## 🏗️ Architecture

```
┌──────────────────────────────────────────────┐
│  hermes-agent                                │
│                                              │
│  __init__.py                                 │
│  └─ Hooks (pre_tool, post_llm, etc.)         │
└──────────────┬───────────────────────────────┘
               │ writes state.json
               ▼
┌──────────────────────────────────────────────┐
│  waifu-sprites plugin                        │
│                                              │
│  dashboard/plugin_api.py   (FastAPI backend) │
│  ├─ GET /status            current state     │
│  ├─ GET /video/{key}       serve local clips │
│  ├─ POST /state            manual override   │
│  └─ GET/POST /config       settings          │
│                                              │
│  dashboard/waifu.js        (frontend, IIFE)  │
│  ├─ Video player           crossfade swaps   │
│  ├─ Live2D renderer        sandboxed iframe  │
│  │   (renderer.html/js, assets.json pins)    │
│  ├─ Floating overlay       draggable         │
│  └─ Controls + settings                      │
└──────────────────────────────────────────────┘
```

Agent hooks update `state.json`, the backend exposes it under
`/api/plugins/waifu-sprites/*` (behind dashboard auth), and the frontend polls
`/status` and plays the matching clip.

**Clips:** by default the frontend streams clips from a pinned commit of the
sprite set hosted on jsDelivr, so the plugin itself stays small. Drop `.mp4`
files into `videos/` (or `docs/videos/`) and set **Clips → Local** (or Auto) to
serve them from the plugin instead — useful offline. Clip files are numbered:
`1.mp4`–`12.mp4` for states, `e1.mp4`–`e12.mp4` for emotions, with `-1`/`-2`
alternates.

**Live2D mode:** with **Renderer → Live2D**, the same `/status` poll drives a
Live2D character instead of the video player. Sprites states without a Live2D
equivalent (calculating, fixing) read as "working", and the emotion e-keys map
onto the renderer's emotion names (e8 "found_it" → confident, e12 "love" →
affectionate, and so on). The renderer scripts, models and thumbnails are
fetched from immutable jsDelivr pins listed in `dashboard/assets.json`; they
run in a sandboxed, opaque-origin iframe with SRI, and only the current
state/emotion enums cross into it.

---

## 🎭 State Mapping

Agent states and emotions map to video files:

| State/Emotion | Video File | Description |
|---------------|------------|-------------|
| idle          | 1.mp4      | Default waiting state |
| listening     | 2.mp4      | When agent is waiting for input |
| speaking      | 3.mp4      | While agent is generating text |
| thinking      | 4.mp4      | During LLM processing |
| typing        | 5.mp4      | During file or code edits |
| searching     | 6.mp4      | During web or file searches |
| ...           | ...        | See `plugin_api.py` for the full map |

Emotions are detected from reply text (celebratory → happy, apologies → sorry,
"let me…" → planning, and so on) — the keyword tables live in `__init__.py`
and `plugin_api.py`.

---

## 🔧 Configuration

Settings are editable in the dashboard tab and stored in `config.json`:

| Key               | Default | Meaning                                      |
|-------------------|---------|----------------------------------------------|
| `overlay_enabled` | `true`  | Show the floating draggable sprite           |
| `overlay_size`    | `320`   | Overlay width in pixels (120–480)            |
| `poll_interval_ms`| `2000`  | How often the frontend polls agent state     |
| `video_source`    | `auto`  | `auto` (local clips if present, else CDN), `cdn`, or `local` |
| `renderer`        | `sprites` | `sprites` (video clips) or `live2d` (PixiJS Live2D character) |
| `live2d_model`    | `hiyori` | Live2D model id from `dashboard/assets.json` (Live2D mode only) |

---

## 🔒 Privacy & Network

- The **only** third-party network traffic is asset fetching from
  `cdn.jsdelivr.net`: video clips (a pinned, immutable commit) when
  `video_source` is `auto`/`cdn` in sprites mode, or the pinned Live2D
  scripts/models/thumbnails in Live2D mode. Point the plugin at local clips
  to run sprites mode fully offline. Fetches disclose your IP and the asset
  paths to jsDelivr; no application data, conversation content or credentials
  are ever sent.
- **Live2D model rights:** the 56-model roster includes 52 entries derived
  from `Eikanya/Live2d-model` whose rights clearance has **not** been
  established (see [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md)). Inclusion is
  not a license grant; PixiJS/pixi-live2d-display are MIT, the Cubism runtime
  and sample models carry Live2D's own terms.
- **No telemetry, no analytics, no phone-home.**
- The backend API is served only through the authenticated dashboard.
- `state.json` (sprite state only — no conversation content) lives beside the
  plugin; `config.json` stores your display preferences.

---

## 🚀 Installation

```bash
cd ~/.hermes/plugins
git clone <this-repo> waifu-sprites
```

Then restart the dashboard (plugin routes mount at startup) and enable the
plugin if prompted. Requires hermes-agent 0.13 or newer (`requires_hermes:
">=0.13"`).

---

## 📁 Project Structure

```
waifu-sprites/
├── __init__.py              # Agent hooks (updates state.json)
├── state.json               # Shared state file (created at runtime)
├── config.json              # Plugin configuration
├── plugin.yaml              # Hermes plugin descriptor
├── videos/                  # Optional local video clips (MP4)
└── dashboard/
    ├── manifest.json        # Dashboard plugin manifest
    ├── plugin_api.py        # FastAPI backend
    ├── waifu.js             # Frontend (vanilla IIFE, no build step)
    ├── waifu.css            # Frontend styles
    ├── renderer.html        # Live2D renderer page (sandboxed iframe)
    ├── renderer.js          # Live2D host→iframe renderer (PixiJS)
    ├── renderer.css         # Renderer styles
    └── assets.json          # Pinned Live2D script/model inventory (SRI)
└── tests/                   # Offline checks for the pinned inventory
```

---

## 🛠️ Stack

- **Backend:** Python + FastAPI (mounted by the Hermes dashboard)
- **Frontend:** hand-written IIFE on the Hermes dashboard plugin SDK (React provided by the host)
- **Video:** HTML5 video with two stacked elements for gapless crossfade swaps
- **Live2D:** PixiJS 6.5.10 + pixi-live2d-display 0.4.0 + Cubism Core 5.1.0, all pinned by exact version/commit and SRI, rendering inside a sandboxed iframe (see `docs/THIRD_PARTY.md`)
