import { WebView } from "bun";
import { join } from "node:path";
import type { Action, Diagnostic } from "./api.js";
import type { Control, Observation, Session } from "./driver.js";

// Bun uses the first WebView's launch options for the whole process.
export const chromeBackend: WebView.Backend = {
    type: "chrome",
    url: false,
    // Either feature can trigger a Windows blank-password probe on fresh profiles (crbug.com/541310282).
    argv: process.platform == "win32"
        ? ["--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill"]
        : []
};

let script = await loadInstrumentation();

export function connect(): Session {
    let diagnostics: Diagnostic[] = [];
    let observations: Observation[] = [];
    let pending = new Map<string, string>();
    let view = new WebView({
        width: 1280, height: 900,
        backend: chromeBackend,
        console(type, ...values) {
            if (type == "error")
                diagnostics.push({ kind: "console", message: values.map(value => typeof value == "string" ? value : JSON.stringify(value)).join(" ") });
        }
    });

    let events: EventTarget = view;
    events.addEventListener("Runtime.bindingCalled", event => {
        let { name: bindingName, payload } = (event as MessageEvent).data;
        if (bindingName == "bushwackObserve")
            observations.push(JSON.parse(payload));
    });
    events.addEventListener("Runtime.exceptionThrown", event => {
        let { exceptionDetails: details } = (event as MessageEvent).data;
        diagnostics.push({ kind: "exception", message: details.exception?.description ?? details.text });
    });
    events.addEventListener("Network.requestWillBeSent", event => {
        let { type, requestId, request } = (event as MessageEvent).data;
        if (type == "Fetch" || type == "XHR")
            pending.set(requestId, request.url);
    });
    events.addEventListener("Network.loadingFinished", event => pending.delete((event as MessageEvent).data.requestId));
    events.addEventListener("Network.loadingFailed", event => {
        let { requestId, errorText, canceled } = (event as MessageEvent).data;
        let url = pending.get(requestId);
        pending.delete(requestId);
        if (!canceled)
            diagnostics.push({ kind: "network", url, message: errorText + " " + (url ?? "") });
    });
    events.addEventListener("Network.responseReceived", event => {
        let { status, url } = (event as MessageEvent).data.response;
        if (status >= 400)
            diagnostics.push({ kind: "http", url, status, message: status + " " + url });
    });

    return {
        async open(url, watch) {
            let origin = new URL(url).origin;
            // Bun establishes the CDP session on the first navigation.
            await view.navigate("about:blank");
            await view.cdp("Runtime.enable");
            await view.cdp("Network.enable");
            await view.cdp("Network.clearBrowserCookies");
            await view.cdp("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
            await view.cdp("Network.setBlockedURLs", {
                urlPatterns: [{ urlPattern: origin + "/*", block: false }, { urlPattern: "*://*:*/*", block: true }]
            });
            await view.cdp("Runtime.addBinding", { name: "bushwackObserve" });
            await view.cdp("Page.addScriptToEvaluateOnNewDocument", {
                source: "if(window===top){window.bushwackWatch=" + JSON.stringify(watch) + ";(()=>{" + script + "\n})();}"
            });
            await view.navigate(url);
        },
        async read(discover) {
            let controls = await view.evaluate<Control[] | null>("window.bushwack.read(" + discover + ")");
            return {
                observations: observations.splice(0),
                diagnostics: diagnostics.splice(0),
                controls: controls ?? [],
                pending: controls == null || pending.size > 0 || view.loading
            };
        },
        perform: action => perform(view, action),
        evaluate: script => view.evaluate(script),
        screenshot: () => view.screenshot({ encoding: "base64" }),
        async close() {
            view.close();
        }
    };
}

async function loadInstrumentation() {
    if (import.meta.path.endsWith(".js"))
        return Bun.file(join(import.meta.dir, "instrument.iife")).text();

    let bundle = await Bun.build({
        entrypoints: [join(import.meta.dir, "instrument.ts")],
        target: "browser",
        minify: true
    });
    return bundle.outputs[0]!.text();
}

async function perform(view: WebView, action: Action) {
    let deadlineMs = Date.now() + 3000;
    let target;
    do {
        target = await view.evaluate<{ x: number; y: number; timeMs: number; matches: number[] } | null>(
            "window.bushwack.prepare(" + JSON.stringify(action) + ")");
        if (!target)
            await Bun.sleep(20);
    } while (!target && Date.now() < deadlineMs);

    if (!target)
        throw new Error("No actionable match for " + JSON.stringify(action.target));

    if (action.kind == "click")
        await view.click(target.x, target.y);
    else if (action.kind == "press")
        await view.press(action.value);
    else if (action.kind == "fill") {
        if (action.value)
            await view.type(action.value);
        else
            await view.press("Backspace");
    }
    return target;
}
