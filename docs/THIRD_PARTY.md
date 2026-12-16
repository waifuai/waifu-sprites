# Pinned CDN dependencies and third-party notices

This plugin has two renderers. The default **sprites** renderer fetches video
clips from a pinned commit of `waifuai/waifuai.github.io`
(`bfad073b3eec84f12d2d04c98de065e746ff7da2`, `waifu-sprites/videos/` on
jsDelivr) unless local clips are configured. The optional **live2d** renderer
is covered by the rest of this document.

All Live2D runtime assets are fetched from immutable `cdn.jsdelivr.net`
URLs. No third-party scripts, thumbnails, textures, audio, model binaries or
other binary assets are committed here. Every script, model, thumbnail and
transitive resource URL — with its integrity hash — is listed in
[`dashboard/assets.json`](../dashboard/assets.json), which is the complete
inventory for this renderer.

## Renderer scripts

| Component | Exact version/source | SHA-256 | License |
|---|---|---|---|
| PixiJS | `pixi.js@6.5.10/dist/browser/pixi.min.js` | `403f2f2ee8145fa17f60c5c89403056efe2680e5096ec2762036486914ed19c5` | MIT |
| Cubism Core | Companion `f6f2b92a0c0d3576affd9e9c55473dc2035f8b71/app/live2dcubismcore.js`, version 5.1.0 | `d6cb23ab33ff597e9a48dd850e3287a5d13b05f03cd42b2083efee02ff22e70b` | Live2D Proprietary Software License |
| pixi-live2d-display | `pixi-live2d-display@0.4.0/dist/cubism4.min.js` | `af1267e6d52759b245766c528c370957c4409e21b` | MIT for display's own code; bundled Framework has separate Live2D terms |

The source of Core is a pinned copy already tracked by Waifu Companion, not an assertion that WaifuAI authored or relicensed it. Source inspection identifies a self-contained wasm2js/asm.js implementation; the plugin downloads no separate WASM binary. The dormant Emscripten fallback filename is not an approved alternate source. Core's source-map reference is missing upstream; developer tools may attempt that pinned `.map` URL. Pixi's pinned `.map` is available. Neither map is required for normal rendering.

Pixi 6 and display 0.4.0 are an API-compatible pairing. The app does not inject third-party scripts into the Hermes document: they run in a sandboxed opaque-origin iframe with SRI. Pixi requires runtime code generation within that iframe; the parent does not enable `unsafe-eval`.

## Model and thumbnail sources

| Source | Immutable pin | Scope |
|---|---|---|
| `Live2D/CubismWebSamples` | `de9eb4bec4326b81fe67a54e84322fdc39bc7446` (4-r.7) | Hiyori, Mao, Rice and relative model resources |
| `guansss/pixi-live2d-display` | `12148332b8838ca00ad76764e0e7521abf980e3b` (0.4.0) | Haru and relative model resources |
| `Eikanya/Live2d-model` | `7e446cbd95ec352cdb0f73c079e4d075d7d528ac` | Remaining 52 model entries and resources |
| `waifuai/waifu-companion` | `f6f2b92a0c0d3576affd9e9c55473dc2035f8b71` | Roster, all 56 thumbnails and tracked Core copy |

The roster is the complete 56-entry built-in list at Companion's pinned revision. IDs are slugs derived from application display labels, not upstream ownership identifiers. The official sample pin deliberately uses a Cubism4 release rather than mutable `develop` (whose current Mao asset targets Cubism5).

Only Haru and Mao declare expression files. Other models use their real motion groups, including empty or lowercase group names; some have no declared motion entries. Manual selectors must not fabricate capabilities.

## Known absent or intentionally unused resources

- Haru's `haru_greeter_t03.cdi3.json` display metadata is absent. Display metadata is not used by this renderer.
- Twenty-eight Girl-dimension manifests point at absent `.physics3.json` files. The exact URLs are marked `omitted` in the catalog and inventory. The renderer drops only these verified missing optional physics references, retaining the model and showing a limitation notice.
- Haru includes two relative MP3 sound paths under `test/assets/shizuku/sounds/`. These remain within its pinned repository, but the plugin disables sound and removes motion `Sound` fields before loading.
- All display-info/userdata references are retained as inventory evidence but are not requested by this renderer.

The inventory contains 680 original transitive references. A listed URL is not automatically a claim of successful browser loading or a byte-hash check. All manifests/thumbnails were checked for HTTP 200 and SHA-256 at preparation; matched Eikanya Git-tree entries carry **Git blob SHA-1 IDs**, not plain-file SHA-1 or SHA-256. Known omissions are explicit. Runtime verification is a separate acceptance step.

## Licenses and rights limitations

Project code is MIT-0. That license does **not** cover external runtimes, models or derivative thumbnails.

- [PixiJS MIT license](https://github.com/pixijs/pixijs/blob/8cdbf55064b7adc05f65c51e177f1c22f7329f0f/LICENSE)
- [pixi-live2d-display source and redistribution notes](https://github.com/guansss/pixi-live2d-display/blob/12148332b8838ca00ad76764e0e7521abf980e3b/README.md)
- [Bundled Cubism Framework license at its submodule pin](https://github.com/guansss/CubismWebFramework/blob/1f9cdfd140e87ba0ae68a356bb5ec339a0e65f99/LICENSE.md)
- [Live2D Proprietary Software License](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html)
- [Official sample repository license](https://github.com/Live2D/CubismWebSamples/blob/de9eb4bec4326b81fe67a54e84322fdc39bc7446/LICENSE.md)
- [Live2D Free Material License](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html)
- [Character-specific sample-model conditions](https://docs.live2d.com/cubism-editor-manual/sample-model/)
- [Eikanya source restrictions and provenance](https://github.com/Eikanya/Live2d-model/blob/7e446cbd95ec352cdb0f73c079e4d075d7d528ac/README.md)

**Rights clearance for the 52 Eikanya-derived models and their thumbnails has not been established.** The upstream describes collected/extracted game assets and warns against commercial use. A public URL, immutable SHA or thumbnail copied into another repository is not a license grant. These entries are preserved to match the requested catalog, but that unresolved issue must be presented to catalog reviewers and blocks an unqualified publication/readiness claim. No third-party asset is represented as WaifuAI-owned.

## Data boundary

No telemetry, API keys, inference service, voice endpoint or outbound application/user data, in either renderer. External GETs disclose normal network/request metadata and selected asset paths to the CDN. Agent state stays in the Hermes host (`state.json` holds only the current state/emotion enums); only allowlisted visual enums and public asset descriptors reach the opaque Live2D renderer. The renderer does not receive sessions, transcripts, tool outputs or credentials.
