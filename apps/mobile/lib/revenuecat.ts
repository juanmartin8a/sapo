import { Linking, Platform } from "react-native";
import Purchases, {
    type CustomerInfo,
    type PurchasesEntitlementInfo,
    type PurchasesError,
    type PurchasesPackage,
    type PurchasesStoreProduct,
    type PurchasesSubscriptionInfo,
} from "react-native-purchases";

const iosRevenueCatApiKey = process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE_API_KEY ?? "";
const androidRevenueCatApiKey = process.env.EXPO_PUBLIC_REVENUE_CAT_GOOGLE_API_KEY ?? "";
const iosSubscriptionProductId = process.env.EXPO_PUBLIC_IOS_SUBSCRIPTION_PRODUCT_ID ?? "";
const androidSubscriptionProductId = process.env.EXPO_PUBLIC_ANDR_SUBSCRIPTION_PRODUCT_ID ?? "";
const revenueCatEntitlementId = process.env.EXPO_PUBLIC_REVENUE_CAT_ENTITLEMENT_ID ?? "";

function getPlatformValue(iosValue: string, androidValue: string) {
    if (Platform.OS === "ios") {
        return iosValue;
    }

    if (Platform.OS === "android") {
        return androidValue;
    }

    return "";
}

function getRevenueCatApiKey() {
    return getPlatformValue(iosRevenueCatApiKey, androidRevenueCatApiKey);
}

function getRevenueCatSubscriptionProductId() {
    return getPlatformValue(iosSubscriptionProductId, androidSubscriptionProductId);
}

export const isRevenueCatSupportedPlatform = Platform.OS === "ios" || Platform.OS === "android";

export function hasRevenueCatConfig() {
    return isRevenueCatSupportedPlatform && getRevenueCatApiKey().length > 0;
}

export function hasCurrentRevenueCatEntitlementAccess(
    entitlement: PurchasesEntitlementInfo | undefined,
    nowMs = Date.now(),
) {
    return (
        entitlement?.isActive === true &&
        (entitlement.expirationDateMillis === null || entitlement.expirationDateMillis > nowMs)
    );
}

function getProductAccessExpirationAtMs(
    subscription: PurchasesSubscriptionInfo | undefined,
): number | null {
    if (subscription?.isActive !== true) {
        return null;
    }

    let latestExpirationAtMs: number | null = null;
    for (const dateValue of [subscription.expiresDate, subscription.gracePeriodExpiresDate]) {
        if (typeof dateValue !== "string") {
            continue;
        }
        const parsed = Date.parse(dateValue);
        if (
            Number.isFinite(parsed) &&
            (latestExpirationAtMs === null || parsed > latestExpirationAtMs)
        ) {
            latestExpirationAtMs = parsed;
        }
    }

    return latestExpirationAtMs;
}

export function hasCurrentRevenueCatProductAccess(
    subscription: PurchasesSubscriptionInfo | undefined,
    nowMs = Date.now(),
) {
    const expirationAtMs = getProductAccessExpirationAtMs(subscription);
    return expirationAtMs !== null && nowMs < expirationAtMs;
}

type RevenueCatSubscriptionState = {
    isActive: boolean;
    expirationAtMs: number | null;
    fingerprint: string;
};

export function getRevenueCatSubscriptionState(
    customerInfo: CustomerInfo,
    nowMs = Date.now(),
): RevenueCatSubscriptionState {
    if (revenueCatEntitlementId.length > 0) {
        const entitlement = customerInfo.entitlements.active[revenueCatEntitlementId];
        const isActive = hasCurrentRevenueCatEntitlementAccess(entitlement, nowMs);
        const expirationAtMs = isActive ? entitlement.expirationDateMillis : null;
        return {
            isActive,
            expirationAtMs,
            fingerprint: `${isActive ? "active" : "inactive"}:${expirationAtMs ?? "none"}`,
        };
    }

    const configuredProductId = getRevenueCatSubscriptionProductId();
    const subscription =
        configuredProductId.length > 0
            ? customerInfo.subscriptionsByProductIdentifier[configuredProductId]
            : undefined;
    const latestExpirationAtMs = getProductAccessExpirationAtMs(subscription);
    const isActive = latestExpirationAtMs !== null && nowMs < latestExpirationAtMs;
    const expirationAtMs = isActive ? latestExpirationAtMs : null;

    return {
        isActive,
        expirationAtMs,
        fingerprint: `${isActive ? "active" : "inactive"}:${expirationAtMs ?? "none"}`,
    };
}

