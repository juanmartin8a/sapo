import { setImmediate } from "node:timers/promises";

export function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

export function nextTick() {
    return setImmediate();
}

export async function settle(flush: () => void) {
    flush();
    await nextTick();
    flush();
}
