import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Download, FileName, FileSource } from "./api.js";

export interface Files {
    /** Finds or writes a file and returns its absolute path. */
    locate(source: FileSource, downloads: readonly Download[]): Promise<string>;
    /** Deletes what was written. */
    dispose(): Promise<void>;
}

export function createFiles(): Files {
    let directory: Promise<string> | undefined;
    let written = 0;

    return {
        async locate(source, downloads) {
            if ("path" in source) {
                let path = resolve(source.path);
                await access(path);
                return path;
            }
            if ("download" in source) {
                let download = latestDownload(source.download, downloads);
                if (!download)
                    throw new Error("Nothing named " + describeFileName(source.download) + " has been downloaded");

                return download.path;
            }
            return write(source.name, "text" in source ? source.text : Buffer.from(source.base64, "base64"));
        },
        async dispose() {
            if (directory)
                await rm(await directory, { recursive: true, force: true });
        }
    };

    async function write(fileName: string, contents: string | Uint8Array) {
        directory ??= mkdtemp(join(tmpdir(), "bushwack-"));
        let path = join(await directory, String(written++), basename(fileName));
        await mkdir(join(path, ".."));
        await writeFile(path, contents);
        return path;
    }
}

export function latestDownload(fileName: FileName, downloads: readonly Download[]) {
    return downloads.findLast(download => hasName(download, fileName));
}

export function hasName({ name }: Download, fileName: FileName) {
    return typeof fileName == "string" ? name == fileName : new RegExp(fileName.pattern, fileName.flags).test(name);
}

export function describeFileName(fileName: FileName) {
    return typeof fileName == "string" ? fileName : "/" + fileName.pattern + "/" + fileName.flags;
}
