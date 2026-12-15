-- Calendar's first own migration (its tables were made by core migrations and adopted into
-- mod_calendar by the host before this runs). Meetings from a connected Google / Microsoft calendar
-- reach the interaction ledger: their guests and organiser are read and kept. Add-only (the previous
-- release runs against this schema during blue/green and after a rollback; it ignores the new
-- columns, and its inserts get their defaults):
--  * calendar_events: the organiser's address when someone other than the owner organised the
--    meeting (null: the owner did, or not read from a provider), its iCalendar UID (the ledger's
--    exchange, so every member's copy of one meeting counts once), and the owner's own answer.
--  * calendar_attendees.origin: 'sync' = read from the provider (it invited them; Calendar never
--    mails them, not even when the event is changed here); every existing guest was added here.
--  * calendar_connections.guests_resync: events synced before this release have no guests, and an
--    incremental read never brings unchanged events again; every existing connection does one full
--    read that applies each copy even when its etag is already held ('pending' → 'reading' → null).
--  * calendar_passes: when each periodic pass last ran (the daily pass that carries open-ended
--    repeating meetings on into the ledger's year ahead), claimed by one process per period.
ALTER TABLE "calendar_events" ADD COLUMN "sync_organizer" text;
--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "sync_ical_uid" text;
--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "sync_owner_rsvp" text CHECK ("sync_owner_rsvp" IN ('needs_action', 'accepted', 'declined', 'tentative'));
--> statement-breakpoint
ALTER TABLE "calendar_attendees" ADD COLUMN "origin" text NOT NULL DEFAULT 'local' CHECK ("origin" IN ('local', 'sync'));
--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "guests_resync" text CHECK ("guests_resync" IN ('pending', 'reading'));
--> statement-breakpoint
UPDATE "calendar_connections" SET "guests_resync" = 'pending';
--> statement-breakpoint
CREATE TABLE "calendar_passes" (
	"name" text PRIMARY KEY,
	"ran_at" timestamp with time zone NOT NULL
);
