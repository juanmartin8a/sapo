import { createStore } from "solid-js";

interface InstallPrompt extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function createPwaStore(enabled: boolean) {
    const [state, setState] = createStore({
        online: true,
        installable: false,
        installed: false,
        updateAvailable: false,
    });
    let prompt: InstallPrompt | null = null;
    let registration: ServiceWorkerRegistration | undefined;
    let installingWorker: ServiceWorker | null = null;
    let onControllerChange: (() => void) | null = null;

    return {
        state,
        initialize: () => {
            let disposed = false;
            const network = () =>
                setState((draft) => {
                    draft.online = navigator.onLine;
                });
            const install = (event: Event) => {
                event.preventDefault();
                prompt = event as InstallPrompt;
                setState((draft) => {
                    draft.installable = true;
                });
            };
            const installed = () => {
                prompt = null;
                setState((draft) => {
                    draft.installed = true;
                    draft.installable = false;
                });
            };
            const checkWaiting = () => {
                if (disposed) return;
                if (registration?.waiting && navigator.serviceWorker.controller)
                    setState((draft) => {
                        draft.updateAvailable = true;
                    });
            };
            network();
            if (enabled) {
                const standalone = window.matchMedia("(display-mode: standalone)");
                setState((draft) => {
                    draft.installed = standalone.matches;
                });
                window.addEventListener("beforeinstallprompt", install);
                window.addEventListener("appinstalled", installed);
            } else {
                setState((draft) => {
                    draft.installed = false;
                });
            }
            window.addEventListener("online", network);
            window.addEventListener("offline", network);
            // Retire the previous /app worker without touching other registrations.
            if ("serviceWorker" in navigator) {
                void navigator.serviceWorker
                    .getRegistration("/app/")
                    .then((legacy) => {
                        if (legacy?.scope === `${window.location.origin}/app/`)
                            return legacy.unregister();
                    })
                    .catch(() => {});
            }
            if (enabled && import.meta.env.PROD && "serviceWorker" in navigator) {
                void navigator.serviceWorker
                    .register("/pwa/sw.js", { scope: "/pwa/" })
                    .then((result) => {
                        if (disposed) return;
                        registration = result;
                        checkWaiting();
                        result.onupdatefound = () => {
                            if (installingWorker) installingWorker.onstatechange = null;
                            installingWorker = result.installing;
                            if (installingWorker) installingWorker.onstatechange = checkWaiting;
                        };
                    })
                    .catch(() => {
                        /* The app remains usable without installation. */
                    });
            }
            return () => {
                disposed = true;
                window.removeEventListener("online", network);
                window.removeEventListener("offline", network);
                if (enabled) {
                    window.removeEventListener("beforeinstallprompt", install);
                    window.removeEventListener("appinstalled", installed);
                }
                if (installingWorker) {
                    installingWorker.onstatechange = null;
                    installingWorker = null;
                }
                if (registration) registration.onupdatefound = null;
                if (onControllerChange && "serviceWorker" in navigator) {
                    navigator.serviceWorker.removeEventListener(
                        "controllerchange",
                        onControllerChange,
                    );
                    onControllerChange = null;
                }
            };
        },
        install: async () => {
            if (!prompt) return;
            const current = prompt;
            prompt = null;
            setState((draft) => {
                draft.installable = false;
            });
            try {
                await current.prompt();
                await current.userChoice;
            } catch {
                /* Installation remains optional if the browser dismisses or invalidates the prompt. */
            }
        },
        update: () => {
            if (!registration?.waiting) return;
            if (!onControllerChange) {
                onControllerChange = () => {
                    onControllerChange = null;
                    window.location.reload();
                };
                navigator.serviceWorker.addEventListener("controllerchange", onControllerChange, {
                    once: true,
                });
            }
            registration.waiting.postMessage("SKIP_WAITING");
        },
    };
}
