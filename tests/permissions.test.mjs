import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { redactSensitiveText } from '../dist/shared/permissions.js';
import { PermissionStore } from '../dist/server/permissions.js';
import { Store } from '../dist/server/store.js';

test('redactSensitiveText filters tokens, API keys, and env assignments', () => {
  const raw = 'Authorization: Bearer secret-token-12345 OPENAI_API_KEY=sk-proj-abcdef1234567890 password=mysecretpass';
  const redacted = redactSensitiveText(raw);
  assert.equal(redacted.includes('secret-token-12345'), false);
  assert.equal(redacted.includes('sk-proj-abcdef1234567890'), false);
  assert.equal(redacted.includes('mysecretpass'), false);
  assert.equal(redacted.includes('[REDACTED]'), true);
});

test('PermissionStore isolates cores, migrates legacy plugins, manages session grants, and reviews project policies', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-permissions-'));
  const workDir = path.join(dir, 'work-project');
  const dailyDir = path.join(dir, 'daily-project');
  fs.mkdirSync(path.join(workDir, '.nuvora'), { recursive: true });
  fs.mkdirSync(dailyDir, { recursive: true });
  fs.writeFileSync(
    path.join(workDir, '.nuvora', 'permissions.json'),
    JSON.stringify({ rules: [{ plugin: 'text-stats', tool: 'count', target: '*', decision: 'allow' }] })
  );

  const workStore = await Store.open(path.join(dir, 'work.sqlite'));
  const dailyStore = await Store.open(path.join(dir, 'daily.sqlite'));
  try {
    const workProject = workStore.openProject(workDir);
    const dailyProject = dailyStore.openProject(dailyDir);
    const workSession = workStore.sessions(workProject.id).find(session => session.main);
    assert.ok(workSession);
    const workPerms = new PermissionStore(workStore, 'work');
    const dailyPerms = new PermissionStore(dailyStore, 'daily');

    // Legacy plugin migration preserves origin
    workStore.db
      .prepare('INSERT INTO plugins (project, id, manifest, enabled, revision) VALUES(?,?,?,?,?)')
      .run(workProject.id, 'legacy-tool', '{}', 1, 'rev-1');
    const snap = workPerms.snapshot(workProject, workSession.id);
    assert.equal(snap.rules.some((r) => r.plugin === 'legacy-tool' && r.source === 'migrated'), true);
    assert.equal(snap.projectPolicy?.status, 'pending');

    // Accept project policy
    const reviewed = workPerms.reviewProjectPolicy(workProject, true);
    assert.equal(reviewed?.status, 'accepted');
    const resolvedFromPolicy = workPerms.resolveToolPermission({
      project: workProject.id,
      session: workSession.id,
      plugin: 'text-stats',
      tool: 'count',
      target: 'local',
      revision: 'review-revision',
    });
    assert.equal(resolvedFromPolicy.decision, 'allow');
    assert.equal(resolvedFromPolicy.source, 'project');

    // Session grant and individual revocation
    const target = {
      project: workProject.id,
      session: workSession.id,
      plugin: 'other-plugin',
      tool: 'run',
      target: 'local',
      revision: 'review-revision',
      gatewayRevision: 'review-gateway',
    };
    const grant = workPerms.grantSession(target);
    assert.equal(workPerms.resolveToolPermission(target).source, 'session');
    assert.equal(workPerms.resolveToolPermission({ ...target, revision: 'new-plugin' }).decision, 'ask');
    assert.equal(workPerms.resolveToolPermission({ ...target, gatewayRevision: 'new-gateway' }).decision, 'ask');
    const denial = workPerms.upsertRule({
      project: workProject.id, plugin: 'other-plugin', tool: 'run', target: 'local', decision: 'deny',
    });
    assert.equal(workPerms.resolveToolPermission(target).decision, 'deny');
    assert.equal(workPerms.deleteRule(denial.id, workProject.id), true);
    assert.equal(workPerms.revokeGrant(grant.id), true);
    assert.equal(workPerms.resolveToolPermission(target).decision, 'ask');

    // Core isolation: daily core has no file-edit capability
    const dailySnap = dailyPerms.snapshot(dailyProject);
    const editCap = dailySnap.capabilities.find((c) => c.id === 'file-edit');
    assert.equal(editCap?.status, 'disabled');
  } finally {
    workStore.db.close();
    dailyStore.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
