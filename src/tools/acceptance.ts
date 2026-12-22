import type { McpServer } from "@modelcontextprotocol/server";
import { missionOutputPath } from "../mission-output.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { generateAcceptancePackage, type Progress } from "../acceptance/package.js";
import { checkMission } from "../acceptance/checks.js";
import { collectAcceptance } from "../acceptance/collect.js";
import { buildResult } from "./format.js";
export function registerAcceptanceTools(server: McpServer) {
  type Job = { id: string; status: "running" | "complete" | "failed"; progress?: Progress; result?: unknown; error?: string };
  const jobs = new Map<string, Job>();
  server.registerTool(
    "dcs_acceptance_generate",
    {
      description:
        "Start building ten test missions and a Windows test kit, in a new folder, for checking this server's features in DCS by hand. Returns a process-local job id; poll dcs_acceptance_job. Never replaces existing output. Live DCS checks remain pending.",
      inputSchema: z.object({ outputDir: z.string().min(1) }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ outputDir }) => {
      if ([...jobs.values()].some((j) => j.status === "running"))
        throw new Error("An acceptance generation job is already running; poll it before starting another");
      if (jobs.size >= 20) jobs.delete(jobs.keys().next().value!);
      const job: Job = { id: randomUUID(), status: "running" };
      jobs.set(job.id, job);
      setImmediate(() => {
        missionOutputPath(outputDir, false)
          .then((destination) =>
            generateAcceptancePackage(destination, (p) => {
              job.progress = p;
            }),
          )
          .then(
            (result) => {
              job.result = result;
              job.status = "complete";
            },
            (e) => {
              job.error = (e as Error).message;
              job.status = "failed";
            },
          );
      });
      return buildResult(JSON.stringify(job), { ...job });
    },
  );
  server.registerTool(
    "dcs_acceptance_job",
    {
      description:
        "Check how far a dcs_acceptance_generate job has got. Jobs are not persisted across server restarts; generated files remain on disk. Up to twenty recent jobs retained.",
      inputSchema: z.object({ jobId: z.string().uuid() }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ jobId }) => {
      const job = jobs.get(jobId);
      if (!job) throw new Error("Unknown job id (possibly server restarted)");
      return buildResult(JSON.stringify(job), { ...job });
    },
  );
  server.registerTool(
    "dcs_acceptance_check",
    {
      description:
        "Check a saved .miz file without opening DCS: structure, routes, triggers, script syntax, media references and map. Does not execute mission Lua or verify AI behavior inside DCS.",
      inputSchema: z.object({ path: z.string().min(1) }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ path }) => {
      const report = await checkMission(path);
      return buildResult(JSON.stringify(report), report);
    },
  );
  server.registerTool(
    "dcs_acceptance_collect",
    {
      description:
        "Gather DCS logs and other evidence from a test flight into a new folder, and match them to the test mission. Optional operator results must identify all eight checks with notes/evidence. A pass is operator-attested, never automatic aircraft AI proof. Sources are preserved. Query dcs_runtime_inspect separately while DCS runs.",
      inputSchema: z
        .object({
          packageDir: z.string().min(1),
          scenarioId: z.string().min(1),
          logPath: z.string().min(1),
          outputDir: z.string().min(1),
          resultsPath: z.string().min(1).optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const report = await collectAcceptance(args);
      return buildResult(JSON.stringify(report), report);
    },
  );
}
