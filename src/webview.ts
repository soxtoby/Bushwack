import { WebView } from "bun";
import { join } from "node:path";
import type { Action, Diagnostic, FileSource, Navigation, NetworkChange } from "./api.js";
import { collectDownloads, type Downloads } from "./downloads.js";
import type { Observation, Reading, Session, Setup, Trigger, Watch } from "./driver.js";
import { holdKeys, pressKey } from "./keyboard.js";
import { controlNetwork, type Network, type NetworkRules } from "./network.js";
import { doublePress, drag, hover, press, untilTapsAreSeparate, type Point } from "./pointer.js";

// Either feature can trigger a Windows blank-password probe on fresh profiles (crbug.com/541310282).
const unwantedFeatures = process.platform == "win32" ? ["AutofillAiWalletPrivatePasses", "AutofillAmbientAutofill"] : [];

let instrumentation = await loadInstrumentation();
// Bun shares one Chrome profile across every WebView in a process, so track dirty origins process-wide.
let dirtyOrigins = new Set<string>();
let dirtyFrameOrigins = new Set<string>();

export interface ScreenOptions {
    width: number;
    height: number;
    /** Behaves like a phone or tablet: clicks become taps, and pages are laid out as a mobile browser would. */
    touch?: boolean;
}

export interface TabSetup extends Omit<Setup, "respond"> {
    respond?: NetworkRules["respond"];
}

/** A browser tab that can serve one session after another. Its process and page script stay warm in between, which makes opening the next page much faster. */
export interface Tab extends Omit<Session, "open" | "obstacle"> {
    /** Every open sets the screen, so a tab does not keep the one its last session had. */
    open(url: string, watch: Watch, allowedOrigins: readonly string[], setup: TabSetup, screen: ScreenOptions): Promise<void>;
    /** Starts abandoning the current page. The next `open` waits for that, or uses a new tab if the page will not go. */
    leave(): void;
    obstacle(): Promise<string | undefined>;
}

