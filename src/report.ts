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
    violation?: { property: string; detail: string };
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
body{margin:0;background:#f6f7f9;color:#162833;font:15px/1.45 system-ui;overflow-wrap:anywhere}
header{background:#162833;color:white;padding:12px 3vw;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
header strong{font-size:20px;margin-right:auto}#seed{color:#cbdbdf;font-variant-numeric:tabular-nums}
button,select{font:inherit;padding:8px 10px;text-align:left;border:0;border-radius:5px;cursor:pointer;max-width:100%}
button:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #318ad0;outline-offset:2px}
#failure{margin:2vw 3vw 0;padding:14px 18px;background:#fff0ee;border-left:4px solid #b12a35;color:#93212c}
#context{font-size:14px;font-weight:650}h1{margin:4px 0 0;font-size:clamp(18px,1.6vw,24px);line-height:1.35;color:#451a20}
main{display:grid;grid-template-columns:clamp(245px,25%,340px) minmax(0,1fr);gap:2vw;padding:2vw 3vw}
h2{margin:0 0 8px;font-size:16px}#steps{margin-bottom:20px}
button,li{display:flex;align-items:baseline;gap:9px;padding:9px 10px}
button{background:transparent;width:100%;color:inherit}button:hover{background:#e0e8ed}
button[aria-current=true]{background:#195f5b;color:white}
ul{margin:0;padding:0;list-style:none}li{font-size:14px;border-radius:5px}li+li{border-top:1px solid #dfe6ea}
.mark{flex:none;width:1.1em;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
.passed .mark{color:#126757}.muted{color:#586873}.failed{background:#ffe5e2;color:#92202c;font-weight:600}
button.failed[aria-current=true]{background:#a72432}button.failed:hover:not([aria-current=true]){background:#ffd5d0}
.label{margin-left:auto;white-space:nowrap;font-size:13px;font-weight:650}
img{width:100%;box-shadow:0 2px 10px #1d34451a}
#info{font-size:13px;color:#526573;margin:8px 0}pre{white-space:pre-wrap}summary{cursor:pointer}
@media(max-width:700px){main{display:block}aside{margin-bottom:16px}header{gap:10px}#failure{padding:12px}li,button{padding:7px}}
</style>
<header><strong>Bushwack</strong><span id="seed"></span><select aria-label="Run" id="runs"></select></header>
<section id="failure" aria-live="polite" hidden><div id="context"></div><h1 id="detail"></h1></section>
<main><aside><h2>Steps</h2><div id="steps"></div><section id="properties"><h2>Checks</h2><ul id="checks"></ul></section></aside><article>
<img alt="Recorded screen" id="screen"><p id="info"></p><pre id="events"></pre>
<details><summary>Replay steps</summary><pre id="code"></pre></details></article></main>
<script type="application/json" id="result">${data}</script>
<script>
let result = JSON.parse(document.getElementById("result").textContent);
let get = id => document.getElementById(id);
let menu = get("runs");
get("seed").textContent = "Seed " + result.seed;
result.runs.forEach((run,i) => menu.add(new Option((run.shrinking ? "Shrink " : "Run ") + (i+1) + (run.failure ? " · failed" : " · passed"),i)));
menu.onchange = render;
menu.selectedIndex = ${failure ? result.runs.indexOf(failure.trace) : 0};
render();
function row(tag,mark,name,status,label){
  let item = document.createElement(tag);
  item.className = status;
  let icon = document.createElement("span");
  icon.className = "mark";
  icon.textContent = mark;
  if(mark == "✕"){
    icon.setAttribute("role","img");
    icon.setAttribute("aria-label","Failed");
  }
  item.append(icon,document.createTextNode(name));
  if(label){
    let text = document.createElement("span");
    text.className = "label";
    text.textContent = label;
    item.append(text);
  }
  return item;
}
function render(){
  let run = result.runs[menu.selectedIndex];
  get("failure").hidden = !run.failure;
  if(run.failure){
    let step = "Step " + run.frames.length + " · " + run.frames.at(-1).label;
    get("context").textContent = run.violation ? "Check failed at " + step + " — " + run.violation.property : step + " failed";
    get("detail").textContent = run.violation?.detail || run.failure;
  }
  let checks = Object.keys(run.hits).map(name => {
    if(name === run.violation?.property) return row("li","✕",name,"failed");
    if(run.untriggered.includes(name)) return row("li","–",name,"muted","Untriggered");
    if(run.failure){
      let item = row("li","–",name,"muted");
      item.title = "No failure recorded before the run stopped";
      return item;
    }
    return row("li","✓",name,"passed","Passed");
  });
  get("properties").hidden = !checks.length;
  get("checks").replaceChildren(...checks);
  get("code").textContent = "await ui.run(" + JSON.stringify(run.steps,null,2) + ");";
  let list = get("steps");
  list.replaceChildren();
  run.frames.forEach((frame,i) => {
    let failed = run.failure && i == run.frames.length-1;
    let button = row("button",i+1,frame.label,failed ? "failed" : "",failed ? "Failed" : "");
    button.onclick = () => {
      for(let item of list.children) item.setAttribute("aria-current",String(item == button));
      get("info").textContent = (frame.url || "") + " · " + frame.observations + " observations";
      get("screen").hidden = !frame.image;
      get("screen").alt = "Step " + (i+1) + " · " + frame.label;
      if(frame.image) get("screen").src = "data:image/png;base64," + frame.image;
      get("events").textContent = frame.diagnostics.map(e=>e.message).join("\\n");
    };
    list.append(button);
  });
  (run.failure ? list.lastChild : list.firstChild)?.click();
}
</script></html>`);
}

