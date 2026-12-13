import { Link, useLocation } from "@tanstack/solid-router";
import { normalizePath } from "@/lib/translator-paths";

export default function SiteFooter() {
    const location = useLocation();
    const pathname = () => normalizePath(location().pathname);
    return (
        <footer class="site-footer">
            <span>© 2026 Happ Technologies Inc.</span>
            <nav aria-label="Footer navigation">
                <Link
                    to="/terms-of-use/"
                    aria-current={pathname() === "/terms-of-use" ? "page" : undefined}
                >
                    Terms
                </Link>
                <Link
                    to="/privacy-policy/"
                    aria-current={pathname() === "/privacy-policy" ? "page" : undefined}
                >
                    Privacy
                </Link>
            </nav>
        </footer>
    );
}
