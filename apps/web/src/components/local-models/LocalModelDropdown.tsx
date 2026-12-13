import { createSignal, createUniqueId, onSettled, Show } from "solid-js";
import Icon from "@/components/ui/Icon";
import { positionAnchoredPopover } from "@/lib/popover";
import { useAppState } from "@/providers/AppProvider";
import LocalModelControls from "./LocalModelControls";

export default function LocalModelDropdown() {
    const { translation, pwa } = useAppState();
    const id = createUniqueId();
    const [open, setOpen] = createSignal(false);
    let trigger!: HTMLButtonElement;
    let panel!: HTMLDialogElement;

    onSettled(() => {
        const content = trigger.closest<HTMLElement>(".desktop-toolbar");
        let listening = false;
        let observer: ResizeObserver | undefined;
        const position = () => {
            positionAnchoredPopover(panel, trigger, {
                maxWidth: 320,
                rightBound: content?.getBoundingClientRect().right,
            });
        };
        const reposition = () => {
            if (panel.matches(":popover-open")) position();
        };
        const startTracking = () => {
            if (listening) return;
            listening = true;
            window.addEventListener("resize", reposition);
            window.addEventListener("scroll", reposition, true);
            observer = new ResizeObserver(reposition);
            observer.observe(trigger);
            if (content) observer.observe(content);
        };
        const stopTracking = () => {
            if (!listening) return;
            listening = false;
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
            observer?.disconnect();
            observer = undefined;
        };
        const beforeToggle = (event: ToggleEvent) => {
            if (event.newState === "open") position();
        };
        const toggle = (event: ToggleEvent) => {
            const isOpen = event.newState === "open";
            setOpen(isOpen);
            if (isOpen) startTracking();
            else stopTracking();
        };
        panel.addEventListener("beforetoggle", beforeToggle);
        panel.addEventListener("toggle", toggle);
        return () => {
            panel.removeEventListener("beforetoggle", beforeToggle);
            panel.removeEventListener("toggle", toggle);
            stopTracking();
        };
    });

    return (
        <div class="model-dropdown">
            <button
                ref={(element) => {
                    trigger = element;
                }}
                type="button"
                class="model-dropdown-trigger"
                popovertarget={id}
                aria-label="Models"
                aria-haspopup="dialog"
                aria-controls={id}
                aria-expanded={open() ? "true" : "false"}
            >
                <span>
                    {translation.usesLocalModel() ? "Local" : "Online"}
                    <Show when={!translation.usesLocalModel()}>
                        {" "}
                        <span
                            class={["connection-dot", { "is-online": pwa.state.online }]}
                            aria-hidden="true"
                        />
                        <span class="sr-only">{pwa.state.online ? "Connected" : "Offline"}</span>
                    </Show>
                </span>
                <Icon name="chevron-down" size={16} />
            </button>
            <dialog
                ref={(element) => {
                    panel = element;
                }}
                id={id}
                class="model-dropdown-panel"
                popover="auto"
                autofocus
                aria-label="Models"
                aria-modal="false"
            >
                <LocalModelControls
                    animateControls
                    managementLabel="Manage Local AI"
                    onNavigate={() => panel.hidePopover()}
                />
            </dialog>
        </div>
    );
}
