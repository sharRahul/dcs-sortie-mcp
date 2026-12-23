/**
 * Schemas for the oracle-backed compiler only: every kind here has a recorded
 * spec -> compiled-Lua pair in tests/fixtures/trig-oracle.json. Nothing is added
 * without one.
 */
import { z } from 'zod';
import { sideSchema } from './configuration.js';
import { TABLE_ACTIONS, TABLE_CONDITIONS, type TableRow, type TriggerArg } from './trigger-table.js';
const name = z.string().min(1).max(200);
/** A flag number, or a flag name as some editor-saved missions use. */
const flag = z.union([z.number().int().min(0).max(2147483647), name]);
const longText = z.string().min(1).max(100000);

function argSchema(arg: TriggerArg, resource: z.ZodRawShape): z.ZodRawShape {
  if (arg.type === 'resource') return resource;
  const base = (): z.ZodType => {
    switch (arg.type) {
      case 'unit': case 'group': case 'zone': return name;
      case 'flag': return flag;
      case 'side': case 'sideId': return sideSchema;
      case 'unitType': return z.enum(['ALL', 'AIRPLANE', 'HELICOPTER', 'GROUND', 'GROUND_UNIT', 'SHIP']);
      case 'text': return longText;
      case 'comment': return z.string().max(100000);
      case 'number': case 'numberText': return z.number().finite();
      case 'boolean': return z.boolean();
      default: return z.string().max(1000);
    }
  };
  return { [arg.name]: arg.fallback === undefined ? base() : base().optional() };
}
const tableSchema = <K extends string>(row: TableRow & { kind: K }, resource: z.ZodRawShape) =>
  z.object({ kind: z.literal(row.kind), ...Object.assign({}, ...row.args.map(arg => argSchema(arg, resource))) as z.ZodRawShape }).strict();

