import assert from "node:assert/strict";
import { test } from "node:test";
import {
    characters,
    replaceCharacters,
    splitPieceWhitespace,
} from "../src/lib/highlight-output.ts";

test("replaces highlighted characters while keeping untranslated remainder during streaming", () => {
    const marks = [{ source: characters("Good ") }, { source: characters("morning") }];
    assert.deepEqual(replaceCharacters(marks, "Bue", true), [
        { text: "Bued ", hasOutput: true },
        { text: "morning", hasOutput: false },
    ]);
    assert.deepEqual(replaceCharacters(marks, "Buenos días", true), [
        { text: "Bueno", hasOutput: true },
        { text: "s díasg", hasOutput: true },
    ]);
});

test("clears unused trailing characters and spills extra output into the last content mark", () => {
    const marks = [
        { source: characters("Good ") },
        { source: characters("morning") },
        { source: [] },
    ];
    assert.deepEqual(replaceCharacters(marks, "Hola", false), [
        { text: "Hola", hasOutput: true },
        { text: "", hasOutput: false },
        { text: "", hasOutput: false },
    ]);
    assert.deepEqual(replaceCharacters(marks, "Buenos días amigos", false), [
        { text: "Bueno", hasOutput: true },
        { text: "s días amigos", hasOutput: true },
        { text: "", hasOutput: false },
    ]);
});

test("segments emoji and combining marks as single graphemes", () => {
    const marks = [{ source: characters("Hi ") }, { source: characters("world") }];
    assert.deepEqual(replaceCharacters(marks, "👋🏽", true), [
        { text: "👋🏽i ", hasOutput: true },
        { text: "world", hasOutput: false },
    ]);
    assert.equal(characters("e\u0301").length, 1);
});

test("splits leading and trailing whitespace across multi-node selections", () => {
    const pieces = splitPieceWhitespace(["  ", " hello ", "world  "]);
    assert.deepEqual(pieces, [
        { original: "  ", leading: "  ", trailing: "", source: [] },
        { original: " hello ", leading: " ", trailing: "", source: characters("hello ") },
        { original: "world  ", leading: "", trailing: "  ", source: characters("world") },
    ]);
});
