import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "policy-gate",
    entrypoint: "src/server.ts",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/agents/*"] },
    // The Agents SDK finds the agent and the Workflow through these bindings.
    env: {
      // Workers AI has no local version, so model calls go to your Cloudflare account.
      AI: bindings.ai({ dev: { remote: true } }),
      PolicyAgent: bindings.durableObject({ worker: "policy-gate", exportName: "PolicyAgent" }),
      ROLLOUT: bindings.workflow({ name: "policy-rollout", worker: "policy-gate", exportName: "RolloutWorkflow" }),
    },
    exports: {
      PolicyAgent: exports.durableObject({ storage: "sqlite" }),
      RolloutWorkflow: exports.workflow({ name: "policy-rollout" }),
    },
  },
});
