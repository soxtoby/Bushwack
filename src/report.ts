import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Diagnostic, Step } from "./api.js";

export interface Frame {
    label: string;
    url?: string;
    image?: string;
    diagnostics: Diagnostic[];
    observations: number;
    /** Whether an expectation waited for a quiet page because it already held, so nothing else showed that the last action had finished. */
    waitedForQuiet?: boolean;
}

export interface Trace {
    steps: Step[];
    frames: Frame[];
    hits: Record<string, number>;
    untriggered: string[];
    failure?: string;
    violation?: { rule: string; detail: string };
    shrinking: boolean;
    /** Whether an exploratory walk stopped before its last step because the page had no controls it could use. */
    endedEarly?: boolean;
    replayedRunIndex?: number | undefined;
}

export interface Result {
    seed: number;
    runs: Trace[];
}

export class Failure extends Error {
    constructor(readonly result: Result, readonly trace: Trace, cause: unknown) {
        super([
            trace.failure,
            "Seed " + result.seed,
            ...trace.frames.map(frame => frame.label.split(" · ")[0]),
            "Replay with await ui.replay(" + JSON.stringify(trace.steps) + ");"
        ].join("\n"), { cause });
        Object.defineProperty(this, "result", { enumerable: false });
        Object.defineProperty(this, "trace", { enumerable: false });
    }
}

export function regression(trace: Trace) {
    return "await ui.run(" + JSON.stringify(trace.steps, null, 2) + ");";
}

interface Scenario extends Result {
    name: string;
    failureIndex: number;
}

export type Report = (result: Result, failure?: Failure) => void;

export function htmlReport(path: string, title = "Test report") {
    let scenarios: Scenario[] = [];
    return {
        path,
        scenario(name: string): Report {
            return (result, failure) => {
                scenarios.push({ name, ...result, failureIndex: failure ? result.runs.indexOf(failure.trace) : -1 });
            };
        },
        async save() {
            await mkdir(dirname(path), { recursive: true });
            let data = JSON.stringify({ title, scenarios }).replaceAll("<", "\\u003c");
            await writeFile(path, page(data));
        }
    };
}

export async function save(target: string | Report, result: Result, failure?: Failure) {
    if (typeof target == "function")
        return target(result, failure);

    let report = htmlReport(target);
    report.scenario("Test run")(result, failure);
    await report.save();
    if (failure)
        await writeFile(target + ".json", JSON.stringify(failure.trace.steps, null, 2));
}

