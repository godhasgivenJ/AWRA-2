import { modeDef, resolveReportLengthSpec } from "../modes.ts";
import type {
  Block,
  EvidenceMatrixEntry,
  Plan,
  QualityGateResult,
  Report,
} from "../schema.ts";
import { classifySourceOwnership, detectInvalidContent, type ResearchSource } from "./source.ts";
import type { Passage } from "./evidence.ts";

export const QUALITY_GATE_THRESHOLD = 80;

const GENERIC_FLUFF_RE =
  /\b(?:focuses on innovation,?\s+quality|emphasizes innovation,?\s+collaboration|committed to excellence|world-class solutions?|cutting-edge technology|industry-leading innovation|seamless experience for all users|empowering businesses to succeed|delivering unparalleled value|holistic approach to customer satisfaction)\b/gi;
const RAW_URL_RE = /https?:\/\/[^\s)>"']+/gi;
const YEAR_RE = /\b(?:19[5-9]\d|20[0-3]\d)\b/g;
const CURRENCY_NUM_RE = /(?:US\$|\$|€|£|₹)\s?\d[\d,.]*/g;
const STOP_WORDS = new Set(
  "the and for with that this from your have will are what which about into their there them they been more than also such only other some very when where while its our can not all any across using through".split(
    " ",
  ),
);

function contentTokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !STOP_WORDS.has(w));
}

