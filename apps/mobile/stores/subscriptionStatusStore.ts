import { create } from "zustand";

import type { SubscriptionStatus } from "@/constants/subscription";
import {
    clearConfirmedSubscriptionSnapshot,
    loadConfirmedSubscriptionSnapshot,
    persistConfirmedSubscriptionSnapshot,
    type ConfirmedSubscriptionSnapshot,
} from "@/lib/confirmed-subscription-cache";

type ConvexSubscriptionStatus = Exclude<SubscriptionStatus, "checking">;

type SubscriptionStatusStoreState = {
    userId: string | null;
    status: SubscriptionStatus;
    // Activation retains the latest access value confirmed by Convex.
    hasActiveSubscription: boolean | null;
    accessExpiresAtMs: number | null;

    setCurrentUser: (userId: string | null) => void;
    hydrateForUser: (userId: string) => Promise<void>;
    applyConvexStatus: (
        userId: string,
        subscription: {
            status: ConvexSubscriptionStatus;
            accessExpiresAtMs: number | null;
        },
    ) => boolean;
    expireForUser: (userId: string) => void;
    clearPersistedStatus: () => void;
};

function getHasActiveSubscription(
    status: ConvexSubscriptionStatus,
    confirmedStatus: boolean | null,
) {
    if (status === "activating") {
        return confirmedStatus;
    }

    return status === "active";
}

const useSubscriptionStatusStore = create<SubscriptionStatusStoreState>((set) => ({
    userId: null,
    status: "inactive",
    hasActiveSubscription: false,
    accessExpiresAtMs: null,
    setCurrentUser: (userId) => {
        set((state) => {
            if (state.userId === userId) {
                return state;
            }

            return {
                userId,
                status: userId ? "checking" : "inactive",
                hasActiveSubscription: userId ? null : false,
                accessExpiresAtMs: null,
            };
        });
    },
    hydrateForUser: async (userId) => {
        const snapshot = await loadConfirmedSubscriptionSnapshot(userId);

        if (!snapshot) {
            return;
        }

        set((state) => {
            const canHydrate =
                state.userId === userId &&
                (state.status === "checking" ||
                    (state.status === "activating" && state.hasActiveSubscription === null));

            if (!canHydrate) {
                return state;
            }

            return {
                status: state.status === "activating" ? "activating" : snapshot.status,
                hasActiveSubscription: snapshot.status === "active",
                accessExpiresAtMs: snapshot.accessExpiresAtMs,
            };
        });
    },
    applyConvexStatus: (userId, subscription) => {
        let didSet = false;
        let confirmedSnapshot: ConfirmedSubscriptionSnapshot | null = null;

        set((state) => {
            if (state.userId !== userId) {
                return state;
            }

            didSet = true;
            const nowMs = Date.now();
            const expired =
                subscription.accessExpiresAtMs === null || subscription.accessExpiresAtMs <= nowMs;
            const status =
                subscription.status === "active" && expired ? "inactive" : subscription.status;
            const hasActiveSubscription = getHasActiveSubscription(
                status,
                state.hasActiveSubscription,
            );
            const accessExpiresAtMs =
                status === "active"
                    ? subscription.accessExpiresAtMs
                    : status === "activating"
                      ? state.accessExpiresAtMs
                      : null;

            if (status !== "activating") {
                confirmedSnapshot = {
                    userId,
                    status,
                    accessExpiresAtMs,
                    confirmedAtMs: nowMs,
                };
            }

            return {
                status,
                hasActiveSubscription,
                accessExpiresAtMs,
            };
        });

        if (confirmedSnapshot) {
            void persistConfirmedSubscriptionSnapshot(confirmedSnapshot);
        }

        return didSet;
    },
    expireForUser: (userId) => {
        let didExpire = false;

        set((state) => {
            if (state.userId !== userId || state.hasActiveSubscription !== true) {
                return state;
            }

            didExpire = true;
            return {
                status: state.status === "activating" ? "activating" : "inactive",
                hasActiveSubscription: false,
                accessExpiresAtMs: null,
            };
        });

        if (didExpire) {
            void clearConfirmedSubscriptionSnapshot();
        }
    },
    clearPersistedStatus: () => {
        void clearConfirmedSubscriptionSnapshot();
    },
}));

export default useSubscriptionStatusStore;
