import { APP_ROUTES, APP_SCHEME } from "@/constants/routes";

export function redirectSystemPath({ path }: { path: string }) {
    try {
        const url = new URL(path, `${APP_SCHEME}://`);
        const authSegment = APP_ROUTES.AUTH.replace(/^\/+/, "");
        const normalizedPathname = url.pathname.replace(/\/+$/, "") || "/";

        if (url.hostname === authSegment || normalizedPathname === APP_ROUTES.AUTH) {
            return APP_ROUTES.HOME;
        }

        return path;
    } catch {
        return path;
    }
}
