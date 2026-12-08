import { baseCss, leanBarCss } from "../lab/dom.js";

export const QUIZ_CSS = `${baseCss(".quiz-root")}
${leanBarCss("quiz")}
.quiz-root { max-width: 1200px; }
.quiz-root .quiz-nav { display: flex; gap: 6px; margin-bottom: 10px; align-items: center; }
.quiz-root .quiz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px 20px; }
.quiz-root .quiz-field { margin: 6px 0; }
.quiz-root .quiz-field label { white-space: normal; }
.quiz-root .quiz-field > .quiz-label { display: block; font-weight: 600; font-size: 13px; margin-bottom: 3px; }
.quiz-root .quiz-phase { display: grid; gap: 6px; }
.quiz-root .quiz-phase label { white-space: normal; display: flex; gap: 8px; align-items: flex-start; border: 1px solid var(--vc-line); border-radius: 6px; padding: 6px 8px; background: var(--vc-bg); cursor: pointer; }
.quiz-root .quiz-phase label.on { border-color: var(--vc-focus); box-shadow: 0 0 0 1px var(--vc-focus); }
.quiz-root .quiz-phase input { margin-top: 3px; }
.quiz-root .quiz-months { display: flex; flex-wrap: wrap; gap: 4px; }
.quiz-root .quiz-months button { min-width: 38px; padding: 2px 6px; }
.quiz-root .quiz-counts { font-size: 13px; }
.quiz-root .quiz-stage { display: grid; grid-template-columns: 1fr; gap: 10px; }
.quiz-root .quiz-top { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.quiz-root .quiz-progress { flex: 1; min-width: 120px; height: 6px; background: var(--vc-soft); border-radius: 3px; overflow: hidden; }
.quiz-root .quiz-progress > span { display: block; height: 100%; background: var(--vc-focus); }
.quiz-root .quiz-main { position: relative; display: flex; justify-content: center; align-items: center; background: var(--vc-soft); border-radius: 8px; min-height: 360px; height: min(64vh, 760px); overflow: hidden; }
.quiz-root .quiz-main img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
.quiz-root .quiz-main .quiz-err { color: var(--vc-muted); }
.quiz-root .quiz-attr { font-size: 12px; color: var(--vc-muted); text-align: center; min-height: 1.4em; }
.quiz-root .quiz-strip { display: flex; gap: 6px; justify-content: center; flex-wrap: wrap; }
.quiz-root .quiz-strip button { padding: 0; border: 2px solid transparent; border-radius: 5px; background: none; cursor: pointer; position: relative; }
.quiz-root .quiz-strip button.sel { border-color: var(--vc-focus); }
.quiz-root .quiz-strip img { width: 84px; height: 64px; object-fit: cover; display: block; border-radius: 3px; background: var(--vc-soft); }
.quiz-root .quiz-strip kbd { position: absolute; left: 3px; top: 3px; opacity: .85; }
.quiz-root .quiz-answer { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
.quiz-root .quiz-answer .btn { font-size: 16px; padding: 10px 18px; min-width: 200px; }
.quiz-root .quiz-answer .btn.a { border-color: var(--vc-a); border-width: 2px; }
.quiz-root .quiz-answer .btn.b { border-color: var(--vc-b); border-width: 2px; }
.quiz-root .quiz-answer .btn.a:hover { background: var(--vc-a-soft); }
.quiz-root .quiz-answer .btn.b:hover { background: var(--vc-b-soft); }
.quiz-root .quiz-answer .btn.cant { min-width: 120px; }
.quiz-root .quiz-answer .btn i { font-style: italic; }
.quiz-root .quiz-keys { text-align: center; font-size: 12px; color: var(--vc-muted); }
.quiz-root .quiz-fb { border-radius: 8px; padding: 10px 14px; border: 1px solid var(--vc-line); background: var(--vc-card); }
.quiz-root .quiz-fb.right { border-color: var(--vc-good); }
.quiz-root .quiz-fb.wrong { border-color: var(--vc-bad); }
.quiz-root .quiz-fb .quiz-verdict { font-size: 16px; font-weight: 600; }
.quiz-root .quiz-big { font-size: 22px; font-weight: 600; margin: 2px 0; }
.quiz-root .quiz-score { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.quiz-root .quiz-score > div { border: 1px solid var(--vc-line); border-radius: 8px; padding: 10px 12px; background: var(--vc-bg); }
.quiz-root .quiz-review td img { width: 76px; height: 58px; object-fit: cover; border-radius: 3px; display: block; background: var(--vc-soft); }
.quiz-root .quiz-ok { color: var(--vc-good); font-weight: 600; }
.quiz-root .quiz-no { color: var(--vc-bad); font-weight: 600; }
.quiz-root .quiz-notes { max-height: 55vh; overflow: auto; background: var(--vc-bg); border: 1px solid var(--vc-line); border-radius: 6px; padding: 8px 14px; }
.quiz-root .quiz-notes h3, .quiz-root .quiz-notes h4, .quiz-root .quiz-notes h5 { margin: 12px 0 4px; }
.quiz-root .quiz-notes blockquote { margin: 6px 0; padding-left: 10px; border-left: 3px solid var(--vc-line); color: var(--vc-muted); }
.quiz-root .quiz-notes pre { background: var(--vc-soft); padding: 6px 8px; border-radius: 4px; overflow: auto; }
.quiz-root .quiz-person { margin-bottom: 12px; }
.quiz-root .quiz-compare { margin: 6px 0; }
.quiz-root .quiz-compare td { padding: 3px 8px; }
`;
