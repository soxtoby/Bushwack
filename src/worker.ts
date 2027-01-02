import { createInterface } from "node:readline";
import type { Answer, PausedRequest } from "./respond.js";
import { createTab } from "./webview.js";

let tab = createTab(process.argv.slice(2));
let questions = new Map<number, (answer: Answer | undefined) => void>();
let lastQuestionId = 0;
let lastOperation: Promise<void> = Promise.resolve();
try {
    for await (let line of createInterface({ input: process.stdin })) {
        let { answer, ...operation } = JSON.parse(line);
        if (answer) {
            questions.get(answer.id)?.(answer.value);
            questions.delete(answer.id);
        } else {
            // An operation can need answers before it finishes, so this keeps reading in the meantime.
            lastOperation = lastOperation.then(() => run(operation));
        }
    }
} finally {
    await lastOperation;
    await tab.close();
}

async function run({ method, args }: { method: string; args: any[] }) {
    try {
        send({ value: await operate(method, args) });
    } catch (error) {
        send({ error: String(error) });
    }
}

async function operate(method: string, args: any[]) {
    switch (method) {
        case "open": return tab.open(args[0], args[1], args[2], { ...args[3], respond: args[3].respond ? ask : undefined }, args[4]);
        case "read": return tab.read(args[0]);
        case "perform": return tab.perform(args[0], args[1]);
        case "obstacle": return tab.obstacle();
        case "evaluate": return tab.evaluate(args[0]);
        case "screenshot": return tab.screenshot();
        case "leave": return tab.leave();
        default: throw new Error("Unknown driver operation");
    }
}

function ask(request: PausedRequest) {
    let id = ++lastQuestionId;
    send({ request: { ...request, id } });
    return new Promise<Answer | undefined>(resolve => questions.set(id, resolve));
}

function send(message: unknown) {
    console.log(JSON.stringify(message));
}