/** Opens a tab in this process's Chrome. Bun launches that once, so every tab in a process needs the same `args`. */
export function createTab(args: readonly string[]): Tab {
    let diagnostics: Diagnostic[] = [];
    let observations: Observation[] = [];
    let pending = new Set<string>();
    let requests = new Map<string, { url: string; faked: boolean; offline: boolean }>();
    /** Only present once a run has needed it, because it takes a second tab. */
    let network: Network | undefined;
    let networkRules: NetworkRules;
    let view: WebView | undefined;
    let downloads: Downloads;
    /** The field behind a file chooser that has opened since the last reading. */
    let chooserNodeId: number | undefined;
    let left: Promise<boolean> | undefined;
    let documentScripts = new Map<"watch" | "beforeLoad", { source: string; identifier: string }>();
    let blockedKey: string | undefined;
    let currentScreen: ScreenOptions | undefined;
    let pageOrigin = "";
    /** Counts how often the page has moved, by replacing its document or by going to another address within it. */
    let arrivals = { newDocument: 0, sameDocument: 0 };
    let obstacle: string | undefined;

    return {
        async open(url, watch, allowedOrigins, setup, screen) {
            if (view && !await left) {
                view.close();
                network?.close();
                network = undefined;
                view = undefined;
            }
            let reused = !!view;
            view ??= await createView();
            left = undefined;
            diagnostics = [];
            observations = [];
            pending.clear();
            requests.clear();
            downloads.clear();
            chooserNodeId = undefined;

            pageOrigin = new URL(url).origin;
            let origins = [pageOrigin, ...allowedOrigins];
            await network?.reset();
            await clearState(view, reused);
            await replaceBlocking(view, origins);
            await replaceScreen(view, screen);

            dirtyOrigins.add(pageOrigin);
            if (setup.seed) {
                await seedStorage(view, pageOrigin, setup.seed);
                diagnostics = [];
            }
            await replaceDocumentScript(view, "watch", "window.bushwackWatch=" + JSON.stringify(watch));
            await replaceDocumentScript(view, "beforeLoad", setup.beforeLoad && reportFailure(setup.beforeLoad));
            networkRules = { appUrl: url, allowedOrigins, respond: setup.respond };
            if (network)
                await network.use(networkRules);
            else if (setup.respond)
                await useNetwork();
            if (network)
                await liftBlocking();

            let { errorText } = await view.cdp<{ errorText?: string }>("Page.navigate", { url });
            if (errorText)
                throw new Error("Could not open " + url + ": " + errorText);
        },
        async read(discover) {
            // The page can open one while this waits for it, which the next reading then reports.
            let nodeId = chooserNodeId;
            chooserNodeId = undefined;
            let chooserAccept = nodeId == null ? null : await readAccept(view!, nodeId);
            let page = await view!.evaluate<PageReading | null>(`window.bushwack.read(${discover}, ${JSON.stringify(chooserAccept)})`);
            return {
                observations: observations.splice(0),
                diagnostics: diagnostics.splice(0),
                downloads: downloads.take(),
                controls: page?.controls ?? [],
                handles: page?.handles,
                gestures: page?.gestures,
                animating: !!page?.animating,
                pending: page == null || page.loading || pending.size > 0 || downloads.pending || view!.loading
            };
        },
        async perform(action, waitMs) {
            obstacle = undefined;
            if ("target" in action) {
                let outcome = await perform(view!, action, waitMs, !!currentScreen?.touch);
                if (!outcome || "timeMs" in outcome)
                    return outcome;

                obstacle = outcome.obstacle;
                return null;
            }

            return isNavigation(action) ? navigate(view!, action, waitMs, arrivals) : changeNetwork(action);
        },
        obstacle: async () => obstacle,
        evaluate: script => view!.evaluate(script),
        screenshot: () => view!.screenshot({ encoding: "base64" }),
        leave() {
            if (!view)
                return;

            downloads.clear();
            network?.leave();
            let current = view;
            let aborted = false;
            left = Promise.race([
                leavePage(current, () => aborted),
                Bun.sleep(1000).then(() => {
                    aborted = true;
                    return false;
                })
            ]);
        },
        async close() {
            view?.close();
            network?.close();
        }
    };

    async function changeNetwork(change: NetworkChange): Promise<Trigger> {
        await useNetwork();
        // The page can react as soon as the network changes, so the time is taken before that.
        let timeMs = (await markPage(view!))?.timeMs ?? Date.now();
        await network!.change(change);
        await liftBlocking();
        return { timeMs, matches: [] };
    }

    async function useNetwork() {
        if (!network) {
            let { targetInfo } = await view!.cdp<{ targetInfo: { targetId: string } }>("Target.getTargetInfo");
            network = await controlNetwork(targetInfo.targetId, () => openBlankView(args));
            await network.use(networkRules);
        }
    }

    async function createView() {
        let newView = new WebView({
            backend: chromeBackend(args),
            console(type, ...values) {
                if (type == "error")
                    diagnostics.push({ kind: "console", message: values.map(value => typeof value == "string" ? value : JSON.stringify(value)).join(" ") });
            }
        });
        watchEvents(newView);
        documentScripts.clear();
        blockedKey = undefined;
        currentScreen = undefined;

        // Bun establishes the CDP session on the first navigation.
        await newView.navigate("about:blank");
        await newView.cdp("Runtime.enable");
        await newView.cdp("Network.enable");
        // With no window to show a file chooser in, Chrome reports it here and tells the page that the user canceled it.
        await newView.cdp("Page.setInterceptFileChooserDialog", { enabled: true, cancel: true });
        downloads = await collectDownloads(newView);
        await newView.cdp("Runtime.addBinding", { name: "bushwackObserve" });
        // Chrome reuses the compiled script between pages as long as its source stays the same, so what a run watches is added separately.
        await newView.cdp("Page.addScriptToEvaluateOnNewDocument", {
            source: "if(window==top&&location.href!='about:blank'){(()=>{" + instrumentation + "\n})();}"
        });
        return newView;
    }

    function watchEvents(events: WebView) {
        events.addEventListener("Runtime.bindingCalled", event => {
            let { name: bindingName, payload } = (event as MessageEvent).data;
            if (bindingName == "bushwackObserve")
                observations.push(JSON.parse(payload));
        });
        events.addEventListener("Runtime.exceptionThrown", event => {
            let { exceptionDetails: details } = (event as MessageEvent).data;
            diagnostics.push({ kind: "exception", message: details.exception?.description ?? details.text });
        });
        // Unlike the other navigation events, this also reports a document that Chrome kept from an earlier visit.
        events.addEventListener("Runtime.executionContextsCleared", () => {
            arrivals.newDocument++;
            // Chrome never says what became of the requests that the last document was making.
            pending.clear();
        });
        events.addEventListener("Page.navigatedWithinDocument", event => {
            if ((event as MessageEvent).data.navigationType != "historyApi")
                arrivals.sameDocument++;
        });
        // A page that asks to confirm leaving stops responding until it gets an answer.
        events.addEventListener("Page.javascriptDialogOpening", async event => {
            if ((event as MessageEvent).data.type == "beforeunload")
                await events.cdp("Page.handleJavaScriptDialog", { accept: true });
        });
        events.addEventListener("Page.fileChooserOpened", event => chooserNodeId = (event as MessageEvent).data.backendNodeId);
        events.addEventListener("Network.requestWillBeSent", event => {
            let { type, requestId, request } = (event as MessageEvent).data;
            requests.set(requestId, { url: request.url, faked: !!network?.isFaked(request), offline: !!network?.offline });
            if (type == "Fetch" || type == "XHR")
                pending.add(requestId);
        });
        events.addEventListener("Network.loadingFinished", event => pending.delete((event as MessageEvent).data.requestId));
        events.addEventListener("Network.loadingFailed", event => {
            let { requestId, errorText, canceled, blockedReason } = (event as MessageEvent).data;
            let { url, faked, offline } = requests.get(requestId) ?? {};
            pending.delete(requestId);
            if (blockedReason == "inspector")
                diagnostics.push({ kind: "network", url, message: "Blocked " + url + " because its origin is not in allowedOrigins" });
            else if (!canceled && !faked && !offline && !network?.offline)
                diagnostics.push({ kind: "network", url, message: errorText + " " + (url ?? "") });
        });
        events.addEventListener("Network.responseReceived", event => {
            let { type, requestId, response: { status, url } } = (event as MessageEvent).data;
            let origin = httpOrigin(url);
            if (origin) {
                dirtyOrigins.add(origin);
                if (type == "Document" && origin != pageOrigin)
                    dirtyFrameOrigins.add(origin);
            }
            if (status >= 400 && !requests.get(requestId)?.faked)
                diagnostics.push({ kind: "http", url, status, message: status + " " + url });
        });
    }

    async function replaceDocumentScript(currentView: WebView, purpose: "watch" | "beforeLoad", source: string | undefined) {
        let current = documentScripts.get(purpose);
        if (source == current?.source)
            return;

        if (current)
            await currentView.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: current.identifier });

        documentScripts.delete(purpose);
        if (source) {
            let { identifier } = await currentView.cdp<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source });
            documentScripts.set(purpose, { source, identifier });
        }
    }

    async function replaceBlocking(currentView: WebView, origins: readonly string[]) {
        let key = JSON.stringify(origins);
        if (key != blockedKey) {
            await currentView.cdp("Network.setBlockedURLs", {
                urlPatterns: [...origins.map(origin => ({ urlPattern: origin + "/*", block: false })), { urlPattern: "*://*:*/*", block: true }]
            });
            blockedKey = key;
        }
    }

    /** Chrome refuses a blocked request before it can be answered, so once requests are held it is up to whatever holds them. */
    async function liftBlocking() {
        if (network!.intercepting && blockedKey) {
            await view!.cdp("Network.setBlockedURLs", { urlPatterns: [] });
            blockedKey = undefined;
        }
    }

    /** The size of a WebView includes Chrome's window, which takes a different amount on each platform, so the page's size is set separately. */
    async function replaceScreen(currentView: WebView, screen: ScreenOptions) {
        if (JSON.stringify(screen) == JSON.stringify(currentScreen))
            return;

        let { width, height, touch = false } = screen;
        await currentView.cdp("Emulation.setDeviceMetricsOverride", {
            width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 1, mobile: touch,
            screenOrientation: { type: height > width ? "portraitPrimary" : "landscapePrimary", angle: 0 }
        });
        await currentView.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch });
        currentScreen = screen;
    }
}

