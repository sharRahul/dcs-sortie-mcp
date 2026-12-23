/** Arguments every tool that writes AI tasks shares: one task, command or option, and when it runs. */
import { basename } from "node:path";
import { z } from "zod";
import type { ActionRequest } from "../miz/actions.js";
import { addResource } from "../miz/resources.js";
import type { MissionSession } from "../miz/sessions.js";
import { allocateDictKey } from "../miz/triggers.js";
import { assetBudget, readAsset } from "./read-asset.js";

const window = {
  flag: z.union([z.number().int().nonnegative(), z.string().min(1).max(200)]).optional().describe("Mission flag"),
  flagValue: z.boolean().optional().describe("false: while the flag is off"),
  timeSeconds: z.number().nonnegative().optional().describe("Seconds since the mission started"),
  lua: z.string().min(1).max(20000).optional().describe("Lua that returns true or false; run by DCS, never by this server"),
};
export const actionRequestFields = {
  action: z.string().min(1).describe("Task, command or option from dcs_list_waypoint_actions"),
  params: z.record(z.string(), z.unknown()).optional().describe("Its parameters; groupId and unitId may be names. TransmitMessage: file is a sound file on this PC, subtitle is plain text"),
  value: z.unknown().optional().describe("Options only: the setting"),
  startWhen: z.object({ ...window, probability: z.number().min(0).max(100).optional().describe("Chance in percent") }).strict().optional().describe("Skip the task unless this holds when the group reaches it"),
  stopWhen: z.object({ ...window, durationSeconds: z.number().nonnegative().optional(), lastWaypoint: z.number().int().positive().optional() }).strict().optional().describe("End the task as soon as this holds"),
  name: z.string().max(200).optional().describe("Label in the editor's task list"),
  enabled: z.boolean().optional().describe("false: keep it in the list, switched off"),
  key: z.string().max(100).optional().describe("Role task the editor files this under, e.g. CAP"),
  auto: z.boolean().optional().describe("Mark it as a task the editor adds for the group's role"),
};

/**
 * Run `work` with every TransmitMessage pointing at what DCS needs: the sound embedded in the mission and named by its
 * resource key, the subtitle in the dictionary. When the work is refused, what was embedded for it is taken out again.
 */
export async function withTransmissions<T>(session: MissionSession, requests: ActionRequest[], work: (ready: ActionRequest[]) => T): Promise<T> {
  // Read everything before the first change, so that no other call can come in between.
  const sounds = new Map<string, Buffer>(), within = assetBudget();
  for (const { action, params } of requests) {
    const file = params?.file;
    if (action === "TransmitMessage" && typeof file === "string" && !/^ResKey_/.test(file) && !sounds.has(file)) sounds.set(file, within(await readAsset(file, "sound")));
  }
  const { mission, dictionary, mapResource, files } = session;
  const before = { dictionary: { ...dictionary }, mapResource: { ...mapResource }, files: new Map(files), maxDictId: mission.maxDictId };
  try {
    return work(requests.map((request) => {
      if (request.action !== "TransmitMessage" || !request.params) return request;
      const params = { ...request.params }, { file, subtitle } = params;
      if (typeof file === "string" && sounds.has(file)) params.file = addResource({ mission, mapResource, files }, basename(file), sounds.get(file)!, "ResKey_advancedFile_").key;
      if (typeof subtitle === "string" && !/^DictKey_/.test(subtitle)) params.subtitle = allocateDictKey(mission, dictionary, subtitle, "DictKey_subtitle_");
      return { ...request, params };
    }));
  } catch (error) {
    for (const [now, old] of [[dictionary, before.dictionary], [mapResource, before.mapResource]]) {
      for (const key of Object.keys(now)) if (!(key in old)) delete now[key];
    }
    for (const name of [...files.keys()]) if (!before.files.has(name)) files.delete(name);
    if (before.maxDictId === undefined) delete mission.maxDictId;
    else mission.maxDictId = before.maxDictId;
    throw error;
  }
}
