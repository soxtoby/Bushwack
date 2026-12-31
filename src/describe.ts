import type { Action, FileSource, Locator, Modifier, Offset, Step } from "./api.js";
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
        case "click": return describeUse("click", action.modifiers) + " " + target;
        case "doubleClick": return describeUse("double-click", action.modifiers) + " " + target;
        case "rightClick": return describeUse("right-click", action.modifiers) + " " + target;
        case "hover": return "Hover over " + target;
        case "press": return withDetail("Press " + target, [...describeKeys(action.modifiers), action.value].join("+"));
        case "choose": return withDetail("Choose file for " + target, action.files.map(describeSource).join(", "));
        case "drag": return describeUse("drag", action.modifiers) + " " + target + " " + describePlace(action.to);
        default: return withDetail(capitalize(action.kind) + " " + target, action.value);
    }
}

function describeUse(use: string, modifiers: Modifier[] | undefined) {
    return modifiers?.length ? describeKeys(modifiers).join("+") + "-" + use : capitalize(use);
}

function describeKeys(modifiers: Modifier[] = []) {
    return modifiers.map(modifier => modifier == "Control" ? "Ctrl" : modifier);
}

function capitalize(words: string) {
    return words[0]!.toUpperCase() + words.slice(1);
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