/** Bun establishes the CDP session on the first navigation. */
async function openBlankView(args: readonly string[]) {
    let view = new WebView({ backend: chromeBackend(args) });
    await view.navigate("about:blank");
    return view;
}

export function chromeBackend(args: readonly string[]): WebView.Backend {
    // Chrome only reads the last --disable-features, so they have to be combined.
    let disableFeatures = "--disable-features=";
    let disabledFeatures = [
        ...unwantedFeatures,
        ...args.filter(arg => arg.startsWith(disableFeatures)).map(arg => arg.slice(disableFeatures.length))
    ];
    return {
        type: "chrome",
        url: false,
        argv: [
            ...args.filter(arg => !arg.startsWith(disableFeatures)),
            ...disabledFeatures.length ? [disableFeatures + disabledFeatures.join(",")] : []
        ]
    };
}

/** Runs the script on a blank page at the app's origin, without the app's server knowing. */
async function seedStorage(view: WebView, origin: string, script: string) {
    let url = origin + "/bushwack-seed";
    let respond = (event: Event) => view.cdp("Fetch.fulfillRequest", {
        requestId: (event as MessageEvent).data.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/html" }],
        body: btoa('<!doctype html><link rel="icon" href="data:,">')
    });
    view.addEventListener("Fetch.requestPaused", respond);
    try {
        await view.cdp("Fetch.enable", { patterns: [{ urlPattern: url }] });
        // Bun allows no other CDP call until one finishes, so the page is opened without one.
        await view.navigate(url);
        await view.evaluate(script);
    } catch (error) {
        throw new Error("Could not seed the page: " + (error instanceof Error ? error.message : error));
    } finally {
        view.removeEventListener("Fetch.requestPaused", respond);
        await view.cdp("Fetch.disable");
    }
    // Going back from the app must not lead here.
    await view.cdp("Page.resetNavigationHistory");
}

