import { readBoundedJsonRequestBody } from "../http/requestBody";
import { isRecord } from "../valueParsing";

const MAX_REQUEST_BODY_BYTES = 131_072;
const MAX_INPUT_PAYLOAD_CHARS = 65_536;
const MAX_STREAM_ID_CHARS = 128;

export const AUTO_DETECT_LANGUAGE = "Auto-detect";

export const SUPPORTED_LANGUAGES = [
    "English",
    "Spanish",
    "French",
    "Portuguese",
    "Mandarin Chinese",
    "Japanese",
    "Arabic",
    "German",
    "Korean",
    "Hindi",
    "Italian",
    "Russian",
    "Urdu",
    "Indonesian",
    "Turkish",
    "Swahili",
    "Polish",
    "Greek",
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

const SUPPORTED_LANGUAGE_SET = new Set<string>(SUPPORTED_LANGUAGES);

export function isSupportedLanguage(value: string): value is SupportedLanguage {
    return SUPPORTED_LANGUAGE_SET.has(value);
}

function isValidStreamId(streamId: string): boolean {
    const trimmed = streamId.trim();
    return trimmed.length > 0 && Array.from(trimmed).length <= MAX_STREAM_ID_CHARS;
}

type SanitizedSapopinguinoInput = {
    payload: string;
    userInput: string;
    inputLanguage: SupportedLanguage | typeof AUTO_DETECT_LANGUAGE;
    targetLanguage: SupportedLanguage;
};

export function sanitizeSapopinguinoInputPayload(
    inputPayload: string
): SanitizedSapopinguinoInput | null {
    if (
        inputPayload.length === 0 ||
        Array.from(inputPayload).length > MAX_INPUT_PAYLOAD_CHARS
    ) {
        return null;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(inputPayload);
    } catch {
        return null;
    }

    if (!isRecord(parsed) || typeof parsed.input !== "string" || parsed.input.length === 0) {
        return null;
    }

    const rawInputLanguage =
        typeof parsed.input_language === "string" ? parsed.input_language.trim() : "";
    const rawTargetLanguage =
        typeof parsed.target_language === "string" ? parsed.target_language.trim() : "";

    const validInputLanguage =
        rawInputLanguage === AUTO_DETECT_LANGUAGE || isSupportedLanguage(rawInputLanguage);
    if (!validInputLanguage || !isSupportedLanguage(rawTargetLanguage)) {
        return null;
    }

    const inputLanguage = rawInputLanguage as SupportedLanguage | typeof AUTO_DETECT_LANGUAGE;
    const targetLanguage = rawTargetLanguage;

    return {
        payload: JSON.stringify({
            input_language: inputLanguage,
            target_language: targetLanguage,
            input: parsed.input,
        }),
        userInput: parsed.input,
        inputLanguage,
        targetLanguage,
    };
}

export type ParsedSapopinguinoRequest = SanitizedSapopinguinoInput & {
    streamId: string;
    translateThenRespell: boolean;
    respellLanguage: "Source" | SupportedLanguage;
};

export async function parseSapopinguinoRequest(
    request: Request,
    options: { allowPipelineOptions: boolean }
): Promise<
    | { ok: true; data: ParsedSapopinguinoRequest }
    | { ok: false; status: 400 | 413 }
> {
    const bodyResult = await readBoundedJsonRequestBody<unknown>(request, {
        maxBytes: MAX_REQUEST_BODY_BYTES,
    });
    if (!bodyResult.ok) {
        return { ok: false, status: bodyResult.status };
    }

    if (!isRecord(bodyResult.body)) {
        return { ok: false, status: 400 };
    }

    const rawInput = bodyResult.body.input;
    const rawStreamId = bodyResult.body.streamId;
    if (typeof rawInput !== "string" || typeof rawStreamId !== "string") {
        return { ok: false, status: 400 };
    }

    const streamId = rawStreamId.trim();
    if (!isValidStreamId(streamId)) {
        return { ok: false, status: 400 };
    }

    const sanitized = sanitizeSapopinguinoInputPayload(rawInput);
    if (!sanitized) {
        return { ok: false, status: 400 };
    }

    let translateThenRespell = false;
    let respellLanguage: "Source" | SupportedLanguage = "Source";

    if (options.allowPipelineOptions) {
        if (
            bodyResult.body.translateThenRespell !== undefined &&
            typeof bodyResult.body.translateThenRespell !== "boolean"
        ) {
            return { ok: false, status: 400 };
        }
        translateThenRespell = bodyResult.body.translateThenRespell === true;

        if (bodyResult.body.respellLanguage !== undefined) {
            if (typeof bodyResult.body.respellLanguage !== "string") {
                return { ok: false, status: 400 };
            }
            const trimmed = bodyResult.body.respellLanguage.trim();
            if (trimmed !== "Source" && !isSupportedLanguage(trimmed)) {
                return { ok: false, status: 400 };
            }
            respellLanguage = trimmed as "Source" | SupportedLanguage;
        }
    }

    return {
        ok: true,
        data: {
            ...sanitized,
            streamId,
            translateThenRespell,
            respellLanguage,
        },
    };
}
