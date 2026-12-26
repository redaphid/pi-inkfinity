# Render parity: measured results

Fixture: the `mcp-cli` board (dark navy, `color.canvas #0e1630`). Reference is Inkfinity's own
`read({area:{frame},as:"image"})` render at the viewport `framing.mjs` decodes (width
`clamp(round(frameW),1024,2048)`, a 34px chrome band, content height `round(W*frameH/frameW)-1`).

Reproduce:

```sh
node parity/capture.mjs                 # refs + theme.json over the Inkfinity MCP (needs a token)
node parity/render-ours.mjs --force --theme
node --test parity/parity.test.mjs      # floors + out/<frame>-{sbs,diff}.png
```

## Recipe

`parity/diff.sh` normalises both inputs and reports PSNR/SSIM. The task's `scale2ref` form is
rejected by ffmpeg n9.1 (`More input link labels ... for filter 'scale'`); ours is the same intent:

```sh
EVEN='[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[a];[1:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[b];[a][b]'
ffmpeg -i OURS -i REF -lavfi "${EVEN}psnr"  -f null -   # grep average:<val>
ffmpeg -i OURS -i REF -lavfi "${EVEN}ssim"  -f null -   # grep All:<val>
ffmpeg -i OURS -i REF -lavfi "${EVEN}blend=all_mode=difference" OUT-diff.png
ffmpeg -i OURS -i REF -lavfi "[0:v]scale=-2:720[a];[1:v]scale=-2:720[b];[a][b]hstack" OUT-sbs.png
```

Our renders are already the reference dimensions (asserted by the tests), so the even-dimension
rounding is the only transform.

## The curve

PSNR dB / SSIM, measured at each milestone (`render/render.mjs`).

| frame | baseline | +theme | +fonts | +roughness |
| --- | --- | --- | --- | --- |
| flavor | 1.95 / 0.266 | 20.32 / 0.886 | 21.14 / 0.907 | 21.17 / 0.909 |
| visit | 3.05 / 0.303 | 17.82 / 0.792 | 18.42 / 0.818 | 18.37 / 0.821 |
| ad-masthead | 1.90 / 0.281 | 11.75 / 0.713 | 11.75 / 0.713 | 11.75 / 0.713 |
| spec-legend | 2.22 / 0.274 | 20.43 / 0.876 | 21.74 / 0.900 | 22.85 / 0.924 |
| spec-sources | 2.07 / 0.254 | 20.44 / 0.868 | 22.28 / 0.904 | 22.28 / 0.904 |
| cli-lab | 1.84 / 0.135 | 18.59 / 0.841 | 23.08 / 0.914 | 23.26 / 0.917 |
| spec-map | 1.89 / 0.243 | 18.42 / 0.785 | 18.44 / 0.792 | 18.46 / 0.794 |

The first render of a frame was compared at the *unmodified* renderer (white canvas, generic
fonts); the harness framing was already in place, since a fair comparison needs the same viewport.

## What still differs

1. **Embedded images.** The clone's export left images out (`manifest.exportLeftOut.images = 8`).
   `ad-masthead` is one 2800x1150 image plus seven labels, which is why it sits at 11.75/0.713
   regardless of renderer work. `flavor`, `visit`, `spec-legend` and `spec-map` embed frames that
   contain those images.
2. **Portals.** The renderer filters to `frameId === frame`; it does not inline a portal rect's
   child-frame contents (`visit` has 10, `flavor`/`spec-legend`/`spec-map` have 2 each).
3. **Starfield backdrop.** The theme's `$extensions.com.hypnodroid.draw.backdrop` tiles an 82-star
   SVG every 800 board units. A naive `userSpaceOnUse` pattern regressed every frame
   (spec-map 0.794 -> 0.760), so it is left out until the server's exact anchor, size and CSS
   filter are known.
4. **Text layout.** 1441 text elements; the renderer emits one `<text>` per stored line and does
   not run Excalidraw's wrapping/auto-resize/letter-spacing.
5. **Exact stroke and arrowhead geometry.** roughjs runs at the version Inkfinity names (4.6.6),
   but Excalidraw master has moved to `@excalidraw/sloppy`; option drift shows as uncorrelated
   jitter. Arrowheads are triangle/V, not the full cardinality set.
6. **Rasterizer.** rsvg-convert (cairo/pango) against Excalidraw's canvas renderer leaves
   subpixel and antialiasing differences.

Blurring both sides only lifts cli-lab SSIM 0.914 -> 0.954, so the loss is not one high-frequency
bug: it is the accumulation above, with structure (2, 1) dominating.

## Is pixel-perfect reachable?

No, not with a stripped renderer against a live Excalidraw server, and not this session. The
reference is Excalidraw's whole renderer plus board assets the export does not carry. Matching it
pixel-for-pixel means reimplementing that renderer at the same version (roughjs/sloppy, text
layout, portals, backdrop, image decode) or running Excalidraw itself. A realistic target is
"visually equivalent and structurally exact" (SSIM ~0.95+); the harness and floors are the
ratchet to get there.
