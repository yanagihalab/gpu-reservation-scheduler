ALTER TABLE gpu_telemetry ADD COLUMN processes_json TEXT CHECK (
  processes_json IS NULL OR (
    json_valid(processes_json)
    AND json_type(processes_json, '$.sampledAt') IS 'integer'
    AND json_type(processes_json, '$.processes') IS 'array'
    AND json_array_length(processes_json, '$.processes') <= 128
  )
);
