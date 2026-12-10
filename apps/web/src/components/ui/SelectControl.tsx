import type { JSX } from "@solidjs/web";

export default function SelectControl(props: JSX.IntrinsicElements["select"]) {
    return (
        <span class="select-control">
            <select {...props} />
        </span>
    );
}
