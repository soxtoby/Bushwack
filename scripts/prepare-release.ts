import { $ } from "bun";
import { join } from "node:path";

/** The version part each kind of change bumps: 0 for major, 1 for minor, 2 for patch. */
let bumpedPart: Record<string, number> = { Breaking: 0, Added: 1, Changed: 1, Fixed: 2 };

process.chdir(join(import.meta.dir, ".."));

let changelog = await Bun.file("CHANGELOG.md").text();
let unreleased = /^## Unreleased$([\s\S]*?)^## /m.exec(changelog)?.[1] ?? "";
let headings = Array.from(unreleased.matchAll(/^### (.*)$/gm), match => match[1]!);
if (!headings.length)
    throw new Error("CHANGELOG.md has no changes under Unreleased.");

let unknownHeadings = headings.filter(heading => !Object.hasOwn(bumpedPart, heading));
if (unknownHeadings.length)
    throw new Error(`Unknown change headings under Unreleased: ${unknownHeadings.join(", ")}.`);

let { version: currentVersion } = await Bun.file("package.json").json();
let nextVersion = bump(currentVersion, Math.min(...headings.map(heading => bumpedPart[heading]!)));

await $`bun pm version ${nextVersion} --no-git-tag-version`.quiet();
// The Unreleased notes become the new version's notes.
await Bun.write("CHANGELOG.md", changelog.replace(/^## Unreleased(\r?\n)/m, `$&$1## v${nextVersion}$1`));

console.log(`Prepared v${nextVersion}. Commit it, then tag the commit v${nextVersion} and push the tag to publish it.`);

function bump(version: string, part: number) {
    let parts = version.split(".").map(Number);
    // Below 1.0, npm's caret ranges treat a new minor version as breaking, so each bump moves down a part.
    let bumped = parts[0] == 0 ? Math.min(part + 1, 2) : part;
    return parts.map((number, index) => index < bumped ? number : index == bumped ? number + 1 : 0).join(".");
}
