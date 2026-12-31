import { WebView } from "bun";
import type { NetworkChange } from "./api.js";
import { matchesRequest, toAnswer, type Answer, type PausedRequest } from "./respond.js";

export interface NetworkRules {
    appUrl: string;
    allowedOrigins: readonly string[];
    respond?: (request: PausedRequest) => Promise<Answer | undefined>;
}

export interface Network {
    readonly offline: boolean;
    /** Whether requests are held until they are answered, which has to include refusing those that are not allowed. */
    readonly intercepting: boolean;
    /** Whether a step has set the answer to a request, so a failure is no surprise. */
    isFaked(request: { method: string; url: string }): boolean;
    /** Goes back to how a real network behaves. */
    reset(): Promise<void>;
    use(rules: NetworkRules): Promise<void>;
    change(change: NetworkChange): Promise<void>;
    /** Stops asking for answers. Requests that still arrive fail. */
    leave(): void;
    close(): void;
}

/**
 * Controls the network of a tab from a second one. Chrome does not finish some calls, such as opening a page, until its requests are answered,
 * and Bun allows each tab one call at a time, so a tab that answered its own requests would wait forever.
 */
export async function controlNetwork(targetId: string, createView: () => Promise<WebView>): Promise<Network> {
    let controller = await createView();
    let rules: NetworkRules | undefined;
    let fakes: { request: string; answer: Answer }[] = [];
    let offline = false;
    let intercepting = false;
    let targets = new Set<Target>();
    let lastCall: Promise<unknown> = Promise.resolve();

    let { sessionId } = await controller.cdp<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: false });
    let page = new Target(message => {
        let call = lastCall.then(() => controller.cdp("Target.sendMessageToTarget", { sessionId, message }));
        lastCall = call.catch(() => {});
        return call;
    }, onEvent);
    controller.addEventListener("Target.receivedMessageFromTarget", event => {
        let { data } = event as MessageEvent;
        if (data.sessionId == sessionId)
            page.receive(data.message);
    });
    await configure(page);

    return {
        get offline() {
            return offline;
        },
        get intercepting() {
            return intercepting;
        },
        isFaked: request => !!findFake(request),
        async reset() {
            fakes = [];
            await setOffline(false);
            await setIntercepting(false);
            rules = undefined;
        },
        async use(newRules) {
            rules = newRules;
            await setIntercepting(!!rules.respond);
        },
        async change(change) {
            if (change.kind == "respond") {
                fakes = fakes.filter(fake => fake.request != change.request);
                if (change.reply)
                    fakes.unshift({ request: change.request, answer: toAnswer(change.reply) });
                await setIntercepting(true);
            } else {
                await setOffline(change.kind == "offline");
            }
        },
        leave: () => rules = undefined,
        close: () => controller.close()
    };

    async function setOffline(value: boolean) {
        if (value != offline) {
            offline = value;
            await updateTargets(emulateConditions);
        }
    }

    async function setIntercepting(value: boolean) {
        if (value != intercepting) {
            intercepting = value;
            await updateTargets(updateInterception);
        }
    }

    /** Frames and workers can close at any time, so only the page has to succeed. */
    async function updateTargets(update: (target: Target) => Promise<unknown>) {
        let others = Array.from(targets).filter(target => target != page);
        await Promise.all([update(page), Promise.allSettled(others.map(update))]);
    }

    function emulateConditions(target: Target) {
        return target.call("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }

    function updateInterception(target: Target) {
        return intercepting ? target.call("Fetch.enable", { patterns: [{ urlPattern: "*" }] }) : target.call("Fetch.disable");
    }

    async function configure(target: Target) {
        targets.add(target);
        // A worker for a page has no interception of its own because the page's covers it, but only while the worker is attached.
        await Promise.allSettled([
            target.call("Network.enable"),
            emulateConditions(target),
            updateInterception(target),
            target.call("Target.setAutoAttach", {
                autoAttach: true,
                waitForDebuggerOnStart: true,
                flatten: false,
                filter: ["iframe", "worker", "shared_worker", "service_worker"].map(type => ({ type }))
            })
        ]);
        await target.call("Runtime.runIfWaitingForDebugger").catch(() => {});
    }

    function onEvent(target: Target, method: string, params: any) {
        if (method == "Target.attachedToTarget") {
            void configure(target.addChild(params.sessionId));
        } else if (method == "Target.detachedFromTarget") {
            let child = target.removeChild(params.sessionId);
            if (child)
                targets.delete(child);
        } else if (method == "Fetch.requestPaused") {
            // The request can be abandoned before its answer arrives.
            answer(target, params).catch(() => {});
        }
    }

    async function answer(target: Target, { requestId, request, resourceType }: PausedEvent) {
        let fail = (errorReason: string) => target.call("Fetch.failRequest", { requestId, errorReason });
        let paused = { url: request.url, method: request.method, headers: request.headers, body: requestBody(request) };
        // Chrome fails a request while offline, unless a service worker or its cache can answer.
        let reply = offline ? undefined : findFake(request)?.answer ?? await rules?.respond?.(paused);
        let isAllowed = !rules || resourceType == "Document" || !/^https?:/.test(request.url)
            || [new URL(rules.appUrl).origin, ...rules.allowedOrigins].includes(new URL(request.url).origin);
        if (!reply && !isAllowed && isPreflight(request))
            // Nothing was asked for yet, and what will be may have an answer.
            reply = { status: 204, headers: [], body: "" };

        if (!rules)
            await fail("Aborted");
        else if (!reply)
            await (isAllowed || offline ? target.call("Fetch.continueRequest", { requestId }) : fail("BlockedByClient"));
        else if ("failed" in reply)
            await fail("Failed");
        else
            await target.call("Fetch.fulfillRequest", {
                requestId,
                responseCode: reply.status,
                responseHeaders: [...corsHeaders(request, reply), ...reply.headers].map(([headerName, value]) => ({ name: headerName, value })),
                body: reply.body
            });
    }

    function findFake(request: { method: string; url: string }) {
        return rules && fakes.find(fake => matchesRequest(fake.request, request, rules!.appUrl));
    }
}

interface PausedEvent {
    requestId: string;
    resourceType: string;
    request: ChromeRequest;
}

interface ChromeRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    postData?: string;
    postDataEntries?: { bytes?: string }[];
}

