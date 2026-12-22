import type { McpServer } from "@modelcontextprotocol/server";
import { missionOutputPath, requireMissionProject } from "../mission-output.js";
import { z } from "zod";
import { productionPlanSchema } from "../production/schema.js";
import {
  createProduction,
  generateProduction,
  reviseProduction,
  validateProduction,
  captureProductionEvidence,
  inspectProduction,
} from "../production/workflow.js";
import { scenarioSchema } from "../scenario/engine.js";
import { requireSession } from "../miz/sessions.js";
import { buildResult } from "./format.js";
const projectDir = z.string().min(1),
  revision = z.number().int().min(1).max(9999),
  expectedRevision = z.number().int().min(0).max(9998),
  notes = z.string().min(1).max(10000);
const mutation = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const result = (value: unknown) => buildResult(JSON.stringify(value), value as Record<string, unknown>);
export function registerProductionTools(server: McpServer) {
  server.registerTool(
    "dcs_production_create",
    {
      description:
        "Start a mission project in a new folder that keeps the goal, assumptions, planned checks, every version and the test evidence together. The plan is immutable; output revisions never overwrite source missions. Read dcs://skills/mission-production first.",
      inputSchema: z.object({ outputDir: projectDir, plan: productionPlanSchema }).strict(),
      annotations: mutation,
    },
    async (a) => {
      return result(await createProduction(await missionOutputPath(a.outputDir, false), a.plan));
    },
  );
  server.registerTool(
    "dcs_production_generate",
    {
      description:
        "Build a numbered version of a project's mission from a structured scenario and check it offline; a version is never changed afterwards. expectedRevision must match the project head (0 initially). Embeds a unique revision marker and returns the exact file path/hash. No DCS run or flight pass is implied.",
      inputSchema: z.object({ projectDir, specification: scenarioSchema, expectedRevision, notes }).strict(),
      annotations: mutation,
    },
    async (a) => {
      return result(await generateProduction(await requireMissionProject(a.projectDir), a.specification, a.expectedRevision, a.notes));
    },
  );
  server.registerTool(
    "dcs_production_revise",
    {
      description:
        "Save an edited mission as the project's next numbered version, with notes. Initially imports an unmarked session into a planned project; otherwise session must come from the current project revision. Old mission files/evidence stay preserved; new revision starts with no flight evidence. Does not mutate the editing session.",
      inputSchema: z.object({ projectDir, sessionId: z.string().min(1), expectedRevision, notes }).strict(),
      annotations: mutation,
    },
    async (a) => {
      return result(
        await reviseProduction(await requireMissionProject(a.projectDir), requireSession(a.sessionId), a.expectedRevision, a.notes),
      );
    },
  );
  server.registerTool(
    "dcs_production_validate",
    {
      description:
        "Re-check a saved project version and record the result. Refuses changed mission bytes or changed acceptance plan. Does not execute Lua or establish runtime playability.",
      inputSchema: z.object({ projectDir, revision }).strict(),
      annotations: mutation,
    },
    async (a) => {
      return result(await validateProduction(a.projectDir, a.revision));
    },
  );
  server.registerTool(
    "dcs_production_capture",
    {
      description:
        "Record evidence from a flight of an exact project version while DCS is running: mission identity, groups, flags, events and the matching log lines. Saves immutable digest-bound evidence and evaluates only declared criteria. Manual/qualitative checks remain unknown. No raw Lua, DCS launch, mission load or simulator write; does write local evidence files. Mission name/log marker/local hash correlation is not simulator byte attestation.",
      inputSchema: z
        .object({
          projectDir,
          revision,
          logPath: z.string().min(1).optional(),
          host: z.string().min(1).default("127.0.0.1"),
          port: z.number().int().min(1).max(65535).default(8899),
        })
        .strict(),
      annotations: { ...mutation, openWorldHint: true },
    },
    async (a) => {
      return result(await captureProductionEvidence(a.projectDir, a.revision, a));
    },
  );
  server.registerTool(
    "dcs_production_status",
    {
      description:
        "Show where a mission project stands: current version, saved file, checks, evidence so far and what to do next. Stages distinguish planned, validation_failed, flight_pending, evidence_partial and declared_checks_observed. No universal mission-ready claim is inferred.",
      inputSchema: z.object({ projectDir }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (a) => {
      return result(await inspectProduction(a.projectDir));
    },
  );
}
