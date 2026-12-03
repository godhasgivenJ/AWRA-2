// Focused Phase 4 validation using MOCK_REPORT and mocked fetch. Zero live external API requests.
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_REPORT } from "../src/lib/awra/mock-report.ts";
import { ReportSchema } from "../src/lib/awra/schema.ts";
import {
  addSection, commit, defaultStyle, filterSources, flagsFor, insertSection, moveSection, newHist,
  redo, removeSection, renameSection, replaceBlocks, retrieve, setBlock, setCell, setTitle,
  toggleExcluded, toggleHidden, toMarkdown, undo, worstStatus,
} from "../src/lib/awra/doc.ts";
import { ReportDocument, type AiUi } from "../src/components/awra/report-document.tsx";
import { segmentsToBlocks } from "../src/components/awra/side-panel.tsx";
import { buildEditMessages, runChat, runEdit } from "../src/lib/awra/server/assist.ts";
import { caches } from "../src/lib/awra/server/cache.ts";

// 1. Canonical mock report schema & structured document rendering
ReportSchema.parse(MOCK_REPORT);
let h = newHist(MOCK_REPORT);
const noopAi: AiUi = { busy: null, disabledReason: null, pending: null, run: () => {}, cancel: () => {}, accept: () => {}, reject: () => {}, restore: () => {}, canRestore: () => false };
const htmlFull = renderToStaticMarkup(React.createElement(ReportDocument, {
  d: h.present, style: defaultStyle("full"), editing: false, activeN: 1, onCite: () => {}, commit: () => {}, ai: noopAi,
}));
assert.ok(htmlFull.includes("Acme Platform: Product and Pricing Analysis"));
assert.ok(htmlFull.includes("Plan comparison (as published)") && htmlFull.includes("Not available"));
assert.ok(htmlFull.includes("<svg") && htmlFull.includes("Pro price by source"));
assert.ok(htmlFull.includes("[1]") && htmlFull.includes("[2]") && htmlFull.includes("[3]"));
assert.ok(htmlFull.includes("Conflicting information") && htmlFull.includes("Research transparency"));

// Citation presentation levels: source-list-only hides inline [n] while keeping internal claim mappings & appendix
const htmlList = renderToStaticMarkup(React.createElement(ReportDocument, {
  d: h.present, style: defaultStyle("list"), editing: false, activeN: null, onCite: () => {}, commit: () => {}, ai: noopAi,
}));
assert.ok(htmlList.includes("Sources") && htmlList.includes("Acme — Home"));
assert.equal(h.present.report.sections[0].blocks[0].type, "paragraph");
assert.deepEqual((h.present.report.sections[0].blocks[0] as { claimIds: string[] }).claimIds, ["clm_1"]);

// 2. Manual editing, keystroke coalescing, undo/redo, citation preservation & user-edited flagging
h = commit(h, setTitle(h.present, "Edited Title 1"), "title");
h = commit(h, setTitle(h.present, "Edited Title 2"), "title"); // coalesced into 1 step
assert.equal(h.past.length, 1);
const p0 = h.present.report.sections[0].blocks[0];
assert.equal(p0.type, "paragraph");
h = commit(h, setBlock(h.present, "sec_1_overview", 0, { ...p0, text: "Manually updated overview sentence." }));
const editedBlock = h.present.report.sections[0].blocks[0] as Extract<typeof p0, { type: "paragraph" }>;
assert.equal(editedBlock.edited, true);
assert.deepEqual(editedBlock.claimIds, ["clm_1"]);
assert.deepEqual(editedBlock.cites, [1]);
assert.equal(h.present.report.claims.find((c) => c.id === "clm_1")?.userEdited, true);
assert.equal(flagsFor(h.present.report, h.present.excluded, ["clm_1"], editedBlock.edited).edited, true);

// Table cell edit preserves cellClaims & marks underlying claim userEdited
h = commit(h, setCell(h.present, "sec_2_pricing", 0, 0, 1, "$0/mo"));
assert.equal(h.present.report.claims.find((c) => c.id === "clm_5")?.userEdited, true);

// Undo & redo
const afterCell = h.present.report.title;
h = undo(undo(h));
assert.equal(h.present.report.claims.find((c) => c.id === "clm_1")?.userEdited, undefined);
h = redo(redo(h));
assert.equal(h.present.report.title, afterCell);

// 3. Section management (add, rename, reorder, hide, remove)
const baseCount = h.present.report.sections.length;
h = commit(h, addSection(h.present, "Added Section"));
assert.equal(h.present.report.sections.length, baseCount + 1);
const addedId = h.present.report.sections.at(-1)!.id;
h = commit(h, renameSection(h.present, addedId, "Renamed Section"));
h = commit(h, moveSection(h.present, addedId, -1));
assert.equal(h.present.report.sections.at(-2)!.heading, "Renamed Section");
h = commit(h, toggleHidden(h.present, addedId));
assert.ok(!toMarkdown(h.present, defaultStyle("full")).includes("## Renamed Section"));
h = commit(h, toggleHidden(h.present, addedId));
assert.ok(toMarkdown(h.present, defaultStyle("full")).includes("## Renamed Section"));
h = commit(h, removeSection(h.present, addedId));
assert.equal(h.present.report.sections.length, baseCount);

