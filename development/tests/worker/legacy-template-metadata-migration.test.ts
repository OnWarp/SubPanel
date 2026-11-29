import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import planSchema from '../../../migrations/0031_plan_schema.sql?raw'
import planBackfill from '../../../migrations/0033_plan_backfill.sql?raw'
import { persistDeliverySnapshot, readDeliveryFromD1 } from '../../../worker/delivery/d1-repository.js'
import { expiryForSnapshot, readSnapshotDefinition } from '../../../worker/plans/snapshots.js'
import {
  applyBackfillMigration, applyMigrations, applyShareFkRetirement, installP5Schema,
  replayTemplateMetadataMigration, splitSqlStatements,
} from './d1.js'

const db = env.DB
const stamp = '2026-01-01T00:00:00.000Z'
const firstVersion = '00000000-0000-4000-8000-000000000001'
const latestVersion = '00000000-0000-4000-8000-000000000002'
const planId = 'migration:template:template_1'

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const rows = async (sql: string) => (await db.prepare(sql).all()).results

it('replays 0043 and preserves Delivery ordering, issue-time provenance and P5 calendar duration', async () => {
  await applyMigrations()
  await applyBackfillMigration()
  await run(`
    INSERT INTO users (id,username,role,enabled,password_algorithm,password_iterations,
      password_salt,password_hash,session_version,created_at,updated_at)
    VALUES ('usr_1','member','user',1,'PBKDF2-SHA-256',1,'fixture','fixture',0,'${stamp}','${stamp}');
    INSERT INTO groups (id,name,created_at,updated_at)
    VALUES ('grp_1','First','${stamp}','${stamp}'),('grp_2','Second','${stamp}','${stamp}');
    INSERT INTO entitlement_templates
    VALUES ('template_1','Current name','','enabled',1,7,'usr_1','${stamp}','${stamp}');
    INSERT INTO entitlement_template_versions
    VALUES ('${firstVersion}','template_1',1,1,
      '{"duration":{"value":1,"unit":"year"},"groupIds":["grp_1","grp_2"],"nodeIds":[],"quotaBytes":null,"resetPolicy":"none","limits":{"speedLimitMbps":0}}',
      'usr_1','${stamp}'),
      ('${latestVersion}','template_1',2,1,
      '{"duration":{"value":1,"unit":"month"},"groupIds":["grp_1","grp_2"],"nodeIds":[],"quotaBytes":1024,"resetPolicy":"none","limits":{"speedLimitMbps":0}}',
      'usr_1','${stamp}');
    WITH ids(id, hash_char) AS (VALUES ('sub_1','A'),('sub_2','B'),('sub_3','C'))
    INSERT INTO subscriptions (id,user_id,name,token_hash,token_prefix,encrypted_token,enabled,default_client,revision,created_at,updated_at)
    SELECT id,NULL,id,replace(printf('%43s',''),' ',hash_char),'fixture1','{}',1,'generic',1,'${stamp}','${stamp}' FROM ids;
    INSERT INTO subscription_groups (subscription_id,group_id,position)
    VALUES ('sub_1','grp_2',0),('sub_1','grp_1',1),('sub_2','grp_1',0),('sub_2','grp_2',1),('sub_3','grp_2',0);
    INSERT INTO subscription_template_origins VALUES ('sub_3','${latestVersion}');
    INSERT INTO redemption_batches (id,name,template_version_id,template_name,quantity,max_uses,
      redeem_deadline,note,created_by,created_at,request_key)
    VALUES ('batch_1','Batch A','${firstVersion}','First issue name',1,1,2000000000000,'','usr_1','${stamp}','batch-request-1'),
      ('batch_2','Batch B','${firstVersion}','Second issue name',1,1,2000000000000,'','usr_1','${stamp}','batch-request-2');
    INSERT INTO redemption_codes (id,batch_id,digest_key_version,code_digest,tail,max_uses,used_count)
    VALUES ('code_1','batch_1','v1','digest1','ABCD',1,1),('code_2','batch_2','v1','digest2','EFGH',1,1);
    INSERT INTO redemption_records (id,code_id,user_id,subscription_id,issued_subscription_id,
      subscription_name,redeemed_at,idempotency_key,replay_verifier)
    VALUES ('r1','code_1','usr_1','sub_1','sub_1','sub_1','${stamp}','r1','fixture'),
      ('r2','code_2','usr_1','sub_2','sub_2','sub_2','${stamp}','r2','fixture');
  `)
  await run(planSchema)
  await run(planBackfill)
  await installP5Schema(db, { historical: true })
  await applyShareFkRetirement()
  await run(`
    INSERT INTO p5_plan_snapshots (id,plan_id,definition_version,template_version_id,config_json,created_at)
    VALUES ('snap','${planId}',1,'${firstVersion}','{}',0);
    INSERT INTO p5_redeem_batches (id,plan_snapshot_id,purpose,created_by,created_at)
    VALUES ('p5-batch','snap','create','usr_1',0);
    UPDATE redeem_codes SET p5_snapshot_id='snap' WHERE id='migration:code:code_1';
  `)
  const originalDelivery = await rows(`
    SELECT s.id, CASE WHEN r.id IS NULL THEN 'template' ELSE 'redemption' END AS sourceType,
      v.id AS templateVersionId, v.version_no AS entitlementVersionNumber,
      coalesce(b.template_name,t.name) AS entitlementTemplateName,
      (SELECT json_group_array(group_id) FROM (
        SELECT group_id FROM subscription_groups WHERE subscription_id=s.id ORDER BY position)) AS groups
    FROM subscriptions s LEFT JOIN subscription_template_origins o ON o.subscription_id=s.id
    LEFT JOIN redemption_records r ON r.subscription_id=s.id
    LEFT JOIN redemption_codes c ON c.id=r.code_id LEFT JOIN redemption_batches b ON b.id=c.batch_id
    JOIN entitlement_template_versions v ON v.id=coalesce(o.version_id,b.template_version_id)
    JOIN entitlement_templates t ON t.id=v.template_id ORDER BY s.id`)
  expect(await rows('SELECT DISTINCT plan_id FROM redeem_codes')).toEqual([{ plan_id: planId }])

  const readBackfill = () => Promise.all([
    readDeliveryFromD1(db),
    rows('SELECT * FROM plan_template_history ORDER BY version_no'),
    rows('SELECT * FROM plan_batch_history ORDER BY id'),
    rows('SELECT remark FROM plan_definitions ORDER BY id'),
    rows('SELECT * FROM p5_plan_snapshots ORDER BY id'),
  ] as const)
  await replayTemplateMetadataMigration()
  const first = await readBackfill()
  await replayTemplateMetadataMigration()
  expect(await readBackfill()).toEqual(first)

  const [delivery, versions, batches, , snapshots] = first
  expect(snapshots).toMatchObject([{ id: 'snap', template_version_id: firstVersion }])
  expect(delivery.subscriptions.map(subscription => ({
    id: subscription.id, sourceType: subscription.sourceType, templateVersionId: subscription.templateVersionId,
    entitlementVersionNumber: subscription.entitlementVersionNumber,
    entitlementTemplateName: subscription.entitlementTemplateName, groups: JSON.stringify(subscription.groupIds),
  }))).toEqual(originalDelivery)
  expect(versions).toMatchObject([
    { id: firstVersion, template_id: 'template_1', version_no: 1 },
    { id: latestVersion, template_id: 'template_1', version_no: 2 },
  ])
  expect(batches).toEqual([
    { id: 'batch_1', template_version_id: firstVersion, template_name: 'First issue name' },
    { id: 'batch_2', template_version_id: firstVersion, template_name: 'Second issue name' },
  ])
  const { config } = await readSnapshotDefinition(db, planId)
  expect(config).toMatchObject({ templateVersionId: latestVersion, duration: { value: 1, unit: 'month' }, quotaBytes: 1024 })
  expect(expiryForSnapshot(Date.UTC(2026, 0, 31), config.duration)).toBe(Date.UTC(2026, 1, 28))

  expect(await rows('PRAGMA foreign_key_list(p5_plan_snapshots)')).toMatchObject([
    { table: 'plan_definitions', from: 'plan_id' },
  ])
  expect(await rows("SELECT plan_snapshot_id FROM p5_redeem_batches WHERE id='p5-batch'")).toEqual([{ plan_snapshot_id: 'snap' }])
  expect(await rows("SELECT p5_snapshot_id FROM redeem_codes WHERE id='migration:code:code_1'")).toEqual([{ p5_snapshot_id: 'snap' }])
  await expect(db.prepare("UPDATE p5_plan_snapshots SET template_version_id='changed' WHERE id='snap'").run()).rejects.toThrow(/immutable/)
  await expect(db.prepare("DELETE FROM groups WHERE id='grp_1'").run()).rejects.toThrow(/ENTITLEMENT_GROUP_IN_USE/)
  await run(`
    INSERT INTO p5_plan_snapshots (id,plan_id,definition_version,template_version_id,config_json,created_at)
    VALUES ('new-snap','${planId}',1,'new-version','{}',0);
  `)
  await persistDeliverySnapshot(db, {
    ...delivery,
    revision: delivery.revision + 1,
    subscriptions: delivery.subscriptions.map(subscription => subscription.id === 'sub_1'
      ? { ...subscription, groupIds: ['grp_1'] } : subscription),
  }, [], delivery.revision)
  await replayTemplateMetadataMigration()
  expect((await readDeliveryFromD1(db)).subscriptions.map(({ groupIds }) => groupIds))
    .toEqual([['grp_1'], ['grp_1', 'grp_2'], ['grp_2']])
  expect(await rows('PRAGMA foreign_key_check')).toEqual([])
})
