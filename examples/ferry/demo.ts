import { pathToFileURL } from "node:url";
import { Failure } from "bushwack";
import { checkChildFares, correctFare, report } from "./fares.js";
import { serveFerry } from "./server.js";

let server = serveFerry();
try {
    console.log("Testing passenger fares with the child fare bug enabled…");
    await checkChildFares(server.url);
    console.log("All generated fares passed.");
} catch (error) {
    if (!(error instanceof Failure) || error.trace.violation?.property != correctFare.name)
        throw error;

    console.error("\nFAIL  " + correctFare.name + " (intentional demo failure)");
    console.error(error.trace.violation.detail);
    console.error("Seed " + error.result.seed + " · " + error.result.runs.length + " attempts");
    console.error("Shrunk to " + error.trace.frames.slice(1).map(frame => '"' + frame.label + '"').join(" → "));
    console.error("\nOpen the screenshot report in your browser");
    console.error(pathToFileURL(report).href);
    console.error('Compare "Open page" and "Click Add child" to see the fare change.');
    process.exitCode = 1;
} finally {
    server.stop(true);
}
