import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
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
        directory ??= mkdtemp(join(tmpdir(), "bushwhack-"));
        let path = join(await directory, String(written++), basename(fileName));
        await mkdir(join(path, ".."));
        await writeFile(path, contents);
        return path;
    }
}

/** Whether a file field asks for files like this, going by its name as a file chooser does. */
export function isAccepted(source: FileSource, accept: string, downloads: readonly Download[]) {
    let fileName = nameOf(source, downloads).toLowerCase();
    let types = mimeTypes[extname(fileName)] ?? [];
    let accepted = accept.toLowerCase().split(",").map(type => type.trim()).filter(type => type);
    return !accepted.length || accepted.some(type => type.startsWith(".")
        ? fileName.endsWith(type)
        : type == "*/*" || types.some(own => own == type || type.endsWith("/*") && own.startsWith(type.slice(0, -1))));
}

function nameOf(source: FileSource, downloads: readonly Download[]) {
    if ("path" in source)
        return basename(source.path);

    return "download" in source ? latestDownload(source.download, downloads)?.name ?? "" : source.name;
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

/** Node has no list of these, and a field that asks for something else can be given files by name. */
const mimeTypes: Record<string, string[]> = {
    ".avif": ["image/avif"],
    ".bmp": ["image/bmp"],
    ".gif": ["image/gif"],
    ".heic": ["image/heic"],
    ".jpeg": ["image/jpeg"],
    ".jpg": ["image/jpeg"],
    ".png": ["image/png"],
    ".svg": ["image/svg+xml"],
    ".webp": ["image/webp"],
    ".m4a": ["audio/mp4", "audio/x-m4a"],
    ".mp3": ["audio/mpeg"],
    ".ogg": ["audio/ogg"],
    ".wav": ["audio/wav"],
    ".mov": ["video/quicktime"],
    ".mp4": ["video/mp4"],
    ".webm": ["video/webm"],
    ".css": ["text/css"],
    ".csv": ["text/csv"],
    ".htm": ["text/html"],
    ".html": ["text/html"],
    ".md": ["text/markdown"],
    ".txt": ["text/plain"],
    ".xml": ["text/xml", "application/xml"],
    ".doc": ["application/msword"],
    ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ".gz": ["application/gzip"],
    ".json": ["application/json"],
    ".pdf": ["application/pdf"],
    ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ".xls": ["application/vnd.ms-excel"],
    ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ".zip": ["application/zip", "application/x-zip-compressed"]
};