/** Substantive report body text ONLY (strictly excludes TOC, bibliography, methodology, and limitations). */
export function extractSubstantiveBodyText(report: Pick<Report, "executiveSummary" | "keyFindings" | "sections">): string {
  const parts: string[] = [report.executiveSummary.text, ...report.keyFindings.map((k) => k.text)];
  for (const s of report.sections) {
    parts.push(s.heading);
    for (const b of s.blocks) {
      if ("text" in b) parts.push(b.text);
      else if ("items" in b) parts.push(...b.items.map((i) => i.text));
      else if (b.type === "table") parts.push(...b.columns, ...b.rows.flat());
      else if (b.type === "chart") parts.push(b.title, ...b.data.map((d) => `${d.label} ${d.value}`));
    }
  }
  return parts.join("\n");
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function blockWordCount(blocks: Block[]): number {
  const parts: string[] = [];
  for (const b of blocks) {
    if ("text" in b) parts.push(b.text);
    else if ("items" in b) parts.push(...b.items.map((i) => i.text));
    else if (b.type === "table") parts.push(...b.columns, ...b.rows.flat());
    else if (b.type === "chart") parts.push(b.title, ...b.data.map((d) => `${d.label} ${d.value}`));
  }
  return countWords(parts.join(" "));
}

function normalizeHeading(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function headingMatches(planned: string, actual: string): boolean {
  const a = normalizeHeading(planned);
  const b = normalizeHeading(actual);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const aWords = a.split(" ").filter((w) => w.length >= 4);
  const bWords = new Set(b.split(" ").filter((w) => w.length >= 4));
  const overlap = aWords.filter((w) => bWords.has(w)).length;
  return overlap >= Math.min(2, aWords.length);
}

/**
 * Strict internal Report Quality Gate (100-point rubric + 9 separated diagnostic dimensions + mandatory failures).
 * Separates evidence collection from final report coverage, structural citation checks from heuristic claim-to-excerpt
 * support, and source ownership from source authority. Never presented as a probability of factual correctness.
 */
export function evaluateReportQualityGate(params: {
  report: Report;
  plan: Plan;
  sources: ResearchSource[];
  passages: Passage[];
  evidenceMatrix: EvidenceMatrixEntry[];
  truncatedOutput?: boolean;
}): QualityGateResult {
  const { report, plan, sources, passages, evidenceMatrix, truncatedOutput } = params;
  const fullText = extractSubstantiveBodyText(report);
  const fullTextLow = fullText.toLowerCase();
  const wordCount = countWords(fullText);
  const lengthSpec = resolveReportLengthSpec(report.reportLength, report.customLength);
  const targetEntities = plan.targetEntities ?? [];
  const entityNames = new Set(targetEntities.flatMap((te) => [te.name.toLowerCase(), ...te.terms.map((t) => t.toLowerCase())]));

  const passedChecks: string[] = [];
  const failedChecks: string[] = [];
  const mandatoryFailures: string[] = [];
  const affectedObjectives: string[] = [];
  const missingSections: string[] = [];
  const missingEvidence: string[] = [];
  const unusedEvidenceHighlights: string[] = [];
  const recommendedActions: string[] = [];

  const sourceById = new Map(report.sources.map((s) => [s.id, s]));
  const rawSourceById = new Map(sources.map((s) => [s.id, s]));
  const knownUrlSet = new Set(
    report.sources.flatMap((s) => [s.url.toLowerCase().replace(/\/+$/, ""), s.canonicalUrl.toLowerCase().replace(/\/+$/, "")]),
  );

  // =========================================================================
  // 1. FACTUAL GROUNDING (25 pts — deterministic URL/excerpt/numeric + heuristic claim support)
  // =========================================================================
  let groundingScore = 25;

  const proseUrls = (fullText.match(RAW_URL_RE) ?? []).map((u) => u.replace(/[.,;]+$/, "").toLowerCase().replace(/\/+$/, ""));
  const fabricatedUrls = proseUrls.filter((u) => !knownUrlSet.has(u) && !plan.sites.some((s) => s.toLowerCase().replace(/\/+$/, "") === u));
  if (fabricatedUrls.length > 0) {
    groundingScore -= 15;
    mandatoryFailures.push(`FABRICATED_SOURCE_URL: Report prose contains uncollected URL(s): ${fabricatedUrls.slice(0, 3).join(", ")}`);
    failedChecks.push("Prose contains URL(s) not present in collected sources");
  } else {
    passedChecks.push("Zero fabricated source URLs detected in report prose");
  }

  const factClaims = report.claims.filter((c) => c.kind === "fact");
  const unverifiedFactClaims = factClaims.filter((c) => c.status === "UNVERIFIED" || c.excerpts.length === 0 || c.sourceIds.length === 0);
  if (unverifiedFactClaims.length > 0) {
    groundingScore -= Math.min(12, unverifiedFactClaims.length * 4);
    mandatoryFailures.push(`UNSUPPORTED_MATERIAL_CLAIM: ${unverifiedFactClaims.length} factual claim(s) lack supporting source excerpts`);
    failedChecks.push(`${unverifiedFactClaims.length} material factual claim(s) are unsupported`);
  } else if (factClaims.length > 0) {
    passedChecks.push(`All ${factClaims.length} factual claims link to retrieved source excerpts`);
  } else if (passages.length > 0) {
    groundingScore -= 12;
    failedChecks.push("No grounded factual claims produced despite available evidence");
  }

  // Deterministic numeric/year match + heuristic claim-to-excerpt topical support check
  let numericMismatches = 0;
  let weakClaimSupport = 0;
  for (const c of report.claims) {
    if (!c.excerpts.length) continue;
    const excerptHay = c.excerpts.map((e) => e.text).join(" ");
    const excerptLow = excerptHay.toLowerCase();

    if (c.kind === "fact") {
      const claimYears = c.text.match(YEAR_RE) ?? [];
      YEAR_RE.lastIndex = 0;
      const claimMoney = c.text.match(CURRENCY_NUM_RE) ?? [];
      CURRENCY_NUM_RE.lastIndex = 0;
      const missingYear = claimYears.some((y) => !excerptHay.includes(y));
      const missingMoney = claimMoney.some((m) => !excerptLow.replace(/\s+/g, "").includes(m.replace(/\s+/g, "").toLowerCase()));
      if (missingYear || missingMoney) numericMismatches++;
    }

    // Heuristic topical overlap: excluding entity name, does the cited excerpt share meaningful content words with the claim?
    const cTokens = contentTokens(c.text).filter((w) => !entityNames.has(w));
    const eTokenSet = new Set(contentTokens(excerptHay));
    if (cTokens.length >= 4) {
      const overlap = cTokens.filter((w) => eTokenSet.has(w)).length;
      if (overlap / cTokens.length < 0.16) weakClaimSupport++;
    }
  }
  if (numericMismatches > 0) {
    groundingScore -= Math.min(8, numericMismatches * 2.5);
    failedChecks.push(`${numericMismatches} claim(s) contain years or currency figures not verbatim in their cited excerpts`);
  } else if (factClaims.length > 0) {
    passedChecks.push("Claim years and currency figures match their cited excerpts");
  }
  if (weakClaimSupport > 0) {
    groundingScore -= Math.min(6, weakClaimSupport * 1.5);
    failedChecks.push(`${weakClaimSupport} claim(s) have weak lexical/topical alignment with their cited excerpts (heuristic check)`);
  }
  groundingScore = Math.max(0, Math.round(groundingScore * 10) / 10);

  // =========================================================================
  // 2. RESEARCH OBJECTIVE & SECTION COVERAGE (20 pts — deterministic)
  // =========================================================================
  let coverageScore = 20;
  const activeObjectives = (plan.objectives ?? []).filter((o) => !o.removed);
  const modeDefaults = modeDef(plan.mode).objectives;
  const hasUserAdded = activeObjectives.some((o) => o.source === "user_added");
  const modeDefaultCount = activeObjectives.filter((o) => o.source === "mode_default" || o.source === "user_edited").length;
  const expectedMinDefaults = Math.min(3, modeDefaults.length);

  if (hasUserAdded && modeDefaultCount < expectedMinDefaults && (plan.objectives?.length ?? 0) > 0 && !plan.objectives?.some((o) => o.removed)) {
    coverageScore -= 15;
    mandatoryFailures.push("OBJECTIVE_PLAN_COLLAPSE: User-added objective replaced original mode objectives instead of merging");
    failedChecks.push("Original mode objectives were not preserved alongside user-added objective");
  } else {
    passedChecks.push(`Research plan preserved ${activeObjectives.length || plan.topics.length} active objective(s)`);
  }

  const supportedEntries = evidenceMatrix.filter((m) => m.passageIds.length > 0);
  const uncoveredEntries = evidenceMatrix.filter((m) => m.passageIds.length === 0);
  let coveredInReport = 0;
  let totalQuestions = 0;
  let answeredQuestionsInReport = 0;

  for (const entry of supportedEntries) {
    const mappedSections = entry.sectionMapping.length ? entry.sectionMapping : [];
    const hasMappedSection = mappedSections.some((ms) => report.sections.some((rs) => headingMatches(ms, rs.heading)));
    const keyTerms = contentTokens(entry.objective.replace(/^[^:]{2,32}:\s*/, "")).filter((w) => !entityNames.has(w));
    const termHits = keyTerms.filter((t) => fullTextLow.includes(t)).length;
    const hasCitationFromEntry = report.claims.some((c) => c.sourceIds.some((sid) => entry.sourceIds.includes(sid)));

    // Require BOTH mapped section (when one exists) OR strong textual + citation coverage
    if ((mappedSections.length ? hasMappedSection : true) && (hasMappedSection || (termHits >= Math.min(2, keyTerms.length) && hasCitationFromEntry))) {
      coveredInReport++;
    } else {
      affectedObjectives.push(entry.objective);
    }

    for (const q of entry.questions) {
      totalQuestions++;
      const qTerms = contentTokens(q).filter((w) => !entityNames.has(w));
      const qHits = qTerms.filter((t) => fullTextLow.includes(t)).length;
      if (qTerms.length === 0 || qHits >= Math.min(2, qTerms.length)) answeredQuestionsInReport++;
    }
  }

  for (const entry of uncoveredEntries) {
    missingEvidence.push(entry.objective);
    totalQuestions += entry.questions.length;
    const disclosed =
      report.missingInformation.some((mi) => {
        const w = contentTokens(entry.objective);
        return w.some((t) => mi.toLowerCase().includes(t));
      }) || report.limitations.some((l) => /limited coverage|missing|unavailable/i.test(l));
    if (!disclosed && entry.priority === "high") {
      affectedObjectives.push(`${entry.objective} (uncovered and not disclosed in missingInformation)`);
    }
  }

  const sectionsWithEvidence = new Set<string>();
  for (const entry of supportedEntries) {
    for (const sec of entry.sectionMapping) sectionsWithEvidence.add(sec);
  }
  const omittedBackedSections: string[] = [];
  for (const plannedSec of plan.sections) {
    const present = report.sections.some((rs) => headingMatches(plannedSec, rs.heading));
    if (!present) {
      const backedByMatrix = [...sectionsWithEvidence].some((s) => headingMatches(s, plannedSec));
      const explicitlyMissing = report.missingInformation.some((mi) => headingMatches(plannedSec, mi));
      if (backedByMatrix) {
        missingSections.push(plannedSec);
        if (!explicitlyMissing) omittedBackedSections.push(plannedSec);
      } else if (supportedEntries.length >= 3 && !explicitlyMissing) {
        missingSections.push(plannedSec);
      }
    }
  }

  const objRatio = supportedEntries.length > 0 ? coveredInReport / supportedEntries.length : 1;
  const secRatio = plan.sections.length > 0 ? (plan.sections.length - omittedBackedSections.length) / plan.sections.length : 1;
  // Combine objective coverage (12 pts) + final section coverage (8 pts) — NEVER award 20/20 when an evidence-backed section is omitted!
  coverageScore = Math.min(coverageScore, Math.round((objRatio * 12 + secRatio * 8) * 10) / 10);

  const hasMultiSourceEvidence = (sources.length >= 2 || report.sources.length >= 2) && (passages.length >= 4 || report.claims.length >= 4);

  // Mode-specific mandatory section validation (prevents incomplete reports like SWOT missing Opportunities/Threats from passing!)
  const hasHeadingLike = (re: RegExp) => report.sections.some((rs) => re.test(rs.heading));
  const modeMandatoryMissing: string[] = [];
  if (plan.mode === "swot") {
    if (!hasHeadingLike(/\bstrengths?\b/i)) modeMandatoryMissing.push("Strengths");
    if (!hasHeadingLike(/\bweaknesses?\b/i)) modeMandatoryMissing.push("Weaknesses");
    if (!hasHeadingLike(/\bopportunit(?:y|ies)\b/i)) modeMandatoryMissing.push("Opportunities");
    if (!hasHeadingLike(/\bthreats?\b/i)) modeMandatoryMissing.push("Threats");
  } else if (plan.mode === "competitor" && report.sources.length >= 1) {
    if (!hasHeadingLike(/\b(competit|alternat|rival|comparison)\b/i)) {
      modeMandatoryMissing.push("Relevant Competitors");
    }
  } else if (plan.mode === "company_profile" && hasMultiSourceEvidence) {
    if (!hasHeadingLike(/\b(overview|profile)\b/i)) modeMandatoryMissing.push("Company Overview");
    if (!hasHeadingLike(/\b(product|service|offering|platform)\b/i)) modeMandatoryMissing.push("Products and Services");
  } else if (plan.mode === "trust" && report.sources.length >= 1) {
    if (!hasHeadingLike(/\b(ownership|credibility|transparency)\b/i)) modeMandatoryMissing.push("Website Ownership / Publisher Credibility");
    if (!hasHeadingLike(/\b(risk|limitation|assessment|reputation)\b/i)) modeMandatoryMissing.push("Risks and Limitations / Overall Assessment");
  }

  if (modeMandatoryMissing.length > 0) {
    coverageScore -= Math.min(14, modeMandatoryMissing.length * 4.5);
    mandatoryFailures.push(
      `MANDATORY_MODE_SECTION_MISSING: ${plan.modeLabel} omitted required section(s): ${modeMandatoryMissing.join(", ")}`,
    );
    failedChecks.push(`${plan.modeLabel} missing mandatory section(s): ${modeMandatoryMissing.join(", ")}`);
    for (const ms of modeMandatoryMissing) {
      if (!missingSections.includes(ms)) missingSections.push(ms);
    }
    recommendedActions.push(`Generate or recover missing ${plan.modeLabel} section(s): ${modeMandatoryMissing.join(", ")}`);
  }

  if (hasMultiSourceEvidence && supportedEntries.length >= 3 && report.sections.length <= 1) {
    mandatoryFailures.push(
      `SILENT_SECTION_OMISSION: Only ${report.sections.length} substantive section generated despite ${supportedEntries.length} evidence-backed objectives`,
    );
    failedChecks.push(`Report collapsed to ${report.sections.length} section(s) while ${supportedEntries.length} objectives had evidence`);
    recommendedActions.push("Recover missing evidence-backed sections using existing collected passages");
  } else if (hasMultiSourceEvidence && omittedBackedSections.length >= 1) {
    mandatoryFailures.push(
      `SILENT_SECTION_OMISSION: ${omittedBackedSections.length} evidence-backed planned section(s) silently omitted (${omittedBackedSections.slice(0, 3).join(", ")})`,
    );
    failedChecks.push(`${omittedBackedSections.length} evidence-backed planned section(s) omitted without disclosure: ${omittedBackedSections.join(", ")}`);
    recommendedActions.push(`Generate continuation batch for omitted sections: ${omittedBackedSections.slice(0, 4).join(", ")}`);
  } else if (modeMandatoryMissing.length === 0 && objRatio >= 0.8 && missingSections.length === 0) {
    passedChecks.push(`Covered ${coveredInReport}/${supportedEntries.length} evidence-backed objectives and all planned sections`);
  } else if (!hasMultiSourceEvidence && modeMandatoryMissing.length === 0) {
    passedChecks.push(`Sparse evidence (${report.sources.length} source(s)); avoided fabricating unsupported sections`);
  } else if (missingSections.length > 0 && modeMandatoryMissing.length === 0) {
    failedChecks.push(`${missingSections.length} planned section(s) omitted (${missingSections.slice(0, 3).join(", ")})`);
  }
  coverageScore = Math.max(0, Math.round(coverageScore * 10) / 10);

  // =========================================================================
  // 3. SOURCE RELEVANCE, OWNERSHIP & AUTHORITY (15 pts — deterministic)
  // =========================================================================
  let ownershipScore = 15;
  let sampleRepoCount = 0;
  let suspiciousCitedCount = 0;
  let lowAuthorityCitedCount = 0;
  const badOwnerSources = [];
  const mislabelledThirdParty = [];
  const invalidSourcesIncluded = [];

  const citedSourceIds = new Set(report.claims.flatMap((c) => c.sourceIds));
  for (const s of report.sources) {
    const raw = rawSourceById.get(s.id);
    // Re-evaluate via canonical classifier so offline replay of legacy reports catches newly classified issues too!
    const liveCls = classifySourceOwnership(s.canonicalUrl || s.url, targetEntities, {
      title: s.title,
      snippet: raw?.text?.slice(0, 400) ?? s.excerpts.join(" ").slice(0, 400),
    });
    const ownership = s.ownership ?? liveCls.ownership;
    const docPurpose = s.documentPurpose ?? raw?.documentPurpose ?? liveCls.documentPurpose;
    const authTier = s.authorityTier ?? raw?.authorityTier ?? liveCls.authorityTier;
    const isCited = Boolean(s.cited) || citedSourceIds.has(s.id);

    if (ownership === "USER_GENERATED_REPOSITORY" || s.relevanceOutcome === "OFF_TOPIC") {
      badOwnerSources.push(s);
    }
    if (docPurpose === "sample_or_template_repo" && isCited) {
      sampleRepoCount++;
    }
    if (
      (ownership === "THIRD_PARTY_REPORTING" ||
        ownership === "THIRD_PARTY_ANALYSIS" ||
        ownership === "CUSTOMER_REVIEW" ||
        ownership === "PARTNER_OR_VENDOR") &&
      (s.statementClass === "official" || s.type === "official_website")
    ) {
      mislabelledThirdParty.push(s);
    }
    if (authTier === "suspicious" && isCited) suspiciousCitedCount++;
    if (authTier === "low" && isCited) lowAuthorityCitedCount++;

    if (
      s.relevanceOutcome === "INVALID_CONTENT" ||
      detectInvalidContent({
        title: s.title,
        text: raw?.text ?? s.excerpts.join("\n"),
        url: s.url,
        completeness: s.completeness,
      }).invalid
    ) {
      invalidSourcesIncluded.push(s);
    }
  }

  if (badOwnerSources.length > 0 || mislabelledThirdParty.length > 0) {
    ownershipScore -= 10;
    mandatoryFailures.push(
      `INVALID_SOURCE_OWNERSHIP: ${badOwnerSources.length} off-topic/user-repo source(s) and ${mislabelledThirdParty.length} misclassified third-party official source(s)`,
    );
    failedChecks.push("Invalid source ownership classification detected in report sources");
  }
  if (sampleRepoCount > 0) {
    ownershipScore -= 6;
    mandatoryFailures.push(
      `SAMPLE_REPO_AS_CORPORATE_STRATEGY: ${sampleRepoCount} sample/template/skill repository file(s) cited as corporate evidence`,
    );
    failedChecks.push(`${sampleRepoCount} generic sample/skill repository file(s) cited in synthesis`);
  }
  if (suspiciousCitedCount > 0) {
    ownershipScore -= Math.min(7, suspiciousCitedCount * 3);
    mandatoryFailures.push(
      `SUSPICIOUS_SOURCE_INCLUDED: ${suspiciousCitedCount} suspicious/domain-mismatched low-authority source(s) cited in synthesis`,
    );
    failedChecks.push(`${suspiciousCitedCount} suspicious parasite-SEO or domain-mismatched source(s) cited`);
  }
  if (lowAuthorityCitedCount >= 3) {
    ownershipScore -= Math.min(3, (lowAuthorityCitedCount - 2) * 1);
    failedChecks.push(`Heavy reliance on ${lowAuthorityCitedCount} low-authority secondary aggregator source(s)`);
  }
  if (invalidSourcesIncluded.length > 0) {
    ownershipScore -= 10;
    mandatoryFailures.push(`INVALID_EVIDENCE_INCLUDED: ${invalidSourcesIncluded.length} dead/invalid page(s) included in bibliography`);
    failedChecks.push(`Dead or invalid page(s) found in report sources: ${invalidSourcesIncluded.map((s) => s.title).join(", ")}`);
  }
  if (badOwnerSources.length === 0 && mislabelledThirdParty.length === 0 && sampleRepoCount === 0 && suspiciousCitedCount === 0 && invalidSourcesIncluded.length === 0) {
    passedChecks.push("All report sources pass ownership, document-purpose, authority, and validity checks");
  }
  ownershipScore = Math.max(0, Math.round(ownershipScore * 10) / 10);

  // =========================================================================
  // 4. SPECIFICITY, EVIDENCE UTILIZATION & BODY DENSITY (15 pts — mixed)
  // =========================================================================
  let specificityScore = 15;
  const fluffMatches = fullText.match(GENERIC_FLUFF_RE)?.length ?? 0;
  if (fluffMatches >= 2) {
    specificityScore -= Math.min(4, fluffMatches * 1.5);
    failedChecks.push(`Detected ${fluffMatches} generic marketing boilerplate phrase(s)`);
  } else {
    passedChecks.push("Minimal generic marketing boilerplate detected");
  }

  const allPassageText = passages.length ? passages.map((p) => p.text).join("\n") : report.sources.flatMap((s) => s.excerpts).join("\n");
  const hasReviewSources =
    sources.some((s) => s.ownership === "CUSTOMER_REVIEW") ||
    report.sources.some((s) => s.ownership === "CUSTOMER_REVIEW" || s.type === "independent_review");
  const concreteChecks: { label: string; presentInEvidence: boolean; usedInReport: boolean }[] = [
    {
      label: "Founding / founder details",
      presentInEvidence: /\b(founded|founder|co-founder|established)\b/i.test(allPassageText),
      usedInReport: /\b(founded|founder|co-founder|established)\b/i.test(fullText),
    },
    {
      label: "Brand guideline / visual identity specifics",
      presentInEvidence: /\b(brand guidelines?|logo|wordmark|typography|mascot|color palette|invertocat)\b/i.test(allPassageText),
      usedInReport: /\b(brand guidelines?|logo|wordmark|typography|mascot|color|palette|visual|invertocat)\b/i.test(fullText),
    },
    {
      label: "Pricing / currency figures",
      presentInEvidence: CURRENCY_NUM_RE.test(allPassageText),
      usedInReport: CURRENCY_NUM_RE.test(fullText),
    },
    {
      label: "Customer review platform feedback",
      presentInEvidence: hasReviewSources,
      usedInReport: /\b(trustpilot|g2|capterra|trustradius|product\s?hunt|glassdoor|softwarefinder|softwaresuggest|softwarereviews|review platform|verified reviews)\b/i.test(fullText),
    },
  ];
  CURRENCY_NUM_RE.lastIndex = 0;

  for (const ck of concreteChecks) {
    if (ck.presentInEvidence && !ck.usedInReport) {
      unusedEvidenceHighlights.push(ck.label);
      specificityScore -= 2.5;
    }
  }
  if (unusedEvidenceHighlights.length > 0) {
    failedChecks.push(`Retrieved evidence underutilized: ${unusedEvidenceHighlights.join(", ")}`);
    recommendedActions.push(`Incorporate retrieved evidence for: ${unusedEvidenceHighlights.join(", ")}`);
  } else {
    passedChecks.push("High-value retrieved evidence categories utilized in report");
  }

  const richEvidenceAvailable =
    (passages.length >= 8 || report.claims.length >= 12) &&
    (sources.length >= 3 || report.sources.length >= 3) &&
    supportedEntries.length >= 4;
  const severeLengthCollapse = richEvidenceAvailable && wordCount < Math.min(420, Math.floor(lengthSpec.minWords * 0.4));
  const moderateLengthShortfall = richEvidenceAvailable && !severeLengthCollapse && wordCount < Math.floor(lengthSpec.minWords * 0.85);

  if (severeLengthCollapse) {
    specificityScore -= 7;
    mandatoryFailures.push(
      `INCOMPLETE_REPORT_AS_COMPLETE: Generated only ${wordCount} substantive body words despite rich collected evidence (target ${lengthSpec.minWords}-${lengthSpec.maxWords} words)`,
    );
    failedChecks.push(`Severe length shortfall (${wordCount} body words vs ${lengthSpec.minWords}-${lengthSpec.maxWords} target)`);
    recommendedActions.push("Expand under-developed or missing sections from existing evidence matrix");
  } else if (moderateLengthShortfall) {
    specificityScore -= 3;
    failedChecks.push(`Substantive body (${wordCount} words) fell short of ${lengthSpec.minWords}-${lengthSpec.maxWords} target despite rich evidence`);
    recommendedActions.push("Expand brief sections with concrete supported findings from evidence matrix");
  } else if (truncatedOutput && missingSections.length > 0) {
    specificityScore -= 4;
    mandatoryFailures.push("INCOMPLETE_REPORT_AS_COMPLETE: AI output was truncated before finishing planned sections");
    failedChecks.push("Output hit completion token limit with missing planned sections");
    recommendedActions.push("Run bounded continuation batch for truncated tail sections");
  } else {
    passedChecks.push(`Substantive body (${wordCount} words) is proportionate to available evidence`);
  }
  specificityScore = Math.max(0, Math.round(specificityScore * 10) / 10);

  // =========================================================================
  // 5. CITATION INTEGRITY & SUPPORT (10 pts — 5 structural + 5 claim support)
  // =========================================================================
  let structuralCiteScore = 5;
  let brokenSourceRefs = 0;
  for (const c of report.claims) {
    for (const sid of c.sourceIds) {
      if (!sourceById.has(sid)) brokenSourceRefs++;
    }
  }
  const citations = report.citations ?? [];
  const maxSourceNum = report.sources.reduce((m, s) => Math.max(m, s.n), 0);
  const badCitationMap = citations.some((c) => !sourceById.has(c.sourceId)) || maxSourceNum !== report.sources.length;
  const snippetSources = report.sources.filter((s) => s.completeness === "search_snippet_only");
  const snippetDisclosed =
    snippetSources.length === 0 ||
    report.limitations.some((l) => /snippet/i.test(l)) ||
    report.claims.some((c) => c.limitations.some((l) => /snippet/i.test(l)));

  if (brokenSourceRefs > 0 || badCitationMap) {
    structuralCiteScore -= 4;
    failedChecks.push("Broken structural citation-to-source mapping detected");
  } else {
    passedChecks.push(`Structural citation links resolve (${citations.length} mapped, ${report.sources.length} total)`);
  }
  if (!snippetDisclosed) {
    structuralCiteScore -= 1;
    failedChecks.push("Snippet-only sources were not clearly disclosed in limitations");
  }

  let semanticCiteScore = 5;
  if (unverifiedFactClaims.length > 0) semanticCiteScore -= Math.min(3, unverifiedFactClaims.length * 1.5);
  if (weakClaimSupport > 0) semanticCiteScore -= Math.min(2.5, weakClaimSupport * 0.8);
  if (sampleRepoCount > 0) semanticCiteScore -= 1.5;
  // When user requested full inline citations, ensure substantive paragraph blocks actually carry inline citations
  if (report.citationStyle === "full" && report.sources.length > 0) {
    const proseBlocks = report.sections.flatMap((s) => s.blocks.filter((b) => b.type === "paragraph" && b.text.trim().length >= 50));
    const uncitedProse = proseBlocks.filter((b) => b.type === "paragraph" && b.cites.length === 0).length;
    if (proseBlocks.length >= 2 && uncitedProse > Math.floor(proseBlocks.length * 0.4)) {
      semanticCiteScore -= 1.5;
      failedChecks.push(`${uncitedProse}/${proseBlocks.length} substantive paragraph(s) lack inline citations under 'Fully cited' mode`);
    }
  }
  semanticCiteScore = Math.max(0, Math.round(semanticCiteScore * 10) / 10);

  const citationScore = Math.max(0, Math.round((Math.max(0, structuralCiteScore) + semanticCiteScore) * 10) / 10);

  // =========================================================================
  // 6. ANALYTICAL USEFULNESS (10 pts — heuristic)
  // =========================================================================
  let analyticalScore = 10;
  const headingNorms = report.sections.map((s) => normalizeHeading(s.heading));
  const dupHeadings = headingNorms.length - new Set(headingNorms).size;
  if (dupHeadings > 0) {
    analyticalScore -= Math.min(4, dupHeadings * 2);
    failedChecks.push(`${dupHeadings} duplicate section heading(s) detected`);
  }

  // Penalize false/degenerate conflicts displayed in report (e.g. identical values shown as a conflict!)
  const degenerateConflicts = report.conflicts.filter((c) => new Set(c.values.map((v) => v.value.trim().toLowerCase())).size < 2);
  if (degenerateConflicts.length > 0) {
    analyticalScore -= Math.min(3, degenerateConflicts.length * 2);
    failedChecks.push(`${degenerateConflicts.length} reported conflict(s) contain only identical values`);
  }

  if (report.conflicts.length > 0 && degenerateConflicts.length === 0) {
    const conflictsSurfaced =
      report.claims.some((c) => c.status === "CONFLICTING") ||
      /\b(disagree|conflict|differ|whereas|however|alternatively)\b/i.test(fullText);
    if (!conflictsSurfaced) {
      analyticalScore -= 2.5;
      failedChecks.push("Detected source conflicts were not transparently reflected in report claims/narrative");
    } else {
      passedChecks.push("Conflicting evidence preserved transparently across sources");
    }
  }

  if (hasReviewSources && report.sections.length > 0) {
    const namesPlatform = /\b(trustpilot|g2|capterra|trustradius|product\s?hunt|glassdoor|softwarefinder|softwaresuggest|softwarereviews|review platform)\b/i.test(fullText);
    if (!namesPlatform) {
      analyticalScore -= 2.5;
      failedChecks.push("Customer review feedback lacks explicit review-platform attribution");
    }
  }

  // SWOT analytical structure check: encourage a structured 4-quadrant matrix/table when all 4 quadrants exist
  if (plan.mode === "swot" && modeMandatoryMissing.length === 0 && report.sections.length >= 4) {
    const hasSwotMatrix =
      report.sections.some((s) => /\bmatrix\b/i.test(s.heading)) ||
      report.sections.some((s) => s.blocks.some((b) => b.type === "table"));
    if (!hasSwotMatrix) {
      analyticalScore -= 1.5;
      failedChecks.push("SWOT report lacks a structured SWOT Summary Matrix table");
    }
  }

  // Thin 1-paragraph section check on Standard+ reports with rich evidence
  const thinSections = report.sections.filter((s) => blockWordCount(s.blocks) < 65).length;
  if (richEvidenceAvailable && lengthSpec.minWords >= 1_000 && thinSections >= Math.ceil(report.sections.length * 0.4)) {
    analyticalScore -= 2;
    failedChecks.push(`${thinSections}/${report.sections.length} section(s) are very brief (<65 words) despite rich collected evidence`);
  }
  analyticalScore = Math.max(0, Math.round(analyticalScore * 10) / 10);

  // =========================================================================
  // 7. STRUCTURE & READABILITY (5 pts — deterministic)
  // =========================================================================
  let structureScore = 5;
  if (!report.executiveSummary.text.trim()) {
    structureScore -= 2;
    failedChecks.push("Missing executive summary");
  }
  if (report.keyFindings.length === 0 && report.sections.length > 0) {
    structureScore -= 1;
    failedChecks.push("No key findings extracted");
  }
  const emptySections = report.sections.filter((s) => blockWordCount(s.blocks) < 12).length;
  if (emptySections > 0) {
    structureScore -= Math.min(2, emptySections);
    failedChecks.push(`${emptySections} section(s) have minimal or empty content`);
  }
  if (structureScore === 5) {
    passedChecks.push("Report structure (executive summary, key findings, substantive sections) is well-formed");
  }
  structureScore = Math.max(0, Math.round(structureScore * 10) / 10);

  const rawTotalScore =
    Math.round((groundingScore + coverageScore + ownershipScore + specificityScore + citationScore + analyticalScore + structureScore) * 10) / 10;
  // A report consisting strictly of search-result snippets (0 full pages read) must never be awarded a comprehensive PASS!
  const allSnippetOnly = report.sources.length > 0 && snippetSources.length === report.sources.length;
  if (allSnippetOnly) {
    failedChecks.push(`All ${report.sources.length} source(s) are search snippets only (0 full webpages read); coverage is limited`);
    recommendedActions.push("Retrieve accessible full-text official or independent pages before treating analysis as comprehensive");
  }
  // A report with mandatory integrity failures must never display a deceptively high numeric score.
  const mandatoryCap =
    mandatoryFailures.length === 0
      ? allSnippetOnly
        ? 74
        : 100
      : mandatoryFailures.length === 1
        ? 72
        : mandatoryFailures.length === 2
          ? 62
          : Math.max(25, 58 - (mandatoryFailures.length - 3) * 8);
  const totalScore = Math.min(rawTotalScore, mandatoryCap);

  const passed = mandatoryFailures.length === 0 && !allSnippetOnly && totalScore >= QUALITY_GATE_THRESHOLD;
  const verdict: QualityGateResult["verdict"] = passed
    ? "PASS"
    : mandatoryFailures.length >= 2 || totalScore < 65
      ? "FAILED"
      : "PARTIAL";

  // Separated 9 diagnostic dimensions (never conflating evidence collected vs answered questions vs structural links!)
  const matrixStrength = evidenceMatrix.length
    ? Math.round((supportedEntries.length / evidenceMatrix.length) * 100)
    : 100;
  const answeredPct = totalQuestions > 0 ? Math.round((answeredQuestionsInReport / totalQuestions) * 100) : 100;
  const sectionCovPct = plan.sections.length > 0 ? Math.round(((plan.sections.length - omittedBackedSections.length) / plan.sections.length) * 100) : 100;

  const dimensions: NonNullable<QualityGateResult["dimensions"]> = [
    { id: "evidence_coverage", label: "Evidence coverage (collected)", score: matrixStrength, maxScore: 100, method: "deterministic", summary: `${supportedEntries.length}/${evidenceMatrix.length} objectives have collected evidence` },
    { id: "answered_questions", label: "Answered research questions", score: answeredPct, maxScore: 100, method: "heuristic", summary: `${answeredQuestionsInReport}/${totalQuestions} objective questions addressed in report text` },
    { id: "section_coverage", label: "Final report section coverage", score: sectionCovPct, maxScore: 100, method: "deterministic", summary: `${report.sections.length} sections written; ${omittedBackedSections.length} evidence-backed planned section(s) omitted` },
    { id: "citation_structural", label: "Citation structural integrity", score: Math.round((Math.max(0, structuralCiteScore) / 5) * 100), maxScore: 100, method: "deterministic", summary: `${citations.length} mapped citations; ${brokenSourceRefs} broken ref(s)` },
    { id: "claim_support", label: "Claim-to-evidence support", score: Math.round((semanticCiteScore / 5) * 100), maxScore: 100, method: "heuristic", summary: `${unverifiedFactClaims.length} unverified fact(s), ${numericMismatches} numeric mismatch(es), ${weakClaimSupport} weak topical link(s)` },
    { id: "source_ownership", label: "Source ownership", score: badOwnerSources.length + mislabelledThirdParty.length + sampleRepoCount === 0 ? 100 : Math.max(0, 100 - (badOwnerSources.length + mislabelledThirdParty.length + sampleRepoCount) * 35), maxScore: 100, method: "deterministic", summary: `${badOwnerSources.length} user-repo/off-topic, ${sampleRepoCount} sample-repo, ${mislabelledThirdParty.length} mislabelled official` },
    { id: "source_authority", label: "Source authority", score: Math.max(0, 100 - suspiciousCitedCount * 35 - Math.max(0, lowAuthorityCitedCount - 1) * 10), maxScore: 100, method: "heuristic", summary: `${suspiciousCitedCount} suspicious cited, ${lowAuthorityCitedCount} low-authority cited` },
    { id: "evidence_utilization", label: "Evidence utilization", score: Math.max(0, 100 - unusedEvidenceHighlights.length * 25), maxScore: 100, method: "mixed", summary: unusedEvidenceHighlights.length ? `Underutilized: ${unusedEvidenceHighlights.join(", ")}` : "All key collected evidence categories utilized" },
    { id: "analytical_usefulness", label: "Analytical usefulness", score: Math.round((analyticalScore / 10) * 100), maxScore: 100, method: "heuristic", summary: `${wordCount} body words; ${thinSections} brief section(s); ${degenerateConflicts.length} degenerate conflict(s)` },
  ];

  return {
    passed,
    verdict,
    score: totalScore,
    threshold: QUALITY_GATE_THRESHOLD,
    disclaimer: "Internal deterministic and heuristic QA rubric; numerical score is NOT proof of report quality or factual probability.",
    categories: [
      { id: "factual_grounding", label: "Factual grounding", score: groundingScore, maxScore: 25, method: "mixed", summary: `${factClaims.length} factual claims (${unverifiedFactClaims.length} unverified, ${numericMismatches} numeric mismatches, ${weakClaimSupport} weak topical links)` },
      { id: "objective_coverage", label: "Research objective coverage", score: coverageScore, maxScore: 20, method: "deterministic", summary: `${coveredInReport}/${supportedEntries.length} objectives covered; ${omittedBackedSections.length} evidence-backed section(s) omitted` },
      { id: "source_ownership", label: "Source relevance and ownership", score: ownershipScore, maxScore: 15, method: "mixed", summary: `${report.sources.length} sources (${sampleRepoCount} sample-repo, ${suspiciousCitedCount} suspicious, ${invalidSourcesIncluded.length} invalid)` },
      { id: "specificity_density", label: "Specificity and information density", score: specificityScore, maxScore: 15, method: "mixed", summary: `${wordCount} substantive body words; ${unusedEvidenceHighlights.length} underutilized evidence category(s)` },
      { id: "citation_integrity", label: "Citation integrity", score: citationScore, maxScore: 10, method: "mixed", summary: `structural ${Math.max(0, structuralCiteScore)}/5 · claim support ${semanticCiteScore}/5` },
      { id: "analytical_usefulness", label: "Analytical usefulness", score: analyticalScore, maxScore: 10, method: "heuristic", summary: `${dupHeadings} duplicate headings; ${thinSections} brief section(s); ${degenerateConflicts.length} degenerate conflict(s)` },
      { id: "structure_readability", label: "Structure and readability", score: structureScore, maxScore: 5, method: "deterministic", summary: `${report.keyFindings.length} key findings; ${emptySections} empty section(s)` },
    ],
    dimensions,
    passedChecks,
    failedChecks,
    mandatoryFailures,
    affectedObjectives,
    missingSections,
    missingEvidence,
    unusedEvidenceHighlights,
    recommendedActions,
  };
}
