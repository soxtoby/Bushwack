import page from "./index.html";

if (import.meta.main) {
    let server = serveFerry(3000);
    console.log("Book a demo trip at " + server.url);
}

export function serveFerry(port = 0) {
    return Bun.serve({
        hostname: "127.0.0.1",
        port,
        development: false,
        routes: {
            "/": page,
            "/bookings": {
                async POST() {
                    await Bun.sleep(350);
                    return new Response(null, { status: 201 });
                }
            }
        }
    });
}