export function hasActiveRevenueCatSubscription(customerInfo: CustomerInfo) {
    return getRevenueCatSubscriptionState(customerInfo).isActive;
}

export function getRevenueCatErrorCode(error: unknown): unknown {
    if (!error || typeof error !== "object" || !("code" in error)) {
        return undefined;
    }

    return (error as PurchasesError).code;
}

export function isReceiptAlreadyInUseRevenueCatError(error: unknown) {
    return (
        getRevenueCatErrorCode(error) ===
        Purchases.PURCHASES_ERROR_CODE.RECEIPT_ALREADY_IN_USE_ERROR
    );
}

let configurePromise: Promise<boolean> | null = null;
let desiredRevenueCatAppUserId: string | null = null;
let revenueCatIdentityQueue: Promise<void> = Promise.resolve();

export function setDesiredRevenueCatAppUserId(appUserId: string | null) {
    desiredRevenueCatAppUserId = appUserId;
}

export function getDesiredRevenueCatAppUserId() {
    return desiredRevenueCatAppUserId;
}

function serializeRevenueCatIdentityOperation<Result>(operation: () => Promise<Result>) {
    const result = revenueCatIdentityQueue.then(operation, operation);
    revenueCatIdentityQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

async function configureRevenueCat(appUserId: string | null): Promise<boolean> {
    if (!hasRevenueCatConfig()) {
        return false;
    }

    const normalizedAppUserId = appUserId === null ? null : appUserId.trim();

    if (normalizedAppUserId === "") {
        return false;
    }

    if (configurePromise) {
        return configurePromise;
    }

    configurePromise = (async () => {
        const debugLogging = __DEV__ && process.env.EXPO_PUBLIC_REVENUE_CAT_DEBUG === "true";
        await Purchases.setLogLevel(
            debugLogging ? Purchases.LOG_LEVEL.DEBUG : Purchases.LOG_LEVEL.WARN,
        );

        const isConfigured = await Purchases.isConfigured();

        if (!isConfigured) {
            Purchases.configure({
                apiKey: getRevenueCatApiKey(),
                ...(normalizedAppUserId ? { appUserID: normalizedAppUserId } : {}),
            });
        }

        return true;
    })().catch((error) => {
        configurePromise = null;
        throw error;
    });

    return configurePromise;
}

async function ensureRevenueCatUserIdentity(
    appUserId: string,
    shouldContinue: () => boolean,
    fetchCustomerInfo: boolean,
): Promise<{ ready: true; customerInfo: CustomerInfo | null } | { ready: false }> {
    const isStillValid = () => desiredRevenueCatAppUserId === appUserId && shouldContinue();

    if (!isStillValid()) {
        return { ready: false };
    }

    const isConfigured = await configureRevenueCat(appUserId);
    if (!isConfigured || !isStillValid()) {
        return { ready: false };
    }

    const currentAppUserId = await Purchases.getAppUserID();
    if (!isStillValid()) {
        return { ready: false };
    }

    let customerInfo: CustomerInfo | null = null;
    if (currentAppUserId !== appUserId) {
        customerInfo = (await Purchases.logIn(appUserId)).customerInfo;
        const confirmedAppUserId = await Purchases.getAppUserID();
        if (!isStillValid() || confirmedAppUserId !== appUserId) {
            return { ready: false };
        }
    } else if (fetchCustomerInfo) {
        customerInfo = await Purchases.getCustomerInfo();
        const confirmedAppUserId = await Purchases.getAppUserID();
        if (!isStillValid() || confirmedAppUserId !== appUserId) {
            return { ready: false };
        }
    }

    return { ready: true, customerInfo };
}

export function runRevenueCatActionForUser<Result>(
    appUserId: string,
    action: () => Promise<Result> | Result,
    shouldContinue: () => boolean = () => true,
): Promise<Result | null> {
    return serializeRevenueCatIdentityOperation(async () => {
        const identity = await ensureRevenueCatUserIdentity(appUserId, shouldContinue, false);
        if (!identity.ready) {
            return null;
        }

        const result = await action();
        const finalAppUserId = await Purchases.getAppUserID();

        if (
            desiredRevenueCatAppUserId !== appUserId ||
            finalAppUserId !== appUserId ||
            !shouldContinue()
        ) {
            return null;
        }

        return result;
    });
}

export function getRevenueCatCustomerInfo(
    appUserId: string,
    shouldContinue: () => boolean = () => true,
): Promise<CustomerInfo | null> {
    return serializeRevenueCatIdentityOperation(async () => {
        const identity = await ensureRevenueCatUserIdentity(appUserId, shouldContinue, true);
        return identity.ready ? identity.customerInfo : null;
    });
}

type RevenueCatSubscriptionOffering = {
    subscriptionPackage: PurchasesPackage | null;
    subscriptionProduct: PurchasesStoreProduct | null;
};

export async function getRevenueCatSubscriptionOffering(): Promise<RevenueCatSubscriptionOffering> {
    const offerings = await Purchases.getOfferings();
    const currentPackages = offerings.current?.availablePackages ?? [];
    const configuredProductId = getRevenueCatSubscriptionProductId();
    const configuredPackage =
        configuredProductId.length > 0
            ? currentPackages.find((item) => item.product.identifier === configuredProductId)
            : undefined;
    const monthlyPackage = currentPackages.find(
        (item) => item.packageType === Purchases.PACKAGE_TYPE.MONTHLY,
    );
    const subscriptionPackage = configuredPackage ?? monthlyPackage ?? currentPackages[0] ?? null;

    let subscriptionProduct: PurchasesStoreProduct | null = null;
    if (!subscriptionPackage && configuredProductId.length > 0) {
        const products = await Purchases.getProducts(
            [configuredProductId],
            Purchases.PRODUCT_CATEGORY.SUBSCRIPTION,
        );
        subscriptionProduct = products[0] ?? null;
    }

    if (__DEV__) {
        console.log("RevenueCat offerings loaded", {
            hasCurrentOffering: offerings.current !== null,
            currentPackagesCount: currentPackages.length,
            selectedProductId:
                subscriptionPackage?.product.identifier ?? subscriptionProduct?.identifier ?? null,
        });
    }

    return { subscriptionPackage, subscriptionProduct };
}

export function logOutRevenueCatIdentity(expectedAppUserId?: string | null): Promise<boolean> {
    return serializeRevenueCatIdentityOperation(async () => {
        if (!hasRevenueCatConfig()) {
            return false;
        }

        const configured = await configureRevenueCat(null);
        if (!configured || !(await Purchases.isConfigured())) {
            return false;
        }

        const currentAppUserId = await Purchases.getAppUserID();

        if (expectedAppUserId && currentAppUserId !== expectedAppUserId) {
            return false;
        }

        if (!expectedAppUserId && (await Purchases.isAnonymous())) {
            return true;
        }

        await Purchases.logOut();
        return true;
    });
}

export async function openRevenueCatManagementUrl(
    appUserId: string,
    shouldOpen: () => boolean = () => true,
) {
    const customerInfo = await getRevenueCatCustomerInfo(appUserId, shouldOpen);
    const managementUrl = customerInfo?.managementURL ?? null;

    if (!managementUrl || !shouldOpen()) {
        return false;
    }

    await Linking.openURL(managementUrl);
    return true;
}
