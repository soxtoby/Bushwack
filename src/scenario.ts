import * as fc from "fast-check";
import type { Step } from "./api.js";

/** Steps to take in order. A fast-check generator can stand in for any step or group of steps. */
export type Scenario = readonly (Step | fc.Arbitrary<Step | Scenario>)[];

export function isFixed(scenario: Scenario): scenario is readonly Step[] {
    return scenario.every(isStep);
}

/** Chooses for every generator in a scenario, including those inside what another one generates. */
export function chooseSteps(scenario: Scenario): fc.Arbitrary<Step[]> {
    let groups = scenario.map(item => isStep(item)
        ? fc.constant([item])
        : item.chain(value => chooseSteps(isStep(value) ? [value] : value)));

    return fc.tuple(...groups).map(chosen => chosen.flat());
}

// Applications can have their own copy of fast-check, so its generators are not recognized by class.
function isStep(item: Scenario[number] | Scenario): item is Step {
    return "kind" in item;
}
