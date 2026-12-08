const segmenter = new Intl.Segmenter();

export function characters(text: string) {
    return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

export function replaceCharacters(
    marks: readonly { source: readonly string[] }[],
    output: string,
    keepRemainder: boolean,
) {
    const generated = characters(output);
    let lastContent = marks.length - 1;
    while (lastContent > 0 && marks[lastContent].source.length === 0) lastContent--;

    let start = 0;
    return marks.map(({ source }, index) => {
        const end = start + source.length;
        const replacement = generated.slice(start, index === lastContent ? undefined : end);
        start = end;
        const remainder = keepRemainder ? source.slice(replacement.length).join("") : "";
        return {
            text: replacement.join("") + remainder,
            hasOutput: replacement.length > 0,
        };
    });
}
