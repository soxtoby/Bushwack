import type { Reply } from "./api.js";

/** A request in a form that can be passed between processes. The body is in base64. */
export interface PausedRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
}

export type Answer = { status: number; headers: [headerName: string, value: string][]; body: string } | { failed: true };

export type Respond = (request: Request) => Response | undefined | void | Promise<Response | undefined | void>;

export function answerWith(respond: Respond) {
    return async ({ url, method, headers, body }: PausedRequest): Promise<Answer | undefined> => {
        let response = await respond(new Request(url, { method, headers, body: body && Buffer.from(body, "base64") }));
        if (!response)
            return;

        return response.type == "error"
            ? { failed: true }
            : { status: response.status, headers: Array.from(response.headers), body: Buffer.from(await response.clone().arrayBuffer()).toString("base64") };
    };
}

export function toAnswer(reply: Reply): Answer {
    if ("failed" in reply)
        return reply;

    let { status = 200, headers = {}, json, body = "" } = reply;
    let contentType = json === undefined ? "text/plain" : "application/json";
    return {
        status,
        headers: Object.entries({ "content-type": contentType, ...headers }),
        body: Buffer.from(json === undefined ? body : JSON.stringify(json)).toString("base64")
    };
}

/** An address without a query matches any query. A `*` matches any characters. */
export function matchesRequest(pattern: string, { method, url }: { method: string; url: string }, appUrl: string) {
    let [, patternMethod, address] = /^(?:([A-Z]+) )?(.+)$/.exec(pattern)!;
    let { origin, pathname, search } = new URL(url);
    let requested = origin + pathname + (address!.includes("?") ? search : "");
    let expected = address!.startsWith("/") ? new URL(appUrl).origin + address : address!;
    let expression = expected.split("*").map(part => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join(".*");
    return (!patternMethod || patternMethod == method) && new RegExp("^" + expression + "$").test(requested);
}