/** Chrome only logs an error in a script like this, so the instrumentation passes it on to fail the run. */
function reportFailure(script: string) {
    return `if (location.href != "about:blank") {
        try {
            ${script};
        } catch (error) {
            window.bushwackSetupError = String(error);
        }
    }`;
}

/** Clears what the server and page scripts can store. `leavePage` clears what belongs to the tab. */
async function clearState(view: WebView, resetHistory: boolean) {
    if (dirtyOrigins.size) {
        // "all" also clears Chrome's shader cache, which pages cannot read and which takes longer than everything else together.
        let storageTypes = "cookies,file_systems,indexeddb,local_storage,service_workers,cache_storage";
        let origins = Array.from(dirtyOrigins);
        let frames = Array.from(dirtyFrameOrigins);
        await view.cdp("Network.clearBrowserCookies");
        // Bun rejects a CDP call while another is pending.
        for (let origin of origins)
            await view.cdp("Storage.clearDataForOrigin", { origin, storageTypes });

        for (let storageKey of frameStorageKeys(frames, origins))
            await view.cdp("Storage.clearDataForStorageKey", { storageKey, storageTypes }).catch(ignoreImpossibleKey);

        dirtyOrigins.clear();
        dirtyFrameOrigins.clear();
    }

    if (resetHistory)
        await view.cdp("Page.resetNavigationHistory");
}

function httpOrigin(address: string) {
    try {
        let { protocol, origin } = new URL(address);
        return protocol == "http:" || protocol == "https:" ? origin : undefined;
    } catch {
        return undefined;
    }
}

/** Chrome keeps what a frame stores separately for each site that embeds it. */
function frameStorageKeys(frameOrigins: string[], pageOrigins: string[]) {
    return frameOrigins.flatMap(frameOrigin =>
        pageOrigins.filter(pageOrigin => pageOrigin != frameOrigin)
            .flatMap(possibleSites)
            .map(site => frameOrigin + "/^0" + site));
}

/** A site is the registrable part of a host name, such as example.co.uk. Finding it takes a list of public suffixes, so this returns every candidate. Nothing is stored under the wrong ones. */
function possibleSites(origin: string) {
    let { protocol, hostname } = new URL(origin);
    let labels = hostname.split(".");
    return labels.map((_, index) => protocol + "//" + labels.slice(index).join("."));
}