// 4. Source filtering & exclusion flagging
assert.equal(filterSources(MOCK_REPORT.sources, "official", "").length, 3);
assert.equal(filterSources(MOCK_REPORT.sources, "reviews", "").length, 1);
assert.equal(filterSources(MOCK_REPORT.sources, "snippets", "").length, 1);
assert.equal(filterSources(MOCK_REPORT.sources, "all", "docs.acme").length, 1);
const exDoc = toggleExcluded(h.present, "src_docs");
assert.equal(flagsFor(exDoc.report, exDoc.excluded, ["clm_4"]).excludedAll, true);
assert.equal(flagsFor(exDoc.report, exDoc.excluded, ["clm_5"]).excludedAll, false);
assert.equal(worstStatus(MOCK_REPORT, ["clm_2", "clm_5"]), "CONFLICTING");

// 5. AI-assisted section editing & regeneration with mocked provider (zero network)
process.env.GROQ_API_KEY = "mock_k1";
process.env.OPENROUTER_API_KEY = "mock_k2";
caches.availability.clear();
const sec3 = MOCK_REPORT.sections[2];
const editPayload = {
  action: "shorten" as const,
  section: { heading: sec3.heading, blocks: sec3.blocks },
  claims: MOCK_REPORT.claims.filter((c) => c.id === "clm_4").map((c) => ({ id: c.id, text: c.text, status: c.status, excerpts: c.excerpts.map((e) => e.text) })),
  reportTitle: MOCK_REPORT.title, mode: MOCK_REPORT.modeLabel,
};
const built = buildEditMessages(editPayload);
assert.ok(!built.user.includes("sec_1_overview"), "Must send only selected section, not entire report");

let aiCalls = 0;
const mockEditFetch = (async (url: string | URL | Request) => {
  aiCalls++;
  if (String(url).includes("groq")) return new Response("{}", { status: 503 }); // test 1 fallback
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({
      blocks: [{ type: "paragraph", text: "Projects allow 100 req/s (300 burst).", claimRefs: ["clm_4", "clm_invented"] }],
      gaps: ["Enterprise burst policy not in sources"],
    }) } }],
    usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
  }));
}) as typeof fetch;

const editRes = await runEdit(editPayload, { fetchImpl: mockEditFetch });
assert.equal(aiCalls, 2, "1 primary + 1 fallback attempt within quick budget");
assert.equal(editRes.droppedRefs, 1, "Invented claim ref dropped");
assert.deepEqual((editRes.blocks[0] as { claimIds: string[] }).claimIds, ["clm_4"]);
h = commit(h, replaceBlocks(h.present, sec3.id, editRes.blocks));
assert.deepEqual((h.present.report.sections[2].blocks[0] as { cites: number[] }).cites, [3]);

// Regeneration omits currentSection body and rebuilds from collected evidence
const regenMsg = buildEditMessages({ ...editPayload, action: "regenerate", section: { heading: sec3.heading, blocks: [] } });
assert.ok(!regenMsg.user.includes("currentSection"));

// 6. Research follow-up chat + insert into report preserving citations & status
caches.availability.clear();
const ctx = retrieve(h.present, "What are the pricing differences and enterprise pricing?");
assert.ok(ctx.sections.length <= 4 && ctx.conflicts.length >= 1);
const mockChatFetch = (async () => new Response(JSON.stringify({
  choices: [{ message: { content: JSON.stringify({
    answer: [
      { text: "Pro is listed at $29/mo on the homepage and $39/mo on the pricing page.", claimRefs: ["clm_2", "clm_3"], kind: "fact" },
      { text: "Enterprise pricing is not published.", claimRefs: [], kind: "fact" }, // fact without evidence -> must downgrade to gap
      { text: "This price split likely reflects an outdated landing page.", claimRefs: ["clm_2"], kind: "inference" },
    ],
    needsResearch: true,
    researchSuggestion: "Acme enterprise pricing",
  }) } }],
}))) as typeof fetch;

const chatRes = await runChat({ question: "Pricing differences?", history: [{ role: "user", text: "Hi" }], context: ctx }, { fetchImpl: mockChatFetch });
assert.equal(chatRes.segments[0].kind, "fact");
assert.deepEqual(chatRes.segments[0].claimIds, ["clm_2", "clm_3"]);
assert.equal(chatRes.segments[1].kind, "gap", "Unsupported fact downgraded to gap");
assert.equal(chatRes.segments[2].kind, "inference");
assert.equal(chatRes.needsResearch, true);

h = commit(h, insertSection(h.present, "Pricing Q&A", segmentsToBlocks(chatRes.segments)));
const inserted = h.present.report.sections.at(-1)!;
assert.deepEqual((inserted.blocks[0] as { cites: number[] }).cites, [1, 2]);
assert.equal(inserted.blocks[1].type, "callout");

console.log("phase4 validation OK");
