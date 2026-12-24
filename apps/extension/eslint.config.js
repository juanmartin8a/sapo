import js from "@eslint/js";
import ts from "typescript-eslint";
import prettier from "eslint-config-prettier";
import globals from "globals";

export default ts.config(
    {
        ignores: ["node_modules/**", "dist/**", "dist-firefox/**"],
    },
    js.configs.recommended,
    ...ts.configs.recommended,
    prettier,
    {
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.node,
                ...globals.serviceworker,
                chrome: "readonly",
                Bun: "readonly",
            },
        },
        rules: { "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }] },
    },
);
