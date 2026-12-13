import { createFileRoute } from "@tanstack/solid-router";
import DatabaseResourceLinks from "@/components/site/DatabaseResourceLinks";
import MarkdownDocument from "@/components/site/MarkdownDocument";
import markdown from "@/lib/content/database-attribution.md?raw";

const LINKS = [
    {
        to: "/multilingual-phonetic-representations/about/",
        label: "About the database",
    },
] as const;

export const Route = createFileRoute(
    "/_site/multilingual-phonetic-representations/about/attribution",
)({
    head: () => ({
        meta: [
            { title: "Data sources & attribution | S A P O" },
            {
                name: "description",
                content:
                    "Data sources, wordfreq and SUBTLEX credits, licensing, and provenance for the Multilingual Phonetic Representations database.",
            },
        ],
    }),
    component: () => (
        <MarkdownDocument markdown={markdown} linksInNewTab>
            <DatabaseResourceLinks links={LINKS} />
        </MarkdownDocument>
    ),
});
