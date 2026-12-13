import { For } from "solid-js";
import { Link } from "@tanstack/solid-router";

interface ResourceLink {
    to: string;
    label: string;
}

export default function DatabaseResourceLinks(props: {
    links: readonly ResourceLink[];
    class?: string;
}) {
    return (
        <nav class={["resource-section", props.class]} aria-label="Database resources">
            <For each={props.links}>
                {(link) => (
                    <Link
                        class="resource-link"
                        to={link.to}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <span class="link-label">{`${link.label} `}</span>
                        <span aria-hidden="true">{"→"}</span>
                    </Link>
                )}
            </For>
        </nav>
    );
}
