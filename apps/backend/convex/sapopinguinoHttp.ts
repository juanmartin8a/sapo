import { httpAction } from "./_generated/server";
import { authenticatedHttpAction } from "./lib/httpAuth";
import {
    handleSapopinguinoRespell,
    handleSapopinguinoRespellOptions,
    respellResponseHeaders,
} from "./model/sapopinguino/respellHttp";
import {
    handleSapopinguinoTranslate,
    handleSapopinguinoTranslateOptions,
    translateResponseHeaders,
} from "./model/sapopinguino/translateHttp";

export const sapopinguino = authenticatedHttpAction(
    handleSapopinguinoRespell,
    respellResponseHeaders
);

export const sapopinguinoOptions = httpAction(handleSapopinguinoRespellOptions);

export const sapopinguinoTranslate = authenticatedHttpAction(
    handleSapopinguinoTranslate,
    translateResponseHeaders
);

export const sapopinguinoTranslateOptions = httpAction(handleSapopinguinoTranslateOptions);
