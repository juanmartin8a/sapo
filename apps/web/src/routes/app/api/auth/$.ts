import { createFileRoute } from "@tanstack/solid-router";
import { handleAuthProxy } from "@/lib/server/auth";

const handler = ({ request }: { request: Request }) => handleAuthProxy(request);

export const Route = createFileRoute("/app/api/auth/$")({
    server: { handlers: { GET: handler, POST: handler } },
});