function ignoreImpossibleKey(error: Error) {
    if (!error.message.includes("Unable to deserialize storage key"))
        throw error;
}

/** Resolves to whether the tab is left on a blank page that carries nothing over. */
async function leavePage(view: WebView, aborted: () => boolean) {
    let contextCreated: (() => void) | undefined;
    let onContext = (event: Event) => {
        if ((event as MessageEvent).data?.context?.auxData?.isDefault) {
            contextCreated?.();
            contextCreated = undefined;
        }
    };
    let nextContext = new Promise<void>(resolve => contextCreated = resolve);
    view.addEventListener("Runtime.executionContextCreated", onContext);
    try {
        // The page itself goes to about:blank because Chrome would move a navigation from outside to a new process.
        try {
            await view.evaluate("window.bushwack.leave()");
        } catch (error) {
            if (!isNavigationError(error))
                return false;
        }

        while (!aborted()) {
            await Promise.race([nextContext, Bun.sleep(10)]);
            nextContext = new Promise<void>(resolve => contextCreated = resolve);
            try {
                if (await view.evaluate<boolean>("location.href == 'about:blank' && (sessionStorage.clear(), window.name = '', true)"))
                    return true;
            } catch (error) {
                if (!isNavigationError(error))
                    return false;
            }
        }
        return false;
    } finally {
        view.removeEventListener("Runtime.executionContextCreated", onContext);
    }
}

