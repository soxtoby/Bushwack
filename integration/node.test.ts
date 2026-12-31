import { createServer } from "node:http";
import { createServer as createInspector } from "node:net";
import { test, expect } from "vitest";
import { browser, button, click, expectVisible, text } from "bushwhack";
import { webview } from "bushwhack/bun";

test("webview drives Chrome from Node without attaching to the test runner's inspector", async () => {
    let attached = false;
    let inspector = createInspector(socket => {
        attached = true;
        socket.destroy();
    });
    await new Promise<void>(resolve => inspector.listen(0, "127.0.0.1", resolve));
    let originalInspector = process.env.BUN_INSPECT;
    let server = createServer((_, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<button onclick="this.innerText=123">Go</button>');
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
        let address = server.address();
        let inspectorAddress = inspector.address();
        if (!address || typeof address == "string" || !inspectorAddress || typeof inspectorAddress == "string")
            throw new Error("Missing loopback address");

        process.env.BUN_INSPECT = "tcp://127.0.0.1:" + inspectorAddress.port + "?wait=1";
        let sut = browser({ driver: webview(), url: "http://127.0.0.1:" + address.port });
        let result = await sut.run([click(button("Go")), expectVisible(text("123"))]);

        expect(result.runs[0]!.steps).toHaveLength(2);
        expect(attached).toBe(false);
    } finally {
        if (originalInspector == null)
            delete process.env.BUN_INSPECT;
        else
            process.env.BUN_INSPECT = originalInspector;
        inspector.close();
        server.close();
    }
});