function page(data: string) {
    return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Bushwhack test report</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f7f9;color:#162833;font:15px/1.45 system-ui;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:20px;padding:14px 24px;flex-wrap:wrap;background:#162833;color:white}
header strong{font-size:20px}#title{border-left:1px solid #52707c;padding-left:20px}
#totals{margin-left:auto;display:flex;gap:16px;font-size:14px;color:#bfdfdc}
#totals .bad{color:#ffb7b1}
main{display:grid;grid-template-columns:clamp(252px,23vw,330px) minmax(0,1fr);align-items:start}
aside{background:white;border-right:1px solid #dce3e8;min-height:calc(100vh - 57px)}
aside details{padding:16px;border-bottom:1px solid #dce3e8}
summary{cursor:pointer;font-weight:650}summary span{float:right;font-size:13px;font-weight:500;color:#536772}
nav,ul{margin:9px 0 0;padding:0;list-style:none}
#scenarios,#steps{max-height:38vh;overflow:auto;scrollbar-width:thin}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;text-align:left}
button:focus-visible,summary:focus-visible,a:focus-visible{outline:3px solid #318ad0;outline-offset:-3px}
button:hover:not(:disabled){background:#e5edf0}
button:disabled{color:#9baab2;cursor:default}
aside button,li{display:flex;align-items:baseline;gap:9px;width:100%;border-radius:5px;padding:8px;font-size:14px}
.mark{flex:none;min-width:1.2em;white-space:nowrap;overflow-wrap:normal;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
#steps .mark{min-width:2ch;text-align:right}
.passed .mark{color:#137461}.muted{color:#586873}.failed{color:#a32230}
li.failed{background:#fff0ee;font-weight:600}
li+li{border-top:1px solid #edf1f4}
.label{margin-left:auto;font-size:12px;white-space:nowrap}
#scenarios [aria-current=true]{background:#e0eeed;font-weight:650}
#scenarios .failed[aria-current=true]{background:#ffe9e6}
#steps [aria-current=true]{background:#195f5b;color:white}
#steps .failed[aria-current=true]{background:#a72432}
article{min-width:0;padding:20px clamp(16px,2.4vw,40px)}
.heading,.toolbar{display:flex;align-items:center;gap:12px}
h1{font-size:clamp(19px,1.6vw,25px);margin:0;line-height:1.3}
#seed{margin-left:auto;color:#536772;font-size:13px;white-space:nowrap}
#attempts{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;max-height:150px;overflow:auto}
#attempts:empty{display:none}
#attempts button{display:flex;gap:6px;align-items:baseline;font-size:14px;padding:6px 10px;border-radius:5px;border:1px solid #ccd8dd}
#attempts button[aria-current=true]{border-color:currentColor;box-shadow:inset 0 0 0 1px currentColor;background:white;font-weight:600}
#unconfirmed,#ended{margin:8px 0 0;font-size:14px}#blank{margin:0;padding:28px 16px;text-align:center;color:#536772;background:white;border:1px dashed #ccd8dd}
#failure{margin:16px 0 0;padding:12px 16px;background:#fff0ee;border-left:4px solid #b12a35;color:#93212c}
#context{font-size:14px;font-weight:650}#detail{font-size:clamp(17px,1.4vw,22px);font-weight:650;color:#451a20;margin:3px 0 0}
.toolbar{margin:16px 0 10px;font-size:14px}
#position{white-space:nowrap;color:#536772}
#stepName{font-weight:600}
.controls{margin-left:auto;display:flex;border:1px solid #ccd8dd;border-radius:5px;background:white}
.controls button{padding:2px 10px;font-size:18px}.controls button+button{border-left:1px solid #ccd8dd}
img{max-width:100%;vertical-align:top;box-shadow:0 2px 10px #1d34451a}
#waited{font-size:14px}#info{font-size:13px;color:#526573;margin:10px 0 16px}
pre{white-space:pre-wrap}a{color:#145d5b}
@media(max-width:760px){
  header{gap:10px;padding:10px 14px}header strong{font-size:18px}#title{padding-left:10px}
  #totals{gap:10px;font-size:13px}main{display:block}aside{min-height:0;border:0}
  aside details{padding:10px 14px}article{padding:16px 14px}.heading{flex-wrap:wrap;gap:6px}
  #failure{padding:10px}.toolbar{gap:7px}.controls button{padding:5px 10px}
}
</style>
<header><strong>Bushwhack</strong><span id="title"></span><div id="totals"></div></header>
<main>
<aside>
  <details id="scenarioPanel" open><summary>Scenarios <span id="count"></span></summary><nav aria-label="Scenarios" id="scenarios"></nav></details>
  <details id="stepPanel" open><summary>Steps <span id="stepCount"></span></summary><nav aria-label="Steps" id="steps"></nav></details>
  <details id="rules" open><summary>Rules</summary><ul id="checks"></ul></details>
</aside>
<article id="viewer">
  <div class="heading"><h1 id="scenario"></h1><span id="seed"></span></div>
  <nav aria-label="Attempts" id="attempts"></nav>
  <section id="failure" aria-live="polite" hidden><div id="context"></div><p id="detail"></p><p id="unconfirmed">Replaying these steps with screenshots did not reproduce this failure. It may depend on timing.</p></section>
  <p id="ended">This walk ended early because the page had no controls it could use.</p>
  <div class="toolbar">
    <span id="position"></span><span id="stepName" aria-live="polite"></span>
    <div class="controls">
      <button id="previous" aria-label="Previous step" title="Previous step (←)">←</button>
      <button id="next" aria-label="Next step" title="Next step (→)">→</button>
    </div>
  </div>
  <img alt="Recorded screen" id="screen"><p id="blank">No screenshot was recorded for this step.</p><p id="info"></p><p id="waited">This already held before the last action, so Bushwhack waited for the page to go quiet. To save the wait, expect something the action changes.</p><pre id="events"></pre>
  <details><summary>Replay steps</summary><pre id="code"></pre><a id="download" download="steps.json">Download steps as JSON</a></details>
</article>
</main>
<script type="application/json" id="result">${data}</script>
<script>
const get = id => document.getElementById(id);
const {title,scenarios} = JSON.parse(get("result").textContent);
const compact = matchMedia("(max-width:760px)");
const failures = scenarios.filter(scenario => scenario.failureIndex >= 0);
document.title = title + " · Bushwhack";
get("title").textContent = title;
get("count").textContent = scenarios.length;
get("totals").textContent = (scenarios.length - failures.length) + " passed";
if(failures.length){
  let failed = document.createElement("span");
  failed.className = "bad";
  failed.textContent = failures.length + " failed";
  get("totals").append(failed);
}
function layout(){
  for(let panel of document.querySelectorAll("aside details")) panel.open = !compact.matches;
}
layout();
compact.addEventListener("change",layout);
get("scenarioPanel").hidden = scenarios.length < 2;
for(let scenario of scenarios){
  let button = outcome("button",scenario.name,scenario.failureIndex >= 0);
  button.onclick = () => {
    showScenario(scenario);
    if(compact.matches) get("scenarioPanel").open = false;
  };
  get("scenarios").append(button);
}
if(scenarios.length) showScenario(failures[0] || scenarios[0]);
else get("viewer").textContent = "No scenarios were recorded.";

function row(tag,mark,name,status,label){
  let item = document.createElement(tag);
  item.className = status;
  let icon = document.createElement("span");
  icon.className = "mark";
  icon.textContent = mark;
  if(mark == "✕" || mark == "✓"){
    icon.setAttribute("role","img");
    icon.setAttribute("aria-label",mark == "✕" ? "Failed" : "Passed");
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
function outcome(tag,name,failed){
  return row(tag,failed ? "✕" : "✓",name,failed ? "failed" : "passed");
}
function current(list,index){
  let selected = list.children[index];
  for(let item of list.children) item.setAttribute("aria-current",String(item === selected));
  if(selected && list.scrollHeight > list.clientHeight){
    let top = selected.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if(top < 0 || top + selected.offsetHeight > list.clientHeight)
      list.scrollTop += top - (list.clientHeight-selected.offsetHeight)/2;
  }
}
function showScenario(scenario){
  current(get("scenarios"),scenarios.indexOf(scenario));
  get("scenario").textContent = scenario.name;
  get("seed").textContent = "Seed " + scenario.seed;
  let attempts = get("attempts");
  attempts.replaceChildren();
  let trial = 0;
  let found = scenario.runs.find(run => run.replayedRunIndex != null)?.replayedRunIndex ?? scenario.failureIndex;
  if(scenario.runs.length > 1) scenario.runs.forEach((run,i) => {
    let name = "Run " + (i+1);
    if(run.replayedRunIndex != null) name = "Replay with screenshots";
    else if(run.shrinking) name = i == found ? "Reduced failure" : "Trial " + (++trial);
    else if(run.failure) name = "Original failure";
    let button = outcome("button",name,run.failure);
    button.title = (run.failure ? "Failed" : "Passed") + " after " + run.frames.length + " steps";
    button.onclick = () => showAttempt(scenario,i);
    attempts.append(button);
  });
  showAttempt(scenario,Math.max(0,scenario.failureIndex));
}
function showAttempt(scenario,index){
  let run = scenario.runs[index];
  current(get("attempts"),index);
  get("failure").hidden = !run.failure;
  get("ended").hidden = !run.endedEarly;
  if(run.failure){
    let step = "Step " + run.frames.length + " · " + run.frames.at(-1).label;
    get("context").textContent = run.violation ? "Check failed at " + step + " — " + run.violation.rule : step + " failed";
    get("detail").textContent = run.violation?.detail || run.failure;
    get("unconfirmed").hidden = run.replayedRunIndex != null || index != scenario.failureIndex || !scenario.runs.some(other => other.replayedRunIndex != null);
  }
  let checks = Object.keys(run.hits).map(name => {
    if(name === run.violation?.rule) return outcome("li",name,true);
    if(run.untriggered.includes(name)) return row("li","–",name,"muted","Untriggered");
    if(run.failure){
      let item = row("li","–",name,"muted");
      item.title = "No failure recorded before the run stopped";
      return item;
    }
    return outcome("li",name,false);
  });
  get("rules").hidden = !checks.length;
  get("checks").replaceChildren(...checks);
  let json = JSON.stringify(run.steps,null,2);
  get("code").textContent = "await ui.run(" + json + ");";
  get("download").href = "data:application/json;charset=utf-8," + encodeURIComponent(json);
  let list = get("steps");
  get("stepCount").textContent = run.frames.length;
  list.replaceChildren();
  run.frames.forEach((frame,i) => {
    let failed = run.failure && i == run.frames.length-1;
    let button = row("button",i+1,frame.label,failed ? "failed" : "",failed ? "Failed" : frame.waitedForQuiet ? "Waited" : "");
    button.onclick = () => {
      showStep(i);
      if(compact.matches) get("stepPanel").open = false;
    };
    list.append(button);
  });
  function showStep(i){
    let frame = run.frames[i];
    current(list,i);
    get("position").textContent = "Step " + (i+1) + " of " + run.frames.length;
    get("stepName").textContent = frame.label;
    get("previous").disabled = i === 0;
    get("next").disabled = i === run.frames.length-1;
    get("previous").onclick = () => showStep(i-1);
    get("next").onclick = () => showStep(i+1);
    get("info").textContent = (frame.url || "") + " · " + frame.observations + " observations";
    get("waited").hidden = !frame.waitedForQuiet;
    get("screen").hidden = !frame.image;
    get("blank").hidden = !!frame.image;
    get("screen").alt = "Step " + (i+1) + " · " + frame.label;
    if(frame.image) get("screen").src = "data:image/png;base64," + frame.image;
    get("events").textContent = frame.diagnostics.map(e=>e.message).join("\\n");
  }
  showStep(run.failure ? run.frames.length-1 : 0);
}
document.addEventListener("keydown",event => {
  if(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if(event.key === "ArrowLeft") get("previous").click();
  if(event.key === "ArrowRight") get("next").click();
});
</script></html>`;
}

