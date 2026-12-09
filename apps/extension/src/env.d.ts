declare const SAPO_WEBSITE_ORIGIN: string;
declare const SAPO_CONVEX_SITE_ORIGIN: string | null;
declare const SAPO_CONVEX_ORIGIN: string | null;

declare module "*.css" {
    const css: string;
    export default css;
}
