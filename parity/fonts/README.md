# Parity fonts

The board's families, at the weights Excalidraw/Inkfinity render. Kept out of the package so the
harness stays self-contained; `render/render-ours.mjs` puts both this directory and
`render/fonts/` on the rasterizer's fontconfig path.

| File | Family | Source | License |
| --- | --- | --- | --- |
| `Nunito.ttf` | Nunito (variable) | google/fonts `ofl/nunito/Nunito[wght].ttf` | OFL-1.1 |
| `ShantellSans.ttf` | Shantell Sans (variable) | google/fonts `ofl/shantellsans/ShantellSans[BNCE,INFM,SPAC,wght].ttf` | OFL-1.1 |
| `ComicShanns-Regular.ttf` | Comic Shanns Regular | Excalidraw 0.18.1 `dist/prod/fonts/ComicShanns` Latin subset, woff2 -> ttf | MIT (Shannon Miwa) |

`render/fonts/*.ttf` are the bundled woff2 decoded to ttf (Cascadia Code, Virgil, Excalifont;
OFL-1.1). Variable fonts keep their default instance because no offline instancer is available
here; the reference sets weight 400, so our text is a shade lighter. Coverage matters more than
that weight for the measured score, which is why the full variable files beat static Latin-only
400 subsets.

Excalidraw's font-family numbers, as the renderer uses them: 1 Virgil, 2 Helvetica, 3 Cascadia,
5 Excalifont, 6 Nunito, 7 Comic Shanns, 8 Liberation Sans, 9 Lilita One, 11 Shantell Sans.
