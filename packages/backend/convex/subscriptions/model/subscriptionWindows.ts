export type SubscriptionWindow = {
    window_type: "anchored_monthly" | "billing_cycle";
    window_key: string;
    window_start_at_ms: number;
    window_end_at_ms: number;
};

export function getBillingCycleWindow(
    startMs: number | undefined,
    endMs: number | undefined
): SubscriptionWindow | null {
    if (
        typeof startMs !== "number" ||
        typeof endMs !== "number" ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs
    ) {
        return null;
    }

    return {
        window_type: "billing_cycle",
        window_key: `billing_cycle:${startMs}:${endMs}`,
        window_start_at_ms: startMs,
        window_end_at_ms: endMs,
    };
}

export function getRequiredBillingCycleWindow(startMs: number | undefined, endMs: number | undefined) {
    const billingCycleWindow = getBillingCycleWindow(startMs, endMs);

    if (!billingCycleWindow) {
        throw new Error("Active subscription is missing valid billing cycle bounds");
    }

    return billingCycleWindow;
}

export function isSameLogicalQuotaPeriodWindow(
    quotaPeriod: Pick<
        {
            window_key: string;
            window_type: SubscriptionWindow["window_type"];
            period_start_at_ms: number;
            store_subscription_period_id?: string;
        },
        "window_key" | "window_type" | "period_start_at_ms" | "store_subscription_period_id"
    >,
    window: Pick<SubscriptionWindow, "window_key" | "window_type" | "window_start_at_ms"> & {
        store_subscription_period_id?: string;
    }
) {
    if (quotaPeriod.store_subscription_period_id && window.store_subscription_period_id) {
        return quotaPeriod.store_subscription_period_id === window.store_subscription_period_id;
    }

    if (quotaPeriod.window_type !== window.window_type) {
        return false;
    }

    if (quotaPeriod.window_key === window.window_key) {
        return true;
    }

    return (
        window.window_type === "billing_cycle" &&
        quotaPeriod.period_start_at_ms === window.window_start_at_ms
    );
}
