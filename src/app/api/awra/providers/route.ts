import { BUDGETS } from "@/lib/awra/modes";
import { env, preferredAiProvider, providerStatuses } from "@/lib/awra/server/env";

export const dynamic = "force-dynamic";

// Configuration summary only: zero secrets, zero live external API calls.
export function GET() {
  return Response.json({
    freeTierOnly: env.freeTierOnly(),
    liveResearchEnabled: env.liveResearchEnabled(),
    accessTokenRequired: !!env.accessToken(),
    preferredAiProvider: preferredAiProvider(),
    budgets: BUDGETS,
    providers: providerStatuses(),
  });
}
