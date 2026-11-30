// A place's descriptions / sections only show in Play once the place has an "arrival" at that milestone.
const assert = require('assert');
const DM = require('../src/dataModel');
const KS = require('../src/kodexSync');
const Q = require('../src/query');
const S = require('../src/storage');
let failures = 0;
function test(name, fn) { try { fn(); console.log(`ok  - ${name}`); } catch (e) { failures++; console.log(`FAIL - ${name}\n  ${e.stack}`); } }

function pkg() {
  return { format: 'astratera-kodex-export', version: 2, schema: 2, app: 'kodex', exportedAt: '2026-11-12T00:00:00Z', source: { app: 'Astratera Kodex', version: '0.54.0', workspace: 'W' }, options: {}, root: 'loc1', scope: { rootId: 'loc1', entityIds: ['loc1'] }, groups: [],
    entities: [{ id: 'loc1', kuratorId: null, kind: 'location', type: 'location', role: 'root', name: 'Dock', profile: {}, sections: [], mentions: [], presentHere: [], targets: {
      description: { markdown: 'You arrive at the dock.', hash: 'd1', combined: true },
      'beat:t_one': { markdown: 'First section text', hash: 'b1', title: 'One', toggle: true },
      presence: { value: [], hash: 'p0', readonly: true } } }], assets: [], warnings: [], dcChecks: [] };
}

test('Kodex import without a "present here" list still shows the content in Play', () => {
  const c = DM.emptyCampaign(); const cp = DM.createCheckpoint(c, { label: 'Day 1' });
  const p = pkg(); const plan = KS.planImport(c, p, {}); KS.applyImport(c, p, plan, {});
  const loc = Object.values(c.entities).find((e) => e.name === 'Dock');
  const v = Q.getLocationView(c, loc.id, c.checkpoints.find((x) => x.label === 'Day 1').id);
  assert.ok(/arrive at the dock/.test(v.html), 'description visible');
  assert.strictEqual(v.visibleBeats.length, 1);
});

test('older imports are repaired on load: missing arrival is added once, nothing else changes', () => {
  const c = DM.emptyCampaign(); const cp = DM.createCheckpoint(c, { label: 'Day 1' });
  const loc = DM.createEntity(c, { type: 'location', name: 'Dock' }); const npc = DM.createEntity(c, { type: 'npc', name: 'Bob' });
  const m = DM.createContentModule(c, { type: 'beat', name: 'B', text: 'x' }); DM.createAssignment(c, { moduleId: m.id, entityId: loc.id, timeId: cp.id });
  const m2 = DM.createContentModule(c, { type: 'beat', name: 'N', text: 'y' }); DM.createAssignment(c, { moduleId: m2.id, entityId: npc.id, timeId: cp.id });
  const n0 = c.blocks.length;
  S.normalizeCampaign(c);
  assert.strictEqual(c.blocks.filter((b) => b.kind === 'arrival' && b.locationId === loc.id && b.timeId === cp.id).length, 1);
  assert.strictEqual(c.blocks.length, n0 + 1, 'only the place got one, not the NPC');
  S.normalizeCampaign(c);
  assert.strictEqual(c.blocks.length, n0 + 1, 'idempotent');
  assert.strictEqual(Q.getLocationView(c, loc.id, cp.id).visibleBeats.length, 1);
});

if (failures) { console.log(`${failures} failed`); process.exitCode = 1; }
