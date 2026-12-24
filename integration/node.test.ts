import { createServer } from "node:http";
import { test, expect } from "vitest";
import { browser, button, click, expectVisible, text } from "bushwack";
import { webview } from "bushwack/bun";

test("webview drives Chrome from Node", async () => {
    let server = createServer((_, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end('<button onclick="this.innerText=123">Go</button>');
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
        let address = server.address();
        if (!address || typeof address == "string")
            throw new Error("Missing loopback address");

        let sut = browser({ driver: webview(), url: "http://127.0.0.1:" + address.port });
        let result = await sut.run([click(button("Go")), expectVisible(text("123"))]);

        expect(result.runs[0]!.steps).toHaveLength(2);
    } finally {
        server.close();
    }
});
