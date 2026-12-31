/** A function that runs in the page. It cannot capture local variables, so values it needs go in `argument`. */
export type PageScript = (() => unknown) | { run: (argument: any) => unknown; argument: unknown };

export function toSource(script: PageScript) {
    return typeof script == "function"
        ? callInPage(script.toString(), undefined)
        : callInPage(script.run.toString(), script.argument);
}

export function callInPage(callback: string, argument: unknown) {
    return "(" + callback + ")(" + JSON.stringify(argument) + ")";
}

/** Evaluates to the script's result, or to `fallback` if it takes too long. The page enforces the limit because nothing else can use the browser until the script finishes. */
export function limitInPage(script: string, limitMs: number, fallback: string) {
    return `Promise.race([
        (async () => ${script})(),
        new Promise(resolve => setTimeout(() => resolve(${fallback}), ${limitMs}))
    ])`;
}
