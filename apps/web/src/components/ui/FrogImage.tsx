export default function FrogImage(props: { class: string; pose: "closed" | "open" }) {
    const open = () => props.pose === "open";
    const height = () => (open() ? 914 : 800);
    return (
        <>
            <img
                class={[props.class, "frog-light"]}
                src={`/app/images/${open() ? "sapo-frog-open.svg" : "sapo-frog.svg"}`}
                alt=""
                loading="lazy"
                width={929}
                height={height()}
            />
            <img
                class={[props.class, "frog-dark"]}
                src={`/app/images/${open() ? "sapo-mouth-open-dark.png" : "sapo-dark.png"}`}
                alt=""
                loading="lazy"
                width={929}
                height={height()}
            />
        </>
    );
}
