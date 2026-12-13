import { Link, useLocation } from "@tanstack/solid-router";
import { createEffect, createSignal, createUniqueId, onSettled } from "solid-js";
import AccountControl from "@/components/auth/AccountControl";
import { positionAnchoredPopover } from "@/lib/popover";
import { normalizePath } from "@/lib/translator-paths";

export default function SiteHeader() {
    const location = useLocation();
    const pathname = () => normalizePath(location().pathname);
    const inTranslator = () => pathname() === "/";
    const menuId = createUniqueId();
    const [menuOpen, setMenuOpen] = createSignal(false);
    let menu: HTMLDivElement | undefined;
    let trigger: HTMLButtonElement | undefined;
    const closeMenu = () => menu?.hidePopover();

    createEffect(() => location().pathname, closeMenu);
    onSettled(() => {
        const popup = menu!;
        const button = trigger!;
        let listening = false;
        const position = () => {
            if (window.getComputedStyle(button).display === "none") {
                closeMenu();
                return;
            }
            positionAnchoredPopover(popup, button, { maxWidth: 240, setWidth: false });
        };
        const reposition = () => {
            if (popup.matches(":popover-open")) position();
        };
        const startTracking = () => {
            if (listening) return;
            listening = true;
            window.addEventListener("resize", reposition);
            window.addEventListener("scroll", reposition, true);
        };
        const stopTracking = () => {
            if (!listening) return;
            listening = false;
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
        };
        const beforeToggle = (event: ToggleEvent) => {
            if (event.newState === "open") position();
        };
        const toggle = (event: ToggleEvent) => {
            const isOpen = event.newState === "open";
            setMenuOpen(isOpen);
            if (isOpen) startTracking();
            else stopTracking();
        };
        popup.addEventListener("beforetoggle", beforeToggle);
        popup.addEventListener("toggle", toggle);
        return () => {
            popup.removeEventListener("beforetoggle", beforeToggle);
            popup.removeEventListener("toggle", toggle);
            stopTracking();
        };
    });

    const NavigationLinks = () => (
        <>
            <Link to="/" aria-current={inTranslator() ? "page" : undefined} onClick={closeMenu}>
                Translator
            </Link>
            <Link
                to="/about/"
                aria-current={pathname() === "/about" ? "page" : undefined}
                onClick={closeMenu}
            >
                About
            </Link>
            <Link
                to="/multilingual-phonetic-representations/"
                aria-current={
                    pathname() === "/multilingual-phonetic-representations"
                        ? "page"
                        : pathname().startsWith("/multilingual-phonetic-representations/")
                          ? "location"
                          : undefined
                }
                onClick={closeMenu}
            >
                Database
            </Link>
            <Link
                to="/support/"
                aria-current={["/support", "/contact-us"].includes(pathname()) ? "page" : undefined}
                onClick={closeMenu}
            >
                Support
            </Link>
            <Link
                to="/settings/"
                aria-current={pathname() === "/settings" ? "page" : undefined}
                onClick={closeMenu}
            >
                Settings
            </Link>
        </>
    );

    return (
        <header class="site-header">
            <button
                ref={(element) => {
                    trigger = element;
                }}
                class="site-menu-toggle"
                type="button"
                popovertarget={menuId}
                aria-label="Navigation menu"
                aria-controls={menuId}
                aria-expanded={menuOpen() ? "true" : "false"}
            >
                <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                >
                    <path d="M4 5h16" />
                    <path d="M4 12h16" />
                    <path d="M4 19h16" />
                </svg>
            </button>
            <Link class="site-wordmark" to="/" aria-label="SAPO home" onClick={closeMenu}>
                S A P O
            </Link>
            <nav class="site-main-navigation" aria-label="Main navigation">
                <NavigationLinks />
            </nav>
            <AccountControl class="site-account" showSubscription={false} onNavigate={closeMenu} />
            <div
                ref={(element) => {
                    menu = element;
                }}
                id={menuId}
                class="site-menu-popover"
                popover="auto"
            >
                <nav class="site-menu-navigation" aria-label="Main navigation">
                    <NavigationLinks />
                </nav>
            </div>
        </header>
    );
}
