import type { WebView } from "bun";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Download } from "./api.js";

export interface Downloads {
    readonly pending: boolean;
    /** Returns what has finished since the last call. */
    take(): Download[];
    /** Deletes everything so far, and forgets downloads that have not finished. */
    clear(): void;
}

/** Keeps the files that a tab downloads in a temporary directory. */
export async function collectDownloads(view: WebView): Promise<Downloads> {
    // Chrome creates this for the first download. Test runners can exit without warning, so nothing is left to delete later than the end of a run.
    let directory = join(tmpdir(), "bushwhack-" + randomUUID());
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
            // The system cleans up anything that is still open.
            try {
                rmSync(directory, { recursive: true, force: true });
            } catch {}
        }
    };

    /** A page that is given the file again should see its real name. */
    function keep(guid: string, name: string): Download {
        let path = join(directory, guid + "-kept", name);
        mkdirSync(join(directory, guid + "-kept"));
        renameSync(join(directory, guid), path);
        return { name, path };
    }
}
