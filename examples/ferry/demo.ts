import { pathToFileURL } from "node:url";
import { Failure } from "bushwhack";
import { correctFare } from "./fares.js";
import { ferryScenarios, report, server } from "./scenarios.js";

let { checkChildFares, exploreDepartures, familyBooking, passengerGroups, replayBug, replayFix } = ferryScenarios("always");

try {
    console.log("Testing passenger fares with the child fare bug enabled…");
    await checkChildFares();
    console.log("All generated fares passed.");
} catch (error) {
    if (!(error instanceof Failure) || error.trace.violation?.rule != correctFare.name)
        throw error;

    console.error("\nFAIL  " + correctFare.name + " (intentional demo failure)");
    console.error(error.trace.violation.detail);
    console.error("Seed " + error.result.seed + " · " + error.result.runs.length + " attempts");
    console.error("Shrunk to " + error.trace.frames.slice(1).map(frame => '"' + frame.label + '"').join(" → "));
    process.exitCode = 1;

    console.log("\nReplaying the failure before and after the fix…");
    await replayBug(error.trace).catch((cause: unknown) => {
        if (!(cause instanceof Failure) || cause.trace.violation?.rule != correctFare.name)
            throw cause;
    });
    await replayFix(error.trace);
    console.log("Recording a family booking and generated passenger groups…");
    await familyBooking();
    await passengerGroups();
    console.log("Exploring departures…");
    await exploreDepartures();
} finally {
    server.stop(true);
    await report.save();
    console.log("\nOpen the ferry report in your browser");
    console.log(pathToFileURL(report.path).href);
    console.log('Compare "Child fare overcharge" with "Replay after fix".');
}
