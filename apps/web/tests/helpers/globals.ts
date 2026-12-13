export function mockGlobals(registerCleanup: (fn: () => void) => void, environment: object) {
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(environment))) {
        const original = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
        registerCleanup(() => {
            if (original) Object.defineProperty(globalThis, key, original);
            else Reflect.deleteProperty(globalThis, key);
        });
    }
}
