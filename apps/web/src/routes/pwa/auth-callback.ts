import { createFileRoute } from "@tanstack/solid-router";
import { handleAuthCallback } from "@/lib/server/auth";

export const Route = createFileRoute("/pwa/auth-callback")({
    server: {
        handlers: {
            GET: ({ request }) => handleAuthCallback(request),
        },
    },
});
