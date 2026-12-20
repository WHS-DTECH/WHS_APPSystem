# International shared calendar

The International Event Calendar combines the public KAMAR school feed with
explicitly selected Google calendars. Existing International events remain in
their original store and remain editable; all three sources appear together in
the app's chronological event list. Google events marked private are excluded
from the app's event list. The embedded Google view is subject to each
viewer's Google Calendar permissions; the app's authorised parent view does not
require parents to have Google Calendar access.

The KAMAR feed is read-only and loaded independently. Do not select its Google
subscription as an additional Google source, or it may appear twice. Google
cannot be assumed to share the system account's personal subscriptions with
other viewers; the embedded Google view therefore does not replace the app's
combined event list. Its own month controls are independent of the app's
month selector.

## Setup

1. Link the existing Google Calendar environment group to WHS_APPSystem.
   Preserve `GOOGLE_CALENDAR_TOKEN_KEY`; changing it makes saved Calendar
   connections unreadable. The International connection is stored separately
   in the International database and never uses Planner's personal selections.
2. Register `<APP_BASE_URL>/international-school/calendar/callback` as an
   authorised redirect URI on the existing Calendar OAuth client, without
   removing existing callbacks. Google Calendar API and the requested Calendar
   scopes must be approved by the school.
3. Run `node src/internationalMigrate.js` in the configured production service
   environment. This uses `INTERNATIONAL_DATABASE_URL`, not the Core database.
   Enable `INTERNATIONAL_GOOGLE_CALENDAR_ENABLED=true` only after migration.
4. An International Lead Teacher or global administrator opens Event Calendar,
   expands **Shared calendar settings and new event**, and connects the WHS
   Technology Google account. Google authorises event access to that account;
   the app reads and writes only the explicitly selected calendars.
5. Select only shared calendars whose events are suitable for students and
   linked parents, choose the International calendar for new events, and
   confirm. Reconnecting clears the selection until it is confirmed again.
   The school calendar is displayed separately and must not be selected twice.

International teachers may add events to the designated writable calendar.
The app does not import, copy or alter KAMAR events. If an event submission
fails, check Google Calendar before retrying because Google may have accepted
the request before a connection failed. Removing a selection or revoking
Google access stops subsequent reads. Existing Google sharing permissions remain
in force and must be reviewed independently.
