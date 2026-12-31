import type { Action, FileSource, Locator, Offset, Step } from "./api.js";
import { describeFileName } from "./files.js";

/** Names a step for people. What follows a dot is left out of short lists because it can be long or private. */
export function describe(step: Step): string {
    switch (step.kind) {
        case "reload": return "Reload page";
        case "back": return "Go back";
        case "open": return "Open " + step.url;
        case "offline": return "Go offline";
        case "online": return "Go online";
        case "respond": return step.reply
            ? withDetail("Fake " + step.request, "failed" in step.reply ? "failed" : String(step.reply.status ?? 200))
            : "Stop faking " + step.request;
        case "expect": return withDetail("Expect " + step.condition.kind + " " + describeLocator(step.condition.target), step.condition.value);
        case "expectPage": return "Expect " + step.description;
        case "expectDownload": return "Expect download " + describeFileName(step.name);
        default: return describeAction(step);
    }
}

function describeAction(action: Action) {
    let target = describeLocator(action.target);
    switch (action.kind) {
        case "click": return "Click " + target;
        case "doubleClick": return "Double-click " + target;
        case "rightClick": return "Right-click " + target;
        case "choose": return withDetail("Choose file for " + target, action.files.map(describeSource).join(", "));
        case "drag": return "Drag " + target + " " + describePlace(action.to);
        default: return withDetail(action.kind[0]!.toUpperCase() + action.kind.slice(1) + " " + target, action.value);
    }
}

function withDetail(summary: string, detail: string | undefined) {
    return detail == null ? summary : summary + " · " + detail;
}

function describeLocator(target: Locator) {
    return (target.options?.name ?? target.value) + (target.nth == null ? "" : " #" + (target.nth + 1));
}

function describePlace(place: Locator | Offset) {
    return "by" in place ? "to " + describeLocator(place) : "by " + place.x + ", " + place.y;
}

function describeSource(source: FileSource) {
    if ("path" in source)
        return source.path;

    return "download" in source ? describeFileName(source.download) : source.name;
}
