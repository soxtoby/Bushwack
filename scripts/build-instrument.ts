import { join } from "node:path";

/** Bundles the script that runs inside the page, with the license of every package that goes into it. */
let { outputs, metafile } = await Bun.build({
    entrypoints: ["src/instrument.ts"],
    target: "browser",
    minify: true,
    metafile: true
});
await Bun.write("dist/instrument.iife", outputs[0]!);

let directories = new Set(Object.keys(metafile!.inputs).filter(path => path.includes("node_modules")).map(packageDirectory));
let notices = await Promise.all(Array.from(directories).sort().map(notice));
await Bun.write("dist/third-party-licenses.txt", "Bushwhack includes code from these packages.\n\n" + notices.join("\n"));

function packageDirectory(path: string) {
    return /^.*node_modules[\\/](@[^\\/]+[\\/])?[^\\/]+/.exec(path)![0];
}

async function notice(directory: string) {
    let { name: packageName, version } = await Bun.file(join(directory, "package.json")).json();
    let [licensePath] = new Bun.Glob("{LICENSE,LICENCE,license,licence}*").scanSync({ cwd: directory });
    if (!licensePath)
        throw new Error("No license file found for " + packageName);

    let license = await Bun.file(join(directory, licensePath)).text();
    return `${"=".repeat(80)}\n${packageName} ${version}\n${"=".repeat(80)}\n\n${license.trim()}\n`;
}
