import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type PropsWithChildren,
} from "react";
import { useQuery } from "convex/react";
import { AppState } from "react-native";

import { api } from "@sapo/backend/api";
import { authClient } from "@/lib/auth-client";
import {
    clearConfirmedUserSnapshot,
    loadConfirmedUserSnapshot,
    persistConfirmedUserSnapshot,
    type ConfirmedUserSnapshot,
} from "@/lib/confirmed-user-cache";
import { getAuthoritativeAuthStatus, getSessionUserAuthState, type AuthStatus } from "@/utils/auth";

type AuthStateContextValue = {
    status: AuthStatus;
    userId: string | null;
    sessionUserId: string | null;
    sessionId: string | null;
    email: string | null;
    hasUnsupportedSession: boolean;
};

const AuthStateContext = createContext<AuthStateContextValue | null>(null);

export default function AuthStateProvider({ children }: PropsWithChildren) {
    const [preserveSignedOutDuringRefresh, setPreserveSignedOutDuringRefresh] = useState(false);
    const [cachedUser, setCachedUser] = useState<ConfirmedUserSnapshot | null>(null);
    const refreshRunRef = useRef(0);
    const mountedRef = useRef(true);
    const {
        data: session,
        isPending: isSessionPending,
        isRefetching: isSessionRefetching,
        refetch,
    } = authClient.useSession();
    const sessionUserState = getSessionUserAuthState(session?.user);
    const shouldValidateCurrentUser = sessionUserState === "authenticated";
    const currentUser = useQuery(api.auth.getCurrentUser, shouldValidateCurrentUser ? {} : "skip");
    const sessionUserId = session?.user?.id ?? null;
    const sessionEmail = session?.user?.email ?? null;
    const sessionId = session?.session?.id ?? null;
    const currentUserState =
        !shouldValidateCurrentUser || currentUser === null
            ? ("missing" as const)
            : currentUser === undefined || String(currentUser._id) !== sessionUserId
              ? ("checking" as const)
              : ("authenticated" as const);
    const status = getAuthoritativeAuthStatus({
        sessionUserState,
        currentUserState,
        isSessionPending,
        isSessionRefetching,
        preserveSignedOutDuringRefresh,
    });
    const statusRef = useRef(status);

    useEffect(() => {
        statusRef.current = status;
    }, [status]);

    const hasUnsupportedSession = Boolean(
        session &&
        !isSessionPending &&
        (sessionUserState !== "authenticated" || currentUser === null),
    );
    const userId = status === "authenticated" ? sessionUserId : null;
    const confirmedEmail = status === "authenticated" ? (currentUser?.email ?? sessionEmail) : null;
    const email =
        confirmedEmail ??
        (status === "checking" && sessionUserId
            ? (sessionEmail ?? (cachedUser?.userId === sessionUserId ? cachedUser.email : null))
            : null);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        let isCancelled = false;

        if (status === "signed_out") {
            void clearConfirmedUserSnapshot().then(() => {
                if (!isCancelled) {
                    setCachedUser(null);
                }
            });
            return () => {
                isCancelled = true;
            };
        }

        if (status === "authenticated" && userId && confirmedEmail) {
            void persistConfirmedUserSnapshot({ userId, email: confirmedEmail });
            return;
        }

        if (status === "checking" && sessionUserId && !sessionEmail) {
            void loadConfirmedUserSnapshot(sessionUserId).then((confirmedUser) => {
                if (!isCancelled) {
                    setCachedUser(confirmedUser);
                }
            });
        }

        return () => {
            isCancelled = true;
        };
    }, [confirmedEmail, sessionEmail, sessionUserId, status, userId]);

    useEffect(() => {
        const appStateSubscription = AppState.addEventListener("change", (nextState) => {
            if (nextState !== "active") {
                return;
            }

            const refreshRun = refreshRunRef.current + 1;
            const shouldPreserveSignedOut = statusRef.current === "signed_out";
            refreshRunRef.current = refreshRun;

            if (shouldPreserveSignedOut) {
                setPreserveSignedOutDuringRefresh(true);
            }

            void refetch()
                .catch((error) => {
                    if (__DEV__) {
                        console.warn("Session refresh failed", error);
                    }
                })
                .finally(() => {
                    if (mountedRef.current && refreshRunRef.current === refreshRun) {
                        setPreserveSignedOutDuringRefresh(false);
                    }
                });
        });

        return () => {
            appStateSubscription.remove();
        };
    }, [refetch]);

    const value = useMemo<AuthStateContextValue>(
        () => ({
            status,
            userId,
            sessionUserId,
            sessionId,
            email,
            hasUnsupportedSession,
        }),
        [email, hasUnsupportedSession, sessionId, sessionUserId, status, userId],
    );

    return <AuthStateContext value={value}>{children}</AuthStateContext>;
}

export function useAuthState() {
    const authState = useContext(AuthStateContext);

    if (!authState) {
        throw new Error("useAuthState must be used within AuthStateProvider");
    }

    return authState;
}
