import { createInterface } from "node:readline";
import { createTab } from "./webview.js";

let tab = createTab(process.argv.slice(2));
try {
    for await (let line of createInterface({ input: process.stdin })) {
        try {
            let { method, args } = JSON.parse(line);
            let value;
            switch (method) {
                case "open": value = await tab.open(args[0], args[1], args[2], args[3], args[4]); break;
                case "read": value = await tab.read(args[0]); break;
                case "perform": value = await tab.perform(args[0], args[1]); break;
                case "evaluate": value = await tab.evaluate(args[0]); break;
                case "screenshot": value = await tab.screenshot(); break;
                case "leave": tab.leave(); break;
                default: throw new Error("Unknown driver operation");
            }
            console.log(JSON.stringify({ value }));
        } catch (error) {
            console.log(JSON.stringify({ error: String(error) }));
        }
    }
} finally {
    await tab.close();
}
