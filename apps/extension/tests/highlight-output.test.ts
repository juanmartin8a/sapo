import { expect, test } from "bun:test";
import { characters, replaceCharacters } from "../src/highlight-output";

const marks = (...pieces: string[]) => pieces.map((piece) => ({ source: characters(piece) }));

test("keeps the source tail during streaming and removes it on completion", () => {
    const source = marks("Hello", " world");
    expect(replaceCharacters(source, "Hola", true)).toEqual([
        { text: "Holao", hasOutput: true },
        { text: " world", hasOutput: false },
    ]);
    expect(replaceCharacters(source, "Hola", false)).toEqual([
        { text: "Hola", hasOutput: true },
        { text: "", hasOutput: false },
    ]);
});

test("extends the last text mark when output is longer", () => {
    const source = marks("ab", "cd", "");
    expect(replaceCharacters(source, "123456", true)).toEqual([
        { text: "12", hasOutput: true },
        { text: "3456", hasOutput: true },
        { text: "", hasOutput: false },
    ]);
    expect(replaceCharacters(source, "123456", false)).toEqual(
        replaceCharacters(source, "123456", true),
    );
});

test("treats emoji and combining marks as whole characters", () => {
    const source = marks("A👩‍💻", "e\u0301!");
    expect(replaceCharacters(source, "🙂ñ", true).map(({ text }) => text)).toEqual([
        "🙂ñ",
        "e\u0301!",
    ]);
    expect(replaceCharacters(source, "🙂ñu\u0301", true).map(({ text }) => text)).toEqual([
        "🙂ñ",
        "u\u0301!",
    ]);
});
