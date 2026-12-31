import { afterAll, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { button, click, Failure } from "bushwhack";
import { correctFare } from "./fares.js";
import { ferryScenarios, report, server } from "./scenarios.js";

let { checkChildFares, exploreDepartures, familyBooking, passengerGroups, replayBug, replayFix } = ferryScenarios();

afterAll(async () => {
    server.stop(true);
    await report.save();
    console.log("Open the ferry report at " + pathToFileURL(report.path).href);
});

test("Book a family trip and start a fresh booking", async () => {
    let result = await familyBooking();
    expect(result.runs[0]!.untriggered).toEqual([]);
}, 15000);

test("Calculate the fare for generated passenger groups", async () => {
    await passengerGroups();
}, 30000);

test("Explore departure and passenger changes before booking", async () => {
    let result = await exploreDepartures();
    for (let trace of result.runs)
        expect(trace.steps.length).toBeGreaterThan(1);
}, 30000);

test("Shrink a child overcharge and replay it against both versions", async () => {
    let failure = await checkChildFares().catch((error: unknown) => error);
    if (!(failure instanceof Failure))
        throw new Error("The child fare bug went undetected");

    expect(failure.message).toContain(correctFare.name);
    expect(failure.trace.violation).toEqual({
        rule: correctFare.name,
        detail: "Expected $18 for 1 adult and 1 child. The ticket shows $24."
    });
    expect(failure.result.runs[0]!.steps.length).toBeGreaterThan(failure.trace.steps.length);
    expect(failure.trace.steps).toEqual([click(button("Add child"))]);
    await expect(replayBug(failure.trace)).rejects.toThrow(correctFare.name);
    await replayFix(failure.trace);
}, 30000);
