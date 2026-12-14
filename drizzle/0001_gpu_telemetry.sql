CREATE TABLE gpu_telemetry (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  sampled_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  gpus_json TEXT NOT NULL CHECK (
    json_valid(gpus_json) AND json_type(gpus_json) = 'array' AND json_array_length(gpus_json) = 8
  )
);
