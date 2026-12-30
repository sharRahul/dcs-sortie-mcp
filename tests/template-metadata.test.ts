import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {meSiteTemplates} from '../src/dcs/me-templates.js';
import {builtInSites,SITE_TEMPLATES,templateMetadata,withEditorLayout} from '../src/miz/templates.js';
import {newMissionTable,addGroundGroup} from '../src/miz/authoring.js';
import {luaArray} from '../src/miz/lua.js';
test('editor guns, radars, searchlights and mortars do not claim SAM compatibility',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'template-'));
 try {mkdirSync(path.join(dir,'MissionEditor/data/scripts'),{recursive:true});
 writeFileSync(path.join(dir,'MissionEditor/data/scripts/templates.lua'), 'templates = { ["Searchlight Battery"]={units={[1]={name="Flakscheinwerfer_37"}}}, ["FLAK18 BATTERY"]={units={[1]={name="flak18"}}}, ["Radar Site"]={units={[1]={name="FuMG-401"}}}, ["mortar crew"]={units={[1]={name="2B11 mortar"}}}, ["SA-2 SAM Battery"]={units={[1]={name="S_75M_Volhov"}}} }');
 const t=meSiteTemplates(dir) as any[];
 for(const id of ['me-searchlight-battery','me-flak18-battery','me-radar-site','me-mortar-crew']) assert.equal(t.find(x=>x.id===id).skynetRole,'none');
 assert.equal(t.find(x=>x.id==='me-flak18-battery').siteCategory,'gun');
 assert.equal(t.find(x=>x.id==='me-sa-2-sam-battery').siteCategory,'sam');
 assert.equal(t[0].geometry.kind,'editor-authored');assert.equal(t[0].execution.status,'unverified');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('a flown generic column is not promoted to an editor or historical layout',()=>{
 const t=templateMetadata(SITE_TEMPLATES.find(x=>x.id==='SA-2')!) as any;
 assert.equal(t.geometry.kind,'generic-column');assert.equal(t.execution.status,'engaged');
 assert.equal(t.historicalCompleteness,'unknown');assert.equal(t.geometry.individualHeadings,false);
});

/** An editor library with one battery whose first unit faces 270, as ED's SA-10 does. */
function library(lua: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'layout-'));
  try {
    mkdirSync(path.join(dir, 'MissionEditor/data/scripts'), { recursive: true });
    writeFileSync(path.join(dir, 'MissionEditor/data/scripts/templates.lua'), `templates = { ${lua} }`);
    return meSiteTemplates(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const unit = (i: number, name: string, dx: number, dy: number, degrees: number) => `[${i}]={name="${name}",dx=${dx},dy=${dy},heading=${(degrees * Math.PI) / 180}}`;
const KUB = `["SA-6 SAM Battery"]={units={${[unit(1, 'Kub 1S91 str', 0, 0, 270), unit(2, 'Kub 2P25 ln', 100, 0, 0), unit(3, 'Kub 2P25 ln', 0, 100, 90),
  unit(4, 'Kub 2P25 ln', -100, 0, 180), unit(5, 'Kub 2P25 ln', 0, -100, 270), unit(6, 'Ural-375', 20, 20, 0)].join(',')}}}`;
const place = (site: { composition: any; offsets?: any; headingOffsetsDegrees?: any; spacingMetres: number }, heading: number) => {
  const group = addGroundGroup(newMissionTable('Caucasus', 30000), 'vehicle', { side: 'red', country: 'Russia', name: 'S', type: 'x', count: 1, x: 1000, y: 2000, heading,
    composition: site.composition, offsets: site.offsets, headingOffsetsDegrees: site.headingOffsetsDegrees, spacingMetres: site.spacingMetres });
  return luaArray(group.units).map((u) => ({ type: String(u.type), x: Math.round(Number(u.x)) - 1000, y: Math.round(Number(u.y)) - 2000, facing: Math.round((Number(u.heading) * 180) / Math.PI) % 360 }));
};

test('an editor battery is placed as the editor places it: the chosen heading is added to each unit\'s own', () => {
  const [battery] = library(KUB);
  // Every launcher faces away from the radar at any heading, although the radar itself faces 270.
  for (const heading of [0, 90, 210]) {
    const [radar, ...rest] = place(battery, heading);
    assert.equal(radar.facing, (270 + heading) % 360);
    for (const u of rest.filter((r) => r.type === 'Kub 2P25 ln')) assert.equal(u.facing, Math.round((Math.atan2(u.y, u.x) * 180) / Math.PI + 360) % 360);
  }
});

test('a built-in SAM site stands in the editor\'s battery layout with its own units, not in single file', () => {
  const sites = builtInSites(library(KUB)), kub = sites.find((t) => t.id === 'SA-6')!, plain = SITE_TEMPLATES.find((t) => t.id === 'SA-6')!;
  assert.deepEqual(kub.composition, plain.composition);
  assert.equal(templateMetadata(kub).geometry!.kind, 'editor-authored');
  const units = place(kub, 0);
  assert.deepEqual(units.map((u) => u.type), ['Kub 1S91 str', 'Kub 2P25 ln', 'Kub 2P25 ln', 'Kub 2P25 ln']);
  // Three different places round the radar, never the truck's.
  assert.equal(new Set(units.slice(1).map((u) => `${u.x},${u.y}`)).size, 3);
  for (const u of units.slice(1)) assert.equal(Math.round(Math.hypot(u.x, u.y)), 100);
  assert.equal(new Set(units.map((u) => u.y)).size > 1, true);
  assert.equal(plain.offsets, undefined, 'the shared built-in is not changed');
});

test('a missing type leaves the column; a launcher may stand where the editor has another launcher', () => {
  const sa2 = SITE_TEMPLATES.find((t) => t.id === 'SA-2')!, nasams = SITE_TEMPLATES.find((t) => t.id === 'NASAMS')!;
  assert.equal(withEditorLayout(sa2, library(KUB)), sa2);
  assert.equal(withEditorLayout(sa2, []), sa2);
  const bty = library(`["NASAMS Bty"]={units={${[unit(1, 'NASAMS_Command_Post', 0, 0, 0), unit(2, 'NASAMS_LN_B', -14, 55, 135), unit(3, 'NASAMS_LN_B', 51, -5, 0),
    unit(4, 'NASAMS_LN_C', 29, 56, 90), unit(5, 'NASAMS_Radar_MPQ64F1', 21, 16, 0)].join(',')}}}`);
  bty[0].siteCategory = 'sam';
  const units = place(withEditorLayout(nasams, bty), 0);
  assert.deepEqual(units.map((u) => u.type), ['NASAMS_Command_Post', 'NASAMS_Radar_MPQ64F1', 'NASAMS_LN_C', 'NASAMS_LN_C', 'NASAMS_LN_C']);
  assert.equal(new Set(units.map((u) => `${u.x},${u.y}`)).size, 5);
});
