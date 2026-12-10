import { parseString } from "../valueParsing";

const APPLE_BASE_URL = "https://appleid.apple.com";
const APPLE_TOKEN_URL = `${APPLE_BASE_URL}/auth/token`;
const APPLE_TOKEN_REVOCATION_URL = `${APPLE_BASE_URL}/auth/revoke`;
const APPLE_CLIENT_SECRET_AGE_SECONDS = 60 * 60;
const APPLE_CLIENT_SECRET_CACHE_TTL_MS = 50 * 60 * 1000;
const APPLE_REQUEST_TIMEOUT_MS = 10_000;
const TRANSIENT_REVOKE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

type AppleTokenResponse = {
    access_token?: unknown;
    expires_in?: unknown;
    id_token?: unknown;
    refresh_token?: unknown;
};

type JwtClaims = {
    aud?: unknown;
    sub?: unknown;
};

type CachedClientSecret = {
    secret: string;
    cacheKey: string;
    expiresAtMs: number;
};

const clientSecretCache = new Map<string, CachedClientSecret>();

function base64UrlEncode(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64Decode(value: string): Uint8Array {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    if (normalized.length % 4 === 1) {
        throw new Error("Invalid base64 value");
    }

    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    let binary: string;
    try {
        binary = atob(padded);
    } catch {
        throw new Error("Invalid base64 value");
    }

    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function encodeJson(value: unknown): string {
    return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function getPkcs8PrivateKeyBytes(privateKey: string): Uint8Array<ArrayBuffer> {
    const base64 = privateKey
        .replace(/\\n/g, "\n")
        .trim()
        .replace("-----BEGIN PRIVATE KEY-----", "")
        .replace("-----END PRIVATE KEY-----", "")
        .replace(/\s/g, "");

    if (!base64) {
        throw new Error("Invalid Sign in with Apple private key");
    }

    const decoded = base64Decode(base64);
    const buffer = new ArrayBuffer(decoded.byteLength);
    const bytes = new Uint8Array(buffer);
    bytes.set(decoded);
    return bytes;
}

function requireAppleEnv(
    name:
        | "APPLE_CLIENT_ID"
        | "APPLE_APP_BUNDLE_IDENTIFIER"
        | "APPLE_TEAM_ID"
        | "APPLE_KEY_ID"
        | "APPLE_PRIVATE_KEY"
): string {
    const value = parseString(process.env[name]);
    if (!value) {
        throw new Error(`Missing Sign in with Apple environment variable: ${name}`);
    }
    return value;
}

export function isAppleAuthConfigured(): boolean {
    return Boolean(
        parseString(process.env.APPLE_CLIENT_ID) &&
            parseString(process.env.APPLE_TEAM_ID) &&
            parseString(process.env.APPLE_KEY_ID) &&
            parseString(process.env.APPLE_PRIVATE_KEY)
    );
}

export function getAppleWebClientId(): string {
    return requireAppleEnv("APPLE_CLIENT_ID");
}

export function getAppleNativeClientId(): string {
    return requireAppleEnv("APPLE_APP_BUNDLE_IDENTIFIER");
}

export async function generateAppleClientSecret(clientId: string): Promise<string> {
    const teamId = requireAppleEnv("APPLE_TEAM_ID");
    const keyId = requireAppleEnv("APPLE_KEY_ID");
    const privateKey = requireAppleEnv("APPLE_PRIVATE_KEY");
    const nowMs = Date.now();
    const cacheKey = `${teamId}:${keyId}:${privateKey.length}`;
    const cached = clientSecretCache.get(clientId);

    if (cached && cached.cacheKey === cacheKey && cached.expiresAtMs > nowMs) {
        return cached.secret;
    }

    const nowSeconds = Math.floor(nowMs / 1000);
    const key = await crypto.subtle.importKey(
        "pkcs8",
        getPkcs8PrivateKeyBytes(privateKey),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
    );
    const header = encodeJson({ alg: "ES256", kid: keyId });
    const payload = encodeJson({
        iss: teamId,
        iat: nowSeconds,
        exp: nowSeconds + APPLE_CLIENT_SECRET_AGE_SECONDS,
        aud: APPLE_BASE_URL,
        sub: clientId,
    });
    const signingInput = `${header}.${payload}`;
    const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        new TextEncoder().encode(signingInput)
    );
    const secret = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

    clientSecretCache.set(clientId, {
        secret,
        cacheKey,
        expiresAtMs: nowMs + APPLE_CLIENT_SECRET_CACHE_TTL_MS,
    });

    return secret;
}

export function decodeJwtClaims(token: string): JwtClaims {
    const [, payload] = token.split(".");
    if (!payload) {
        throw new Error("Invalid JWT payload");
    }

    const value = JSON.parse(new TextDecoder().decode(base64Decode(payload))) as JwtClaims;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Invalid JWT claims");
    }

    return value;
}

export async function exchangeNativeAppleAuthorizationCode(authorizationCode: string) {
    const clientId = getAppleNativeClientId();
    const clientSecret = await generateAppleClientSecret(clientId);
    const response = await fetch(APPLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        signal: AbortSignal.timeout(APPLE_REQUEST_TIMEOUT_MS),
        body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            code: authorizationCode,
            grant_type: "authorization_code",
        }),
    });

    if (!response.ok) {
        const responseText = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(
            `Sign in with Apple authorization code exchange failed (${response.status})${
                responseText ? `: ${responseText}` : ""
            }`
        );
    }

    const tokenResponse = (await response.json()) as AppleTokenResponse;
    const refreshToken = parseString(tokenResponse.refresh_token);
    const idToken = parseString(tokenResponse.id_token);

    if (!refreshToken || !idToken) {
        throw new Error("Sign in with Apple token exchange did not return revocable tokens");
    }

    const accessToken = parseString(tokenResponse.access_token);
    const expiresIn = typeof tokenResponse.expires_in === "number" ? tokenResponse.expires_in : null;

    return {
        accessToken,
        accessTokenExpiresAt: expiresIn ? Date.now() + expiresIn * 1000 : null,
        idToken,
        refreshToken,
    };
}

function wait(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function revokeAppleToken(args: {
    clientId: string;
    token: string;
    tokenTypeHint: "access_token" | "refresh_token";
}) {
    const clientSecret = await generateAppleClientSecret(args.clientId);
    let lastStatus: number | null = null;
    let lastResponseText = "";

    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const response = await fetch(APPLE_TOKEN_REVOCATION_URL, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                signal: AbortSignal.timeout(APPLE_REQUEST_TIMEOUT_MS),
                body: new URLSearchParams({
                    client_id: args.clientId,
                    client_secret: clientSecret,
                    token: args.token,
                    token_type_hint: args.tokenTypeHint,
                }),
            });

            if (response.ok) {
                return;
            }

            lastStatus = response.status;
            lastResponseText = (await response.text().catch(() => "")).slice(0, 300);

            if (!TRANSIENT_REVOKE_STATUS_CODES.has(response.status) || attempt === 2) {
                break;
            }
        } catch (error) {
            if (attempt === 2) {
                throw error;
            }
        }

        await wait(250 * (attempt + 1));
    }

    throw new Error(
        `Sign in with Apple ${args.tokenTypeHint} revocation failed${
            lastStatus ? ` (${lastStatus})` : ""
        }${lastResponseText ? `: ${lastResponseText}` : ""}`
    );
}
