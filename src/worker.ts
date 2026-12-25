import { createInterface } from "node:readline";
import { connect } from "./webview.js";

let session = connect();
try {
    for await (let line of createInterface({ input: process.stdin })) {
        try {
            let { method, args } = JSON.parse(line);
            let value;
            switch (method) {
                case "open": value = await session.open(args[0], args[1]); break;
                case "read": value = await session.read(args[0]); break;
                case "perform": value = await session.perform(args[0]); break;
                case "evaluate": value = await session.evaluate(args[0]); break;
                case "screenshot": value = await session.screenshot(); break;
                default: throw new Error("Unknown driver operation");
            }
            console.log(JSON.stringify({ value }));
        } catch (error) {
            console.log(JSON.stringify({ error: String(error) }));
        }
    }
} finally {
    await session.close();
}
