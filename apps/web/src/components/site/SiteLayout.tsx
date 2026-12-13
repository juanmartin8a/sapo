import { Outlet, useLocation } from "@tanstack/solid-router";
import { normalizePath } from "@/lib/translator-paths";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";

export default function SiteLayout() {
    const location = useLocation();
    return (
        <div class="marketing-site site-themed">
            <div class="site-shell">
                <a class="skip-link" href="#main-content">
                    Skip to content
                </a>
                <SiteHeader />
                <main
                    id="main-content"
                    class={["site-main", { home: normalizePath(location().pathname) === "/about" }]}
                >
                    <Outlet />
                </main>
                <SiteFooter />
            </div>
        </div>
    );
}
