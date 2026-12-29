CREATE TABLE provider_template_traffic_plans (
  template_id TEXT PRIMARY KEY NOT NULL REFERENCES provider_templates(id) ON DELETE CASCADE,
  traffic_plan_number TEXT NOT NULL
);