function requestBody({ postData, postDataEntries = [] }: ChromeRequest) {
    let parts = postDataEntries.flatMap(({ bytes }) => bytes ? [Buffer.from(bytes, "base64")] : []);
    return parts.length ? Buffer.concat(parts).toString("base64") : postData && Buffer.from(postData).toString("base64");
}

function isPreflight({ method, headers }: ChromeRequest) {
    return method == "OPTIONS" && header(headers, "access-control-request-method") != null;
}

/** Lets the page read an answer that stands in for another origin, unless the answer has its own say. */
function corsHeaders({ url, headers }: ChromeRequest, answer: Exclude<Answer, { failed: true }>): [string, string][] {
    let origin = header(headers, "origin");
    if (!origin || origin == new URL(url).origin || answer.headers.some(([headerName]) => headerName.toLowerCase() == "access-control-allow-origin"))
        return [];

    return [
        ["access-control-allow-origin", origin],
        ["access-control-allow-credentials", "true"],
        ["access-control-allow-methods", header(headers, "access-control-request-method") ?? "*"],
        ["access-control-allow-headers", header(headers, "access-control-request-headers") ?? "*"]
    ];
}

function header(headers: Record<string, string>, headerName: string) {
    return Object.entries(headers).find(([key]) => key.toLowerCase() == headerName)?.[1];
}

/** Something that can make requests, reached through messages because Bun only exposes each tab's own page. */
class Target {
    private lastCallId = 0;
    private calls = new Map<number, { resolve(result: any): void; reject(error: Error): void }>();
    private children = new Map<string, Target>();

    constructor(private readonly post: (message: string) => Promise<unknown>, private readonly onEvent: (target: Target, method: string, params: any) => void) {}

    call(method: string, params = {}) {
        let id = ++this.lastCallId;
        let result = Promise.withResolvers<any>();
        this.calls.set(id, result);
        this.post(JSON.stringify({ id, method, params })).catch(result.reject);
        return result.promise;
    }

    receive(text: string) {
        let message = JSON.parse(text);
        if (message.id) {
            let call = this.calls.get(message.id);
            this.calls.delete(message.id);
            if (message.error)
                call?.reject(new Error(message.error.message));
            else
                call?.resolve(message.result);
        } else if (message.method == "Target.receivedMessageFromTarget") {
            this.children.get(message.params.sessionId)?.receive(message.params.message);
        } else {
            this.onEvent(this, message.method, message.params);
        }
    }

    addChild(sessionId: string) {
        let child = new Target(message => this.call("Target.sendMessageToTarget", { sessionId, message }), this.onEvent);
        this.children.set(sessionId, child);
        return child;
    }

    removeChild(sessionId: string) {
        let child = this.children.get(sessionId);
        this.children.delete(sessionId);
        for (let call of child?.calls.values() ?? [])
            call.reject(new Error("The target closed"));

        return child;
    }
}
