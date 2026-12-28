export type Reminder = { key: string; type: string; title: string; body: string; id: string }
// In-app delivery is always enabled. Persist the rendered inbox entry atomically,
// without dispatching mail or Telegram. Only newly inserted events match by UUID.
export async function inbox(db: D1Database, user: string, reminders: Reminder[], now: number) {
  if (!reminders.length) return
  const json = JSON.stringify(reminders)
  await db.batch([
    db.prepare(`INSERT INTO notification_events(id,event_key,idempotency_key,payload,occurred_at,created_at)
      SELECT value->>'id',value->>'type',value->>'key','{}',?,? FROM json_each(?) WHERE true
      ON CONFLICT(idempotency_key) DO NOTHING`).bind(now, now, json),
    db.prepare(`INSERT INTO notifications(id,event_id,recipient_id,title,body,created_at)
      SELECT e.id,e.id,?,j.value->>'title',j.value->>'body',? FROM json_each(?) j
      JOIN notification_events e ON e.id=(j.value->>'id')`).bind(user, now, json),
    db.prepare(`INSERT INTO notification_deliveries(id,notification_id,channel_id,status,next_attempt_at,
      template_id,template_version,created_at,updated_at)
      SELECT e.id,e.id,'inapp','sent',?,e.event_key,1,?,? FROM json_each(?) j
      JOIN notification_events e ON e.id=(j.value->>'id')`).bind(now, now, now, json),
  ])
}