export const conditionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('time_after'), seconds: z.number().int().nonnegative() }).strict(),
  z.object({ kind: z.literal('time_since_flag'), flag, seconds: z.number().int().nonnegative() }).strict(),
  ...(['flag_is_true', 'flag_is_false'] as const).map(kind => z.object({ kind: z.literal(kind), flag }).strict()),
  ...(['flag_equals', 'flag_more'] as const).map(kind => z.object({ kind: z.literal(kind), flag, value: z.number().int() }).strict()),
  ...(['unit_in_zone', 'unit_out_zone'] as const).map(kind => z.object({ kind: z.literal(kind), unit: name, zone: name }).strict()),
  z.object({ kind: z.literal('unit_dead'), unit: name }).strict(),
  z.object({ kind: z.literal('group_dead'), group: name }).strict(),
  z.object({ kind: z.literal('group_life_less'), group: name, percent: z.number().int().min(0).max(100) }).strict(),
  z.object({ kind: z.literal('part_of_group_in_zone'), group: name, zone: name }).strict(),
  z.object({ kind: z.literal('part_of_coalition_in_zone'), coalition: sideSchema, zone: name, unitType: z.enum(['ALL', 'AIRPLANE', 'HELICOPTER', 'GROUND', 'GROUND_UNIT', 'SHIP']).optional() }).strict(),
  z.object({ kind: z.literal('random_less'), percent: z.number().int().min(0).max(100) }).strict(),
  // Captured in the 2026-11-17 sweep of Mission-Editor-saved missions.
  z.object({ kind: z.literal('group_alive'), group: name }).strict(),
  z.object({ kind: z.literal('unit_damaged'), unit: name }).strict(),
  z.object({ kind: z.literal('all_of_group_in_zone'), group: name, zone: name }).strict(),
  z.object({ kind: z.literal('part_of_group_out_zone'), group: name, zone: name }).strict(),
  z.object({ kind: z.literal('unit_in_zone_unit'), unit: name, zone: name, zoneUnit: name }).strict(),
  ...(['unit_altitude_higher', 'unit_altitude_higher_agl', 'unit_altitude_lower', 'unit_altitude_lower_agl'] as const)
    .map(kind => z.object({ kind: z.literal(kind), unit: name, altitudeMetres: z.number().finite() }).strict()),
  // `types` is the editor's own four-number weapon selector; this server does not
  // interpret it, so copy it from a mission whose condition already works.
  ...(['missile_in_zone', 'bomb_in_zone'] as const).map(kind => z.object({ kind: z.literal(kind), zone: name,
    types: z.array(z.number().int().nonnegative()).length(4), count: z.number().int().positive().optional() }).strict()),
  ...TABLE_CONDITIONS.map(row => tableSchema(row, {})),
  // Separator: joins the surrounding conditions with ` or ` instead of ` and `.
  z.object({ kind: z.literal('or') }).strict(),
]);
/** An empty message with clearview is how the editor clears the screen. */
const message = { text: z.string().max(100000), seconds: z.number().int().positive().optional(), clearview: z.boolean().optional(), delaySeconds: z.number().int().nonnegative().optional() };
// The per-group message DOES take a delay: the editor emits a fifth argument
// whenever the rule carries `start_delay`, in most of its own missions.
const groupMessage = message;
const actionsWith = <R extends z.ZodRawShape>(resource: R) => z.union([
  z.object({ kind: z.literal('message'), ...message }).strict(),
  z.object({ kind: z.literal('message_to_coalition'), coalition: sideSchema, ...message }).strict(),
  z.object({ kind: z.literal('message_to_group'), group: name, ...groupMessage }).strict(),
  z.object({ kind: z.literal('message_to_unit'), unit: name, ...message }).strict(),
  z.object({ kind: z.literal('message_to_country'), countryId: z.number().int().nonnegative(), ...message }).strict(),
  z.object({ kind: z.literal('set_flag'), flag, value: z.number().int().optional() }).strict(),
  z.object({ kind: z.literal('set_flag_random'), flag, min: z.number().int(), max: z.number().int() }).strict(),
  z.object({ kind: z.literal('clear_flag'), flag }).strict(),
  ...(['activate_group', 'deactivate_group', 'group_on', 'group_off', 'group_resume'] as const).map(kind => z.object({ kind: z.literal(kind), group: name }).strict()),
  z.object({ kind: z.literal('end_mission'), winner: sideSchema, text: z.string().max(100000).optional(), delaySeconds: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('add_radio_item'), text: name, flag, value: z.number().int().optional() }).strict(),
  z.object({ kind: z.literal('add_radio_item_for_group'), group: name, text: name, flag, value: z.number().int().optional() }).strict(),
  z.object({ kind: z.literal('remove_radio_item'), text: name }).strict(),
  z.object({ kind: z.literal('remove_radio_item_for_group'), group: name, text: name }).strict(),
  z.object({ kind: z.literal('wait_for_user_flag'), flag, flagBack: flag.optional() }).strict(),
  z.object({ kind: z.literal('stop_wait_for_user') }).strict(),
  z.object({ kind: z.literal('sound'), ...resource, delaySeconds: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('sound_to_coalition'), ...resource, coalition: sideSchema, delaySeconds: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('sound_to_unit'), ...resource, unit: name, delaySeconds: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('sound_to_group'), ...resource, group: name, delaySeconds: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('stop_sound') }).strict(),
  z.object({ kind: z.literal('radio_transmission'), ...resource, zone: name, frequencyMHz: z.number().positive().max(400), name: z.string().max(200),
    power: z.number().positive().optional(), modulationAM: z.boolean().optional(), loop: z.boolean().optional(), delaySeconds: z.number().int().nonnegative().optional(), micEffects: z.boolean().optional(), squelchEffects: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('do_script'), text: z.string().min(1).max(200000) }).strict(),
  z.object({ kind: z.literal('do_script_file'), ...resource }).strict(),
  z.object({ kind: z.literal('explode'), zone: name, power: z.number().positive().optional(), altitudeMetres: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('smoke'), zone: name, preset: z.number().int().min(1).max(8).optional(), density: z.number().positive().max(4).optional(), name: z.string().max(200).optional() }).strict(),
  z.object({ kind: z.literal('signal_flare'), zone: name, color: z.number().int().min(0).max(3).optional(), altitudeMetres: z.number().nonnegative().optional(), bearing: z.number().min(0).max(359).optional() }).strict(),
  // Captured in the 2026-11-17 sweep of Mission-Editor-saved missions.
  z.object({ kind: z.literal('explode_unit'), unit: name, power: z.number().positive().optional() }).strict(),
  z.object({ kind: z.literal('smoke_marker'), zone: name, color: z.number().int().min(0).max(4).optional(), altitudeMetres: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('smoke_marker_unit'), unit: name, color: z.number().int().min(0).max(4).optional(), name: z.string().max(200).optional() }).strict(),
  z.object({ kind: z.literal('signal_flare_unit'), unit: name, color: z.number().int().min(0).max(3).optional(), bearing: z.number().min(0).max(359).optional() }).strict(),
  z.object({ kind: z.literal('picture_to_coalition'), coalition: sideSchema, ...resource,
    seconds: z.number().int().positive().optional(), clearview: z.boolean().optional(), delaySeconds: z.number().int().nonnegative().optional(),
    size: z.number().int().positive().max(100).optional(), horizontalAlignment: z.number().int().min(0).max(2).optional(),
    verticalAlignment: z.number().int().min(0).max(2).optional(), sizeUnits: z.number().int().min(0).max(1).optional() }).strict(),
  z.object({ kind: z.literal('mark_to_all'), id: z.number().int().positive(), text: z.string().min(1).max(100000), zone: name,
    readonly: z.boolean().optional(), comment: z.string().max(100000).optional() }).strict(),
  z.object({ kind: z.literal('add_radio_item_for_coalition'), coalition: sideSchema, text: name, flag, value: z.number().int().optional() }).strict(),
  z.object({ kind: z.literal('set_atc_silent_mode'), airdromeId: z.number().int().positive(), silent: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('shelling_zone'), zone: name, tnt: z.number().positive().max(100000), shells: z.number().int().positive().max(10000) }).strict(),
  z.object({ kind: z.literal('resize_zone'), zone: name, metres: z.number().finite() }).strict(),
  ...(['ai_task', 'set_ai_task'] as const).map(kind => z.object({ kind: z.literal(kind), group: name, taskNumber: z.number().int().positive() }).strict()),
  ...TABLE_ACTIONS.map(row => tableSchema(row, resource)),
]);
/** Actions that name an embedded file by its resource key. */
export const actionSchema = actionsWith({ resourceKey: name });
/** The same actions, where a file on this PC can be given instead and is embedded first. */
export const fileActionSchema = actionsWith({ file: name.optional().describe('Path on this PC; embedded in the mission'), resourceKey: name.optional().describe('Key of a file already embedded, instead of file') });

/** Every kind with its arguments, "?" marking the optional ones: what a client needs to write a call. */
export function kindsOf(schema: typeof conditionSchema | typeof fileActionSchema): string {
  return (schema.options as unknown as z.ZodObject[]).map(option => {
    const { kind, ...args } = option.shape as Record<string, z.ZodType>;
    const names = Object.entries(args).filter(([key]) => key !== 'resourceKey').map(([key, arg]) => (arg.safeParse(undefined).success && key !== 'file' ? `${key}?` : key));
    return `${(kind as z.ZodLiteral<string>).value}${names.length ? `{${names.join(',')}}` : ''}`;
  }).join(', ');
}
export const triggerSchema = z.object({ type: z.enum(['start', 'once', 'continuous', 'change']).default('once'), comment: z.string().max(200).optional(), conditions: z.array(conditionSchema).max(100), actions: z.array(actionSchema).min(1).max(100) }).strict();
