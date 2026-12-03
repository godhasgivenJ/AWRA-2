// Focused Phase 5 validation using existing MOCK_REPORT fixture + fake-indexeddb. Zero live API/network requests.
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { extractText, getDocumentProxy } from "unpdf";
import { MOCK_REPORT } from "../src/lib/awra/mock-report.ts";
import { commit, defaultStyle, moveSection, newHist, setTitle, toggleHidden } from "../src/lib/awra/doc.ts";
import {
  buildExportFilename, defaultExportOptions, exportHtml, exportJson, exportMarkdown,
  parseImportedJson, splitWideTable,
} from "../src/lib/awra/export.ts";
import { generatePdfBlob, safePdfText } from "../src/lib/awra/pdf-document.tsx";
import {
  deleteSavedReport, duplicateSavedReport, getSavedReport, importReportBackup,
  listSavedReports, renameSavedReport, resetLocalDbForTest, saveReportLocal,
} from "../src/lib/awra/storage.ts";
import { loadSettings, saveSettings } from "../src/lib/awra/settings.ts";
import type { TemplateId } from "../src/lib/awra/doc.ts";

const fontDir = process.cwd() + "/public/fonts";

// 1. Filename sanitization & character safety
assert.equal(buildExportFilename("Acme: Product & Pricing / 2026?!", "2026-12-03T10:00:00Z", "pdf"), "Acme-Product-Pricing-2026-2026-12-03.pdf");
assert.equal(safePdfText("Pro costs ₹2,499 or €29 → save ≥15%"), "Pro costs INR 2,499 or €29 -> save >=15%");

// 2. Multi-page PDF generation, pagination, clickable links, tables, charts & source appendix (using MOCK_REPORT)
const multiPageReport = {
  ...MOCK_REPORT,
  sections: [
    ...MOCK_REPORT.sections,
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `sec_extra_${i + 1}`,
      heading: `Extended analysis part ${i + 1}`,
      blocks: Array.from({ length: 4 }, (__, j) => ({
        type: "paragraph" as const,
        text: `Paragraph ${j + 1} of part ${i + 1}: Acme processes usage-based workloads with 100 requests/second limits and predictable per-seat team billing across regions.`,
        claimIds: ["clm_1", "clm_4"],
        cites: [1, 3],
      })),
    })),
  ],
};
const hist = newHist(multiPageReport);
const style = defaultStyle("full");
const pdfOpts = { ...defaultExportOptions(style), includeExcerpts: true, orgName: "Acme Research Lab" };

const pdfBlob = await generatePdfBlob(hist.present, style, pdfOpts, fontDir);
const pdfBuf = Buffer.from(await pdfBlob.arrayBuffer());
assert.ok(pdfBuf.byteLength > 15_000, "PDF buffer should contain embedded fonts and content");

const rawLatin1 = pdfBuf.toString("latin1");
assert.ok(rawLatin1.includes("https://acme.example/src_home"), "External source URL hyperlink must be embedded");
assert.ok(rawLatin1.includes("https://reviews.example.org/src_review"), "Snippet source URL hyperlink must be embedded");
assert.ok(rawLatin1.includes("/GoTo") || rawLatin1.includes("/Dest"), "Internal citation/TOC links must be embedded");

const pdfProxy = await getDocumentProxy(new Uint8Array(pdfBuf));
assert.ok(pdfProxy.numPages >= 2, `Expected multi-page pagination, got ${pdfProxy.numPages} page(s)`);
const extracted = await extractText(pdfProxy, { mergePages: false });
const fullPdfText = extracted.text.join("\n");
assert.ok(fullPdfText.includes("Acme Platform: Product and Pricing Analysis"));
assert.ok(fullPdfText.includes("Plan comparison (as published)") && fullPdfText.includes("Not available"));
assert.ok(fullPdfText.includes("Conflicting information") && fullPdfText.includes("Source appendix"));
assert.ok(fullPdfText.includes("Search snippet only"));
assert.ok(fullPdfText.includes(`Page 1 of ${pdfProxy.numPages}`) && fullPdfText.includes(`Page 2 of ${pdfProxy.numPages}`));

// Verify remaining templates share the renderer cleanly
for (const tpl of ["minimal", "academic", "corporate", "technology", "editorial"] as TemplateId[]) {
  const b = await generatePdfBlob(newHist(MOCK_REPORT).present, { ...style, template: tpl }, { template: tpl }, fontDir);
  assert.ok(b.size > 8_000, `Template ${tpl} rendered cleanly`);
}

// Wide comparison table splitting (>5 cols)
const wideSplit = splitWideTable({
  type: "table",
  caption: "6-way matrix",
  columns: ["Criterion", "Site A", "Site B", "Site C", "Site D", "Site E", "Site F"],
  rows: [["Pricing", "$10", "$20", "$30", "$40", "$50", "$60"]],
  claimIds: [],
  cites: [],
});
assert.equal(wideSplit.length, 2);
assert.deepEqual(wideSplit[0].columns, ["Criterion", "Site A", "Site B", "Site C", "Site D"]);
assert.deepEqual(wideSplit[1].columns, ["Criterion", "Site E", "Site F"]);

