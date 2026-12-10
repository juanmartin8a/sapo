import { httpAction, type ActionCtx } from "../_generated/server";
import { resolveCurrentUser, type AuthenticatedUser } from "../model/auth/auth";
import { isAllowedCorsRequest } from "../model/http/cors";

export type AuthenticatedHttpContext = {
    user: AuthenticatedUser;
    userId: string;
};

type AuthenticatedHttpHandler = (
    ctx: ActionCtx,
    request: Request,
    auth: AuthenticatedHttpContext
) => Promise<Response>;

function plainTextErrorResponse(
    request: Request,
    status: 401 | 403,
    body: string,
    getResponseHeaders: (request: Request) => Headers
) {
    const headers = getResponseHeaders(request);
    headers.set("Content-Type", "text/plain; charset=utf-8");
    return new Response(body, { status, headers });
}

export const authenticatedHttpAction = (
    handler: AuthenticatedHttpHandler,
    getResponseHeaders: (request: Request) => Headers
) => {
    return httpAction(async (ctx, request) => {
        if (!isAllowedCorsRequest(request)) {
            return plainTextErrorResponse(request, 403, "Forbidden", getResponseHeaders);
        }

        const auth = await resolveCurrentUser(ctx);
        if (!auth) {
            return plainTextErrorResponse(request, 401, "Unauthorized", getResponseHeaders);
        }

        return handler(ctx, request, auth);
    });
};
