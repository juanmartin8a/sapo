const segmenter = new Intl.Segmenter();

export function characters(text: string): string[] {
    return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

export function splitPieceWhitespace(pieces: readonly string[]) {
    const combined = pieces.join("");
    const firstContent = combined.length - combined.trimStart().length;
    const endOfContent = combined.trimEnd().length;
    let pieceOffset = 0;

    return pieces.map((original) => {
        const leading = original.slice(0, Math.max(0, firstContent - pieceOffset));
        const trailing = original.slice(Math.max(leading.length, endOfContent - pieceOffset));
        pieceOffset += original.length;
        const source = characters(
            original.slice(leading.length, original.length - trailing.length),
        );
        return { original, leading, trailing, source };
    });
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
