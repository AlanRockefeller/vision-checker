import { baseCss, leanBarCss } from "./dom.js";

export const LAB_CSS = `${baseCss(".lab-root")}
${leanBarCss("lab")}
.lab-root { max-width: 1400px; }
.lab-root .lab-intro p { max-width: 80ch; }
.lab-root .lab-req { margin: 8px 0 0; max-width: 90ch; }
.lab-root .lab-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.lab-root .lab-gap { flex: 1; }
.lab-root .lab-drop { border: 2px dashed var(--vc-line); border-radius: 8px; padding: 14px; text-align: center; color: var(--vc-muted); cursor: pointer; }
.lab-root .lab-drop.over { border-color: var(--vc-focus); background: var(--vc-soft); color: var(--vc-fg); }
.lab-root .lab-tiles { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.lab-root .lab-tile { display: flex; flex-direction: column; justify-content: flex-start; align-items: stretch; width: 112px; border: 1px solid var(--vc-line); border-radius: 6px; padding: 4px; background: var(--vc-bg); cursor: pointer; font-size: 11px; text-align: left; color: var(--vc-fg); font-family: inherit; }
.lab-root .lab-tile img, .lab-root .lab-tile .lab-noimg { display: block; width: 102px; height: 78px; object-fit: cover; border-radius: 4px; background: var(--vc-soft); }
.lab-root .lab-tile .lab-noimg { display: flex; align-items: center; justify-content: center; color: var(--vc-muted); text-align: center; font-size: 10px; padding: 4px; box-sizing: border-box; }
.lab-root .lab-tile.sel { border-color: var(--vc-focus); box-shadow: 0 0 0 2px var(--vc-focus); }
.lab-root .lab-tile.bad { border-color: var(--vc-bad); }
.lab-root .lab-tile .lab-tname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 3px; }
.lab-root .lab-bench { display: grid; grid-template-columns: minmax(320px, 1.15fr) minmax(300px, 1fr); gap: 14px; }
@media (max-width: 980px) { .lab-root .lab-bench { grid-template-columns: 1fr; } }
.lab-root .lab-canvas-wrap { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
.lab-root canvas.lab-editor { max-width: 100%; max-height: 62vh; border-radius: 4px; cursor: crosshair; touch-action: none; background: var(--vc-soft); }
.lab-root canvas.lab-preview { max-width: 100%; max-height: 46vh; border-radius: 4px; background: var(--vc-soft); }
.lab-root .lab-tools { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0; }
.lab-root .lab-tools label { white-space: nowrap; display: inline-flex; gap: 4px; align-items: center; }
.lab-root .lab-regions { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
.lab-root .lab-regions .chip button { border: 0; background: none; color: var(--vc-muted); cursor: pointer; padding: 0 0 0 2px; font: inherit; }
.lab-root .lab-swatch { display: inline-block; width: 10px; height: 10px; border-radius: 2px; }
.lab-root .lab-builder .lab-params { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 6px 0; }
.lab-root .lab-builder .lab-params label { display: inline-flex; gap: 6px; align-items: center; }
.lab-root .lab-stack { list-style: none; padding: 0; margin: 6px 0; display: flex; flex-wrap: wrap; gap: 4px; }
.lab-root .lab-stack li .chip button { border: 0; background: none; color: var(--vc-muted); cursor: pointer; font: inherit; padding: 0 0 0 2px; }
.lab-root code.lab-vname { font: 12px ui-monospace, monospace; background: var(--vc-soft); padding: 1px 5px; border-radius: 4px; }
.lab-root .lab-confirm { margin-top: 8px; }
.lab-root .lab-queue-list { max-height: 220px; overflow: auto; margin-top: 6px; }
.lab-root .lab-queue-list .table td { padding: 2px 6px; }
.lab-root .lab-progress { height: 6px; border-radius: 3px; background: var(--vc-soft); overflow: hidden; margin: 6px 0; }
.lab-root .lab-progress > span { display: block; height: 100%; background: var(--vc-focus); transition: width .3s; }
.lab-root .lab-state { font-size: 12px; }
.lab-root .lab-state.done { color: var(--vc-good); }
.lab-root .lab-state.failed { color: var(--vc-bad); }
.lab-root .lab-state.sending { font-weight: 600; }
.lab-root .lab-exp-head { display: flex; gap: 10px; align-items: flex-start; margin-bottom: 6px; }
.lab-root .lab-exp-head img, .lab-root .lab-exp-head .lab-noimg { width: 72px; height: 56px; object-fit: cover; border-radius: 4px; background: var(--vc-soft); }
.lab-root .lab-results td.lab-thumb img, .lab-root .lab-results td.lab-thumb .lab-noimg { width: 64px; height: 48px; object-fit: cover; border-radius: 3px; display: block; background: var(--vc-soft); }
.lab-root .lab-results td.lab-thumb img { cursor: zoom-in; }
.lab-root .lab-results .lab-desc { font-size: 12px; color: var(--vc-muted); max-width: 34ch; }
.lab-root .lab-top5 { margin: 0; padding: 0; list-style: none; font-size: 12px; line-height: 1.3; }
.lab-root .lab-top5 li { white-space: nowrap; }
.lab-root .lab-top5 .c { color: var(--vc-muted); font-variant-numeric: tabular-nums; }
.lab-root .lab-gate-bad { color: var(--vc-warn); background: var(--vc-warn-bg); border-radius: 4px; padding: 1px 4px; font-size: 12px; }
.lab-root .lab-shift { white-space: nowrap; font-variant-numeric: tabular-nums; }
.lab-root .lab-shift.to-a { color: var(--vc-a); }
.lab-root .lab-shift.to-b { color: var(--vc-b); }
.lab-root .lab-chart { width: 100%; max-width: 760px; display: block; margin: 4px 0 10px; }
.lab-root .lab-chart text { fill: var(--vc-fg); font: 11px system-ui, sans-serif; }
.lab-root .lab-chart .ax { stroke: var(--vc-line); }
.lab-root .lab-chart .orig { stroke: var(--vc-muted); stroke-dasharray: 3 3; }
.lab-root .lab-chart .seg { stroke: var(--vc-muted); stroke-width: 2; opacity: .55; }
.lab-root .lab-chart .dot-a { fill: var(--vc-a); }
.lab-root .lab-chart .dot-b { fill: var(--vc-b); }
.lab-root .lab-chart .dot-n { fill: var(--vc-muted); }
.lab-root .lab-chart .dot-g { fill: none; stroke: var(--vc-muted); stroke-width: 1.5; }
.lab-root .lab-chart .lbl-a { fill: var(--vc-a); font-style: italic; font-weight: 600; }
.lab-root .lab-chart .lbl-b { fill: var(--vc-b); font-style: italic; font-weight: 600; }
.lab-root .lab-chart .lbl-m { fill: var(--vc-muted); }
.lab-root .lab-summary ul { margin: 6px 0; padding-left: 20px; }
.lab-root .lab-summary li { margin: 4px 0; max-width: 100ch; }
.lab-root .lab-zoom { position: fixed; inset: 0; background: rgba(0,0,0,.75); display: flex; align-items: center; justify-content: center; z-index: 50; cursor: zoom-out; }
.lab-root .lab-zoom img { max-width: 92vw; max-height: 92vh; border-radius: 4px; }
.lab-root .lab-flag { font-size: 12px; }
.lab-root details > summary { cursor: pointer; }
`;
