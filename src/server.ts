import { routeAgentRequest } from "agents";

export { PolicyAgent } from "./agent";
export { RolloutWorkflow } from "./workflow";

export default {
  async fetch(request, env) {
    return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
