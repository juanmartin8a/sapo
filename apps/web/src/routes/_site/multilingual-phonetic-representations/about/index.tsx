import { createFileRoute } from "@tanstack/solid-router";
import DatabaseResourceLinks from "@/components/site/DatabaseResourceLinks";
import MarkdownDocument from "@/components/site/MarkdownDocument";
import markdown from "@/lib/content/database-about.md?raw";

const LINKS = [
    {
        to: "/multilingual-phonetic-representations/about/attribution/",
        label: "Data sources & attribution",
    },
    {
        to: "/multilingual-phonetic-representations/",
        label: "Browse the database",
    },
] as const;

export const Route = createFileRoute("/_site/multilingual-phonetic-representations/about/")({
    head: () => ({
        meta: [
            { title: "About the database | S A P O" },
            {
                name: "description",
                content:
                    "Learn about the Multilingual Phonetic Representations database, its pronunciation guides, data sources, and CC BY-SA 4.0 license.",
            },
        ],
    }),
    component: () => (
        <MarkdownDocument markdown={markdown} linksInNewTab>
            <DatabaseResourceLinks class="database-resources" links={LINKS} />
        </MarkdownDocument>
    ),
});
