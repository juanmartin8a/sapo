import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import AuthGate from "@/providers/AuthGate";
import usePagerStore from "@/stores/pagerStore";
import useSignInStore from "@/stores/signInStore";
import useTranslationInputStore from "@/stores/translationInputStore";
import useTranslationStore from "@/stores/translationStore";
import type { AuthStatus } from "@/utils/auth";

const mockDismissTo = jest.fn();
const mockSignOutCurrentSession = jest.fn<() => Promise<void>>();

let mockPathname = "/auth";
let mockAuthState: {
    status: AuthStatus;
    hasUnsupportedSession: boolean;
    sessionId: string | null;
} = {
    status: "signed_out",
    hasUnsupportedSession: false,
    sessionId: null,
};

jest.mock("expo-router", () => ({
    usePathname: () => mockPathname,
    useRouter: () => ({ dismissTo: mockDismissTo }),
}));
jest.mock("@/lib/auth-client", () => ({
    signOutCurrentSession: () => mockSignOutCurrentSession(),
}));
jest.mock("@/providers/AuthStateProvider", () => ({
    useAuthState: () => mockAuthState,
}));

let renderer: ReactTestRenderer | undefined;

function renderGate() {
    act(() => {
        if (renderer) {
            renderer.update(<AuthGate />);
        } else {
            renderer = create(<AuthGate />);
        }
    });
}

describe("AuthGate", () => {
    beforeEach(() => {
        mockPathname = "/auth";
        mockAuthState = { status: "signed_out", hasUnsupportedSession: false, sessionId: null };
        mockSignOutCurrentSession.mockResolvedValue(undefined);
        useSignInStore.getState().reset();
        useTranslationStore.getState().reset();
        useTranslationInputStore.getState().reset();
        usePagerStore.setState({ singleScreen: false, pos: 0, newPos: 0 });
        jest.clearAllMocks();
    });

    afterEach(() => {
        if (renderer) {
            const mounted = renderer;
            renderer = undefined;
            act(() => mounted.unmount());
        }
    });

    it("unlocks signInStore when signing out an unsupported session", () => {
        useSignInStore.getState().start("google");
        mockAuthState = { status: "signed_out", hasUnsupportedSession: true, sessionId: "sess_1" };

        renderGate();

        expect(useSignInStore.getState().pendingProvider).toBeNull();
        expect(mockSignOutCurrentSession).toHaveBeenCalledTimes(1);
    });

    it("preserves draft input on sign-in and clears session translation state on sign-out", () => {
        useTranslationInputStore.getState().setText("Draft text", 10);
        renderGate();

        // Transition signed_out -> authenticated preserves draft text.
        mockAuthState = { status: "authenticated", hasUnsupportedSession: false, sessionId: "s1" };
        renderGate();
        expect(useTranslationInputStore.getState().text).toBe("Draft text");
        expect(mockDismissTo).toHaveBeenCalledWith("/");

        // Simulate active translation state before signing out.
        useTranslationStore.setState({
            displayText: "Translated output",
            lastInput: "Draft text",
            streamError: { message: "Old error" },
        });
        usePagerStore.setState({ pos: 1, newPos: 1 });

        // Transition authenticated -> signed_out resets translation and input cleanly.
        mockPathname = "/";
        mockAuthState = { status: "signed_out", hasUnsupportedSession: false, sessionId: null };
        renderGate();

        expect(useTranslationInputStore.getState().text).toBe("");
        expect(useTranslationStore.getState()).toMatchObject({
            displayText: "",
            lastInput: null,
            streamError: null,
        });
        expect(usePagerStore.getState().pos).toBe(0);
    });

    it("clears session translation state when an authenticated session becomes unsupported or checks then signs out", () => {
        mockPathname = "/";
        mockAuthState = { status: "authenticated", hasUnsupportedSession: false, sessionId: "s1" };
        renderGate();

        useTranslationInputStore.getState().setText("Private text", 12);
        useTranslationStore.setState({ displayText: "Private output", lastInput: "Private text" });
        usePagerStore.setState({ pos: 0, newPos: 1 });

        // Transition authenticated -> checking -> signed_out with unsupported session.
        mockAuthState = { status: "checking", hasUnsupportedSession: false, sessionId: "s1" };
        renderGate();
        expect(useTranslationInputStore.getState().text).toBe("Private text");

        mockAuthState = { status: "signed_out", hasUnsupportedSession: true, sessionId: "s1" };
        renderGate();

        expect(useTranslationInputStore.getState().text).toBe("");
        expect(useTranslationStore.getState().displayText).toBe("");
        expect(usePagerStore.getState()).toMatchObject({ pos: 0, newPos: 0 });
        expect(mockSignOutCurrentSession).toHaveBeenCalledTimes(1);
    });
});
