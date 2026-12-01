-- A conversation photo belongs to its message. Intake photos keep a null event.
ALTER TABLE gk_request_files ADD COLUMN event_seq INTEGER REFERENCES gk_request_events(seq);
CREATE INDEX gk_request_files_request ON gk_request_files(request_id);
CREATE INDEX gk_request_events_request ON gk_request_events(request_id, kind, seq);
CREATE INDEX gk_requests_requester ON gk_requests(requester_id, number);
CREATE INDEX gk_requests_work ON gk_requests(work_order_id);