function isNavigationError(error: unknown) {
    return error instanceof Error && /navigated|context was destroyed/i.test(error.message);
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

function isNavigation(step: Navigation | NetworkChange): step is Navigation {
    return step.kind == "reload" || step.kind == "back" || step.kind == "open";
}

/** Resolves once the page has moved and finished loading, or null if it does not move in time. */
async function navigate(view: WebView, navigation: Navigation, waitMs: number, arrivals: { newDocument: number; sameDocument: number }): Promise<Trigger | null> {
    let deadlineMs = Date.now() + waitMs;
    let departure = await markPage(view);
    let { newDocument, sameDocument } = arrivals;
    let failure: Error | undefined;
    if (navigation.kind == "reload")
        await view.cdp("Page.reload");
    else if (navigation.kind == "back")
        await goBack(view);
    else if (departure && isWithinDocument(departure.url, navigation.url))
        await view.cdp("Page.navigate", { url: navigation.url });
    else
        // This resolves once the page loads. Waiting for a CDP call instead would leave no way to answer a page that asks to confirm leaving.
        view.navigate(navigation.url).catch(error => failure = error);

    while (!failure && arrivals.newDocument == newDocument && arrivals.sameDocument == sameDocument && Date.now() < deadlineMs)
        await Bun.sleep(4);

    if (!failure && arrivals.newDocument == newDocument)
        return arrivals.sameDocument == sameDocument ? null : { timeMs: departure?.timeMs ?? Date.now(), matches: [] };

    let arrival: PageMark | null = null;
    let current: PageMark | null = null;
    while (!failure && (!current || current.loading) && Date.now() < deadlineMs) {
        // The new page can be about to replace itself with another.
        current = await markPage(view).catch(() => null);
        arrival ??= current;
        if (!current || current.loading)
            await Bun.sleep(4);
    }
    if (failure || current?.url.startsWith("chrome-error:"))
        throw new Error("Could not load " + (navigation.kind == "open" ? navigation.url : departure?.url) + (failure ? ": " + failure.message : ""));

    return arrival && { timeMs: arrival.timeMs, matches: [], newDocument: true };
}

interface PageReading extends Pick<Reading, "controls" | "handles" | "gestures" | "animating"> {
    loading: boolean;
}

interface PageMark {
    timeMs: number;
    url: string;
    loading: boolean;
}

function markPage(view: WebView) {
    return view.evaluate<PageMark | null>("window.bushwack?.mark() ?? null");
}

/** Bun's own `goBack` never resolves for a document that is still in memory. */
async function goBack(view: WebView) {
    let { currentIndex, entries } = await view.cdp<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory");
    // The first entry is the blank page that every tab starts on.
    if (currentIndex < 2)
        throw new Error("There is no earlier page to go back to");

    await view.cdp("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1]!.id });
}

function isWithinDocument(currentUrl: string, nextUrl: string) {
    return nextUrl.includes("#") && nextUrl.split("#")[0] == currentUrl.split("#")[0];
}

interface Obstacle {
    obstacle: string;
}

async function perform(view: WebView, action: Action, waitMs: number, touch: boolean): Promise<Trigger | Obstacle | null> {
    if (touch && action.kind == "rightClick")
        // Chrome only sends a page `contextmenu` for a real finger, so holding a simulated one would test nothing.
        throw new Error("Cannot right-click on a touch screen");

    if (touch && action.kind == "hover")
        throw new Error("Cannot hover on a touch screen");

    if (touch && action.kind == "doubleClick")
        await untilTapsAreSeparate();

    let deadlineMs = Date.now() + waitMs;
    let target: Trigger & Point & { end?: Point; native: boolean } | Obstacle | null;
    do {
        target = null;
        try {
            target = await view.evaluate("window.bushwack.prepare(" + JSON.stringify(action) + ")");
        } catch (error) {
            // Two elements can match while one replaces the other, and a page can navigate, so only a lasting problem is an error.
            if (Date.now() >= deadlineMs && !isNavigationError(error))
                throw error;
        }
        if (!target || "obstacle" in target)
            await Bun.sleep(4);
    } while ((!target || "obstacle" in target) && Date.now() < deadlineMs);

    if (!target || "obstacle" in target)
        return target;

    if (action.kind == "choose")
        return { ...target, shortfall: await chooseFiles(view, action.files, () => press(view, target, { touch })) };

    if (action.kind == "click")
        await holdKeys(view, action.modifiers, modifiers => press(view, target, { touch, modifiers }));
    else if (action.kind == "doubleClick")
        await holdKeys(view, action.modifiers, modifiers => doublePress(view, target, { touch, modifiers }));
    else if (action.kind == "rightClick")
        await holdKeys(view, action.modifiers, modifiers => view.click(target.x, target.y, { button: "right", modifiers }));
    else if (action.kind == "hover")
        await hover(view, target);
    else if (action.kind == "drag")
        await holdKeys(view, action.modifiers, modifiers => drag(view, target, target.end!, { touch, native: target.native, modifiers }));
    else if (action.kind == "press")
        await pressKey(view, action.value, action.modifiers);
    else if (action.kind == "fill") {
        if (action.value)
            await view.type(action.value);
        else
            await view.press("Backspace");
    }
    return target;
}

/** The field may never have been part of the page, so only its ID leads to it. If it is gone by now, any file will do. */
async function readAccept(view: WebView, backendNodeId: number) {
    try {
        let { object: { objectId } } = await view.cdp<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId });
        let { result } = await view.cdp<{ result: { value?: string } }>("Runtime.callFunctionOn", { objectId, functionDeclaration: "function() { return this.accept; }", returnByValue: true });
        return result.value ?? "";
    } catch {
        return "";
    }
}

/** Sets the files of the field being acted on, or presses a button that opens a file chooser. Returns why not, if none opens. */
async function chooseFiles(view: WebView, sources: FileSource[], pressButton: () => Promise<void>) {
    let files = sources.flatMap(source => "path" in source ? [source.path] : []);
    let { result: { objectId } } = await view.cdp<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: "window.bushwack.fileInput" });
    if (objectId) {
        await view.cdp("DOM.setFileInputFiles", { files, objectId });
        return;
    }

    let backendNodeId: number | undefined;
    let onOpened = (event: Event) => backendNodeId = (event as MessageEvent).data.backendNodeId;
    view.addEventListener("Page.fileChooserOpened", onOpened);
    try {
        await view.cdp("Page.setInterceptFileChooserDialog", { enabled: true, cancel: false });
        await pressButton();
        let deadlineMs = Date.now() + 1000;
        while (backendNodeId == null && Date.now() < deadlineMs)
            await Bun.sleep(4);

        if (backendNodeId == null)
            return "No file chooser opened";

        await view.cdp("DOM.setFileInputFiles", { files, backendNodeId });
    } finally {
        view.removeEventListener("Page.fileChooserOpened", onOpened);
        await view.cdp("Page.setInterceptFileChooserDialog", { enabled: true, cancel: true });
    }
}
