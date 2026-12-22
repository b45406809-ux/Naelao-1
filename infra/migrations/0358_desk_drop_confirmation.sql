-- D15.M5.2: a desktop sign-in started by scanning is issued only after the owner replies YES from the same contact.
ALTER TABLE desk_drop_challenges ADD COLUMN requester_label TEXT;
ALTER TABLE desk_drop_challenges ADD COLUMN confirm_contact_hash TEXT;
