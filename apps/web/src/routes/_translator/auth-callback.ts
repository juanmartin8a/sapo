import { createFileRoute } from "@tanstack/solid-router";
import { handleAuthCallback } from "@/lib/server/auth";

export const Route = createFileRoute("/_translator/auth-callback")({
    server: {
        handlers: {
            GET: ({ request }) => handleAuthCallback(request),
        },
    },
});
