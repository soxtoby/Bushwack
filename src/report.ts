import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Diagnostic, Step } from "./api.js";

export interface Frame {
    label: string;
    url?: string;
    image?: string;
    diagnostics: Diagnostic[];
    observations: number;
}

export interface Trace {
    steps: Step[];
    frames: Frame[];
    hits: Record<string, number>;
    untriggered: string[];
    failure?: string;
    shrinking: boolean;
}

export interface Result {
    seed: number;
    runs: Trace[];
}

export class Failure extends Error {
    constructor(readonly result: Result, readonly trace: Trace, cause: unknown) {
        super([trace.failure, "Seed " + result.seed, ...trace.frames.map(frame => frame.label.split(" · ")[0])].join("\n"), { cause });
        Object.defineProperty(this, "result", { enumerable: false });
        Object.defineProperty(this, "trace", { enumerable: false });
    }
}

export function regression(trace: Trace) {
    return "await ui.run(" + JSON.stringify(trace.steps, null, 2) + ");";
}

export async function save(path: string, result: Result, failure?: Failure) {
    await mkdir(dirname(path), { recursive: true });
    if (failure)
        await writeFile(path + ".json", JSON.stringify(failure.trace.steps, null, 2));

    let data = JSON.stringify(result).replaceAll("<", "\\u003c");
    await writeFile(path, `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Bushwack test report</title>
<style>
body{margin:0;background:#f6f7f9;color:#18282e;font:15px system-ui}header{background:#162833;color:white;padding:18px 3vw;display:flex;align-items:center;gap:18px}
strong{font-size:20px}main{display:grid;grid-template-columns:minmax(230px,25%) 1fr;gap:2vw;padding:2vw 3vw}
button,select{font:inherit;padding:9px;text-align:left;border:0;border-radius:5px;cursor:pointer;max-width:100%}
button{background:transparent;width:100%;color:inherit;overflow-wrap:anywhere}button:hover{background:#e0e8ed}
button[aria-current=true]{background:#195f5b;color:white}img{width:100%;box-shadow:0 2px 10px #1d34451a}
pre{white-space:pre-wrap;overflow-wrap:anywhere}article{min-width:0}#failure{color:#ffb6a4}#status{margin-left:auto}
@media(max-width:650px){main{display:block}header{flex-wrap:wrap}}
</style>
<header><strong>Bushwack</strong><select aria-label="Run" id="runs"></select><span id="status"></span><span id="failure"></span></header>
<main><aside><div id="steps"></div><pre id="checks"></pre></aside><article>
<p id="info"></p><img alt="Recorded screen" id="screen"><pre id="events"></pre>
<details><summary>Replay steps</summary><pre id="code"></pre></details></article></main>
<script type="application/json" id="result">${data}</script>
<script>
let result = JSON.parse(document.getElementById("result").textContent);
let get = id => document.getElementById(id);
let menu = get("runs");
result.runs.forEach((run,i) => menu.add(new Option((run.shrinking ? "Shrink " : "Run ") + (i+1) + (run.failure ? " · failed" : " · passed"),i)));
menu.onchange = render;
menu.selectedIndex = ${failure ? result.runs.indexOf(failure.trace) : 0};
render();
function render(){
  let run = result.runs[menu.selectedIndex];
  get("status").textContent = (result.seed == null ? "" : "Seed " + result.seed + " · ") + (run.failure ? "Failed" : "Passed");
  get("failure").textContent = run.failure || "";
  get("checks").textContent = Object.keys(run.hits).map(key => key + (run.untriggered.includes(key) ? " · untriggered" : "")).join("\\n");
  get("code").textContent = "await ui.run(" + JSON.stringify(run.steps,null,2) + ");";
  let list = get("steps");
  list.replaceChildren();
  run.frames.forEach((frame,i) => {
    let button = document.createElement("button");
    button.textContent = (i+1) + "  " + frame.label;
    button.onclick = () => {
      for(let item of list.children) item.setAttribute("aria-current",String(item == button));
      get("info").textContent = (frame.url || "") + " · " + frame.observations + " observations";
      get("screen").hidden = !frame.image;
      if(frame.image) get("screen").src = "data:image/png;base64," + frame.image;
      get("events").textContent = frame.diagnostics.map(e=>e.message).join("\\n");
    };
    list.append(button);
  });
  (run.failure ? list.lastChild : list.firstChild)?.click();
}
</script></html>`);
}

