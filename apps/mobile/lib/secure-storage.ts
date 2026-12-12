import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

let storageQueue: Promise<void> = Promise.resolve();
let secureStoreAvailabilityPromise: Promise<boolean> | null = null;

function canUseSecureStore(): Promise<boolean> {
    if (Platform.OS === "web") {
        return Promise.resolve(false);
    }

    if (!secureStoreAvailabilityPromise) {
        secureStoreAvailabilityPromise = SecureStore.isAvailableAsync()
            .then((available) => {
                if (!available) {
                    secureStoreAvailabilityPromise = null;
                }
                return available;
            })
            .catch((error) => {
                secureStoreAvailabilityPromise = null;
                if (__DEV__) {
                    console.warn("Failed to check SecureStore availability", error);
                }
                return false;
            });
    }

    return secureStoreAvailabilityPromise;
}

function serializeStorageOperation<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = storageQueue.then(operation, operation);
    storageQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

function getSecureStorageItem(key: string): Promise<string | null> {
    return serializeStorageOperation(async () =>
        (await canUseSecureStore()) ? SecureStore.getItemAsync(key) : null,
    );
}

function setSecureStorageItem(key: string, value: string): Promise<void> {
    return serializeStorageOperation(async () => {
        if (await canUseSecureStore()) {
            await SecureStore.setItemAsync(key, value);
        }
    });
}

function deleteSecureStorageItem(key: string): Promise<void> {
    return serializeStorageOperation(async () => {
        if (await canUseSecureStore()) {
            await SecureStore.deleteItemAsync(key);
        }
    });
}

export function createSecureJsonCache<TStored, TSnapshot>(options: {
    key: string;
    label: string;
    parse: (value: unknown) => TStored | null;
    serialize: (snapshot: TSnapshot) => TStored;
}) {
    async function load(): Promise<TStored | null> {
        try {
            const storedValue = await getSecureStorageItem(options.key);
            if (!storedValue) {
                return null;
            }

            return options.parse(JSON.parse(storedValue));
        } catch (error) {
            if (__DEV__) {
                console.warn(`Failed to load ${options.label}`, error);
            }
            return null;
        }
    }

    async function persist(snapshot: TSnapshot): Promise<void> {
        try {
            await setSecureStorageItem(options.key, JSON.stringify(options.serialize(snapshot)));
        } catch (error) {
            if (__DEV__) {
                console.warn(`Failed to persist ${options.label}`, error);
            }
        }
    }

    async function clear(): Promise<void> {
        try {
            await deleteSecureStorageItem(options.key);
        } catch (error) {
            if (__DEV__) {
                console.warn(`Failed to clear ${options.label}`, error);
            }
        }
    }

    return { load, persist, clear };
}
