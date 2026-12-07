import { BUDGETS } from "@/lib/awra/modes";
import {
  env,
  isServerlessRuntime,
  preferredAiProvider,
  providerStatuses,
  SERVER_INSTANCE_STARTED_AT,
} from "@/lib/awra/server/env";

export const dynamic = "force-dynamic";

// Configuration summary only: zero secrets, zero live external API calls.
export function GET() {
  return Response.json({
    freeTierOnly: env.freeTierOnly(),
    liveResearchEnabled: env.liveResearchEnabled(),
    accessTokenRequired: !!env.accessToken(),
    isServerless: isServerlessRuntime(),
    instanceStartedAt: SERVER_INSTANCE_STARTED_AT,
    preferredAiProvider: preferredAiProvider(),
    budgets: BUDGETS,
    providers: providerStatuses(),
  });
}
