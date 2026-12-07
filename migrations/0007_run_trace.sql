-- Store the resolver agent's visible run (its chat text, tools used,
-- tool responses and sources) as JSON, so a user can re-open the run
-- later from the "Recently ended" section.
ALTER TABLE prediction_markets ADD COLUMN run_trace TEXT;
