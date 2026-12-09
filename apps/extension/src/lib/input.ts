import { MAX_INPUT_CHARACTERS } from "@/constants/extension";

export function exceedsMaxInput(text: string): boolean {
    if (text.length <= MAX_INPUT_CHARACTERS) return false;
    if (text.length > MAX_INPUT_CHARACTERS * 2) return true;
    let count = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) i++;
        }
        if (++count > MAX_INPUT_CHARACTERS) return true;
    }
    return false;
}
