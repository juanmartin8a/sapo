import { isSupportedLanguage } from "./input";

const MAX_TOKEN_BUFFER_CHARS = 32_768;

type RespellToken =
    | { type: "word"; input: string; output: string }
    | { type: "whitespace"; value: string }
    | { type: "punctuation"; value: string };

/**
 * Incrementally extracts strict respell tuples from `{"tokens":[["word","a","b"],...]}`.
 */
export class TokenParser {
    private inTokensArray = false;
    private tokensArrayClosed = false;
    private collectingToken = false;
    private currentToken = "";
    private inString = false;
    private escapeNext = false;

    consume(chunk: string): RespellToken[] {
        const tokens: RespellToken[] = [];

        for (let i = 0; i < chunk.length; i += 1) {
            const char = chunk[i];

            if (!this.inTokensArray) {
                if (this.inString) {
                    if (this.escapeNext) {
                        this.escapeNext = false;
                    } else if (char === "\\") {
                        this.escapeNext = true;
                    } else if (char === '"') {
                        this.inString = false;
                    }
                    continue;
                }

                if (char === '"') {
                    this.inString = true;
                } else if (char === "[") {
                    this.inTokensArray = true;
                }
                continue;
            }

            if (this.tokensArrayClosed) {
                continue;
            }

            if (!this.collectingToken) {
                if (char === "[") {
                    this.collectingToken = true;
                    this.currentToken = "[";
                    this.inString = false;
                    this.escapeNext = false;
                } else if (char === "]") {
                    this.tokensArrayClosed = true;
                }
                continue;
            }

            this.currentToken += char;
            if (this.currentToken.length > MAX_TOKEN_BUFFER_CHARS) {
                throw new Error("Respell token exceeded maximum allowed length");
            }

            if (this.inString) {
                if (this.escapeNext) {
                    this.escapeNext = false;
                } else if (char === "\\") {
                    this.escapeNext = true;
                } else if (char === '"') {
                    this.inString = false;
                }
                continue;
            }

            if (char === '"') {
                this.inString = true;
            } else if (char === "]") {
                tokens.push(this.parseTuple(this.currentToken));
                this.collectingToken = false;
                this.currentToken = "";
            }
        }

        return tokens;
    }

    assertComplete(): void {
        if (!this.inTokensArray || !this.tokensArrayClosed || this.collectingToken) {
            throw new Error("Incomplete respell token stream");
        }
    }

    private parseTuple(raw: string): RespellToken {
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            throw new Error("Malformed respell token JSON");
        }

        if (!Array.isArray(parsed) || parsed.length < 2 || typeof parsed[0] !== "string") {
            throw new Error("Invalid respell token tuple");
        }

        const kind = parsed[0];
        if (kind === "word") {
            if (
                parsed.length !== 3 ||
                typeof parsed[1] !== "string" ||
                typeof parsed[2] !== "string"
            ) {
                throw new Error("Invalid word token tuple");
            }
            return { type: "word", input: parsed[1], output: parsed[2] };
        }

        if (kind === "whitespace" || kind === "punctuation") {
            if (parsed.length !== 2 || typeof parsed[1] !== "string") {
                throw new Error(`Invalid ${kind} token tuple`);
            }
            return { type: kind, value: parsed[1] };
        }

        throw new Error(`Unsupported respell token type: ${kind}`);
    }
}

type PreviewState =
    | "root"
    | "key"
    | "colon"
    | "value"
    | "string"
    | "detected_source"
    | "translation"
    | "done";

function isJsonWhitespace(char: string): boolean {
    return char === " " || char === "\t" || char === "\r" || char === "\n";
}

/**
 * Incrementally extracts the `"translation"` string value from a flat JSON object
 * across arbitrary chunk boundaries and UTF-16 surrogate pairs.
 * Suppresses preview emission if `"detectedSourceLanguage"` arrives first and is unsupported.
 */
export class TranslationPreviewParser {
    private state: PreviewState = "root";
    private key = "";
    private detectedSource = "";
    private sourceUnsupported = false;
    private escape = false;
    private hex: string | null = null;
    private pendingHighSurrogate = "";

    isSourceUnsupported(): boolean {
        return this.sourceUnsupported;
    }

    consume(chunk: string): string {
        let emitted = "";

        for (const char of chunk) {
            if (this.state === "done") {
                break;
            }

            if (
                this.state === "key" ||
                this.state === "string" ||
                this.state === "detected_source" ||
                this.state === "translation"
            ) {
                const decoded = this.readStringChar(char);
                if (decoded === null) {
                    continue;
                }
                if (decoded === "end") {
                    if (this.state === "key") {
                        this.state = "colon";
                    } else if (this.state === "detected_source") {
                        this.sourceUnsupported = !isSupportedLanguage(this.detectedSource);
                        this.state = "root";
                    } else if (this.state === "translation") {
                        if (this.pendingHighSurrogate && !this.sourceUnsupported) {
                            emitted += this.pendingHighSurrogate;
                        }
                        this.pendingHighSurrogate = "";
                        this.state = "done";
                    } else {
                        this.state = "root";
                    }
                    continue;
                }

                if (this.state === "key") {
                    this.key += decoded;
                } else if (this.state === "detected_source") {
                    this.detectedSource += decoded;
                } else if (this.state === "translation" && !this.sourceUnsupported) {
                    emitted += this.flushCodeUnits(decoded);
                }
                continue;
            }

            if (isJsonWhitespace(char)) {
                continue;
            }

            if (this.state === "root" && char === '"') {
                this.key = "";
                this.state = "key";
            } else if (this.state === "colon" && char === ":") {
                this.state = "value";
            } else if (this.state === "value" && char === '"') {
                if (this.key === "translation") {
                    this.state = "translation";
                } else if (this.key === "detectedSourceLanguage") {
                    this.detectedSource = "";
                    this.state = "detected_source";
                } else {
                    this.state = "string";
                }
            }
        }

        return emitted;
    }

    private readStringChar(char: string): string | "end" | null {
        if (this.hex !== null) {
            this.hex += char;
            if (this.hex.length < 4) {
                return null;
            }
            const code = Number.parseInt(this.hex, 16);
            this.hex = null;
            return Number.isNaN(code) ? "" : String.fromCharCode(code);
        }

        if (this.escape) {
            this.escape = false;
            if (char === "u") {
                this.hex = "";
                return null;
            }
            return (
                {
                    '"': '"',
                    "\\": "\\",
                    "/": "/",
                    b: "\b",
                    f: "\f",
                    n: "\n",
                    r: "\r",
                    t: "\t",
                }[char] ?? char
            );
        }

        if (char === "\\") {
            this.escape = true;
            return null;
        }
        if (char === '"') {
            return "end";
        }
        return char;
    }

    private flushCodeUnits(text: string): string {
        const combined = this.pendingHighSurrogate + text;
        this.pendingHighSurrogate = "";
        if (!combined) {
            return "";
        }

        const lastCode = combined.charCodeAt(combined.length - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
            this.pendingHighSurrogate = combined.slice(-1);
            return combined.slice(0, -1);
        }

        return combined;
    }
}
