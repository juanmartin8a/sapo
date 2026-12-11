import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "expo-router";

import { APP_ROUTES } from "@/constants/routes";
import { signOutCurrentSession } from "@/lib/auth-client";
import { useAuthState } from "@/providers/AuthStateProvider";
import useSignInStore from "@/stores/signInStore";
import { resetSessionTranslationState } from "@/stores/translationStore";

export default function AuthGate() {
    const pathname = usePathname();
    const router = useRouter();
    const { status, hasUnsupportedSession, sessionId } = useAuthState();
    const signedOutSessionIdRef = useRef<string | null>(null);
    const hadAuthenticatedSessionRef = useRef(false);

    useEffect(() => {
        if (status === "checking") {
            return;
        }

        if (status === "signed_out" && hadAuthenticatedSessionRef.current) {
            hadAuthenticatedSessionRef.current = false;
            resetSessionTranslationState();
        }

        if (hasUnsupportedSession) {
            const sessionKey = sessionId ?? "unknown";

            if (useSignInStore.getState().pendingProvider !== null) {
                useSignInStore.getState().reset();
            }

            if (signedOutSessionIdRef.current !== sessionKey) {
                signedOutSessionIdRef.current = sessionKey;
                void signOutCurrentSession().catch((error) => {
                    if (signedOutSessionIdRef.current === sessionKey) {
                        signedOutSessionIdRef.current = null;
                    }

                    if (__DEV__) {
                        console.warn("Unsupported session sign-out failed", error);
                    }
                });
            }

            return;
        }

        signedOutSessionIdRef.current = null;

        if (status === "signed_out") {
            return;
        }

        hadAuthenticatedSessionRef.current = true;

        if (useSignInStore.getState().pendingProvider !== null) {
            useSignInStore.getState().reset();
        }

        if (pathname === APP_ROUTES.AUTH || pathname === APP_ROUTES.DEMO_ACCESS) {
            router.dismissTo(APP_ROUTES.HOME);
        }
    }, [hasUnsupportedSession, pathname, router, sessionId, status]);

    return null;
}
