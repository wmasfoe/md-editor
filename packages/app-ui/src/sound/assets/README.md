# Operation sounds

The three WAV files in this directory are built-in interaction sounds for Inkpoint's
**Operation sounds** setting. They are application assets, not a standalone sound pack,
and are not part of the public npm package surface.

| File | Cue Sounds name | Inkpoint action |
| --- | --- | --- |
| `key-soft.wav` | Key soft | Accepting an AI completion or suggestion |
| `snap-in-place.wav` | Snap in place | Applying an AI fix |
| `soft-thump.wav` | Soft thump | Enabling the first AI engine |

## Source and third-party rights

- Source: Cue Sounds — <https://sounds.cuedesign.space/>
- Original entries: the three free "Original Copy" sounds Key soft, Snap in place, and Soft thump.
- Terms/risk note: Cue Sounds' **Buy license → Read terms** lists these free entries under its "Try before you buy" note. Redistribution terms for bundling the recordings inside a distributed application binary have not been independently confirmed here.
- Rights: These recordings are third-party assets from Cue Sounds and remain subject to their respective rights holders' terms. This project does not claim that they are MIT-licensed or public domain, and it grants no sublicense. Replace these files if different licensing or sounds are needed.

## Generation and playback

- Rendered: **2026-12-22**, by exporting PCM WAV (44.1 kHz, 16-bit stereo) offline from the Cue Sounds page's existing `OfflineAudioContext` definitions in headless Chromium. The original gain values (Key soft `1.838`, Snap in place `1.327`, Soft thump `0.643`), effect chain, and relative levels were preserved; the audio was not resynthesized, normalized, or tail-trimmed.
- Runtime gain: Inkpoint multiplies playback volume by `0.6` (60% of the site preview volume).
- Playback entry point: `packages/app-ui/src/sound/operation-sounds.ts`. Replacing these three same-named WAV files updates the built-in sounds without changing the player.
