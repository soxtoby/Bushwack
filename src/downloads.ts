import type { WebView } from "bun";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Download } from "./api.js";

export interface Downloads {
    readonly pending: boolean;
    /** Returns what has finished since the last call. */
    take(): Download[];
    /** Forgets everything so far, including downloads that have not finished. */
    clear(): void;
    close(): void;
}

/** Keeps the files that a tab downloads in a temporary directory. */
export async function collectDownloads(view: WebView): Promise<Downloads> {
    let directory = mkdtempSync(join(tmpdir(), "bushwack-"));
    let begun = new Map<string, string>();
    let finished: Download[] = [];

    view.addEventListener("Browser.downloadWillBegin", event => {
        let { guid, suggestedFilename } = (event as MessageEvent).data;
        begun.set(guid, suggestedFilename);
    });
    view.addEventListener("Browser.downloadProgress", event => {
        let { guid, state } = (event as MessageEvent).data;
        let fileName = begun.get(guid);
        if (fileName != null && state != "inProgress") {
            begun.delete(guid);
            if (state == "completed")
                finished.push(keep(guid, basename(fileName)));
        }
    });
    // Named by ID, a file cannot replace an earlier one that had the same name.
    await view.cdp("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: directory, eventsEnabled: true });

    return {
        get pending() {
            return begun.size > 0;
        },
        take: () => finished.splice(0),
        clear() {
            begun.clear();
            finished = [];
        },
        close: () => rmSync(directory, { recursive: true, force: true })
    };

    /** A page that is given the file again should see its real name. */
    function keep(guid: string, name: string): Download {
        let path = join(directory, guid + "-kept", name);
        mkdirSync(join(directory, guid + "-kept"));
        renameSync(join(directory, guid), path);
        return { name, path };
    }
}
