import { Failure } from "bushwhack";

export async function capture(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (error) {
        if (error instanceof Failure)
            return error;
        throw error;
    }
    throw new Error("Expected a failing test");
}