// 3. Markdown export (respects section visibility & ordering)
let editedHist = commit(newHist(MOCK_REPORT), setTitle(newHist(MOCK_REPORT).present, "Custom Edited Acme Report"));
editedHist = commit(editedHist, toggleHidden(editedHist.present, "sec_3_limits"));
editedHist = commit(editedHist, moveSection(editedHist.present, "sec_2_pricing", -1));
const md = exportMarkdown(editedHist.present, style, { includeExcerpts: true });
assert.ok(md.startsWith("# Custom Edited Acme Report"));
assert.ok(md.indexOf("## 1. Pricing and plans") < md.indexOf("## 2. Product overview"), "Section order respected");
assert.ok(!md.includes("Limits and performance"), "Hidden section omitted");
assert.ok(md.includes("| Plan | Price | Billing |") && md.includes("https://acme.example/src_home"));

// 4. HTML export & XSS/script/URL sanitization
const hostileDoc = {
  ...editedHist.present,
  report: {
    ...editedHist.present.report,
    title: `Acme <script>alert("xss")</script>`,
    sources: editedHist.present.report.sources.map((s, i) => (i === 0 ? { ...s, url: "javascript:alert(1)" } : s)),
  },
};
const html = exportHtml(hostileDoc, style, { logoDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" });
assert.ok(!html.includes("<script"), "Executable scripts must never appear in exported HTML");
assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"), "Untrusted content escaped");
assert.ok(!html.includes("javascript:alert"), "Unsafe URL scheme stripped");
assert.ok(!html.includes("image/svg+xml"), "SVG logo rejected");
assert.ok(html.includes('href="#src-2"') && html.includes('href="https://acme.example/src_pricing"'));

// 5. JSON export & validated import (no secrets leaked)
process.env.GROQ_API_KEY = "SUPER_SECRET_KEY_DO_NOT_EXPORT";
const chatLog = [
  { role: "user" as const, text: "What is the Pro price?" },
  { role: "assistant" as const, question: "What is the Pro price?", segments: [{ text: "$29 or $39 [1][2]", claimIds: ["clm_2", "clm_3"], kind: "fact" as const }], needsResearch: false, suggestion: "" },
];
const jsonText = exportJson(editedHist.present, style, { orgName: "TestOrg" }, chatLog);
assert.ok(!jsonText.includes("SUPER_SECRET_KEY_DO_NOT_EXPORT"));
const parsedBundle = parseImportedJson(jsonText);
assert.equal(parsedBundle.schemaVersion, "awra.report.v1");
assert.equal(parsedBundle.doc.report.title, "Custom Edited Acme Report");
assert.equal(parsedBundle.chat.length, 2);
assert.throws(() => parseImportedJson("{not json}"), /not valid JSON/);
assert.throws(() => parseImportedJson(JSON.stringify({ wrong: true })), /does not match/);

// 6. IndexedDB saving, simulated refresh recovery, ID collision protection & history management
const saveRes = await saveReportLocal({ doc: editedHist.present, style: { ...style, template: "academic" }, exportOptions: { orgName: "TestOrg" }, chat: chatLog });
assert.equal(saveRes.ok, true);

// Simulate full browser refresh by closing & resetting Dexie singleton
resetLocalDbForTest();
const recovered = await getSavedReport(MOCK_REPORT.id);
assert.ok(recovered, "Saved report recovered after simulated refresh");
assert.equal(recovered.title, "Custom Edited Acme Report");
assert.equal(recovered.style.template, "academic");
assert.deepEqual(recovered.doc.hidden, ["sec_3_limits"]);
assert.equal(recovered.chat.length, 2);

// History search, filter, rename, duplicate, collision-safe import & delete
assert.equal((await listSavedReports({ query: "acme.example" })).length, 1);
assert.equal((await listSavedReports({ mode: "company_profile" })).length, 0);
assert.equal((await listSavedReports({ mode: "product_pricing" })).length, 1);

await renameSavedReport(MOCK_REPORT.id, "Renamed Acme Report");
assert.equal((await getSavedReport(MOCK_REPORT.id))?.doc.report.title, "Renamed Acme Report");

const dup = await duplicateSavedReport(MOCK_REPORT.id);
assert.equal(dup.ok, true);
if (dup.ok) assert.notEqual(dup.record.id, MOCK_REPORT.id);

// Importing backup with colliding ID must NOT overwrite the renamed report
const imp = await importReportBackup(jsonText);
assert.equal(imp.ok, true);
if (imp.ok) {
  assert.equal(imp.collided, true);
  assert.notEqual(imp.record.id, MOCK_REPORT.id);
}
assert.equal((await getSavedReport(MOCK_REPORT.id))?.title, "Renamed Acme Report", "Existing report never silently overwritten");
assert.equal((await listSavedReports()).length, 3);

if (dup.ok) await deleteSavedReport(dup.record.id);
assert.equal((await listSavedReports()).length, 2);

// 7. Local settings persistence (with minimal window.localStorage shim in Node)
const store = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  },
};
saveSettings({ defaultMode: "competitor", defaultDepth: "deep", defaultTemplate: "editorial", defaultTone: "Executive" });
const loadedPrefs = loadSettings();
assert.equal(loadedPrefs.defaultMode, "competitor");
assert.equal(loadedPrefs.defaultDepth, "deep");
assert.equal(loadedPrefs.defaultTemplate, "editorial");
assert.equal(loadedPrefs.defaultTone, "Executive");

resetLocalDbForTest();
console.log("phase5 validation OK");
