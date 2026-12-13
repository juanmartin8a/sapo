import type { FrogAnimation } from "@/lib/createFrogAnimation";
import FrogImage from "@/components/ui/FrogImage";

export default function Frog(props: { animation: FrogAnimation }) {
    return (
        <button
            type="button"
            class={["sapo-frog-transition", "frog", { speaking: props.animation.speaking() }]}
            disabled={props.animation.disabled()}
            onClick={props.animation.openMouth}
            aria-label="Make the SAPO frog open its mouth"
        >
            <span class="frog-art">
                <FrogImage class="closed" pose="closed" />
                <FrogImage class="open" pose="open" />
            </span>
        </button>
    );
}
